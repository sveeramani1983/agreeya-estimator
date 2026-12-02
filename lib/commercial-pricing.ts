/**
 * Authoritative deterministic commercial pricing and portfolio metric helpers.
 *
 * Definitions:
 * - Labor Cost: SUM(resource_loading.hours * resources.rate_per_hour) for the active loading period type.
 * - Quoted Price: Customer-facing commercial quote = Labor Cost + Additional Costs + Margin (if not included in rates) + Applicable Tax.
 * - Active Pipeline Value: SUM(Quoted Price) for pursuits with status IN ('draft', 'submitted').
 * - Weighted Forecast: SUM(Quoted Price * (COALESCE(win_probability, 50) / 100)) for active pursuits.
 * - Won Revenue: SUM(Quoted Price) for pursuits with status = 'won' in the target period.
 * - Win Rate YTD: Won / (Won + Lost) * 100, or null when Won + Lost === 0.
 */

export interface CommercialQuoteInput {
  laborCost: number
  additionalCostsTotal: number
  marginPercent: number
  ratesIncludeMargin: boolean
  taxPercent?: number | null
  taxMode?: string | null
}

/**
 * Computes the authoritative commercial quoted price matching the Commercials workspace
 * and `getProjectTotalCost`.
 */
export function calculateCommercialQuotedValue(input: CommercialQuoteInput): number {
  const laborCost = Number.isFinite(input.laborCost) ? input.laborCost : 0
  const additionalCostsTotal = Number.isFinite(input.additionalCostsTotal) ? input.additionalCostsTotal : 0
  const subtotal = laborCost + additionalCostsTotal

  const marginPercent = Math.max(0, Number.isFinite(input.marginPercent) ? input.marginPercent : 0)
  const preTaxTotal = input.ratesIncludeMargin
    ? subtotal
    : subtotal + subtotal * (marginPercent / 100)

  const taxPercent = Number.isFinite(input.taxPercent ?? 0) ? (input.taxPercent ?? 0) : 0
  const taxMode = input.taxMode || "not_applicable"
  let taxAmount = 0
  if (taxMode === "full") {
    taxAmount = preTaxTotal * (taxPercent / 100)
  } else if (taxMode === "additional_only") {
    taxAmount = additionalCostsTotal * (taxPercent / 100)
  }

  return preTaxTotal + taxAmount
}

/**
 * Computes weighted pursuit value using stored win probability (defaulting to 50% when null/undefined).
 */
export function calculateWeightedPursuitValue(
  quotedPrice: number,
  winProbability: number | null | undefined
): number {
  const safeQuote = Number.isFinite(quotedPrice) ? quotedPrice : 0
  const prob = winProbability ?? 50
  const clampedProb = Math.min(100, Math.max(0, Number.isFinite(prob) ? prob : 50))
  return safeQuote * (clampedProb / 100)
}

/**
 * Computes Win Rate YTD from closed outcomes only (Won / (Won + Lost) * 100).
 * Returns null when there are zero closed pursuits so callers never display 0% or 100% misleadingly.
 */
export function calculateWinRateYTD(wonCount: number, lostCount: number): number | null {
  const totalDecided = wonCount + lostCount
  if (totalDecided <= 0) return null
  return (wonCount / totalDecided) * 100
}
