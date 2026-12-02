"use client"

import React, { useMemo, useRef, useState } from "react"
import {
  Sparkles,
  RefreshCw,
  Check,
  X,
  Plus,
  Pencil,
  Trash2,
  Calendar,
  AlertTriangle,
  Info,
  ShieldCheck,
  ArrowRight,
  Milestone,
} from "lucide-react"
import { toast } from "sonner"
import type { Project, WBSComponent, BillingMilestone } from "@/lib/types"
import {
  computePhaseDateRange,
  type HighLevelSchedulePhase,
  type ScheduleRecommendationData,
} from "@/lib/ai-schedule-helpers"
import { saveHighLevelSchedule } from "@/lib/actions"

interface HighLevelSchedulePanelProps {
  project: Project
  initialSchedule: {
    phases: HighLevelSchedulePhase[]
    source: string | null
    updatedAt: string | null
  } | null
  wbsComponents: WBSComponent[]
  billingMilestones: BillingMilestone[]
}

const PHASE_BAR_COLORS = [
  "bg-blue-600",
  "bg-indigo-600",
  "bg-teal-600",
  "bg-emerald-600",
  "bg-amber-600",
  "bg-purple-600",
  "bg-sky-600",
]

function parseLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
}

export function HighLevelSchedulePanel({
  project,
  initialSchedule,
  wbsComponents,
  billingMilestones,
}: HighLevelSchedulePanelProps) {
  const [phases, setPhases] = useState<HighLevelSchedulePhase[]>(
    initialSchedule?.phases ?? []
  )
  const [scheduleSource, setScheduleSource] = useState<"manual" | "ai">(
    initialSchedule?.source === "ai" ? "ai" : "manual"
  )
  const [saving, setSaving] = useState(false)

  // AI Recommendation state (human-in-the-loop: never auto-committed)
  const [aiRecommendation, setAiRecommendation] =
    useState<ScheduleRecommendationData | null>(null)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)
  const [pausedReason, setPausedReason] = useState<string | null>(null)
  const inFlightRef = useRef(false)

  // Manual phase editor state
  const [editingPhaseId, setEditingPhaseId] = useState<string | null>(null)
  const [draftPhase, setDraftPhase] = useState<HighLevelSchedulePhase | null>(null)

  const durationUnit: "weeks" | "months" =
    project.timeline_duration_unit === "months" ? "months" : "weeks"

  const authoritativeDuration = useMemo(() => {
    if (project.timeline_duration_value && project.timeline_duration_value > 0) {
      return Math.round(project.timeline_duration_value)
    }
    const maxEnd = phases.reduce((max, p) => Math.max(max, p.endPeriod), 0)
    return Math.max(1, maxEnd || 12)
  }, [project.timeline_duration_value, phases])

  const tentativeStartDate = project.timeline_start || null

  const wbsById = useMemo(() => {
    const map = new Map<string, WBSComponent>()
    for (const w of wbsComponents) {
      map.set(w.id, w)
    }
    return map
  }, [wbsComponents])

  const persistPhases = async (
    nextPhases: HighLevelSchedulePhase[],
    nextSource: "manual" | "ai",
    successMsg?: string
  ) => {
    setSaving(true)
    try {
      const res = await saveHighLevelSchedule(project.id, nextPhases, nextSource)
      if (!res.success) {
        toast.error("Failed to save delivery schedule")
        return false
      }
      setPhases(nextPhases)
      setScheduleSource(nextSource)
      if (successMsg) toast.success(successMsg)
      return true
    } catch {
      toast.error("Failed to save delivery schedule")
      return false
    } finally {
      setSaving(false)
    }
  }

  const handleGenerateAiSchedule = async (regenerate = false) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setAiLoading(true)
    setAiError(null)
    setPausedReason(null)

    try {
      const response = await fetch(`/api/projects/${project.id}/ai-recommend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab: "schedule", regenerate }),
      })

      const json = await response.json().catch(() => null)

      if (!response.ok) {
        setAiError(
          json?.error || "Unable to generate schedule recommendation right now."
        )
        return
      }

      if (json?.status === "paused") {
        setPausedReason(
          json.reason ||
            "Additional estimate configuration is required before generating a schedule."
        )
        return
      }

      if (json?.status === "ready" && json.data) {
        setAiRecommendation(json.data as ScheduleRecommendationData)
      } else {
        setAiError("Schedule recommendation could not be processed.")
      }
    } catch {
      setAiError("Network connection failed while requesting schedule recommendation.")
    } finally {
      setAiLoading(false)
      inFlightRef.current = false
    }
  }

  const handleApplyAiSchedule = async () => {
    if (!aiRecommendation) return
    const ok = await persistPhases(
      aiRecommendation.phases,
      "ai",
      "AI delivery schedule applied"
    )
    if (ok) {
      setAiRecommendation(null)
    }
  }

  const handleKeepCurrentSchedule = () => {
    setAiRecommendation(null)
  }

  const startEditingPhase = (phase: HighLevelSchedulePhase) => {
    setEditingPhaseId(phase.id)
    setDraftPhase({
      ...phase,
      wbsComponentIds: [...phase.wbsComponentIds],
      deliverables: [...phase.deliverables],
      dependencies: [...phase.dependencies],
      customerResponsibilities: [...phase.customerResponsibilities],
    })
  }

  const handleAddPhase = () => {
    const nextIndex = phases.length + 1
    const newPhase: HighLevelSchedulePhase = {
      id: `phase-${Date.now()}`,
      name: `Phase ${nextIndex}: Delivery Stream`,
      objective: "Define phase objective and key delivery outcomes.",
      startPeriod: 1,
      endPeriod: Math.min(authoritativeDuration, 2),
      periodUnit: durationUnit,
      wbsComponentIds: [],
      deliverables: ["Phase deliverable"],
      dependencies: [],
      customerResponsibilities: [],
      acceptanceGate: "Stakeholder sign-off on phase deliverables.",
    }
    setEditingPhaseId(newPhase.id)
    setDraftPhase(newPhase)
  }

  const handleSaveDraftPhase = async () => {
    if (!draftPhase) return
    const clampedStart = Math.max(
      1,
      Math.min(authoritativeDuration, Math.round(draftPhase.startPeriod || 1))
    )
    const clampedEnd = Math.max(
      clampedStart,
      Math.min(authoritativeDuration, Math.round(draftPhase.endPeriod || clampedStart))
    )

    const cleanPhase: HighLevelSchedulePhase = {
      ...draftPhase,
      name: draftPhase.name.trim() || "Untitled Phase",
      objective: draftPhase.objective.trim(),
      startPeriod: clampedStart,
      endPeriod: clampedEnd,
      periodUnit: durationUnit,
      acceptanceGate: draftPhase.acceptanceGate.trim(),
    }

    const exists = phases.some((p) => p.id === cleanPhase.id)
    const nextPhases = exists
      ? phases.map((p) => (p.id === cleanPhase.id ? cleanPhase : p))
      : [...phases, cleanPhase]

    const ok = await persistPhases(nextPhases, "manual", "Schedule phase saved")
    if (ok) {
      setEditingPhaseId(null)
      setDraftPhase(null)
    }
  }

  const handleDeletePhase = async (phaseId: string) => {
    const nextPhases = phases.filter((p) => p.id !== phaseId)
    await persistPhases(nextPhases, "manual", "Schedule phase removed")
    if (editingPhaseId === phaseId) {
      setEditingPhaseId(null)
      setDraftPhase(null)
    }
  }

  const periodTicks = useMemo(() => {
    const count = Math.max(1, authoritativeDuration)
    return Array.from({ length: count }, (_, i) => i + 1)
  }, [authoritativeDuration])

  return (
    <div className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 md:flex-row md:items-start md:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <Calendar className="h-5 w-5 text-blue-600" />
            <h2 className="text-lg font-semibold text-slate-900">
              Preliminary Delivery Schedule
            </h2>
            {phases.length > 0 && (
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  scheduleSource === "ai"
                    ? "bg-purple-50 text-purple-700 border border-purple-200"
                    : "bg-slate-100 text-slate-700 border border-slate-200"
                }`}
              >
                {scheduleSource === "ai" ? "AI Suggested (Accepted)" : "Manual"}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Dates are tentative and subject to confirmation during project mobilization.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <span>
              Authoritative Duration:{" "}
              <strong className="text-slate-900">
                {authoritativeDuration} {durationUnit}
              </strong>
            </span>
            <span>•</span>
            <span>
              Start Date:{" "}
              <strong className="text-slate-900">
                {tentativeStartDate || "Not set (showing relative periods)"}
              </strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleGenerateAiSchedule(false)}
            disabled={aiLoading || saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-purple-700 disabled:opacity-50"
          >
            {aiLoading ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {aiLoading ? "Generating..." : "Generate AI Schedule"}
          </button>
          <button
            type="button"
            onClick={handleAddPhase}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Phase
          </button>
        </div>
      </div>

      {/* Paused Info */}
      {pausedReason && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div>
            <p className="font-medium">Schedule AI Paused</p>
            <p className="mt-0.5 text-amber-800">{pausedReason}</p>
          </div>
        </div>
      )}

      {/* Sanitized Error Card (preserves existing schedule & manual controls) */}
      {aiError && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-900">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
            <div>
              <p className="font-medium">AI Schedule Generation Failed</p>
              <p className="mt-0.5 text-red-800">{aiError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleGenerateAiSchedule(true)}
            disabled={aiLoading}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
        </div>
      )}

      {/* Pending AI Recommendation Review Card (never auto-committed) */}
      {aiRecommendation && (
        <div className="space-y-4 rounded-xl border-2 border-purple-200 bg-purple-50/50 p-5">
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2.5 py-0.5 text-xs font-semibold text-purple-800">
                  <Sparkles className="h-3 w-3" />
                  AI Suggestion
                </span>
                <span className="text-xs text-slate-600">
                  {aiRecommendation.phases.length} phases •{" "}
                  {aiRecommendation.totalDurationValue}{" "}
                  {aiRecommendation.durationUnit}
                </span>
              </div>
              <p className="mt-2 text-sm text-slate-800">
                {aiRecommendation.summary}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleApplyAiSchedule}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                Apply AI Schedule
              </button>
              <button
                type="button"
                onClick={() => handleGenerateAiSchedule(true)}
                disabled={aiLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-purple-300 bg-white px-3 py-1.5 text-xs font-medium text-purple-700 hover:bg-purple-50 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Regenerate
              </button>
              <button
                type="button"
                onClick={handleKeepCurrentSchedule}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <X className="h-3.5 w-3.5" />
                Keep Current Schedule
              </button>
            </div>
          </div>

          <div className="grid gap-2 md:grid-cols-2">
            {aiRecommendation.phases.map((phase) => {
              const range = computePhaseDateRange(
                phase.startPeriod,
                phase.endPeriod,
                phase.periodUnit || aiRecommendation.durationUnit,
                tentativeStartDate
              )
              return (
                <div
                  key={phase.id}
                  className="rounded-lg border border-purple-200 bg-white p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {phase.name}
                    </span>
                    <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                      {range.relativeLabel}
                    </span>
                  </div>
                  {range.calendarLabel && (
                    <p className="mt-0.5 text-[11px] text-purple-700">
                      Tentative: {range.calendarLabel}
                    </p>
                  )}
                  <p className="mt-1 text-slate-600">{phase.objective}</p>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Horizontal Proportional Timeline Bar Visualization */}
      {phases.length > 0 ? (
        <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
              Delivery Timeline ({authoritativeDuration} {durationUnit})
            </h3>
            <span className="text-[11px] text-slate-500">
              {tentativeStartDate
                ? `Tentative start: ${tentativeStartDate}`
                : "Relative period view"}
            </span>
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[640px] space-y-2">
              {/* Scale Header */}
              <div className="grid grid-cols-[200px_1fr] items-center gap-3 text-[10px] font-medium text-slate-500">
                <div>Phase</div>
                <div
                  className="grid border-b border-slate-200 pb-1"
                  style={{
                    gridTemplateColumns: `repeat(${authoritativeDuration}, minmax(0, 1fr))`,
                  }}
                >
                  {periodTicks.map((tick) => (
                    <div key={tick} className="text-center">
                      {durationUnit === "months" ? `M${tick}` : `W${tick}`}
                    </div>
                  ))}
                </div>
              </div>

              {/* Bars */}
              {phases.map((phase, idx) => {
                const start = Math.max(1, Math.min(authoritativeDuration, phase.startPeriod))
                const end = Math.max(start, Math.min(authoritativeDuration, phase.endPeriod))
                const leftPct = ((start - 1) / authoritativeDuration) * 100
                const widthPct = ((end - start + 1) / authoritativeDuration) * 100
                const colorClass = PHASE_BAR_COLORS[idx % PHASE_BAR_COLORS.length]
                const range = computePhaseDateRange(
                  start,
                  end,
                  phase.periodUnit || durationUnit,
                  tentativeStartDate
                )

                return (
                  <div
                    key={phase.id}
                    className="grid grid-cols-[200px_1fr] items-center gap-3"
                  >
                    <div className="truncate text-xs font-medium text-slate-800">
                      {phase.name}
                    </div>
                    <div className="relative h-7 rounded bg-slate-200/70">
                      <div
                        className={`absolute top-1 bottom-1 flex items-center justify-center overflow-hidden rounded px-2 text-[11px] font-medium text-white shadow-sm ${colorClass}`}
                        style={{
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                        }}
                        title={
                          range.calendarLabel
                            ? `${phase.name}: ${range.relativeLabel} (${range.calendarLabel})`
                            : `${phase.name}: ${range.relativeLabel}`
                        }
                      >
                        <span className="truncate">
                          {range.calendarLabel
                            ? `${range.relativeLabel} • ${range.calendarLabel}`
                            : range.relativeLabel}
                        </span>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-8 text-center">
          <Calendar className="mx-auto h-8 w-8 text-slate-400" />
          <p className="mt-2 text-sm font-medium text-slate-800">
            No high-level delivery phases defined yet
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Generate an AI-recommended schedule from your accepted WBS, resources, and
            risks, or add phases manually.
          </p>
        </div>
      )}

      {/* Display-Only Commercial Milestones Alignment Strip */}
      {billingMilestones.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Milestone className="h-4 w-4 text-emerald-600" />
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                Commercial Milestones (Read-Only Alignment)
              </h3>
            </div>
            <span className="text-[11px] text-slate-500">
              Managed in Commercials tab
            </span>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {billingMilestones.map((m) => (
              <div
                key={m.id}
                className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-900">{m.title}</span>
                  <span className="font-semibold text-emerald-700">
                    {m.percentage}%
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                  <span>{m.trigger_type || "custom"}</span>
                  {typeof m.amount === "number" && (
                    <span>${Math.round(m.amount).toLocaleString()}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Inline Phase Editor Modal/Drawer */}
      {draftPhase && editingPhaseId === draftPhase.id && (
        <div className="space-y-4 rounded-xl border border-blue-300 bg-blue-50/40 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Edit Delivery Phase
            </h3>
            <button
              type="button"
              onClick={() => {
                setEditingPhaseId(null)
                setDraftPhase(null)
              }}
              className="text-xs text-slate-500 hover:text-slate-700"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="md:col-span-1">
              <label className="block text-xs font-medium text-slate-700">
                Phase Name
              </label>
              <input
                type="text"
                value={draftPhase.name}
                onChange={(e) =>
                  setDraftPhase({ ...draftPhase, name: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Start ({durationUnit === "months" ? "Month" : "Week"})
              </label>
              <input
                type="number"
                min={1}
                max={authoritativeDuration}
                value={draftPhase.startPeriod}
                onChange={(e) =>
                  setDraftPhase({
                    ...draftPhase,
                    startPeriod: Number(e.target.value) || 1,
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                End ({durationUnit === "months" ? "Month" : "Week"})
              </label>
              <input
                type="number"
                min={1}
                max={authoritativeDuration}
                value={draftPhase.endPeriod}
                onChange={(e) =>
                  setDraftPhase({
                    ...draftPhase,
                    endPeriod: Number(e.target.value) || 1,
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Objective
            </label>
            <textarea
              rows={2}
              value={draftPhase.objective}
              onChange={(e) =>
                setDraftPhase({ ...draftPhase, objective: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
            />
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Deliverables (one per line)
              </label>
              <textarea
                rows={3}
                value={draftPhase.deliverables.join("\n")}
                onChange={(e) =>
                  setDraftPhase({
                    ...draftPhase,
                    deliverables: parseLines(e.target.value),
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Dependencies (one per line)
              </label>
              <textarea
                rows={3}
                value={draftPhase.dependencies.join("\n")}
                onChange={(e) =>
                  setDraftPhase({
                    ...draftPhase,
                    dependencies: parseLines(e.target.value),
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Customer Responsibilities (one per line)
              </label>
              <textarea
                rows={3}
                value={draftPhase.customerResponsibilities.join("\n")}
                onChange={(e) =>
                  setDraftPhase({
                    ...draftPhase,
                    customerResponsibilities: parseLines(e.target.value),
                  })
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Acceptance Gate
            </label>
            <input
              type="text"
              value={draftPhase.acceptanceGate}
              onChange={(e) =>
                setDraftPhase({ ...draftPhase, acceptanceGate: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
            />
          </div>

          {wbsComponents.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Mapped WBS Components
              </label>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {wbsComponents.map((wbs) => {
                  const selected = draftPhase.wbsComponentIds.includes(wbs.id)
                  return (
                    <button
                      key={wbs.id}
                      type="button"
                      onClick={() => {
                        const nextIds = selected
                          ? draftPhase.wbsComponentIds.filter((id) => id !== wbs.id)
                          : [...draftPhase.wbsComponentIds, wbs.id]
                        setDraftPhase({ ...draftPhase, wbsComponentIds: nextIds })
                      }}
                      className={`rounded-md border px-2.5 py-1 text-xs ${
                        selected
                          ? "border-blue-500 bg-blue-100 text-blue-900 font-medium"
                          : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {wbs.component_name}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={handleSaveDraftPhase}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Save Phase
            </button>
          </div>
        </div>
      )}

      {/* Detailed Phase List with Requirement -> WBS -> Phase Traceability */}
      {phases.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
            Phase Breakdown &amp; Traceability
          </h3>
          <div className="space-y-3">
            {phases.map((phase) => {
              const range = computePhaseDateRange(
                phase.startPeriod,
                phase.endPeriod,
                phase.periodUnit || durationUnit,
                tentativeStartDate
              )

              return (
                <div
                  key={phase.id}
                  className="rounded-lg border border-slate-200 bg-white p-4 transition-colors hover:border-slate-300"
                >
                  <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-semibold text-slate-900">
                          {phase.name}
                        </h4>
                        <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                          {range.relativeLabel}
                        </span>
                        {range.calendarLabel && (
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                            {range.calendarLabel}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-600">
                        {phase.objective}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => startEditingPhase(phase)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePhase(phase.id)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* Requirement -> WBS -> Phase Traceability */}
                  {phase.wbsComponentIds.length > 0 && (
                    <div className="mt-3 rounded-md bg-slate-50 p-2.5">
                      <p className="text-[11px] font-medium text-slate-600">
                        Scope Traceability (Requirement → WBS → Phase)
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        {phase.wbsComponentIds.map((wbsId) => {
                          const wbs = wbsById.get(wbsId)
                          if (!wbs) return null
                          const reqIds = Array.isArray(wbs.source_requirement_ids)
                            ? wbs.source_requirement_ids
                            : []
                          return (
                            <div
                              key={wbsId}
                              className="inline-flex flex-wrap items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700"
                            >
                              {reqIds.length > 0 && (
                                <>
                                  <span className="font-mono font-semibold text-indigo-700">
                                    {reqIds.join(", ")}
                                  </span>
                                  <ArrowRight className="h-3 w-3 text-slate-400" />
                                </>
                              )}
                              <span className="font-medium text-slate-900">
                                {wbs.component_name}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {/* Details grid */}
                  <div className="mt-3 grid gap-3 text-xs md:grid-cols-3">
                    <div>
                      <p className="font-medium text-slate-700">Deliverables</p>
                      {phase.deliverables.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-600">
                          {phase.deliverables.map((d, i) => (
                            <li key={i}>{d}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-slate-400">None specified</p>
                      )}
                    </div>

                    <div>
                      <p className="font-medium text-slate-700">Dependencies</p>
                      {phase.dependencies.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-600">
                          {phase.dependencies.map((d, i) => (
                            <li key={i}>{d}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-slate-400">None specified</p>
                      )}
                    </div>

                    <div>
                      <p className="font-medium text-slate-700">
                        Customer Responsibilities
                      </p>
                      {phase.customerResponsibilities.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-600">
                          {phase.customerResponsibilities.map((c, i) => (
                            <li key={i}>{c}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-slate-400">None specified</p>
                      )}
                    </div>
                  </div>

                  {phase.acceptanceGate && (
                    <div className="mt-3 flex items-center gap-1.5 border-t border-slate-100 pt-2.5 text-xs text-slate-700">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      <span className="font-medium">Acceptance Gate:</span>
                      <span>{phase.acceptanceGate}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
