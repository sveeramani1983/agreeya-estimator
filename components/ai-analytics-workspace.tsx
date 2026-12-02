"use client"

import React, { useEffect, useMemo, useRef, useState } from "react"
import {
  BarChart3,
  Clock,
  Cpu,
  DollarSign,
  Play,
  Pause,
  Square,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  Settings2,
  Trash2,
  Check,
} from "lucide-react"
import { toast } from "sonner"
import {
  aggregateAiAnalytics,
  computePresalesEconomics,
  formatModelCost,
  WORKFLOW_LABELS,
  type AiModelPricingConfig,
  type AiUsageEventRecord,
  type AiWorkflowName,
  type PresalesBaselineRecord,
} from "@/lib/ai-analytics-helpers"
import {
  buildProposalSectionViews,
  computeProposalReadiness,
  type ProposalSectionRecord,
  type ProposalSourceSnapshot,
} from "@/lib/proposal-helpers"
import {
  resetAiAnalyticsForDemo,
  savePresalesBaseline,
  upsertModelPricingConfig,
} from "@/lib/actions"
import { NVIDIA_MODEL_ID } from "@/lib/ai-provider"

interface AiAnalyticsWorkspaceProps {
  projectId: string
  initialEvents: AiUsageEventRecord[]
  initialPricingConfigs: AiModelPricingConfig[]
  initialBaseline: PresalesBaselineRecord | null
  proposalSnapshot: ProposalSourceSnapshot
  proposalRecords: ProposalSectionRecord[]
  isDemoMode: boolean
}

function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

export function AiAnalyticsWorkspace({
  projectId,
  initialEvents,
  initialPricingConfigs,
  initialBaseline,
  proposalSnapshot,
  proposalRecords,
  isDemoMode,
}: AiAnalyticsWorkspaceProps) {
  const [events, setEvents] = useState<AiUsageEventRecord[]>(initialEvents)
  const [pricingConfigs, setPricingConfigs] = useState<AiModelPricingConfig[]>(
    initialPricingConfigs
  )
  const [baseline, setBaseline] = useState<PresalesBaselineRecord | null>(
    initialBaseline
  )

  // Baseline form state
  const [manualHoursInput, setManualHoursInput] = useState<string>(
    initialBaseline?.manual_presales_hours !== null &&
      initialBaseline?.manual_presales_hours !== undefined
      ? String(initialBaseline.manual_presales_hours)
      : ""
  )
  const [loadedRateInput, setLoadedRateInput] = useState<string>(
    initialBaseline?.human_loaded_hourly_rate !== null &&
      initialBaseline?.human_loaded_hourly_rate !== undefined
      ? String(initialBaseline.human_loaded_hourly_rate)
      : ""
  )
  const [assistedHoursInput, setAssistedHoursInput] = useState<string>(
    initialBaseline?.assisted_review_hours !== null &&
      initialBaseline?.assisted_review_hours !== undefined
      ? String(initialBaseline.assisted_review_hours)
      : ""
  )
  const [currencyInput, setCurrencyInput] = useState<string>(
    initialBaseline?.currency || "USD"
  )
  const [notesInput, setNotesInput] = useState<string>(
    initialBaseline?.notes || ""
  )
  const [savingBaseline, setSavingBaseline] = useState(false)

  // User-recorded review timer state
  const [accumulatedMinutes, setAccumulatedMinutes] = useState<number>(
    initialBaseline?.review_timer_minutes ?? 0
  )
  const [timerState, setTimerState] = useState<"idle" | "running" | "paused">(
    "idle"
  )
  const [sessionSeconds, setSessionSeconds] = useState<number>(0)
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (timerState === "running") {
      timerIntervalRef.current = setInterval(() => {
        setSessionSeconds((s) => s + 1)
      }, 1000)
    } else if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current)
      timerIntervalRef.current = null
    }
    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current)
    }
  }, [timerState])

  // Pricing configuration form state
  const activePricing = useMemo(
    () => pricingConfigs.find((p) => p.enabled === 1) || pricingConfigs[0] || null,
    [pricingConfigs]
  )
  const [showPricingEditor, setShowPricingEditor] = useState(false)
  const [priceProvider, setPriceProvider] = useState("nvidia-nim")
  const [priceModel, setPriceModel] = useState(NVIDIA_MODEL_ID)
  const [priceEffectiveDate, setPriceEffectiveDate] = useState(
    new Date().toISOString().slice(0, 10)
  )
  const [priceInPerM, setPriceInPerM] = useState(
    activePricing ? String(activePricing.input_price_per_million) : ""
  )
  const [priceOutPerM, setPriceOutPerM] = useState(
    activePricing ? String(activePricing.output_price_per_million) : ""
  )
  const [priceNotes, setPriceNotes] = useState(activePricing?.notes || "")
  const [savingPricing, setSavingPricing] = useState(false)

  // Event table filters
  const [filterWorkflow, setFilterWorkflow] = useState<string>("all")
  const [filterResult, setFilterResult] = useState<string>("all")
  const [filterCacheMode, setFilterCacheMode] = useState<string>("all")

  // Demo reset confirm
  const [confirmDemoReset, setConfirmDemoReset] = useState(false)

  const summary = useMemo(() => aggregateAiAnalytics(events), [events])

  const liveBaseline: PresalesBaselineRecord | null = useMemo(() => {
    const parseOpt = (val: string): number | null => {
      if (!val.trim()) return null
      const n = Number(val)
      return Number.isFinite(n) && n >= 0 ? n : null
    }
    return {
      project_id: projectId,
      manual_presales_hours: parseOpt(manualHoursInput),
      human_loaded_hourly_rate: parseOpt(loadedRateInput),
      assisted_review_hours: parseOpt(assistedHoursInput),
      review_timer_minutes: accumulatedMinutes,
      currency: currencyInput || "USD",
      notes: notesInput || null,
    }
  }, [
    projectId,
    manualHoursInput,
    loadedRateInput,
    assistedHoursInput,
    accumulatedMinutes,
    currencyInput,
    notesInput,
  ])

  const economics = useMemo(
    () =>
      computePresalesEconomics(
        liveBaseline,
        summary.totalModelCost,
        summary.modelCostAvailable
      ),
    [liveBaseline, summary.totalModelCost, summary.modelCostAvailable]
  )

  const proposalViews = useMemo(
    () => buildProposalSectionViews(proposalRecords, proposalSnapshot),
    [proposalRecords, proposalSnapshot]
  )
  const readiness = useMemo(
    () => computeProposalReadiness(proposalViews, proposalSnapshot),
    [proposalViews, proposalSnapshot]
  )

  const totalRequirements =
    proposalSnapshot.rfpAnalysis?.parsedAnalysis?.requirements?.length ?? 0
  const requirementsWithWbs = useMemo(() => {
    const reqSet = new Set<string>()
    for (const w of proposalSnapshot.wbsComponents) {
      if (Array.isArray(w.source_requirement_ids)) {
        for (const id of w.source_requirement_ids) {
          reqSet.add(id)
        }
      }
    }
    return reqSet.size
  }, [proposalSnapshot.wbsComponents])

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (filterWorkflow !== "all" && ev.workflow !== filterWorkflow) return false
      if (filterResult !== "all" && ev.result !== filterResult) return false
      if (filterCacheMode === "cached" && !ev.cached) return false
      if (filterCacheMode === "real" && Boolean(ev.cached)) return false
      return true
    })
  }, [events, filterWorkflow, filterResult, filterCacheMode])

  const handleSaveBaseline = async (overrideTimerMinutes?: number) => {
    setSavingBaseline(true)
    try {
      const parseOpt = (val: string): number | null => {
        if (!val.trim()) return null
        const n = Number(val)
        return Number.isFinite(n) && n >= 0 ? n : null
      }
      const nextMinutes = overrideTimerMinutes ?? accumulatedMinutes
      await savePresalesBaseline(projectId, {
        manualPresalesHours: parseOpt(manualHoursInput),
        humanLoadedHourlyRate: parseOpt(loadedRateInput),
        assistedReviewHours: parseOpt(assistedHoursInput),
        reviewTimerMinutes: nextMinutes,
        currency: currencyInput || "USD",
        notes: notesInput || null,
      })
      setBaseline({
        project_id: projectId,
        manual_presales_hours: parseOpt(manualHoursInput),
        human_loaded_hourly_rate: parseOpt(loadedRateInput),
        assisted_review_hours: parseOpt(assistedHoursInput),
        review_timer_minutes: nextMinutes,
        currency: currencyInput || "USD",
        notes: notesInput || null,
      })
      toast.success("Presales baseline saved")
    } catch {
      toast.error("Failed to save presales baseline")
    } finally {
      setSavingBaseline(false)
    }
  }

  const handlePauseTimer = async () => {
    const addedMinutes = sessionSeconds / 60
    const nextTotal = Math.round((accumulatedMinutes + addedMinutes) * 100) / 100
    setAccumulatedMinutes(nextTotal)
    setSessionSeconds(0)
    setTimerState("paused")
    await handleSaveBaseline(nextTotal)
  }

  const handleStopAndSaveTimer = async () => {
    const addedMinutes = sessionSeconds / 60
    const nextTotal = Math.round((accumulatedMinutes + addedMinutes) * 100) / 100
    setAccumulatedMinutes(nextTotal)
    setSessionSeconds(0)
    setTimerState("idle")
    const hoursRounded = (nextTotal / 60).toFixed(2)
    setAssistedHoursInput(hoursRounded)
    await savePresalesBaseline(projectId, {
      manualPresalesHours: liveBaseline?.manual_presales_hours ?? null,
      humanLoadedHourlyRate: liveBaseline?.human_loaded_hourly_rate ?? null,
      assistedReviewHours: Number(hoursRounded),
      reviewTimerMinutes: nextTotal,
      currency: currencyInput || "USD",
      notes: notesInput || null,
    })
    toast.success(`Saved ${nextTotal.toFixed(1)} user-recorded review minutes`)
  }

  const handleSavePricing = async () => {
    const inVal = Number(priceInPerM)
    const outVal = Number(priceOutPerM)
    if (!Number.isFinite(inVal) || inVal < 0 || !Number.isFinite(outVal) || outVal < 0) {
      toast.error("Enter valid non-negative prices per 1M tokens")
      return
    }
    setSavingPricing(true)
    try {
      const res = await upsertModelPricingConfig({
        provider: priceProvider,
        model: priceModel,
        effectiveDate: priceEffectiveDate,
        currency: currencyInput || "USD",
        inputPricePerMillion: inVal,
        outputPricePerMillion: outVal,
        notes: priceNotes || null,
        enabled: true,
      })
      if (res.success) {
        setPricingConfigs((prev) => [
          {
            id: res.id,
            provider: priceProvider,
            model: priceModel,
            effective_date: priceEffectiveDate,
            currency: currencyInput || "USD",
            input_price_per_million: inVal,
            output_price_per_million: outVal,
            notes: priceNotes || null,
            enabled: 1,
          },
          ...prev.filter(
            (p) =>
              !(
                p.provider === priceProvider &&
                p.model === priceModel &&
                p.effective_date === priceEffectiveDate
              )
          ),
        ])
        setShowPricingEditor(false)
        toast.success("Model pricing configuration saved for future AI calls")
      }
    } catch {
      toast.error("Failed to save model pricing")
    } finally {
      setSavingPricing(false)
    }
  }

  const handleDemoReset = async () => {
    const res = await resetAiAnalyticsForDemo(projectId)
    if (res.success) {
      setEvents([])
      setConfirmDemoReset(false)
      toast.success(`Cleared ${res.deletedEvents} AI usage events for demo`)
    } else {
      toast.error(res.error || "Demo reset unavailable")
    }
  }

  const currency = baseline?.currency || currencyInput || "USD"

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <BarChart3 className="h-5 w-5 text-blue-400" />
            <h1 className="text-lg font-semibold text-[#F1F5F9]">
              AI Usage, Cost &amp; Presales Productivity Analytics
            </h1>
          </div>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Immutable AI telemetry across Scope, Overhead, Duration, Resources, Commercials, Schedule, and Proposal drafting. Model costs are estimated from configured token pricing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowPricingEditor((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-1.5 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
          >
            <Settings2 className="h-3.5 w-3.5 text-blue-400" />
            {activePricing ? "Model Pricing Configured" : "Configure Model Pricing"}
          </button>

          {isDemoMode && (
            <button
              type="button"
              onClick={() => setConfirmDemoReset(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-800/50 bg-amber-900/20 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-900/30"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Reset AI Analytics for Demo
            </button>
          )}
        </div>
      </div>

      {/* Demo Reset Confirmation */}
      {isDemoMode && confirmDemoReset && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-800/50 bg-amber-900/20 p-4 text-xs text-amber-300 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-semibold">Confirm Demo Telemetry Reset</p>
            <p className="mt-0.5 opacity-90">
              This clears AI usage events for this project only. Estimate WBS, resources, commercials, schedule, and proposal sections are NOT modified.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDemoReset}
              className="rounded-md bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700"
            >
              Confirm Reset
            </button>
            <button
              type="button"
              onClick={() => setConfirmDemoReset(false)}
              className="rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-[#F1F5F9]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Configurable Model Pricing Drawer */}
      {showPricingEditor && (
        <div className="space-y-4 rounded-xl border border-blue-500/40 bg-blue-900/10 p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F5F9]">
                Configurable Model Pricing (Per 1M Tokens)
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Historical usage events retain their original pricing snapshot when rates change.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPricingEditor(false)}
              className="text-xs text-[#94A3B8] hover:text-[#F1F5F9]"
            >
              Close
            </button>
          </div>

          <div className="grid gap-3 md:grid-cols-5">
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Provider
              </label>
              <input
                type="text"
                value={priceProvider}
                onChange={(e) => setPriceProvider(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Model ID
              </label>
              <input
                type="text"
                value={priceModel}
                onChange={(e) => setPriceModel(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Input $/1M Tokens
              </label>
              <input
                type="number"
                step="0.0001"
                min={0}
                value={priceInPerM}
                onChange={(e) => setPriceInPerM(e.target.value)}
                placeholder="e.g. 0.15"
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Output $/1M Tokens
              </label>
              <input
                type="number"
                step="0.0001"
                min={0}
                value={priceOutPerM}
                onChange={(e) => setPriceOutPerM(e.target.value)}
                placeholder="e.g. 0.60"
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Effective Date
              </label>
              <input
                type="date"
                value={priceEffectiveDate}
                onChange={(e) => setPriceEffectiveDate(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
          </div>

          <div className="flex flex-col gap-3 md:flex-row md:items-end">
            <div className="flex-1">
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Notes / Pricing Source
              </label>
              <input
                type="text"
                value={priceNotes}
                onChange={(e) => setPriceNotes(e.target.value)}
                placeholder="e.g., Internal NVIDIA NIM rate schedule"
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
            <button
              type="button"
              onClick={handleSavePricing}
              disabled={savingPricing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Save Pricing
            </button>
          </div>
        </div>
      )}

      {/* Executive Value Summary & Quality Context */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Executive Value Summary */}
        <div className="space-y-4 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
          <div className="flex items-center justify-between border-b border-[#1E2D45] pb-3">
            <div className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-[#F1F5F9]">
                AI-Assisted Response Economics
              </h2>
            </div>
            <span className="text-[11px] text-[#94A3B8]">
              Estimated from configured token pricing
            </span>
          </div>

          {economics.isReady ? (
            <div className="grid gap-3 sm:grid-cols-3 text-xs">
              <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
                <p className="font-medium text-[#94A3B8]">
                  Traditional Manual Baseline
                </p>
                <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
                  {formatModelCost(economics.manualPresalesCost, currency)}
                </p>
                <p className="mt-1 text-[11px] text-[#94A3B8]">
                  {economics.manualHours?.toFixed(1)} hrs ×{" "}
                  {formatModelCost(economics.loadedRate, currency)}/hr
                </p>
              </div>

              <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
                <p className="font-medium text-[#94A3B8]">Skynet-Assisted</p>
                <p className="mt-1 text-base font-semibold text-blue-300">
                  {formatModelCost(economics.totalSkynetAssistedCost, currency)}
                </p>
                <p className="mt-1 text-[11px] text-[#94A3B8]">
                  Human: {formatModelCost(economics.assistedHumanCost, currency)} • AI:{" "}
                  {formatModelCost(economics.aiModelCost, currency)}
                </p>
              </div>

              <div className="rounded-lg border border-emerald-500/30 bg-emerald-900/20 p-3">
                <p className="font-medium text-emerald-300">Estimated Outcome</p>
                <p className="mt-1 text-base font-semibold text-emerald-300">
                  {formatModelCost(economics.estimatedCostAvoided, currency)} avoided
                </p>
                <p className="mt-1 text-[11px] text-emerald-300/90">
                  {economics.estimatedHoursSaved?.toFixed(1)} hrs saved •{" "}
                  {economics.humanEffortReductionPercent?.toFixed(1) ?? "0.0"}% effort reduction •{" "}
                  {economics.costReductionPercent?.toFixed(1) ?? "0.0"}% cost reduction
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-[#1E2D45] bg-[#0D1526]/50 p-4 text-xs text-[#94A3B8]">
              {!summary.modelCostAvailable ? (
                <p className="font-medium text-amber-300">
                  AI model cost: Unavailable – configure model pricing
                </p>
              ) : (
                <p>
                  Enter Estimated Manual Presales Hours, Loaded Hourly Rate, and Assisted Review Hours below to compute response economics.
                </p>
              )}
            </div>
          )}

          <p className="text-[11px] text-[#94A3B8]">
            Comparisons are planning estimates based on user-provided labor assumptions and configured model pricing. They do not measure proposal quality or guarantee savings.
          </p>
        </div>

        {/* Quality Context */}
        <div className="space-y-4 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
          <div className="flex items-center gap-2 border-b border-[#1E2D45] pb-3">
            <ShieldCheck className="h-4 w-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              Proposal &amp; Estimate Quality Context
            </h2>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-2.5">
              <p className="text-[11px] text-[#94A3B8]">Requirements</p>
              <p className="mt-1 font-semibold text-[#F1F5F9]">
                {totalRequirements}
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-2.5">
              <p className="text-[11px] text-[#94A3B8]">Reqs w/ WBS</p>
              <p className="mt-1 font-semibold text-blue-300">
                {requirementsWithWbs}
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-2.5">
              <p className="text-[11px] text-[#94A3B8]">Sections Drafted</p>
              <p className="mt-1 font-semibold text-[#F1F5F9]">
                {readiness.generatedCount}/{readiness.totalSections}
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-2.5">
              <p className="text-[11px] text-[#94A3B8]">Sections Reviewed</p>
              <p className="mt-1 font-semibold text-blue-300">
                {readiness.reviewedCount}/{readiness.totalSections}
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-2.5">
              <p className="text-[11px] text-[#94A3B8]">Sections Approved</p>
              <p className="mt-1 font-semibold text-emerald-300">
                {readiness.approvedCount}/{readiness.totalSections}
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-2.5">
              <p className="text-[11px] text-[#94A3B8]">Stale Sections</p>
              <p className="mt-1 font-semibold text-amber-300">
                {readiness.staleCount}
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-2.5">
              <p className="text-[11px] text-[#94A3B8]">Open High/Crit Risks</p>
              <p className="mt-1 font-semibold text-red-300">
                {readiness.openCriticalHighRisks}
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-2.5">
              <p className="text-[11px] text-[#94A3B8]">Critical Discovery Qs</p>
              <p className="mt-1 font-semibold text-[#F1F5F9]">
                {readiness.unresolvedCriticalQuestions}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Human Pre-Sales Baseline & User-Recorded Review Timer */}
      <div className="space-y-4 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
        <div className="flex flex-col gap-3 border-b border-[#1E2D45] pb-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              Human Pre-Sales Baseline &amp; Review Time
            </h2>
            <p className="text-xs text-[#94A3B8]">
              User-provided baseline hours and rates. Timer tracks user-recorded review time while manual override remains available.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-2 text-xs">
            <Clock className="h-3.5 w-3.5 text-blue-400" />
            <span className="text-[#94A3B8]">User-Recorded Review Time:</span>
            <strong className="font-mono text-[#F1F5F9]">
              {(accumulatedMinutes + sessionSeconds / 60).toFixed(1)} min
            </strong>
            {timerState === "idle" && (
              <button
                type="button"
                onClick={() => setTimerState("running")}
                className="inline-flex items-center gap-1 rounded bg-blue-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
              >
                <Play className="h-3 w-3" />
                Start Review Timer
              </button>
            )}
            {timerState === "running" && (
              <button
                type="button"
                onClick={handlePauseTimer}
                className="inline-flex items-center gap-1 rounded bg-amber-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-amber-700"
              >
                <Pause className="h-3 w-3" />
                Pause
              </button>
            )}
            {timerState === "paused" && (
              <button
                type="button"
                onClick={() => setTimerState("running")}
                className="inline-flex items-center gap-1 rounded bg-blue-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
              >
                <Play className="h-3 w-3" />
                Resume
              </button>
            )}
            {timerState !== "idle" && (
              <button
                type="button"
                onClick={handleStopAndSaveTimer}
                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
              >
                <Square className="h-3 w-3" />
                Stop &amp; Save
              </button>
            )}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">
              Manual Presales Hours
            </label>
            <input
              type="number"
              min={0}
              step="0.5"
              value={manualHoursInput}
              onChange={(e) => setManualHoursInput(e.target.value)}
              placeholder="e.g. 24"
              className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">
              Loaded Hourly Rate
            </label>
            <input
              type="number"
              min={0}
              step="1"
              value={loadedRateInput}
              onChange={(e) => setLoadedRateInput(e.target.value)}
              placeholder="e.g. 100"
              className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">
              Assisted Review Hours
            </label>
            <input
              type="number"
              min={0}
              step="0.25"
              value={assistedHoursInput}
              onChange={(e) => setAssistedHoursInput(e.target.value)}
              placeholder="e.g. 5"
              className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">
              Currency
            </label>
            <input
              type="text"
              value={currencyInput}
              onChange={(e) => setCurrencyInput(e.target.value)}
              className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              onClick={() => handleSaveBaseline()}
              disabled={savingBaseline}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Save Baseline
            </button>
          </div>
        </div>
      </div>

      {/* Project-Level AI Usage Totals */}
      <div className="space-y-4 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
        <div className="flex items-center gap-2 border-b border-[#1E2D45] pb-3">
          <Cpu className="h-4 w-4 text-purple-300" />
          <h2 className="text-sm font-semibold text-[#F1F5F9]">
            Project AI Usage &amp; Token Telemetry
          </h2>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 text-xs">
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[#94A3B8]">Total AI Events</p>
            <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
              {summary.totalCalls}
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              {summary.successfulCalls} ok • {summary.failedCalls} failed • {summary.cachedCalls} cached
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[#94A3B8]">Input / Output Tokens</p>
            <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
              {summary.inputTokens.toLocaleString()} / {summary.outputTokens.toLocaleString()}
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              Total: {summary.totalTokens.toLocaleString()}
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[#94A3B8]">Token Source Split</p>
            <p className="mt-1 text-sm font-semibold text-emerald-300">
              Provider: {summary.providerReportedTokens.toLocaleString()}
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              Est: {summary.estimatedTokens.toLocaleString()} • Unavail calls: {summary.unavailableCallsCount}
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[#94A3B8]">Total Model Cost</p>
            <p className="mt-1 text-base font-semibold text-emerald-300">
              {summary.modelCostAvailable
                ? formatModelCost(summary.totalModelCost, currency)
                : "Pricing not configured"}
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              Estimated from configured token pricing
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[#94A3B8]">AI Processing Time</p>
            <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
              {formatDurationMs(summary.totalElapsedMs)}
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              Avg real call:{" "}
              {summary.averageRealLatencyMs !== null
                ? formatDurationMs(summary.averageRealLatencyMs)
                : "—"}
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[#94A3B8]">Regenerations</p>
            <p className="mt-1 text-base font-semibold text-purple-300">
              {summary.regenerationCount}
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              Real calls: {summary.realCalls}
            </p>
          </div>
        </div>

        {/* Workflow Breakdown */}
        <div className="overflow-x-auto rounded-lg border border-[#1E2D45] bg-[#0D1526]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1E2D45] bg-[#111827] text-[#94A3B8]">
              <tr>
                <th className="px-3 py-2">Workflow</th>
                <th className="px-3 py-2">Real Calls</th>
                <th className="px-3 py-2">Cached</th>
                <th className="px-3 py-2">Failed</th>
                <th className="px-3 py-2">Tokens (In / Out / Total)</th>
                <th className="px-3 py-2">Avg Latency</th>
                <th className="px-3 py-2">Est. Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2D45]">
              {summary.byWorkflow.map((wf) => (
                <tr key={wf.workflow} className="hover:bg-[#1E2D45]/30">
                  <td className="px-3 py-2 font-medium text-[#F1F5F9]">
                    {wf.label}
                  </td>
                  <td className="px-3 py-2 text-[#94A3B8]">{wf.realCalls}</td>
                  <td className="px-3 py-2 text-[#94A3B8]">{wf.cachedCalls}</td>
                  <td className="px-3 py-2 text-red-300">{wf.failedCalls}</td>
                  <td className="px-3 py-2 text-[#94A3B8]">
                    {wf.inputTokens.toLocaleString()} / {wf.outputTokens.toLocaleString()} /{" "}
                    {wf.totalTokens.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-[#94A3B8]">
                    {wf.averageRealLatencyMs !== null
                      ? formatDurationMs(wf.averageRealLatencyMs)
                      : "—"}
                  </td>
                  <td className="px-3 py-2 text-emerald-300">
                    {wf.totalModelCost !== null
                      ? formatModelCost(wf.totalModelCost, currency)
                      : "Pricing not configured"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Proposal Per-Section Breakdown */}
        {summary.proposalSections.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">
              Proposal Section Usage Breakdown
            </h3>
            <div className="overflow-x-auto rounded-lg border border-[#1E2D45] bg-[#0D1526]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#1E2D45] bg-[#111827] text-[#94A3B8]">
                  <tr>
                    <th className="px-3 py-2">Section Key</th>
                    <th className="px-3 py-2">Real Calls</th>
                    <th className="px-3 py-2">Cached</th>
                    <th className="px-3 py-2">Regens</th>
                    <th className="px-3 py-2">Total Tokens</th>
                    <th className="px-3 py-2">Elapsed</th>
                    <th className="px-3 py-2">Est. Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2D45]">
                  {summary.proposalSections.map((ps) => (
                    <tr key={ps.sectionKey} className="hover:bg-[#1E2D45]/30">
                      <td className="px-3 py-2 font-mono text-[#F1F5F9]">
                        {ps.sectionKey}
                      </td>
                      <td className="px-3 py-2 text-[#94A3B8]">{ps.realCalls}</td>
                      <td className="px-3 py-2 text-[#94A3B8]">{ps.cachedCalls}</td>
                      <td className="px-3 py-2 text-purple-300">{ps.regenerations}</td>
                      <td className="px-3 py-2 text-[#94A3B8]">
                        {ps.totalTokens.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-[#94A3B8]">
                        {formatDurationMs(ps.totalElapsedMs)}
                      </td>
                      <td className="px-3 py-2 text-emerald-300">
                        {ps.totalModelCost !== null
                          ? formatModelCost(ps.totalModelCost, currency)
                          : "Pricing not configured"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Filterable Usage Event Detail Table */}
      <div className="space-y-3 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
        <div className="flex flex-col gap-3 border-b border-[#1E2D45] pb-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              AI Usage Event Audit Log ({filteredEvents.length})
            </h2>
            <p className="text-[11px] text-[#94A3B8]">
              Append-only telemetry. Prompts, source requirements, and raw model responses are never stored or displayed.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={filterWorkflow}
              onChange={(e) => setFilterWorkflow(e.target.value)}
              className="rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            >
              <option value="all">All Workflows</option>
              {(Object.keys(WORKFLOW_LABELS) as AiWorkflowName[]).map((wf) => (
                <option key={wf} value={wf}>
                  {WORKFLOW_LABELS[wf]}
                </option>
              ))}
            </select>

            <select
              value={filterResult}
              onChange={(e) => setFilterResult(e.target.value)}
              className="rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            >
              <option value="all">All Results</option>
              <option value="success">Success</option>
              <option value="error">Error</option>
            </select>

            <select
              value={filterCacheMode}
              onChange={(e) => setFilterCacheMode(e.target.value)}
              className="rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            >
              <option value="all">Real &amp; Cached</option>
              <option value="real">Real Model Calls Only</option>
              <option value="cached">Cached Responses Only</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-[#1E2D45] bg-[#0D1526]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1E2D45] bg-[#111827] text-[#94A3B8]">
              <tr>
                <th className="px-3 py-2">Timestamp</th>
                <th className="px-3 py-2">Workflow</th>
                <th className="px-3 py-2">Operation</th>
                <th className="px-3 py-2">Section</th>
                <th className="px-3 py-2">Model</th>
                <th className="px-3 py-2">Tokens</th>
                <th className="px-3 py-2">Latency</th>
                <th className="px-3 py-2">Result</th>
                <th className="px-3 py-2">Est. Cost</th>
                <th className="px-3 py-2">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2D45]">
              {filteredEvents.length === 0 ? (
                <tr>
                  <td
                    colSpan={10}
                    className="px-3 py-6 text-center text-[#94A3B8]"
                  >
                    No AI usage events match the current filters.
                  </td>
                </tr>
              ) : (
                filteredEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-[#1E2D45]/30">
                    <td className="whitespace-nowrap px-3 py-2 text-[#94A3B8]">
                      {new Date(ev.created_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 font-medium text-[#F1F5F9]">
                      {WORKFLOW_LABELS[ev.workflow] || ev.workflow}
                    </td>
                    <td className="px-3 py-2 text-[#94A3B8]">{ev.operation}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-[#94A3B8]">
                      {ev.section_key || "—"}
                    </td>
                    <td className="px-3 py-2 text-[#94A3B8]">{ev.model}</td>
                    <td className="px-3 py-2 text-[#94A3B8]">
                      {ev.total_tokens !== null
                        ? ev.total_tokens.toLocaleString()
                        : "—"}
                    </td>
                    <td className="px-3 py-2 text-[#94A3B8]">
                      {formatDurationMs(ev.elapsed_ms)}
                    </td>
                    <td className="px-3 py-2">
                      {ev.result === "success" ? (
                        <span className="rounded bg-emerald-900/20 px-2 py-0.5 text-[11px] text-emerald-300">
                          success
                        </span>
                      ) : (
                        <span className="rounded bg-red-900/20 px-2 py-0.5 text-[11px] text-red-300">
                          error ({ev.error_category || "UNEXPECTED"})
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-emerald-300">
                      {ev.cached
                        ? "$0.0000"
                        : ev.estimated_total_cost !== null
                        ? formatModelCost(ev.estimated_total_cost, currency)
                        : "Pricing not configured"}
                    </td>
                    <td className="px-3 py-2 text-[#94A3B8]">
                      {ev.cached ? "cached" : ev.usage_source}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
