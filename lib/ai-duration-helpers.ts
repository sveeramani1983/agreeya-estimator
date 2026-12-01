import crypto from "crypto"

export interface DurationRecommendationData {
  recommendedDurationValue: number
  recommendedDurationUnit: "weeks" | "months"
  minDurationValue?: number
  maxDurationValue?: number
  rationale: string
  keyFactors: string[]
  estimatedWeeklyTeamHours: number
}

export interface DurationContextInput {
  constructionHours: number
  totalEstimatedHours: number
  componentCount: number
  categoryBreakdown: Record<string, { count: number; hours: number }>
  confidenceBreakdown: Record<string, { count: number; hours: number }>
  complexityBreakdown: Record<string, { count: number; hours: number }>
  description: string
  executiveSummary: string
  projectType: string
  riskTitles: string[]
}

export function buildDurationContextHash(input: DurationContextInput): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ tab: "duration", ...input }))
    .digest("hex")
}

export function normalizeDurationRecommendation(
  rawParsed: Record<string, unknown>,
  totalEstimatedHours: number
): DurationRecommendationData {
  const rawUnit = String(rawParsed.recommendedDurationUnit ?? "weeks")
    .trim()
    .toLowerCase()
  const unit: "weeks" | "months" = rawUnit === "months" || rawUnit === "month" ? "months" : "weeks"

  const maxAllowed = unit === "months" ? 36 : 104
  const fallbackValue =
    unit === "months"
      ? Math.max(1, Math.min(36, Math.ceil(totalEstimatedHours / 320)))
      : Math.max(2, Math.min(104, Math.ceil(totalEstimatedHours / 80)))

  const parsedVal = Number(rawParsed.recommendedDurationValue)
  const value =
    Number.isFinite(parsedVal) && parsedVal >= 1
      ? Math.max(1, Math.min(maxAllowed, Math.round(parsedVal)))
      : fallbackValue

  const parsedMin = Number(rawParsed.minDurationValue)
  const parsedMax = Number(rawParsed.maxDurationValue)

  const minDurationValue =
    Number.isFinite(parsedMin) && parsedMin >= 1 && parsedMin <= value
      ? Math.round(parsedMin)
      : Math.max(1, value - (unit === "weeks" ? 2 : 1))

  const maxDurationValue =
    Number.isFinite(parsedMax) && parsedMax >= value && parsedMax <= maxAllowed
      ? Math.round(parsedMax)
      : Math.min(maxAllowed, value + (unit === "weeks" ? 2 : 1))

  const effectiveWeeks = unit === "months" ? value * 4.33 : value
  const estimatedWeeklyTeamHours =
    effectiveWeeks > 0 ? Math.round((totalEstimatedHours / effectiveWeeks) * 10) / 10 : 0

  const rationale =
    typeof rawParsed.rationale === "string" && rawParsed.rationale.trim()
      ? rawParsed.rationale.trim()
      : `Recommended ${value} ${unit} to deliver ${totalEstimatedHours.toFixed(0)} estimated hours at a balanced team pace (~${estimatedWeeklyTeamHours} hrs/week).`

  const keyFactors = Array.isArray(rawParsed.keyFactors)
    ? rawParsed.keyFactors.map((f) => String(f).trim()).filter(Boolean)
    : []

  return {
    recommendedDurationValue: value,
    recommendedDurationUnit: unit,
    minDurationValue,
    maxDurationValue,
    rationale,
    keyFactors,
    estimatedWeeklyTeamHours,
  }
}
