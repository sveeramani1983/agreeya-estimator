import type { UsageSource } from "./ai-provider"

export type AiWorkflowName =
  | "scope_analysis"
  | "overhead_recommendation"
  | "duration_recommendation"
  | "resource_recommendation"
  | "commercials_recommendation"
  | "schedule_recommendation"
  | "proposal_section_generation"

export type AiOperationName =
  | "generate"
  | "regenerate"
  | "retry"
  | "cached_response"

export const WORKFLOW_LABELS: Record<AiWorkflowName, string> = {
  scope_analysis: "Scope / RFP Analysis",
  overhead_recommendation: "Overhead",
  duration_recommendation: "Duration",
  resource_recommendation: "Resources",
  commercials_recommendation: "Commercials",
  schedule_recommendation: "Schedule",
  proposal_section_generation: "Proposal",
}

export interface AiUsageEventRecord {
  id: string
  project_id: string | null
  workflow: AiWorkflowName
  operation: AiOperationName
  section_key: string | null
  provider: string
  model: string
  input_tokens: number | null
  output_tokens: number | null
  total_tokens: number | null
  usage_source: UsageSource
  elapsed_ms: number
  attempts: number
  result: "success" | "error"
  error_category: string | null
  cached: number
  regenerated: number
  estimated_input_cost: number | null
  estimated_output_cost: number | null
  estimated_total_cost: number | null
  pricing_snapshot_json: string | null
  created_at: string
}

export interface AiModelPricingConfig {
  id: string
  provider: string
  model: string
  effective_date: string
  currency: string
  input_price_per_million: number
  output_price_per_million: number
  notes: string | null
  enabled: number
  created_at?: string
  updated_at?: string
}

export interface PresalesBaselineRecord {
  id?: string
  project_id: string
  manual_presales_hours: number | null
  human_loaded_hourly_rate: number | null
  assisted_review_hours: number | null
  review_timer_minutes: number
  currency: string
  notes: string | null
  updated_at?: string
}

export function computeModelCost(
  inputTokens: number | null,
  outputTokens: number | null,
  pricing: AiModelPricingConfig | null,
  cached = false
): {
  pricingConfigured: boolean
  inputCost: number | null
  outputCost: number | null
  totalCost: number | null
  pricingSnapshotJson: string | null
} {
  if (cached) {
    return {
      pricingConfigured: Boolean(pricing && pricing.enabled),
      inputCost: 0,
      outputCost: 0,
      totalCost: 0,
      pricingSnapshotJson: pricing
        ? JSON.stringify({
            provider: pricing.provider,
            model: pricing.model,
            effectiveDate: pricing.effective_date,
            currency: pricing.currency,
            inputPricePerMillion: pricing.input_price_per_million,
            outputPricePerMillion: pricing.output_price_per_million,
            cached: true,
          })
        : null,
    }
  }

  if (!pricing || !pricing.enabled) {
    return {
      pricingConfigured: false,
      inputCost: null,
      outputCost: null,
      totalCost: null,
      pricingSnapshotJson: null,
    }
  }

  const snapshotJson = JSON.stringify({
    provider: pricing.provider,
    model: pricing.model,
    effectiveDate: pricing.effective_date,
    currency: pricing.currency,
    inputPricePerMillion: pricing.input_price_per_million,
    outputPricePerMillion: pricing.output_price_per_million,
  })

  if (inputTokens === null && outputTokens === null) {
    return {
      pricingConfigured: true,
      inputCost: null,
      outputCost: null,
      totalCost: null,
      pricingSnapshotJson: snapshotJson,
    }
  }

  const inputCost =
    inputTokens !== null
      ? (Math.max(0, inputTokens) / 1_000_000) * pricing.input_price_per_million
      : null
  const outputCost =
    outputTokens !== null
      ? (Math.max(0, outputTokens) / 1_000_000) * pricing.output_price_per_million
      : null

  const totalCost =
    inputCost !== null || outputCost !== null
      ? (inputCost ?? 0) + (outputCost ?? 0)
      : null

  return {
    pricingConfigured: true,
    inputCost,
    outputCost,
    totalCost,
    pricingSnapshotJson: snapshotJson,
  }
}

export interface PresalesEconomicsSummary {
  isReady: boolean
  modelCostAvailable: boolean
  manualHours: number | null
  loadedRate: number | null
  assistedReviewHours: number | null
  manualPresalesCost: number | null
  assistedHumanCost: number | null
  aiModelCost: number | null
  totalSkynetAssistedCost: number | null
  estimatedHoursSaved: number | null
  estimatedCostAvoided: number | null
  humanEffortReductionPercent: number | null
  costReductionPercent: number | null
}

export function computePresalesEconomics(
  baseline: PresalesBaselineRecord | null,
  totalModelCost: number | null,
  modelCostAvailable: boolean
): PresalesEconomicsSummary {
  const manualHours =
    baseline?.manual_presales_hours !== null &&
    baseline?.manual_presales_hours !== undefined &&
    Number.isFinite(baseline.manual_presales_hours) &&
    baseline.manual_presales_hours >= 0
      ? baseline.manual_presales_hours
      : null

  const loadedRate =
    baseline?.human_loaded_hourly_rate !== null &&
    baseline?.human_loaded_hourly_rate !== undefined &&
    Number.isFinite(baseline.human_loaded_hourly_rate) &&
    baseline.human_loaded_hourly_rate >= 0
      ? baseline.human_loaded_hourly_rate
      : null

  const assistedReviewHours =
    baseline?.assisted_review_hours !== null &&
    baseline?.assisted_review_hours !== undefined &&
    Number.isFinite(baseline.assisted_review_hours) &&
    baseline.assisted_review_hours >= 0
      ? baseline.assisted_review_hours
      : null

  const manualPresalesCost =
    manualHours !== null && loadedRate !== null ? manualHours * loadedRate : null

  const assistedHumanCost =
    assistedReviewHours !== null && loadedRate !== null
      ? assistedReviewHours * loadedRate
      : null

  const aiModelCost = modelCostAvailable ? totalModelCost : null

  const totalSkynetAssistedCost =
    assistedHumanCost !== null && aiModelCost !== null
      ? assistedHumanCost + aiModelCost
      : null

  const estimatedHoursSaved =
    manualHours !== null && assistedReviewHours !== null
      ? manualHours - assistedReviewHours
      : null

  const estimatedCostAvoided =
    manualPresalesCost !== null && totalSkynetAssistedCost !== null
      ? manualPresalesCost - totalSkynetAssistedCost
      : null

  const humanEffortReductionPercent =
    estimatedHoursSaved !== null && manualHours !== null && manualHours > 0
      ? (estimatedHoursSaved / manualHours) * 100
      : null

  const costReductionPercent =
    estimatedCostAvoided !== null &&
    manualPresalesCost !== null &&
    manualPresalesCost > 0
      ? (estimatedCostAvoided / manualPresalesCost) * 100
      : null

  const isReady =
    manualPresalesCost !== null &&
    totalSkynetAssistedCost !== null &&
    modelCostAvailable

  return {
    isReady,
    modelCostAvailable,
    manualHours,
    loadedRate,
    assistedReviewHours,
    manualPresalesCost,
    assistedHumanCost,
    aiModelCost,
    totalSkynetAssistedCost,
    estimatedHoursSaved,
    estimatedCostAvoided,
    humanEffortReductionPercent,
    costReductionPercent,
  }
}

export interface WorkflowBreakdownItem {
  workflow: AiWorkflowName
  label: string
  totalCalls: number
  realCalls: number
  cachedCalls: number
  failedCalls: number
  regenerations: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  providerCalls: number
  estimatedCalls: number
  unavailableCalls: number
  totalModelCost: number | null
  totalElapsedMs: number
  averageRealLatencyMs: number | null
}

export interface ProposalSectionUsageItem {
  sectionKey: string
  totalCalls: number
  realCalls: number
  cachedCalls: number
  failedCalls: number
  regenerations: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  totalModelCost: number | null
  totalElapsedMs: number
}

export interface ProjectAiAnalyticsSummary {
  totalCalls: number
  successfulCalls: number
  failedCalls: number
  cachedCalls: number
  realCalls: number
  regenerationCount: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  providerReportedTokens: number
  estimatedTokens: number
  unavailableCallsCount: number
  totalModelCost: number | null
  modelCostAvailable: boolean
  totalElapsedMs: number
  averageRealLatencyMs: number | null
  byWorkflow: WorkflowBreakdownItem[]
  proposalSections: ProposalSectionUsageItem[]
}

export function aggregateAiAnalytics(
  events: AiUsageEventRecord[]
): ProjectAiAnalyticsSummary {
  let successfulCalls = 0
  let failedCalls = 0
  let cachedCalls = 0
  let realCalls = 0
  let regenerationCount = 0
  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let providerReportedTokens = 0
  let estimatedTokens = 0
  let unavailableCallsCount = 0
  let totalElapsedMs = 0
  let realElapsedMs = 0

  let hasAnyPricedRealCall = false
  let hasAnyUnpricedRealCall = false
  let accumulatedCost = 0

  const workflowMap = new Map<AiWorkflowName, AiUsageEventRecord[]>()
  const allWorkflows: AiWorkflowName[] = [
    "scope_analysis",
    "overhead_recommendation",
    "duration_recommendation",
    "resource_recommendation",
    "commercials_recommendation",
    "schedule_recommendation",
    "proposal_section_generation",
  ]
  for (const wf of allWorkflows) {
    workflowMap.set(wf, [])
  }

  const sectionMap = new Map<string, AiUsageEventRecord[]>()

  for (const ev of events) {
    if (ev.result === "success") successfulCalls += 1
    else failedCalls += 1

    const isCached = Boolean(ev.cached)
    if (isCached) {
      cachedCalls += 1
    } else {
      realCalls += 1
      realElapsedMs += ev.elapsed_ms || 0
    }

    if (ev.regenerated) regenerationCount += 1
    totalElapsedMs += ev.elapsed_ms || 0

    if (!isCached) {
      const inTok = ev.input_tokens ?? 0
      const outTok = ev.output_tokens ?? 0
      const totTok = ev.total_tokens ?? inTok + outTok

      inputTokens += inTok
      outputTokens += outTok
      totalTokens += totTok

      if (ev.usage_source === "provider") {
        providerReportedTokens += totTok
      } else if (ev.usage_source === "estimated") {
        estimatedTokens += totTok
      } else {
        unavailableCallsCount += 1
      }

      if (ev.estimated_total_cost !== null && ev.estimated_total_cost !== undefined) {
        hasAnyPricedRealCall = true
        accumulatedCost += ev.estimated_total_cost
      } else if (ev.result === "success" && ev.usage_source !== "unavailable") {
        hasAnyUnpricedRealCall = true
      }
    }

    const wfList = workflowMap.get(ev.workflow) || []
    wfList.push(ev)
    workflowMap.set(ev.workflow, wfList)

    if (ev.workflow === "proposal_section_generation" && ev.section_key) {
      const sList = sectionMap.get(ev.section_key) || []
      sList.push(ev)
      sectionMap.set(ev.section_key, sList)
    }
  }

  const modelCostAvailable =
    realCalls === 0 || (hasAnyPricedRealCall && !hasAnyUnpricedRealCall)
  const totalModelCost =
    realCalls === 0 ? 0 : modelCostAvailable ? accumulatedCost : null

  const byWorkflow: WorkflowBreakdownItem[] = allWorkflows.map((wf) => {
    const list = workflowMap.get(wf) || []
    let wReal = 0
    let wCached = 0
    let wFailed = 0
    let wRegen = 0
    let wIn = 0
    let wOut = 0
    let wTot = 0
    let wProv = 0
    let wEst = 0
    let wUnavail = 0
    let wElapsed = 0
    let wRealElapsed = 0
    let wHasPriced = false
    let wHasUnpriced = false
    let wCost = 0

    for (const ev of list) {
      if (ev.result === "error") wFailed += 1
      if (ev.regenerated) wRegen += 1
      wElapsed += ev.elapsed_ms || 0
      if (ev.cached) {
        wCached += 1
      } else {
        wReal += 1
        wRealElapsed += ev.elapsed_ms || 0
        wIn += ev.input_tokens ?? 0
        wOut += ev.output_tokens ?? 0
        wTot += ev.total_tokens ?? (ev.input_tokens ?? 0) + (ev.output_tokens ?? 0)
        if (ev.usage_source === "provider") wProv += 1
        else if (ev.usage_source === "estimated") wEst += 1
        else wUnavail += 1

        if (ev.estimated_total_cost !== null && ev.estimated_total_cost !== undefined) {
          wHasPriced = true
          wCost += ev.estimated_total_cost
        } else if (ev.result === "success" && ev.usage_source !== "unavailable") {
          wHasUnpriced = true
        }
      }
    }

    return {
      workflow: wf,
      label: WORKFLOW_LABELS[wf],
      totalCalls: list.length,
      realCalls: wReal,
      cachedCalls: wCached,
      failedCalls: wFailed,
      regenerations: wRegen,
      inputTokens: wIn,
      outputTokens: wOut,
      totalTokens: wTot,
      providerCalls: wProv,
      estimatedCalls: wEst,
      unavailableCalls: wUnavail,
      totalModelCost: wReal === 0 ? 0 : wHasPriced && !wHasUnpriced ? wCost : null,
      totalElapsedMs: wElapsed,
      averageRealLatencyMs: wReal > 0 ? Math.round(wRealElapsed / wReal) : null,
    }
  })

  const proposalSections: ProposalSectionUsageItem[] = Array.from(
    sectionMap.entries()
  ).map(([sectionKey, list]) => {
    let sReal = 0
    let sCached = 0
    let sFailed = 0
    let sRegen = 0
    let sIn = 0
    let sOut = 0
    let sTot = 0
    let sElapsed = 0
    let sHasPriced = false
    let sHasUnpriced = false
    let sCost = 0

    for (const ev of list) {
      if (ev.result === "error") sFailed += 1
      if (ev.regenerated) sRegen += 1
      sElapsed += ev.elapsed_ms || 0
      if (ev.cached) {
        sCached += 1
      } else {
        sReal += 1
        sIn += ev.input_tokens ?? 0
        sOut += ev.output_tokens ?? 0
        sTot += ev.total_tokens ?? (ev.input_tokens ?? 0) + (ev.output_tokens ?? 0)
        if (ev.estimated_total_cost !== null && ev.estimated_total_cost !== undefined) {
          sHasPriced = true
          sCost += ev.estimated_total_cost
        } else if (ev.result === "success" && ev.usage_source !== "unavailable") {
          sHasUnpriced = true
        }
      }
    }

    return {
      sectionKey,
      totalCalls: list.length,
      realCalls: sReal,
      cachedCalls: sCached,
      failedCalls: sFailed,
      regenerations: sRegen,
      inputTokens: sIn,
      outputTokens: sOut,
      totalTokens: sTot,
      totalModelCost: sReal === 0 ? 0 : sHasPriced && !sHasUnpriced ? sCost : null,
      totalElapsedMs: sElapsed,
    }
  })

  return {
    totalCalls: events.length,
    successfulCalls,
    failedCalls,
    cachedCalls,
    realCalls,
    regenerationCount,
    inputTokens,
    outputTokens,
    totalTokens,
    providerReportedTokens,
    estimatedTokens,
    unavailableCallsCount,
    totalModelCost,
    modelCostAvailable,
    totalElapsedMs,
    averageRealLatencyMs: realCalls > 0 ? Math.round(realElapsedMs / realCalls) : null,
    byWorkflow,
    proposalSections,
  }
}

export function formatModelCost(
  amount: number | null | undefined,
  currency = "USD"
): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return "Pricing not configured"
  }
  const symbol = currency === "USD" ? "$" : `${currency} `
  if (amount > 0 && amount < 1) {
    return `${symbol}${amount.toFixed(4)}`
  }
  return `${symbol}${amount.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}
