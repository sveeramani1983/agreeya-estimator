import crypto from "crypto"
import type {
  Project,
  WBSComponent,
  OverheadConfig,
  Resource,
  ResourceLoading,
  CommercialsConfig,
  BillingMilestone,
  Assumption,
} from "./types"
import type { HighLevelSchedulePhase } from "./ai-schedule-helpers"
import { isConfirmedAssumption, isOpenClarification } from "./risks-assumptions-helpers"

export type ProposalSectionStatus =
  | "not_generated"
  | "ai_draft"
  | "reviewed"
  | "approved"
  | "stale"

export type ProposalReadinessState =
  | "Not Started"
  | "Drafting"
  | "Needs Review"
  | "Ready for Approval"
  | "Approved"

export interface ProposalSectionRecord {
  id: string
  project_id: string
  section_key: string
  title: string
  sort_order: number
  generated_text: string | null
  edited_text: string | null
  status: string
  context_hash: string | null
  grounding_json: string
  generated_at: string | null
  edited_at: string | null
  updated_at: string | null
}

export interface ProposalSectionView {
  sectionKey: string
  title: string
  sortOrder: number
  generatedText: string | null
  editedText: string | null
  effectiveText: string
  hasHumanEdits: boolean
  persistedStatus: ProposalSectionStatus
  effectiveStatus: ProposalSectionStatus
  isStale: boolean
  storedContextHash: string | null
  currentContextHash: string
  groundingRefs: string[]
  generatedAt: string | null
  editedAt: string | null
}

export interface ProposalGenerationUsage {
  projectId: string
  sectionKey: string
  provider: string
  model: string
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
  elapsedMs: number
  result: "success" | "error"
}

export interface ProposalSectionDefinition {
  key: string
  title: string
  sortOrder: number
  description: string
  groundingSources: string[]
}

export const PROPOSAL_SECTION_DEFINITIONS: ProposalSectionDefinition[] = [
  {
    key: "executive_summary",
    title: "Executive Summary",
    sortOrder: 1,
    description: "Proposal positioning grounded in customer goals, scope summary, and accepted estimate.",
    groundingSources: ["Source Requirements", "Scope Summary", "Project Metadata", "Commercial Totals"],
  },
  {
    key: "understanding_requirements",
    title: "Understanding of Requirements",
    sortOrder: 2,
    description: "Structured synthesis of persisted source requirements, extracted requirements, and discovery findings.",
    groundingSources: ["Source Requirements", "Extracted Requirements", "Discovery Questions"],
  },
  {
    key: "proposed_solution",
    title: "Proposed Solution",
    sortOrder: 3,
    description: "Technical solution narrative grounded in accepted WBS components and technical assumptions.",
    groundingSources: ["Accepted WBS", "Technical Assumptions"],
  },
  {
    key: "scope_traceability",
    title: "Scope & Requirements Traceability",
    sortOrder: 4,
    description: "Traceability narrative linking REQ IDs to accepted WBS components.",
    groundingSources: ["Requirement IDs", "Accepted WBS Mappings"],
  },
  {
    key: "delivery_approach",
    title: "Delivery Approach",
    sortOrder: 5,
    description: "Execution methodology grounded in resource plan, overhead governance, and delivery schedule.",
    groundingSources: ["Resource Plan", "Overhead Config", "Preliminary Schedule"],
  },
  {
    key: "delivery_schedule",
    title: "High-Level Delivery Schedule",
    sortOrder: 6,
    description: "Phase-by-phase implementation schedule grounded strictly in the accepted Preliminary Delivery Schedule.",
    groundingSources: ["Preliminary Delivery Schedule", "Tentative Dates / Relative Weeks"],
  },
  {
    key: "team_delivery_model",
    title: "Proposed Team & Delivery Model",
    sortOrder: 7,
    description: "Staffing structure, onsite/offshore mix, roles, and loading summary from the accepted resource plan.",
    groundingSources: ["Resource Roster", "Resource Loading"],
  },
  {
    key: "assumptions_dependencies",
    title: "Assumptions & Dependencies",
    sortOrder: 8,
    description: "Project assumptions and client dependencies from accepted assumptions and schedule phases.",
    groundingSources: ["Accepted Assumptions", "Schedule Dependencies & Customer Responsibilities"],
  },
  {
    key: "risks_mitigations",
    title: "Risks & Mitigations",
    sortOrder: 9,
    description: "Identified project risks, impact levels, and mitigation strategies.",
    groundingSources: ["Accepted Risks & Mitigations"],
  },
  {
    key: "commercials_milestones",
    title: "Commercials & Payment Milestones",
    sortOrder: 10,
    description: "Pricing summary, target margin, quote narrative, and billing milestones from accepted commercials.",
    groundingSources: ["Labor & Additional Costs", "Commercials Config", "Billing Milestones"],
  },
  {
    key: "exclusions_out_of_scope",
    title: "Exclusions / Out of Scope",
    sortOrder: 11,
    description: "Explicit scope boundaries, out-of-scope items, and unresolved ambiguities.",
    groundingSources: ["Scope Exclusions", "Ambiguities", "Accepted WBS"],
  },
  {
    key: "change_control_governance",
    title: "Change Control & Governance",
    sortOrder: 12,
    description: "Scope change management and phase acceptance gate governance grounded in schedule gates.",
    groundingSources: ["Schedule Acceptance Gates", "Overhead PM/QA Governance"],
  },
  {
    key: "next_steps",
    title: "Next Steps",
    sortOrder: 13,
    description: "Mobilization and decision checkpoints grounded in open discovery questions and tentative start date.",
    groundingSources: ["Open Discovery Questions", "Tentative Start Date"],
  },
]

export interface ProposalSourceSnapshot {
  project: Project
  rfpAnalysis: {
    id?: string
    filename?: string
    sourceText: string | null
    parsedAnalysis: {
      summary?: string
      requirements?: Array<{ id: string; title?: string; description?: string; priority?: string }>
      discoveryQuestions?: Array<{ question?: string; priority?: string; impact?: string }>
      ambiguities?: string[]
      outOfScope?: string[]
      redFlags?: Array<{ title?: string; description?: string; severity?: string }>
    } | null
  } | null
  wbsComponents: WBSComponent[]
  overheadConfig: OverheadConfig | null
  resources: Resource[]
  resourceLoading: ResourceLoading[]
  commercialsConfig: CommercialsConfig | null
  billingMilestones: BillingMilestone[]
  highLevelSchedule: {
    phases: HighLevelSchedulePhase[]
    source: string | null
  }
  assumptions: Assumption[]
  risks: Assumption[]
  finalEstimatedHours: number
  totalCost: number
}

function stableHash(payload: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}

export function buildSectionContext(
  sectionKey: string,
  snapshot: ProposalSourceSnapshot
): {
  contextHash: string
  groundingRefs: string[]
  contextData: Record<string, unknown>
} {
  const {
    project,
    rfpAnalysis,
    wbsComponents,
    overheadConfig,
    resources,
    resourceLoading,
    commercialsConfig,
    billingMilestones,
    highLevelSchedule,
    assumptions,
    risks,
    finalEstimatedHours,
    totalCost,
  } = snapshot

  const parsed = rfpAnalysis?.parsedAnalysis
  const reqs = Array.isArray(parsed?.requirements) ? parsed.requirements : []
  const reqIds = reqs.map((r) => r.id).filter(Boolean)
  const sortedWbs = [...wbsComponents]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((w) => ({
      id: w.id,
      name: w.component_name,
      category: w.category,
      description: w.description,
      hours: w.base_hours,
      complexity: w.complexity,
      sourceReqIds: Array.isArray(w.source_requirement_ids) ? w.source_requirement_ids : [],
    }))

  const sortedSchedulePhases = [...(highLevelSchedule.phases || [])].map((p) => ({
    id: p.id,
    name: p.name,
    objective: p.objective,
    startPeriod: p.startPeriod,
    endPeriod: p.endPeriod,
    periodUnit: p.periodUnit,
    wbsComponentIds: p.wbsComponentIds,
    deliverables: p.deliverables,
    dependencies: p.dependencies,
    customerResponsibilities: p.customerResponsibilities,
    acceptanceGate: p.acceptanceGate,
  }))

  const loadingByRes = new Map<string, number>()
  for (const l of resourceLoading) {
    loadingByRes.set(l.resource_id, (loadingByRes.get(l.resource_id) || 0) + (l.hours || 0))
  }
  const sortedResources = [...resources]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => ({
      id: r.id,
      role: r.role || r.name,
      location: r.location,
      ratePerHour: r.rate_per_hour,
      totalHours: Math.round((loadingByRes.get(r.id) || 0) * 100) / 100,
    }))

  const sortedRisks = [...risks]
    .filter((r) => r.status !== "resolved" && r.status !== "closed")
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      likelihood: r.likelihood,
      impact: r.impact,
      riskScore: r.risk_score,
      mitigation: r.mitigation,
      owner: r.owner,
      status: r.status,
      commercialImpact: r.commercial_impact || "none",
      scheduleImpact: r.schedule_impact || "none",
    }))

  const confirmedAssumptions = [...assumptions]
    .filter((a) => isConfirmedAssumption(a))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => ({
      id: a.id,
      title: a.title,
      description: a.description,
      category: a.category,
      customerResponse: a.customer_response || null,
      estimateImpact: a.estimate_impact || "none",
      scheduleImpact: a.schedule_impact || "none",
      commercialImpact: a.commercial_impact || "none",
      proposalImpact: a.proposal_impact || "none",
      sourceRequirementIds: a.source_requirement_ids || [],
    }))

  const openClarifications = [...assumptions]
    .filter((a) => isOpenClarification(a))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => ({
      id: a.id,
      title: a.title,
      description: a.description,
      category: a.category,
      note: "OPEN CLARIFICATION - NOT YET CONFIRMED BY CUSTOMER",
      estimateImpact: a.estimate_impact || "none",
      scheduleImpact: a.schedule_impact || "none",
      commercialImpact: a.commercial_impact || "none",
    }))

  const sortedAssumptions = [...assumptions]
    .filter((a) => a.status !== "rejected" && a.status !== "superseded")
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => ({
      id: a.id,
      title: a.title,
      description: a.description,
      category: a.category,
      status: a.status,
    }))

  const sortedMilestones = [...billingMilestones]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((m) => ({
      title: m.title,
      percentage: m.percentage,
      amount: m.amount,
      triggerType: m.trigger_type,
      plannedDate: m.planned_date,
    }))

  switch (sectionKey) {
    case "executive_summary": {
      const hasProjectDesc = Boolean(project.description && project.description.trim())
      const hasSourceText = Boolean(rfpAnalysis?.sourceText && rfpAnalysis.sourceText.trim())
      const hasScopeSummary = Boolean(parsed?.summary && parsed.summary.trim())
      const contextData = {
        projectName: project.name,
        clientName: project.client_name,
        description: project.description || null,
        scopeSummary: parsed?.summary || null,
        sourceText: rfpAnalysis?.sourceText || null,
        requirements: reqs,
        wbsCount: sortedWbs.length,
        finalEstimatedHours,
        totalCost,
        durationValue: project.timeline_duration_value,
        durationUnit: project.timeline_duration_unit,
      }
      const promptData: Record<string, unknown> = {
        projectName: project.name,
        clientName: project.client_name,
        ...(hasProjectDesc ? { projectDescription: project.description!.trim() } : {}),
        ...(hasScopeSummary ? { scopeSummary: parsed!.summary!.trim() } : {}),
        ...(hasSourceText ? { sourceRequirementsText: rfpAnalysis!.sourceText!.trim() } : {}),
        ...(reqs.length > 0 ? { extractedRequirements: reqs } : {}),
        sourceRequirementsAvailable: hasSourceText || hasScopeSummary || reqs.length > 0,
        acceptedDeliverablesCount: sortedWbs.length,
        totalEstimatedEffortHours: Math.round(finalEstimatedHours),
        totalQuotedPrice: Math.round(totalCost),
        estimatedDuration: project.timeline_duration_value
          ? `${project.timeline_duration_value} ${project.timeline_duration_unit || "weeks"}`
          : "Pending confirmation",
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: [
          ...(project.client_name ? [`Client: ${project.client_name}`] : []),
          ...reqIds.slice(0, 5),
          `${sortedWbs.length} WBS components`,
        ],
        contextData: promptData,
      }
    }

    case "understanding_requirements": {
      const hasSourceText = Boolean(rfpAnalysis?.sourceText && rfpAnalysis.sourceText.trim())
      const hasScopeSummary = Boolean(parsed?.summary && parsed.summary.trim())
      const contextData = {
        sourceText: rfpAnalysis?.sourceText || null,
        scopeSummary: parsed?.summary || null,
        requirements: reqs,
        discoveryQuestions: parsed?.discoveryQuestions || [],
      }
      const promptData: Record<string, unknown> = {
        ...(hasSourceText ? { sourceRequirementsText: rfpAnalysis!.sourceText!.trim() } : {}),
        ...(hasScopeSummary ? { scopeSummary: parsed!.summary!.trim() } : {}),
        requirements: reqs,
        discoveryQuestions: parsed?.discoveryQuestions || [],
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: reqIds.length > 0 ? reqIds : ["Persisted Source Requirements"],
        contextData: promptData,
      }
    }

    case "proposed_solution": {
      const contextData = {
        wbs: sortedWbs,
        technicalAssumptions: sortedAssumptions.filter((a) =>
          (a.category || "").toLowerCase().includes("tech")
        ),
        allAssumptionsCount: sortedAssumptions.length,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: sortedWbs.map((w) => w.name),
        contextData,
      }
    }

    case "scope_traceability": {
      const mappings = sortedWbs.map((w) => ({
        wbsName: w.name,
        category: w.category,
        hours: w.hours,
        sourceRequirementIds: w.sourceReqIds,
      }))
      const contextData = { requirements: reqs, mappings }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: [
          ...reqIds,
          ...sortedWbs.map((w) => w.name),
        ],
        contextData,
      }
    }

    case "delivery_approach": {
      const scheduleGovernanceItems = [
        ...sortedRisks.filter((r) => r.scheduleImpact === "medium" || r.scheduleImpact === "high"),
        ...confirmedAssumptions.filter((a) => a.scheduleImpact === "medium" || a.scheduleImpact === "high"),
      ]
      const contextData = {
        resources: sortedResources,
        overheadConfig: overheadConfig
          ? {
              baPercent: overheadConfig.ba_enabled ? overheadConfig.ba_percent : 0,
              qaPercent: overheadConfig.qa_enabled ? overheadConfig.qa_percent : 0,
              pmPercent: overheadConfig.pm_enabled ? overheadConfig.pm_percent : 0,
              contingencyPercent: overheadConfig.project_contingency_percent,
            }
          : null,
        schedulePhases: sortedSchedulePhases.map((p) => ({
          name: p.name,
          startPeriod: p.startPeriod,
          endPeriod: p.endPeriod,
        })),
        scheduleGovernanceItems,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: [
          ...sortedResources.map((r) => `${r.role} (${r.location})`),
          ...sortedSchedulePhases.map((p) => p.name),
        ],
        contextData,
      }
    }

    case "delivery_schedule": {
      const scheduleRisks = sortedRisks.filter(
        (r) => r.scheduleImpact === "medium" || r.scheduleImpact === "high"
      )
      const contextData = {
        durationValue: project.timeline_duration_value,
        durationUnit: project.timeline_duration_unit,
        tentativeStartDate: project.timeline_start,
        phases: sortedSchedulePhases,
        scheduleRisks,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: sortedSchedulePhases.map((p) => p.name),
        contextData,
      }
    }

    case "team_delivery_model": {
      const contextData = {
        resources: sortedResources,
        totalEstimatedHours: finalEstimatedHours,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: sortedResources.map((r) => `${r.role} (${r.location})`),
        contextData,
      }
    }

    case "assumptions_dependencies": {
      const scheduleDeps = sortedSchedulePhases.flatMap((p) => p.dependencies)
      const customerResp = sortedSchedulePhases.flatMap((p) => p.customerResponsibilities)
      const contextData = {
        confirmedAssumptions,
        openClarificationsNeedingConfirmation: openClarifications,
        scheduleDependencies: scheduleDeps,
        customerResponsibilities: customerResp,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: [
          ...confirmedAssumptions.map((a) => `Confirmed: ${a.title}`),
          ...openClarifications.map((c) => `Open Clarification: ${c.title}`),
        ],
        contextData,
      }
    }

    case "risks_mitigations": {
      const contextData = {
        risks: sortedRisks,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: sortedRisks.map((r) => r.title),
        contextData,
      }
    }

    case "commercials_milestones": {
      const commercialGovernanceItems = [
        ...sortedRisks.filter((r) => r.commercialImpact === "medium" || r.commercialImpact === "high"),
        ...confirmedAssumptions.filter((a) => a.commercialImpact === "medium" || a.commercialImpact === "high"),
      ]
      const contextData = {
        totalCost,
        finalEstimatedHours,
        commercialsConfig: commercialsConfig
          ? {
              marginPercent: commercialsConfig.margin_percent,
              ratesIncludeMargin: commercialsConfig.rates_include_margin,
              showMarginToClient: commercialsConfig.show_margin_to_client,
              quoteNarrative: commercialsConfig.quote_narrative,
            }
          : null,
        milestones: sortedMilestones,
        commercialGovernanceItems,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: sortedMilestones.map((m) => `${m.title} (${m.percentage}%)`),
        contextData,
      }
    }

    case "exclusions_out_of_scope": {
      const contextData = {
        outOfScope: parsed?.outOfScope || [],
        ambiguities: parsed?.ambiguities || [],
        wbsNames: sortedWbs.map((w) => w.name),
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: [
          ...(parsed?.outOfScope || []).slice(0, 4),
          ...(parsed?.ambiguities || []).slice(0, 4),
        ],
        contextData,
      }
    }

    case "change_control_governance": {
      const contextData = {
        acceptanceGates: sortedSchedulePhases.map((p) => ({
          phase: p.name,
          gate: p.acceptanceGate,
        })),
        pmEnabled: overheadConfig?.pm_enabled ?? false,
        qaEnabled: overheadConfig?.qa_enabled ?? false,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: sortedSchedulePhases
          .filter((p) => p.acceptanceGate)
          .map((p) => p.name),
        contextData,
      }
    }

    case "next_steps":
    default: {
      const contextData = {
        tentativeStartDate: project.timeline_start || null,
        discoveryQuestions: parsed?.discoveryQuestions || [],
        clientName: project.client_name || null,
      }
      return {
        contextHash: stableHash({ sectionKey, ...contextData }),
        groundingRefs: [
          ...(project.timeline_start ? [`Tentative Start: ${project.timeline_start}`] : []),
          ...((parsed?.discoveryQuestions || []).length > 0
            ? [`${parsed?.discoveryQuestions?.length} Discovery Questions`]
            : []),
        ],
        contextData,
      }
    }
  }
}

export function buildProposalSectionViews(
  records: ProposalSectionRecord[],
  snapshot: ProposalSourceSnapshot
): ProposalSectionView[] {
  const recordByKey = new Map<string, ProposalSectionRecord>()
  for (const r of records) {
    recordByKey.set(r.section_key, r)
  }

  return PROPOSAL_SECTION_DEFINITIONS.map((def) => {
    const rec = recordByKey.get(def.key)
    const { contextHash, groundingRefs } = buildSectionContext(def.key, snapshot)

    const persistedStatus = (rec?.status as ProposalSectionStatus) || "not_generated"
    const generatedText = rec?.generated_text ?? null
    const editedText = rec?.edited_text ?? null
    const hasHumanEdits = editedText !== null && editedText.trim().length > 0
    const effectiveText = hasHumanEdits ? editedText! : generatedText || ""

    const isStale =
      persistedStatus !== "not_generated" &&
      Boolean(rec?.context_hash) &&
      rec?.context_hash !== contextHash

    const effectiveStatus: ProposalSectionStatus = isStale ? "stale" : persistedStatus

    let parsedGrounding = groundingRefs
    if (rec?.grounding_json) {
      try {
        const stored = JSON.parse(rec.grounding_json)
        if (Array.isArray(stored) && stored.length > 0 && !isStale) {
          parsedGrounding = stored.map(String)
        }
      } catch {
        // use computed groundingRefs
      }
    }

    return {
      sectionKey: def.key,
      title: def.title,
      sortOrder: def.sortOrder,
      generatedText,
      editedText,
      effectiveText,
      hasHumanEdits,
      persistedStatus,
      effectiveStatus,
      isStale,
      storedContextHash: rec?.context_hash ?? null,
      currentContextHash: contextHash,
      groundingRefs: parsedGrounding,
      generatedAt: rec?.generated_at ?? null,
      editedAt: rec?.edited_at ?? null,
    }
  })
}

export interface ProposalReadinessSummary {
  totalSections: number
  generatedCount: number
  reviewedCount: number
  approvedCount: number
  staleCount: number
  unresolvedCriticalQuestions: number
  openCriticalHighRisks: number
  missingMandatoryInputs: string[]
  state: ProposalReadinessState
}

export function computeProposalReadiness(
  sections: ProposalSectionView[],
  snapshot: ProposalSourceSnapshot
): ProposalReadinessSummary {
  const totalSections = sections.length
  const generatedCount = sections.filter(
    (s) => s.effectiveStatus !== "not_generated"
  ).length
  const reviewedCount = sections.filter(
    (s) => s.effectiveStatus === "reviewed" || s.effectiveStatus === "approved"
  ).length
  const approvedCount = sections.filter(
    (s) => s.effectiveStatus === "approved"
  ).length
  const staleCount = sections.filter((s) => s.effectiveStatus === "stale").length

  const discoveryQuestions = snapshot.rfpAnalysis?.parsedAnalysis?.discoveryQuestions || []
  const unresolvedCriticalQuestions = discoveryQuestions.filter(
    (q) => (q.priority || "").toLowerCase() === "high" || (q.priority || "").toLowerCase() === "critical"
  ).length

  const openCriticalHighRisks = snapshot.risks.filter((r) => {
    const isOpen = (r.status || "open").toLowerCase() !== "closed" && (r.status || "").toLowerCase() !== "mitigated"
    const impact = (r.impact || "").toLowerCase()
    const likelihood = (r.likelihood || "").toLowerCase()
    return isOpen && (impact === "high" || impact === "critical" || likelihood === "high")
  }).length

  const missingMandatoryInputs: string[] = []
  if (snapshot.wbsComponents.length === 0) {
    missingMandatoryInputs.push("Accepted WBS components")
  }
  if (snapshot.highLevelSchedule.phases.length === 0) {
    missingMandatoryInputs.push("Accepted Preliminary Delivery Schedule")
  }
  if (snapshot.billingMilestones.length === 0) {
    missingMandatoryInputs.push("Commercial Billing Milestones")
  }

  let state: ProposalReadinessState = "Not Started"
  if (generatedCount === 0) {
    state = "Not Started"
  } else if (
    approvedCount === totalSections &&
    staleCount === 0 &&
    missingMandatoryInputs.length === 0 &&
    unresolvedCriticalQuestions === 0
  ) {
    state = "Approved"
  } else if (
    reviewedCount + approvedCount >= totalSections &&
    approvedCount < totalSections &&
    staleCount === 0 &&
    missingMandatoryInputs.length === 0 &&
    unresolvedCriticalQuestions === 0
  ) {
    state = "Ready for Approval"
  } else if (
    staleCount > 0 ||
    generatedCount === totalSections ||
    reviewedCount < generatedCount
  ) {
    state = "Needs Review"
  } else {
    state = "Drafting"
  }

  return {
    totalSections,
    generatedCount,
    reviewedCount,
    approvedCount,
    staleCount,
    unresolvedCriticalQuestions,
    openCriticalHighRisks,
    missingMandatoryInputs,
    state,
  }
}

export interface ConsolidatedProposalPreview {
  projectName: string
  clientName: string | null
  sections: Array<{
    sectionKey: string
    title: string
    sortOrder: number
    content: string
    status: ProposalSectionStatus
    isStale: boolean
    needsReview: boolean
  }>
  schedulePhases: HighLevelSchedulePhase[]
  totalDurationValue: number | null
  durationUnit: "weeks" | "months"
  tentativeStartDate: string | null
  commercialSummary: {
    totalEstimatedHours: number
    totalCost: number
    targetMarginPercent: number
    milestones: Array<{
      title: string
      percentage: number
      amount: number | null
      triggerType: string | null
    }>
  }
}

export function buildProposalPreview(
  sections: ProposalSectionView[],
  snapshot: ProposalSourceSnapshot
): ConsolidatedProposalPreview {
  const ordered = [...sections].sort((a, b) => a.sortOrder - b.sortOrder)
  return {
    projectName: snapshot.project.name,
    clientName: snapshot.project.client_name || null,
    sections: ordered.map((s) => ({
      sectionKey: s.sectionKey,
      title: s.title,
      sortOrder: s.sortOrder,
      content: s.effectiveText,
      status: s.effectiveStatus,
      isStale: s.isStale,
      needsReview: s.effectiveStatus !== "reviewed" && s.effectiveStatus !== "approved",
    })),
    schedulePhases: snapshot.highLevelSchedule.phases,
    totalDurationValue: snapshot.project.timeline_duration_value ?? null,
    durationUnit: snapshot.project.timeline_duration_unit === "months" ? "months" : "weeks",
    tentativeStartDate: snapshot.project.timeline_start || null,
    commercialSummary: {
      totalEstimatedHours: snapshot.finalEstimatedHours,
      totalCost: snapshot.totalCost,
      targetMarginPercent: snapshot.commercialsConfig?.margin_percent ?? 20,
      milestones: [...snapshot.billingMilestones]
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((m) => ({
          title: m.title,
          percentage: m.percentage,
          amount: m.amount ?? null,
          triggerType: m.trigger_type ?? null,
        })),
    },
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function stripInternalIdsForPrompt(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((item) => !(typeof item === "string" && UUID_PATTERN.test(item)))
      .map((item) => stripInternalIdsForPrompt(item))
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "wbsComponentIds" || k === "contextHash") continue
      if (typeof v === "string" && UUID_PATTERN.test(v)) continue
      out[k] = stripInternalIdsForPrompt(v)
    }
    return out
  }
  return value
}

export function getBatchTargetSections(
  sections: ProposalSectionView[]
): ProposalSectionView[] {
  return [...sections]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .filter((s) => s.effectiveStatus === "not_generated" && !s.hasHumanEdits)
}

export interface BatchGenerationItemResult {
  sectionKey: string
  title: string
  ok: boolean
  content?: string
  contextHash?: string
  groundingRefs?: string[]
  error?: string
  errorCategory?: string
}

export interface BatchGenerationSummary {
  totalAttempted: number
  totalTargets: number
  succeededCount: number
  failedCount: number
  stoppedEarly: boolean
  results: BatchGenerationItemResult[]
}

export async function runProposalDraftBatch(
  targets: ProposalSectionView[],
  generateOne: (section: ProposalSectionView) => Promise<BatchGenerationItemResult>,
  onProgress?: (info: {
    completedCount: number
    totalCount: number
    currentSection: ProposalSectionView
    latestResult?: BatchGenerationItemResult
  }) => void
): Promise<BatchGenerationSummary> {
  const results: BatchGenerationItemResult[] = []
  let succeededCount = 0
  let failedCount = 0
  let stoppedEarly = false

  for (let i = 0; i < targets.length; i++) {
    const sec = targets[i]
    onProgress?.({
      completedCount: i,
      totalCount: targets.length,
      currentSection: sec,
    })

    const res = await generateOne(sec)
    results.push(res)
    if (res.ok) {
      succeededCount += 1
    } else {
      failedCount += 1
      if (res.errorCategory === "NOT_CONFIGURED") {
        stoppedEarly = true
        onProgress?.({
          completedCount: i + 1,
          totalCount: targets.length,
          currentSection: sec,
          latestResult: res,
        })
        break
      }
    }

    onProgress?.({
      completedCount: i + 1,
      totalCount: targets.length,
      currentSection: sec,
      latestResult: res,
    })
  }

  return {
    totalAttempted: results.length,
    totalTargets: targets.length,
    succeededCount,
    failedCount,
    stoppedEarly,
    results,
  }
}
