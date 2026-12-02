import type {
  AdditionalCost,
  Assumption,
  BillingMilestone,
  CommercialsConfig,
  EstimateVersion,
  OverheadConfig,
  Resource,
  ResourceLoading,
  WBSComponent,
} from "./types"
import type { HighLevelSchedulePhase } from "./ai-schedule-helpers"
import { computeGovernanceSummary } from "./risks-assumptions-helpers"

export interface VersionBaselineSummary {
  projectStatus: string
  baseHours: number
  finalHours: number
  storyPoints: number
  wbsCount: number
  quotedPrice: number
  laborCost: number
  marginPercent: number
  marginAmount: number
  durationLabel: string
  durationValue: number | null
  durationUnit: string
  timelineStart: string | null
  teamSize: number
  staffedHours: number
  onsitePercent: number
  offshorePercent: number
  openClarifications: number
  confirmedAssumptions: number
  openHighRisks: number
  resolvedRisks: number
  schedulePhaseCount: number
  proposalGeneratedCount: number
  proposalReviewedCount: number
  proposalApprovedCount: number
  proposalStaleCount: number
  proposalHumanEditedCount: number
  proposalTotalSections: number
  readinessState: string
  approvalState: string | null
  approvedBy: string | null
  approvedAt: string | null
}

export interface ParsedVersionSnapshot {
  projectMeta?: {
    name?: string
    client_name?: string
    status?: string
    timeline_mode?: string | null
    timeline_duration_value?: number | null
    timeline_duration_unit?: string | null
    timeline_start?: string | null
    timeline_end?: string | null
    loading_period_type?: string | null
  }
  rfpAnalysisRef?: {
    id?: string
    filename?: string | null
    summary?: string | null
    requirementsCount?: number
  } | null
  wbsComponents?: WBSComponent[]
  overheadConfig?: OverheadConfig | null
  resources?: Resource[]
  resourceLoading?: ResourceLoading[]
  additionalCosts?: AdditionalCost[]
  commercialsConfig?: CommercialsConfig | null
  billingMilestones?: BillingMilestone[]
  highLevelSchedule?: {
    id?: string
    phases_json?: string
    source?: string | null
  } | null
  assumptions?: Assumption[]
  proposalSections?: Array<{
    section_key: string
    title: string
    sort_order: number
    generated_text: string | null
    edited_text: string | null
    status: string
    context_hash: string | null
  }>
  reviewState?: {
    reviewNotes?: string | null
    readinessState?: string | null
    latestApproval?: {
      state?: string
      approved_by?: string
      approved_at?: string
      approval_context_hash?: string
    } | null
  }
  summary?: VersionBaselineSummary
}

export function parseVersionSnapshot(raw: string): ParsedVersionSnapshot {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

export function computeSummaryFromSnapshot(
  snap: ParsedVersionSnapshot,
  fallbackHours = 0,
  fallbackCost = 0
): VersionBaselineSummary {
  if (snap.summary) {
    return snap.summary
  }

  const wbs = snap.wbsComponents || []
  const baseHours = wbs.reduce((s, w) => s + (w.base_hours || 0), 0) || fallbackHours
  const storyPoints = wbs.reduce(
    (s, w) => (w.complexity !== "spike" ? s + (w.story_points || 0) : s),
    0
  )

  const overhead = snap.overheadConfig
  let finalHours = baseHours
  if (overhead) {
    const ba = overhead.ba_enabled ? (baseHours * (overhead.ba_percent || 0)) / 100 : 0
    const qa = overhead.qa_enabled ? (baseHours * (overhead.qa_percent || 0)) / 100 : 0
    const pm = overhead.pm_enabled ? (baseHours * (overhead.pm_percent || 0)) / 100 : 0
    const sub = baseHours + ba + qa + pm
    finalHours = sub + (sub * (overhead.project_contingency_percent || 0)) / 100
  }

  const resources = snap.resources || []
  const loading = snap.resourceLoading || []
  const loadingByRes = new Map<string, number>()
  for (const l of loading) {
    loadingByRes.set(l.resource_id, (loadingByRes.get(l.resource_id) || 0) + (l.hours || 0))
  }

  let staffedHours = 0
  let laborCost = 0
  let onsiteHours = 0
  let offshoreHours = 0
  for (const r of resources) {
    const hrs = loadingByRes.get(r.id) || 0
    staffedHours += hrs
    laborCost += hrs * (r.rate_per_hour || 0)
    if ((r.location || "").toLowerCase() === "onsite") onsiteHours += hrs
    else offshoreHours += hrs
  }
  const totalMix = onsiteHours + offshoreHours
  const onsitePercent = totalMix > 0 ? Math.round((onsiteHours / totalMix) * 100) : 0
  const offshorePercent = totalMix > 0 ? 100 - onsitePercent : 0

  const addCosts = (snap.additionalCosts || []).reduce(
    (s, a) => s + (a.cost_type === "monthly" ? a.amount * a.duration_months : a.amount),
    0
  )
  const totalProjectCost = laborCost + addCosts
  const cc = snap.commercialsConfig
  const marginPercent = cc?.margin_percent ?? 0
  let marginAmount = 0
  let quotedPrice = totalProjectCost > 0 ? totalProjectCost : fallbackCost
  if (cc && !cc.rates_include_margin && totalProjectCost > 0) {
    marginAmount = totalProjectCost * (marginPercent / 100)
    quotedPrice = totalProjectCost + marginAmount
  }

  let schedulePhaseCount = 0
  if (snap.highLevelSchedule?.phases_json) {
    try {
      const p = JSON.parse(snap.highLevelSchedule.phases_json)
      if (Array.isArray(p)) schedulePhaseCount = p.length
    } catch {}
  }

  const gov = computeGovernanceSummary(snap.assumptions || [])
  const propSecs = snap.proposalSections || []
  const proposalGeneratedCount = propSecs.filter((s) => s.status !== "not_generated").length
  const proposalReviewedCount = propSecs.filter(
    (s) => s.status === "reviewed" || s.status === "approved"
  ).length
  const proposalApprovedCount = propSecs.filter((s) => s.status === "approved").length
  const proposalStaleCount = propSecs.filter((s) => s.status === "stale").length
  const proposalHumanEditedCount = propSecs.filter(
    (s) => Boolean(s.edited_text && s.edited_text.trim())
  ).length

  const durVal = snap.projectMeta?.timeline_duration_value ?? null
  const durUnit = snap.projectMeta?.timeline_duration_unit || "weeks"

  return {
    projectStatus: snap.projectMeta?.status || "draft",
    baseHours,
    finalHours,
    storyPoints,
    wbsCount: wbs.length,
    quotedPrice,
    laborCost,
    marginPercent,
    marginAmount,
    durationLabel: durVal ? `${durVal} ${durUnit}` : "Not set",
    durationValue: durVal,
    durationUnit: durUnit,
    timelineStart: snap.projectMeta?.timeline_start ?? null,
    teamSize: resources.length,
    staffedHours,
    onsitePercent,
    offshorePercent,
    openClarifications: gov.openClarificationCount,
    confirmedAssumptions: gov.confirmedAssumptionCount,
    openHighRisks: gov.openHighRiskCount,
    resolvedRisks: gov.resolvedRiskCount,
    schedulePhaseCount,
    proposalGeneratedCount,
    proposalReviewedCount,
    proposalApprovedCount,
    proposalStaleCount,
    proposalHumanEditedCount,
    proposalTotalSections: 13,
    readinessState: snap.reviewState?.readinessState || "Not Recorded",
    approvalState: snap.reviewState?.latestApproval?.state || null,
    approvedBy: snap.reviewState?.latestApproval?.approved_by || null,
    approvedAt: snap.reviewState?.latestApproval?.approved_at || null,
  }
}

export function extractVersionBaselineSummary(
  version: EstimateVersion
): VersionBaselineSummary {
  if (version.summary_json) {
    try {
      return JSON.parse(version.summary_json) as VersionBaselineSummary
    } catch {}
  }
  const snap = parseVersionSnapshot(version.snapshot)
  return computeSummaryFromSnapshot(
    snap,
    version.total_hours ?? 0,
    version.total_cost ?? 0
  )
}

export interface NumericDelta {
  label: string
  from: number
  to: number
  delta: number
  percentChange: number | null
  unit: "hours" | "currency" | "count" | "percent"
}

export interface ComparisonGroup {
  group:
    | "Scope / Estimate"
    | "Resources"
    | "Commercials"
    | "Schedule"
    | "Governance"
    | "Proposal"
    | "Review & Approval"
  changeCount: number
  metrics: NumericDelta[]
  textChanges: string[]
}

export interface VersionComparisonResult {
  totalMaterialChanges: number
  groups: ComparisonGroup[]
}

function makeDelta(
  label: string,
  from: number,
  to: number,
  unit: NumericDelta["unit"]
): NumericDelta {
  const delta = to - from
  const percentChange =
    from !== 0 ? Math.round(((to - from) / Math.abs(from)) * 1000) / 10 : null
  return { label, from, to, delta, percentChange, unit }
}

export function compareVersionSnapshots(
  leftSnap: ParsedVersionSnapshot,
  rightSnap: ParsedVersionSnapshot
): VersionComparisonResult {
  const left = computeSummaryFromSnapshot(leftSnap)
  const right = computeSummaryFromSnapshot(rightSnap)

  // 1. Scope / Estimate
  const leftWbsMap = new Map<string, WBSComponent>()
  for (const w of leftSnap.wbsComponents || []) leftWbsMap.set(w.id, w)
  const rightWbsMap = new Map<string, WBSComponent>()
  for (const w of rightSnap.wbsComponents || []) rightWbsMap.set(w.id, w)

  const addedWbs: string[] = []
  const removedWbs: string[] = []
  const changedWbs: string[] = []
  for (const [id, rw] of rightWbsMap.entries()) {
    const lw = leftWbsMap.get(id)
    if (!lw) addedWbs.push(`Added WBS: ${rw.component_name} (${rw.base_hours}h)`)
    else if (lw.base_hours !== rw.base_hours) {
      changedWbs.push(
        `Changed WBS hours: ${rw.component_name} (${lw.base_hours}h → ${rw.base_hours}h)`
      )
    }
  }
  for (const [id, lw] of leftWbsMap.entries()) {
    if (!rightWbsMap.has(id)) {
      removedWbs.push(`Removed WBS: ${lw.component_name} (${lw.base_hours}h)`)
    }
  }

  const estimateMetrics = [
    makeDelta("WBS Components", left.wbsCount, right.wbsCount, "count"),
    makeDelta("Base Hours", Math.round(left.baseHours), Math.round(right.baseHours), "hours"),
    makeDelta("Final Hours", Math.round(left.finalHours), Math.round(right.finalHours), "hours"),
    makeDelta("Story Points", left.storyPoints, right.storyPoints, "count"),
  ]
  const estimateText = [...addedWbs, ...removedWbs, ...changedWbs]
  const estimateChanges =
    estimateMetrics.filter((m) => m.delta !== 0).length + estimateText.length

  // 2. Resources
  const leftRoles = new Map<string, Resource>()
  for (const r of leftSnap.resources || []) leftRoles.set(r.id, r)
  const rightRoles = new Map<string, Resource>()
  for (const r of rightSnap.resources || []) rightRoles.set(r.id, r)
  const resourceText: string[] = []
  if (left.durationLabel !== right.durationLabel) {
    resourceText.push(`Duration: ${left.durationLabel} → ${right.durationLabel}`)
  }
  if ((left.timelineStart || "Unset") !== (right.timelineStart || "Unset")) {
    resourceText.push(
      `Start Date: ${left.timelineStart || "Unset"} → ${right.timelineStart || "Unset"}`
    )
  }
  for (const [id, rr] of rightRoles.entries()) {
    if (!leftRoles.has(id)) resourceText.push(`Added role: ${rr.role || rr.name}`)
  }
  for (const [id, lr] of leftRoles.entries()) {
    if (!rightRoles.has(id)) resourceText.push(`Removed role: ${lr.role || lr.name}`)
  }
  const resourceMetrics = [
    makeDelta("Team Size (Roles)", left.teamSize, right.teamSize, "count"),
    makeDelta("Staffed Hours", Math.round(left.staffedHours), Math.round(right.staffedHours), "hours"),
    makeDelta("Onsite Mix %", left.onsitePercent, right.onsitePercent, "percent"),
  ]
  const resourceChanges =
    resourceMetrics.filter((m) => m.delta !== 0).length + resourceText.length

  // 3. Commercials
  const commMetrics = [
    makeDelta("Labor Cost", Math.round(left.laborCost), Math.round(right.laborCost), "currency"),
    makeDelta("Quoted Price", Math.round(left.quotedPrice), Math.round(right.quotedPrice), "currency"),
    makeDelta("Margin %", left.marginPercent, right.marginPercent, "percent"),
    makeDelta("Margin $", Math.round(left.marginAmount), Math.round(right.marginAmount), "currency"),
  ]
  const commText: string[] = []
  const leftMiles = leftSnap.billingMilestones || []
  const rightMiles = rightSnap.billingMilestones || []
  if (leftMiles.length !== rightMiles.length) {
    commText.push(`Billing milestones: ${leftMiles.length} → ${rightMiles.length}`)
  }
  const commChanges = commMetrics.filter((m) => m.delta !== 0).length + commText.length

  // 4. Schedule
  let leftPhases: HighLevelSchedulePhase[] = []
  let rightPhases: HighLevelSchedulePhase[] = []
  try {
    leftPhases = JSON.parse(leftSnap.highLevelSchedule?.phases_json || "[]")
  } catch {}
  try {
    rightPhases = JSON.parse(rightSnap.highLevelSchedule?.phases_json || "[]")
  } catch {}
  const schedMetrics = [
    makeDelta("Schedule Phases", leftPhases.length, rightPhases.length, "count"),
  ]
  const schedText: string[] = []
  const leftPhaseSig = leftPhases.map((p) => `${p.name}:${p.startPeriod}-${p.endPeriod}`).join("|")
  const rightPhaseSig = rightPhases.map((p) => `${p.name}:${p.startPeriod}-${p.endPeriod}`).join("|")
  if (leftPhaseSig !== rightPhaseSig && leftPhases.length === rightPhases.length) {
    schedText.push("Phase names or period timing updated")
  }
  const schedChanges = schedMetrics.filter((m) => m.delta !== 0).length + schedText.length

  // 5. Governance
  const govMetrics = [
    makeDelta("Open Clarifications", left.openClarifications, right.openClarifications, "count"),
    makeDelta("Confirmed Assumptions", left.confirmedAssumptions, right.confirmedAssumptions, "count"),
    makeDelta("Open High Risks", left.openHighRisks, right.openHighRisks, "count"),
    makeDelta("Resolved Risks", left.resolvedRisks, right.resolvedRisks, "count"),
  ]
  const govChanges = govMetrics.filter((m) => m.delta !== 0).length

  // 6. Proposal
  const propMetrics = [
    makeDelta("Generated Sections", left.proposalGeneratedCount, right.proposalGeneratedCount, "count"),
    makeDelta("Reviewed Sections", left.proposalReviewedCount, right.proposalReviewedCount, "count"),
    makeDelta("Approved Sections", left.proposalApprovedCount, right.proposalApprovedCount, "count"),
    makeDelta("Stale Sections", left.proposalStaleCount, right.proposalStaleCount, "count"),
    makeDelta("Human-Edited Sections", left.proposalHumanEditedCount, right.proposalHumanEditedCount, "count"),
  ]
  const propText: string[] = []
  const leftPropMap = new Map((leftSnap.proposalSections || []).map((s) => [s.section_key, s.status]))
  for (const rs of rightSnap.proposalSections || []) {
    const ls = leftPropMap.get(rs.section_key) || "not_generated"
    if (ls !== rs.status) {
      propText.push(`${rs.title}: ${ls} → ${rs.status}`)
    }
  }
  const propChanges = propMetrics.filter((m) => m.delta !== 0).length + propText.length

  // 7. Review & Approval
  const revText: string[] = []
  if (left.readinessState !== right.readinessState) {
    revText.push(`Readiness: ${left.readinessState} → ${right.readinessState}`)
  }
  if ((left.approvalState || "none") !== (right.approvalState || "none")) {
    revText.push(
      `Approval: ${left.approvalState || "none"} → ${right.approvalState || "none"}`
    )
  }

  const groups: ComparisonGroup[] = [
    { group: "Scope / Estimate", changeCount: estimateChanges, metrics: estimateMetrics, textChanges: estimateText },
    { group: "Resources", changeCount: resourceChanges, metrics: resourceMetrics, textChanges: resourceText },
    { group: "Commercials", changeCount: commChanges, metrics: commMetrics, textChanges: commText },
    { group: "Schedule", changeCount: schedChanges, metrics: schedMetrics, textChanges: schedText },
    { group: "Governance", changeCount: govChanges, metrics: govMetrics, textChanges: [] },
    { group: "Proposal", changeCount: propChanges, metrics: propMetrics, textChanges: propText },
    { group: "Review & Approval", changeCount: revText.length, metrics: [], textChanges: revText },
  ]

  const totalMaterialChanges = groups.reduce((s, g) => s + g.changeCount, 0)
  return { totalMaterialChanges, groups }
}
