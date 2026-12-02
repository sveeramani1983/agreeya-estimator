import crypto from "crypto"
import type {
  Assumption,
  BillingMilestone,
  CommercialsConfig,
  OverheadConfig,
  Project,
  Resource,
  ResourceLoading,
  WBSComponent,
} from "./types"
import type { HighLevelSchedulePhase } from "./ai-schedule-helpers"
import type {
  ProposalReadinessSummary,
  ProposalSectionView,
} from "./proposal-helpers"
import { computeGovernanceSummary, type GovernanceSummary } from "./risks-assumptions-helpers"
import type { ProjectAiAnalyticsSummary } from "./ai-analytics-helpers"

export type ReviewReadinessState =
  | "Not Ready"
  | "Needs Review"
  | "Ready for Approval"
  | "Approved"

export interface ResponseApprovalRecord {
  id: string
  project_id: string
  state: "approved" | "reopened"
  approved_by: string
  approved_at: string
  approval_note: string | null
  approval_context_hash: string
  reopened_by: string | null
  reopened_at: string | null
  reopen_reason: string | null
  created_at: string
}

export interface ReadinessAttentionItem {
  id: string
  area:
    | "Scope"
    | "Estimate"
    | "Resources"
    | "Commercials"
    | "Schedule"
    | "Risks & Assumptions"
    | "Proposal"
    | "AI Analytics"
  message: string
  severity: "blocker" | "warning"
  nextAction: string
  href: string
}

export interface ReadinessAreaCard {
  area:
    | "Scope"
    | "Estimate"
    | "Resources"
    | "Commercials"
    | "Schedule"
    | "Risks & Assumptions"
    | "Proposal"
  status: "ready" | "warning" | "blocked"
  statusLabel: string
  summaryLines: string[]
  href: string
}

export interface ReviewReadinessEvaluation {
  state: ReviewReadinessState
  approvalOutdated: boolean
  completedAreasCount: number
  totalAreasCount: number
  blockers: ReadinessAttentionItem[]
  warnings: ReadinessAttentionItem[]
  areaCards: ReadinessAreaCard[]
  approvalContextHash: string
  governance: GovernanceSummary
  financialSummary: {
    baseHours: number
    finalEstimatedHours: number
    staffingHours: number
    durationLabel: string
    teamSize: number
    laborCost: number
    additionalCosts: number
    totalProjectCost: number
    quotedPrice: number
    marginPercent: number
    marginAmount: number
    onsiteHours: number
    offshoreHours: number
    onsitePercent: number
    offshorePercent: number
  }
  scopeSummary: {
    requirementsCount: number
    mappedRequirementsCount: number
    wbsCount: number
    overallConfidence: string
    openClarifications: number
    confirmedAssumptions: number
    openHighRisks: number
  }
}

export interface ReviewEvaluationInput {
  project: Project
  hasSourceRequirements: boolean
  hasScopeAnalysis: boolean
  requirementsCount: number
  wbsComponents: WBSComponent[]
  overheadConfig: OverheadConfig | null
  finalEstimatedHours: number
  resources: Resource[]
  resourceLoading: ResourceLoading[]
  totalLaborCost: number
  totalAdditionalCosts: number
  commercialsConfig: CommercialsConfig | null
  billingMilestones: BillingMilestone[]
  schedulePhases: HighLevelSchedulePhase[]
  assumptionsAndRisks: Assumption[]
  proposalSections: ProposalSectionView[]
  proposalReadiness: ProposalReadinessSummary
  aiAnalytics: ProjectAiAnalyticsSummary
  latestApproval: ResponseApprovalRecord | null
}

export function buildApprovalContextHash(input: ReviewEvaluationInput): string {
  const payload = {
    wbs: [...input.wbsComponents]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((w) => ({
        id: w.id,
        name: w.component_name,
        hours: w.base_hours,
        reqs: w.source_requirement_ids || [],
      })),
    finalEstimatedHours: Math.round(input.finalEstimatedHours * 100) / 100,
    overhead: input.overheadConfig
      ? {
          ba: input.overheadConfig.ba_enabled ? input.overheadConfig.ba_percent : 0,
          qa: input.overheadConfig.qa_enabled ? input.overheadConfig.qa_percent : 0,
          pm: input.overheadConfig.pm_enabled ? input.overheadConfig.pm_percent : 0,
          cont: input.overheadConfig.project_contingency_percent,
        }
      : null,
    resources: [...input.resources]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => ({ id: r.id, role: r.role, rate: r.rate_per_hour, loc: r.location })),
    staffingHours:
      Math.round(
        input.resourceLoading.reduce((s, l) => s + (l.hours || 0), 0) * 100
      ) / 100,
    durationValue: input.project.timeline_duration_value ?? null,
    durationUnit: input.project.timeline_duration_unit ?? null,
    timelineStart: input.project.timeline_start ?? null,
    commercials: input.commercialsConfig
      ? {
          margin: input.commercialsConfig.margin_percent,
          ratesIncludeMargin: input.commercialsConfig.rates_include_margin,
        }
      : null,
    milestones: [...input.billingMilestones]
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      .map((m) => ({ title: m.title, pct: m.percentage, amt: m.amount })),
    schedulePhases: input.schedulePhases.map((p) => ({
      name: p.name,
      start: p.startPeriod,
      end: p.endPeriod,
    })),
    governance: [...input.assumptionsAndRisks]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((a) => ({
        id: a.id,
        type: a.type,
        title: a.title,
        status: a.status,
        score: a.risk_score,
        est: a.estimate_impact,
        sched: a.schedule_impact,
        comm: a.commercial_impact,
        prop: a.proposal_impact,
      })),
    proposal: input.proposalSections.map((s) => ({
      key: s.sectionKey,
      status: s.effectiveStatus,
      text: s.effectiveText,
    })),
  }

  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}

export function evaluateReviewReadiness(
  input: ReviewEvaluationInput
): ReviewReadinessEvaluation {
  const pid = input.project.id
  const blockers: ReadinessAttentionItem[] = []
  const warnings: ReadinessAttentionItem[] = []
  const governance = computeGovernanceSummary(input.assumptionsAndRisks)

  // 1. Scope & Traceability
  const mappedReqSet = new Set<string>()
  for (const w of input.wbsComponents) {
    if (Array.isArray(w.source_requirement_ids)) {
      for (const r of w.source_requirement_ids) mappedReqSet.add(r)
    }
  }
  const wbsCount = input.wbsComponents.length
  const mappedRequirementsCount = mappedReqSet.size
  let overallConfidence = "Medium"
  if (wbsCount > 0) {
    const counts = { high: 0, medium: 0, low: 0, spike: 0 }
    for (const w of input.wbsComponents) {
      const c = (w.confidence_level || "medium").toLowerCase()
      if (c === "high" || c === "medium" || c === "low" || c === "spike") {
        counts[c] += 1
      }
    }
    if (counts.low + counts.spike > wbsCount / 2) overallConfidence = "Low"
    else if (counts.high >= wbsCount / 2) overallConfidence = "High"
  }

  let scopeStatus: "ready" | "warning" | "blocked" = "ready"
  if (wbsCount === 0) {
    scopeStatus = "blocked"
    blockers.push({
      id: "scope-no-wbs",
      area: "Scope",
      message: "No accepted WBS components exist for this estimate.",
      severity: "blocker",
      nextAction: "Analyze Scope or add WBS components",
      href: `/projects/${pid}/scope`,
    })
  } else if (input.requirementsCount > 0 && mappedRequirementsCount === 0) {
    scopeStatus = "warning"
    warnings.push({
      id: "scope-no-traceability",
      area: "Scope",
      message: `${input.requirementsCount} requirements extracted, but none are mapped to WBS components.`,
      severity: "warning",
      nextAction: "Review Requirement-to-WBS traceability",
      href: `/projects/${pid}/estimate`,
    })
  }

  // 2. Estimate
  const baseHours = input.wbsComponents.reduce((s, w) => s + (w.base_hours || 0), 0)
  let estimateStatus: "ready" | "warning" | "blocked" = "ready"
  if (input.finalEstimatedHours <= 0) {
    estimateStatus = "blocked"
    blockers.push({
      id: "estimate-zero-hours",
      area: "Estimate",
      message: "Final estimated hours are 0.",
      severity: "blocker",
      nextAction: "Complete WBS & Overhead estimation",
      href: `/projects/${pid}/estimate`,
    })
  }

  // 3. Resources
  const staffingHours = input.resourceLoading.reduce((s, l) => s + (l.hours || 0), 0)
  const durationVal = input.project.timeline_duration_value
  const durationUnit = input.project.timeline_duration_unit || "weeks"
  let resourcesStatus: "ready" | "warning" | "blocked" = "ready"
  if (!durationVal || durationVal <= 0) {
    resourcesStatus = "blocked"
    blockers.push({
      id: "resources-no-duration",
      area: "Resources",
      message: "Authoritative project duration has not been accepted.",
      severity: "blocker",
      nextAction: "Set or accept duration in Resources",
      href: `/projects/${pid}/resources`,
    })
  }
  if (input.resources.length === 0 || staffingHours <= 0) {
    resourcesStatus = "blocked"
    blockers.push({
      id: "resources-no-staffing",
      area: "Resources",
      message: "No resource roster or staffing hours configured.",
      severity: "blocker",
      nextAction: "Configure resource plan",
      href: `/projects/${pid}/resources`,
    })
  } else if (
    input.finalEstimatedHours > 0 &&
    Math.abs(staffingHours - input.finalEstimatedHours) / input.finalEstimatedHours > 0.2
  ) {
    if (resourcesStatus === "ready") resourcesStatus = "warning"
    warnings.push({
      id: "resources-reconciliation",
      area: "Resources",
      message: `Staffing hours (${Math.round(staffingHours)}h) differ from estimated effort (${Math.round(input.finalEstimatedHours)}h) by more than 20%.`,
      severity: "warning",
      nextAction: "Reconcile resource loading",
      href: `/projects/${pid}/resources`,
    })
  }

  // 4. Commercials
  const totalProjectCost = input.totalLaborCost + input.totalAdditionalCosts
  const marginPercent = input.commercialsConfig?.margin_percent ?? 0
  let marginAmount = 0
  let quotedPrice = totalProjectCost
  if (input.commercialsConfig && !input.commercialsConfig.rates_include_margin) {
    marginAmount = totalProjectCost * (marginPercent / 100)
    quotedPrice = totalProjectCost + marginAmount
  }

  let commercialsStatus: "ready" | "warning" | "blocked" = "ready"
  if (quotedPrice <= 0) {
    commercialsStatus = "blocked"
    blockers.push({
      id: "commercials-no-quote",
      area: "Commercials",
      message: "Quoted price is $0 or commercials are incomplete.",
      severity: "blocker",
      nextAction: "Review Commercials",
      href: `/projects/${pid}/commercials`,
    })
  }
  if (input.billingMilestones.length === 0) {
    commercialsStatus = "blocked"
    blockers.push({
      id: "commercials-no-milestones",
      area: "Commercials",
      message: "No billing/payment milestones configured.",
      severity: "blocker",
      nextAction: "Configure payment milestones",
      href: `/projects/${pid}/commercials`,
    })
  }

  // 5. Schedule
  let scheduleStatus: "ready" | "warning" | "blocked" = "ready"
  if (input.schedulePhases.length === 0) {
    scheduleStatus = "blocked"
    blockers.push({
      id: "schedule-missing",
      area: "Schedule",
      message: "No accepted Preliminary Delivery Schedule exists.",
      severity: "blocker",
      nextAction: "Create or apply Preliminary Delivery Schedule",
      href: `/projects/${pid}/schedule`,
    })
  } else {
    if (
      durationVal &&
      durationVal > 0 &&
      input.schedulePhases.some((p) => p.endPeriod > durationVal)
    ) {
      scheduleStatus = "blocked"
      blockers.push({
        id: "schedule-exceeds-duration",
        area: "Schedule",
        message: "One or more schedule phases exceed the accepted project duration.",
        severity: "blocker",
        nextAction: "Adjust schedule phases",
        href: `/projects/${pid}/schedule`,
      })
    } else {
      scheduleStatus = "warning"
      warnings.push({
        id: "schedule-tentative-dates",
        area: "Schedule",
        message: input.project.timeline_start
          ? `Start date (${input.project.timeline_start}) remains tentative pending mobilization.`
          : "No tentative start date set; schedule uses relative periods.",
        severity: "warning",
        nextAction: "Review Schedule",
        href: `/projects/${pid}/schedule`,
      })
    }
  }

  // 6. Risks & Assumptions
  let govStatus: "ready" | "warning" | "blocked" = "ready"
  if (governance.criticalGovernanceBlockers.length > 0) {
    govStatus = "blocked"
    for (const gb of governance.criticalGovernanceBlockers) {
      blockers.push({
        id: `gov-blocker-${gb.id}`,
        area: "Risks & Assumptions",
        message: `${gb.reason}: ${gb.title}`,
        severity: "blocker",
        nextAction: "Review Assumptions & Risks",
        href: `/projects/${pid}/risks`,
      })
    }
  } else if (
    governance.openClarificationCount > 0 ||
    governance.openRiskCount > 0
  ) {
    govStatus = "warning"
    if (governance.openClarificationCount > 0) {
      warnings.push({
        id: "gov-open-clarifications",
        area: "Risks & Assumptions",
        message: `${governance.openClarificationCount} open clarification(s) remain unconfirmed.`,
        severity: "warning",
        nextAction: "Review Assumptions",
        href: `/projects/${pid}/risks`,
      })
    }
    if (governance.openRiskCount > 0) {
      warnings.push({
        id: "gov-open-risks",
        area: "Risks & Assumptions",
        message: `${governance.openRiskCount} active risk(s) tracked (${governance.openHighRiskCount} high, mitigated).`,
        severity: "warning",
        nextAction: "Review Risks",
        href: `/projects/${pid}/risks`,
      })
    }
  }

  // 7. Proposal
  let proposalStatus: "ready" | "warning" | "blocked" = "ready"
  const missingCount =
    input.proposalReadiness.totalSections - input.proposalReadiness.generatedCount
  const unreviewedCount =
    input.proposalReadiness.generatedCount - input.proposalReadiness.reviewedCount
  if (missingCount > 0) {
    proposalStatus = "blocked"
    blockers.push({
      id: "proposal-missing-sections",
      area: "Proposal",
      message: `${missingCount} of ${input.proposalReadiness.totalSections} proposal sections are not generated yet.`,
      severity: "blocker",
      nextAction: "Go to Proposal",
      href: `/projects/${pid}/proposal`,
    })
  }
  if (input.proposalReadiness.staleCount > 0) {
    proposalStatus = "blocked"
    blockers.push({
      id: "proposal-stale-sections",
      area: "Proposal",
      message: `${input.proposalReadiness.staleCount} proposal section(s) are stale after estimate changes.`,
      severity: "blocker",
      nextAction: "Regenerate or review stale sections",
      href: `/projects/${pid}/proposal`,
    })
  }
  if (unreviewedCount > 0) {
    proposalStatus = "blocked"
    blockers.push({
      id: "proposal-unreviewed-sections",
      area: "Proposal",
      message: `${unreviewedCount} generated proposal section(s) still require review.`,
      severity: "blocker",
      nextAction: "Go to Proposal",
      href: `/projects/${pid}/proposal`,
    })
  }

  // 8. AI Analytics (warning only if pricing unavailable, NEVER a blocker)
  if (!input.aiAnalytics.modelCostAvailable) {
    warnings.push({
      id: "ai-pricing-unavailable",
      area: "AI Analytics",
      message: "AI model token pricing is not configured; model cost is unavailable.",
      severity: "warning",
      nextAction: "Configure pricing in AI Analytics",
      href: `/projects/${pid}/ai-analytics`,
    })
  }

  // Onsite / Offshore Mix
  const loadingByRes = new Map<string, number>()
  for (const l of input.resourceLoading) {
    loadingByRes.set(l.resource_id, (loadingByRes.get(l.resource_id) || 0) + (l.hours || 0))
  }
  let onsiteHours = 0
  let offshoreHours = 0
  for (const r of input.resources) {
    const hrs = loadingByRes.get(r.id) || 0
    if ((r.location || "").toLowerCase() === "onsite") onsiteHours += hrs
    else offshoreHours += hrs
  }
  const totalMixHours = onsiteHours + offshoreHours
  const onsitePercent = totalMixHours > 0 ? Math.round((onsiteHours / totalMixHours) * 100) : 0
  const offshorePercent = totalMixHours > 0 ? 100 - onsitePercent : 0

  const areaCards: ReadinessAreaCard[] = [
    {
      area: "Scope",
      status: scopeStatus,
      statusLabel:
        scopeStatus === "ready"
          ? "Ready"
          : scopeStatus === "warning"
          ? "Warning"
          : "Blocked",
      summaryLines: [
        `${wbsCount} WBS components`,
        `${mappedRequirementsCount}/${input.requirementsCount} reqs mapped`,
      ],
      href: `/projects/${pid}/scope`,
    },
    {
      area: "Estimate",
      status: estimateStatus,
      statusLabel: estimateStatus === "ready" ? "Ready" : "Blocked",
      summaryLines: [
        `${Math.round(baseHours)}h base`,
        `${Math.round(input.finalEstimatedHours)}h final`,
      ],
      href: `/projects/${pid}/estimate`,
    },
    {
      area: "Resources",
      status: resourcesStatus,
      statusLabel:
        resourcesStatus === "ready"
          ? "Ready"
          : resourcesStatus === "warning"
          ? "Warning"
          : "Blocked",
      summaryLines: [
        `${input.resources.length} roles • ${Math.round(staffingHours)}h`,
        durationVal ? `${durationVal} ${durationUnit}` : "Duration unset",
      ],
      href: `/projects/${pid}/resources`,
    },
    {
      area: "Commercials",
      status: commercialsStatus,
      statusLabel: commercialsStatus === "ready" ? "Ready" : "Blocked",
      summaryLines: [
        `$${Math.round(quotedPrice).toLocaleString()} quote`,
        `${input.billingMilestones.length} milestones`,
      ],
      href: `/projects/${pid}/commercials`,
    },
    {
      area: "Schedule",
      status: scheduleStatus,
      statusLabel:
        scheduleStatus === "warning"
          ? "Tentative"
          : scheduleStatus === "blocked"
          ? "Blocked"
          : "Ready",
      summaryLines: [
        `${input.schedulePhases.length} phases`,
        input.project.timeline_start
          ? `Start: ${input.project.timeline_start}`
          : "Relative weeks",
      ],
      href: `/projects/${pid}/schedule`,
    },
    {
      area: "Risks & Assumptions",
      status: govStatus,
      statusLabel:
        govStatus === "ready"
          ? "Ready"
          : govStatus === "warning"
          ? "Attention"
          : "Blocked",
      summaryLines: [
        `${governance.openClarificationCount} open clarif. • ${governance.confirmedAssumptionCount} confirmed`,
        `${governance.openHighRiskCount} open high risks`,
      ],
      href: `/projects/${pid}/risks`,
    },
    {
      area: "Proposal",
      status: proposalStatus,
      statusLabel:
        proposalStatus === "ready"
          ? "Ready"
          : "Needs Review",
      summaryLines: [
        `${input.proposalReadiness.generatedCount}/${input.proposalReadiness.totalSections} generated`,
        `${input.proposalReadiness.reviewedCount}/${input.proposalReadiness.totalSections} reviewed • ${input.proposalReadiness.staleCount} stale`,
      ],
      href: `/projects/${pid}/proposal`,
    },
  ]

  const completedAreasCount = areaCards.filter((c) => c.status !== "blocked").length
  const approvalContextHash = buildApprovalContextHash(input)
  const isCurrentlyApproved = input.latestApproval?.state === "approved"
  const approvalOutdated =
    isCurrentlyApproved &&
    input.latestApproval!.approval_context_hash !== approvalContextHash

  let state: ReviewReadinessState = "Needs Review"
  if (isCurrentlyApproved && !approvalOutdated && blockers.length === 0) {
    state = "Approved"
  } else if (
    wbsCount === 0 &&
    input.proposalReadiness.generatedCount === 0 &&
    input.schedulePhases.length === 0
  ) {
    state = "Not Ready"
  } else if (blockers.length === 0) {
    state = "Ready for Approval"
  } else {
    state = "Needs Review"
  }

  return {
    state,
    approvalOutdated,
    completedAreasCount,
    totalAreasCount: areaCards.length,
    blockers,
    warnings,
    areaCards,
    approvalContextHash,
    governance,
    financialSummary: {
      baseHours,
      finalEstimatedHours: input.finalEstimatedHours,
      staffingHours,
      durationLabel: durationVal ? `${durationVal} ${durationUnit}` : "Not set",
      teamSize: input.resources.length,
      laborCost: input.totalLaborCost,
      additionalCosts: input.totalAdditionalCosts,
      totalProjectCost,
      quotedPrice,
      marginPercent,
      marginAmount,
      onsiteHours,
      offshoreHours,
      onsitePercent,
      offshorePercent,
    },
    scopeSummary: {
      requirementsCount: input.requirementsCount,
      mappedRequirementsCount,
      wbsCount,
      overallConfidence,
      openClarifications: governance.openClarificationCount,
      confirmedAssumptions: governance.confirmedAssumptionCount,
      openHighRisks: governance.openHighRiskCount,
    },
  }
}
