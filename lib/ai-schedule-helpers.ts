import crypto from "crypto"
import { addDays, addMonths, addWeeks, format, parseISO } from "date-fns"

export interface HighLevelSchedulePhase {
  id: string
  name: string
  objective: string
  startPeriod: number
  endPeriod: number
  periodUnit: "weeks" | "months"
  wbsComponentIds: string[]
  deliverables: string[]
  dependencies: string[]
  customerResponsibilities: string[]
  acceptanceGate: string
}

export interface ScheduleRecommendationData {
  summary: string
  totalDurationValue: number
  durationUnit: "weeks" | "months"
  phases: HighLevelSchedulePhase[]
}

export interface ScheduleContextInput {
  totalDurationValue: number
  durationUnit: "weeks" | "months"
  timelineStart: string | null
  totalEstimatedHours: number
  constructionHours: number
  wbsSignature: Array<{
    id: string
    name: string
    category: string
    hours: number
    complexity: string
    confidence: string
  }>
  resourceSignature: Array<{
    role: string
    location: string
    hours: number
  }>
  riskTitles: string[]
  assumptionTitles: string[]
  milestoneTitles: string[]
}

export function buildScheduleContextHash(input: ScheduleContextInput): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ tab: "schedule", ...input }))
    .digest("hex")
}

function cleanText(val: unknown, maxLen: number, fallback = ""): string {
  if (typeof val !== "string") return fallback
  const normalized = val.trim().replace(/\s+/g, " ")
  return normalized ? normalized.slice(0, maxLen) : fallback
}

function cleanStringList(val: unknown, maxItems = 8, maxLen = 180): string[] {
  if (!Array.isArray(val)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of val) {
    const text = cleanText(item, maxLen)
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(text)
    if (result.length >= maxItems) break
  }
  return result
}

export function validateAndNormalizeSchedulePhases(
  rawPhases: unknown,
  validWbs: Array<{ id: string; component_name: string }>,
  maxDuration: number,
  unit: "weeks" | "months"
): HighLevelSchedulePhase[] {
  if (!Array.isArray(rawPhases)) return []

  const safeMax = Math.max(1, Math.round(maxDuration))
  const wbsById = new Map<string, string>()
  const wbsByName = new Map<string, string>()
  for (const w of validWbs) {
    wbsById.set(w.id, w.id)
    wbsByName.set(w.component_name.trim().toLowerCase(), w.id)
  }

  const normalized: HighLevelSchedulePhase[] = []

  for (let i = 0; i < rawPhases.length; i++) {
    const raw = rawPhases[i]
    if (!raw || typeof raw !== "object") continue
    const obj = raw as Record<string, unknown>

    const name = cleanText(obj.name, 100)
    if (!name) continue

    const rawStart = Number(obj.startPeriod)
    const rawEnd = Number(obj.endPeriod)

    const startPeriod = Number.isFinite(rawStart)
      ? Math.max(1, Math.min(safeMax, Math.round(rawStart)))
      : 1

    const endPeriod = Number.isFinite(rawEnd)
      ? Math.max(startPeriod, Math.min(safeMax, Math.round(rawEnd)))
      : startPeriod

    const rawWbsIds = Array.isArray(obj.wbsComponentIds) ? obj.wbsComponentIds : []
    const wbsSeen = new Set<string>()
    const wbsComponentIds: string[] = []
    for (const ref of rawWbsIds) {
      if (typeof ref !== "string") continue
      const trimmed = ref.trim()
      if (!trimmed) continue
      const matchedId =
        wbsById.get(trimmed) ?? wbsByName.get(trimmed.toLowerCase())
      if (matchedId && !wbsSeen.has(matchedId)) {
        wbsSeen.add(matchedId)
        wbsComponentIds.push(matchedId)
      }
    }

    normalized.push({
      id: cleanText(obj.id, 64) || `phase-${i + 1}`,
      name,
      objective: cleanText(obj.objective, 320, "Deliver planned phase scope and milestone artifacts."),
      startPeriod,
      endPeriod,
      periodUnit: unit,
      wbsComponentIds,
      deliverables: cleanStringList(obj.deliverables),
      dependencies: cleanStringList(obj.dependencies),
      customerResponsibilities: cleanStringList(obj.customerResponsibilities),
      acceptanceGate: cleanText(obj.acceptanceGate, 180),
    })
  }

  return normalized
}

export function computePhaseDateRange(
  startPeriod: number,
  endPeriod: number,
  unit: "weeks" | "months",
  tentativeStartDate: string | null | undefined
): {
  relativeLabel: string
  calendarLabel: string | null
  startDateIso: string | null
  endDateIso: string | null
} {
  const unitSingular = unit === "months" ? "Month" : "Week"
  const relativeLabel =
    startPeriod === endPeriod
      ? `${unitSingular} ${startPeriod}`
      : `${unitSingular} ${startPeriod}–${endPeriod}`

  if (!tentativeStartDate || !tentativeStartDate.trim()) {
    return {
      relativeLabel,
      calendarLabel: null,
      startDateIso: null,
      endDateIso: null,
    }
  }

  try {
    const base = parseISO(tentativeStartDate.trim())
    if (isNaN(base.getTime())) {
      return { relativeLabel, calendarLabel: null, startDateIso: null, endDateIso: null }
    }

    const phaseStart =
      unit === "months" ? addMonths(base, startPeriod - 1) : addWeeks(base, startPeriod - 1)
    const phaseEndExclusive =
      unit === "months" ? addMonths(base, endPeriod) : addWeeks(base, endPeriod)
    const phaseEnd = addDays(phaseEndExclusive, -1)

    return {
      relativeLabel,
      calendarLabel: `${format(phaseStart, "MMM d, yyyy")} – ${format(phaseEnd, "MMM d, yyyy")}`,
      startDateIso: format(phaseStart, "yyyy-MM-dd"),
      endDateIso: format(phaseEnd, "yyyy-MM-dd"),
    }
  } catch {
    return { relativeLabel, calendarLabel: null, startDateIso: null, endDateIso: null }
  }
}
