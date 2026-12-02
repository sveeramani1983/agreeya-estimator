import type {
  Assumption,
  AssumptionItemType,
  ImpactClassification,
} from "./types"

export type RiskSeverity = "high" | "medium" | "low"

const LEVEL_WEIGHT: Record<"low" | "medium" | "high", number> = {
  low: 1,
  medium: 2,
  high: 3,
}

/**
 * Deterministic risk scoring: Score = Likelihood (1-3) * Impact (1-3) => 1..9.
 */
export function calcRiskScore(
  likelihood: "low" | "medium" | "high",
  impact: "low" | "medium" | "high"
): number {
  const l = LEVEL_WEIGHT[likelihood] ?? 2
  const i = LEVEL_WEIGHT[impact] ?? 2
  return l * i
}

/**
 * Deterministic severity bands:
 * - High: score >= 6 (e.g., High*High=9, High*Medium=6, Medium*High=6)
 * - Medium: score 3..5 (e.g., Medium*Medium=4, High*Low=3, Low*High=3)
 * - Low: score 1..2 (e.g., Low*Medium=2, Low*Low=1)
 */
export function getRiskSeverity(
  score: number | null | undefined,
  likelihood?: "low" | "medium" | "high",
  impact?: "low" | "medium" | "high"
): RiskSeverity {
  const resolvedScore =
    typeof score === "number" && Number.isFinite(score)
      ? score
      : calcRiskScore(likelihood || "medium", impact || "medium")
  if (resolvedScore >= 6) return "high"
  if (resolvedScore >= 3) return "medium"
  return "low"
}

export function isRiskItem(item: Pick<Assumption, "type">): boolean {
  return item.type === "risk"
}

export function getEffectiveAssumptionType(
  item: Pick<Assumption, "type" | "title" | "scope_source_key" | "source">
): AssumptionItemType {
  if (item.type === "risk") return "risk"
  if (
    item.type === "clarification" ||
    item.type === "dependency" ||
    item.type === "constraint"
  ) {
    return item.type
  }
  const isLegacyClarification =
    (item.title || "").startsWith("[Clarification]") ||
    (item.scope_source_key || "").startsWith("question:") ||
    item.source === "scope_clarification"
  return isLegacyClarification ? "clarification" : "assumption"
}

export function isConfirmedAssumption(item: Assumption): boolean {
  if (isRiskItem(item)) return false
  return item.status === "confirmed" || item.status === "accepted"
}

export function isOpenClarification(item: Assumption): boolean {
  if (isRiskItem(item)) return false
  return (
    getEffectiveAssumptionType(item) === "clarification" &&
    item.status === "open"
  )
}

function hasMaterialImpact(val: ImpactClassification | undefined): boolean {
  return val === "medium" || val === "high"
}

export interface GovernanceBlocker {
  id: string
  kind: "clarification" | "risk"
  title: string
  reason: string
}

export interface GovernanceSummary {
  openAssumptionCount: number
  openClarificationCount: number
  openMaterialClarificationCount: number
  confirmedAssumptionCount: number
  rejectedOrSupersededAssumptionCount: number
  openRiskCount: number
  openHighRiskCount: number
  openMediumRiskCount: number
  openLowRiskCount: number
  acceptedRiskCount: number
  resolvedRiskCount: number
  riskHighTotal: number
  riskMediumTotal: number
  riskLowTotal: number
  assumptionsHighEstimateImpact: number
  assumptionsHighScheduleImpact: number
  assumptionsHighCommercialImpact: number
  criticalGovernanceBlockers: GovernanceBlocker[]
  signals: string[]
}

export function computeGovernanceSummary(
  items: Assumption[]
): GovernanceSummary {
  let openAssumptionCount = 0
  let openClarificationCount = 0
  let openMaterialClarificationCount = 0
  let confirmedAssumptionCount = 0
  let rejectedOrSupersededAssumptionCount = 0
  let assumptionsHighEstimateImpact = 0
  let assumptionsHighScheduleImpact = 0
  let assumptionsHighCommercialImpact = 0

  let openRiskCount = 0
  let openHighRiskCount = 0
  let openMediumRiskCount = 0
  let openLowRiskCount = 0
  let acceptedRiskCount = 0
  let resolvedRiskCount = 0
  let riskHighTotal = 0
  let riskMediumTotal = 0
  let riskLowTotal = 0
  let openCommercialHighRiskCount = 0

  const criticalGovernanceBlockers: GovernanceBlocker[] = []

  for (const item of items) {
    if (isRiskItem(item)) {
      const sev = getRiskSeverity(item.risk_score, item.likelihood, item.impact)
      if (sev === "high") riskHighTotal += 1
      else if (sev === "medium") riskMediumTotal += 1
      else riskLowTotal += 1

      if (item.status === "resolved" || item.status === "closed") {
        resolvedRiskCount += 1
        continue
      }

      if (item.status === "accepted") {
        acceptedRiskCount += 1
      } else {
        openRiskCount += 1
        if (sev === "high") openHighRiskCount += 1
        else if (sev === "medium") openMediumRiskCount += 1
        else openLowRiskCount += 1

        if (item.commercial_impact === "high") {
          openCommercialHighRiskCount += 1
        }

        if (sev === "high" && !(item.mitigation && item.mitigation.trim())) {
          criticalGovernanceBlockers.push({
            id: item.id,
            kind: "risk",
            title: item.title,
            reason: "Open High risk without mitigation",
          })
        }
      }
      continue
    }

    // Assumption / Clarification / Dependency / Constraint
    const effectiveType = getEffectiveAssumptionType(item)
    if (item.status === "open") {
      openAssumptionCount += 1
      if (effectiveType === "clarification") {
        openClarificationCount += 1
        const isMaterial =
          hasMaterialImpact(item.estimate_impact) ||
          hasMaterialImpact(item.schedule_impact) ||
          hasMaterialImpact(item.commercial_impact) ||
          hasMaterialImpact(item.proposal_impact) ||
          item.impact === "high"
        if (isMaterial) {
          openMaterialClarificationCount += 1
        }

        if (
          item.commercial_impact === "high" ||
          item.estimate_impact === "high"
        ) {
          criticalGovernanceBlockers.push({
            id: item.id,
            kind: "clarification",
            title: item.title,
            reason:
              item.commercial_impact === "high"
                ? "Open clarification with High Commercial impact"
                : "Open clarification with High Estimate impact",
          })
        }
      }
    } else if (item.status === "confirmed" || item.status === "accepted") {
      confirmedAssumptionCount += 1
    } else if (item.status === "rejected" || item.status === "superseded") {
      rejectedOrSupersededAssumptionCount += 1
    }

    if (item.estimate_impact === "high") assumptionsHighEstimateImpact += 1
    if (item.schedule_impact === "high") assumptionsHighScheduleImpact += 1
    if (item.commercial_impact === "high") assumptionsHighCommercialImpact += 1
  }

  const signals: string[] = []
  if (openHighRiskCount > 0) {
    signals.push(
      `${openHighRiskCount} High ${openHighRiskCount === 1 ? "Risk remains" : "Risks remain"} open`
    )
  }
  if (openMaterialClarificationCount > 0) {
    signals.push(
      `${openMaterialClarificationCount} ${
        openMaterialClarificationCount === 1 ? "Clarification" : "Clarifications"
      } could materially affect the estimate`
    )
  }
  const confirmedProposalCount = items.filter(
    (i) =>
      isConfirmedAssumption(i) &&
      (i.proposal_impact === "medium" || i.proposal_impact === "high")
  ).length
  if (confirmedProposalCount > 0) {
    signals.push(
      `${confirmedProposalCount} confirmed ${
        confirmedProposalCount === 1 ? "assumption affects" : "assumptions affect"
      } the proposal`
    )
  }
  if (assumptionsHighCommercialImpact > 0 || openCommercialHighRiskCount > 0) {
    signals.push("Commercial review recommended")
  }

  return {
    openAssumptionCount,
    openClarificationCount,
    openMaterialClarificationCount,
    confirmedAssumptionCount,
    rejectedOrSupersededAssumptionCount,
    openRiskCount,
    openHighRiskCount,
    openMediumRiskCount,
    openLowRiskCount,
    acceptedRiskCount,
    resolvedRiskCount,
    riskHighTotal,
    riskMediumTotal,
    riskLowTotal,
    assumptionsHighEstimateImpact,
    assumptionsHighScheduleImpact,
    assumptionsHighCommercialImpact,
    criticalGovernanceBlockers,
    signals,
  }
}

export function draftAssumptionFromResponse(
  originalTitle: string,
  customerResponse: string
): string {
  const cleanResp = customerResponse.trim()
  if (!cleanResp) return originalTitle.replace(/^\[Clarification\]\s*/i, "").trim()
  return cleanResp
}
