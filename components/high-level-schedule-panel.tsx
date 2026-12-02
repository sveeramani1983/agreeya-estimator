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
    <div className="space-y-6 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-[#1E2D45] pb-4 md:flex-row md:items-start md:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <Calendar className="h-5 w-5 text-blue-400" />
            <h2 className="text-lg font-semibold text-[#F1F5F9]">
              Preliminary Delivery Schedule
            </h2>
            {phases.length > 0 && (
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  scheduleSource === "ai"
                    ? "border border-purple-500/30 bg-purple-900/20 text-purple-300"
                    : "border border-[#1E2D45] bg-[#1E2D45] text-[#94A3B8]"
                }`}
              >
                {scheduleSource === "ai" ? "AI Suggested (Accepted)" : "Manual"}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Dates are tentative and subject to confirmation during project mobilization.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[#94A3B8]">
            <span>
              Authoritative Duration:{" "}
              <strong className="text-[#F1F5F9]">
                {authoritativeDuration} {durationUnit}
              </strong>
            </span>
            <span>•</span>
            <span>
              Start Date:{" "}
              <strong className="text-[#F1F5F9]">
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
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Phase
          </button>
        </div>
      </div>

      {/* Paused Info */}
      {pausedReason && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-800/50 bg-amber-900/20 p-4 text-xs text-amber-300">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <p className="font-medium">Schedule AI Paused</p>
            <p className="mt-0.5 opacity-90">{pausedReason}</p>
          </div>
        </div>
      )}

      {/* Sanitized Error Card (preserves existing schedule & manual controls) */}
      {aiError && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-red-800 bg-red-900/20 p-4 text-xs text-red-300">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <div>
              <p className="font-medium">AI Schedule Generation Failed</p>
              <p className="mt-0.5 opacity-90">{aiError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleGenerateAiSchedule(true)}
            disabled={aiLoading}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-red-800 bg-[#111827] px-2.5 py-1.5 text-xs font-medium text-red-300 hover:bg-red-900/30"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
        </div>
      )}

      {/* Pending AI Recommendation Review Card (never auto-committed) */}
      {aiRecommendation && (
        <div className="space-y-4 rounded-xl border-2 border-purple-500/40 bg-purple-900/10 p-5">
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/30 bg-purple-900/20 px-2.5 py-0.5 text-xs font-semibold text-purple-300">
                  <Sparkles className="h-3 w-3" />
                  AI Suggestion
                </span>
                <span className="text-xs text-[#94A3B8]">
                  {aiRecommendation.phases.length} phases •{" "}
                  {aiRecommendation.totalDurationValue}{" "}
                  {aiRecommendation.durationUnit}
                </span>
              </div>
              <p className="mt-2 text-sm text-[#F1F5F9]">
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/40 bg-[#111827] px-3 py-1.5 text-xs font-medium text-purple-300 hover:bg-purple-900/20 disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Regenerate
              </button>
              <button
                type="button"
                onClick={handleKeepCurrentSchedule}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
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
                  className="rounded-lg border border-[#1E2D45] bg-[#111827] p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#F1F5F9]">
                      {phase.name}
                    </span>
                    <span className="shrink-0 rounded bg-[#1E2D45] px-2 py-0.5 text-[11px] font-medium text-[#F1F5F9]">
                      {range.relativeLabel}
                    </span>
                  </div>
                  {range.calendarLabel && (
                    <p className="mt-0.5 text-[11px] text-purple-300">
                      Tentative: {range.calendarLabel}
                    </p>
                  )}
                  <p className="mt-1 text-[#94A3B8]">{phase.objective}</p>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Horizontal Proportional Timeline Bar Visualization */}
      {phases.length > 0 ? (
        <div className="space-y-3 rounded-lg border border-[#1E2D45] bg-[#0D1526] p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">
              Delivery Timeline ({authoritativeDuration} {durationUnit})
            </h3>
            <span className="text-[11px] text-[#94A3B8]">
              {tentativeStartDate
                ? `Tentative start: ${tentativeStartDate}`
                : "Relative period view"}
            </span>
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[640px] space-y-2">
              {/* Scale Header */}
              <div className="grid grid-cols-[200px_1fr] items-center gap-3 text-[10px] font-medium text-[#94A3B8]">
                <div>Phase</div>
                <div
                  className="grid border-b border-[#1E2D45] pb-1"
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
                    <div className="truncate text-xs font-medium text-[#F1F5F9]">
                      {phase.name}
                    </div>
                    <div className="relative h-7 rounded bg-[#1E2D45]/50">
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
        <div className="rounded-lg border border-dashed border-[#1E2D45] bg-[#0D1526]/50 p-8 text-center">
          <Calendar className="mx-auto h-8 w-8 text-[#94A3B8]" />
          <p className="mt-2 text-sm font-medium text-[#F1F5F9]">
            No high-level delivery phases defined yet
          </p>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Generate an AI-recommended schedule from your accepted WBS, resources, and
            risks, or add phases manually.
          </p>
        </div>
      )}

      {/* Display-Only Commercial Milestones Alignment Strip */}
      {billingMilestones.length > 0 && (
        <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Milestone className="h-4 w-4 text-emerald-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#F1F5F9]">
                Commercial Milestones (Read-Only Alignment)
              </h3>
            </div>
            <span className="text-[11px] text-[#94A3B8]">
              Managed in Commercials tab
            </span>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {billingMilestones.map((m) => (
              <div
                key={m.id}
                className="rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#F1F5F9]">{m.title}</span>
                  <span className="font-semibold text-emerald-300">
                    {m.percentage}%
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-[#94A3B8]">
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

      {/* Inline Phase Editor */}
      {draftPhase && editingPhaseId === draftPhase.id && (
        <div className="space-y-4 rounded-xl border border-blue-500/40 bg-blue-900/10 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#F1F5F9]">
              Edit Delivery Phase
            </h3>
            <button
              type="button"
              onClick={() => {
                setEditingPhaseId(null)
                setDraftPhase(null)
              }}
              className="text-xs text-[#94A3B8] hover:text-[#F1F5F9]"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="md:col-span-1">
              <label className="block text-xs font-medium text-[#94A3B8]">
                Phase Name
              </label>
              <input
                type="text"
                value={draftPhase.name}
                onChange={(e) =>
                  setDraftPhase({ ...draftPhase, name: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#94A3B8]">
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
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#94A3B8]">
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
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#94A3B8]">
              Objective
            </label>
            <textarea
              rows={2}
              value={draftPhase.objective}
              onChange={(e) =>
                setDraftPhase({ ...draftPhase, objective: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
            />
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-[#94A3B8]">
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
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#94A3B8]">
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
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#94A3B8]">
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
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#94A3B8]">
              Acceptance Gate
            </label>
            <input
              type="text"
              value={draftPhase.acceptanceGate}
              onChange={(e) =>
                setDraftPhase({ ...draftPhase, acceptanceGate: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
            />
          </div>

          {wbsComponents.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-[#94A3B8]">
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
                          ? "border-blue-500 bg-blue-900/20 font-medium text-blue-300"
                          : "border-[#1E2D45] bg-[#111827] text-[#94A3B8] hover:bg-[#1E2D45]"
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
          <h3 className="text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">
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
                  className="rounded-lg border border-[#1E2D45] bg-[#0D1526]/50 p-4 transition-colors hover:bg-[#162032]"
                >
                  <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-semibold text-[#F1F5F9]">
                          {phase.name}
                        </h4>
                        <span className="rounded bg-blue-900/20 px-2 py-0.5 text-xs font-medium text-blue-300">
                          {range.relativeLabel}
                        </span>
                        {range.calendarLabel && (
                          <span className="rounded bg-[#1E2D45] px-2 py-0.5 text-xs text-[#94A3B8]">
                            {range.calendarLabel}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-[#94A3B8]">
                        {phase.objective}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => startEditingPhase(phase)}
                        className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#111827] px-2 py-1 text-xs text-[#94A3B8] hover:bg-[#1E2D45] hover:text-[#F1F5F9]"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePhase(phase.id)}
                        className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#111827] px-2 py-1 text-xs text-red-400 hover:bg-red-900/20"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* Requirement -> WBS -> Phase Traceability */}
                  {phase.wbsComponentIds.length > 0 && (
                    <div className="mt-3 rounded-md border border-[#1E2D45] bg-[#111827] p-2.5">
                      <p className="text-[11px] font-medium text-[#94A3B8]">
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
                              className="inline-flex flex-wrap items-center gap-1 rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-1 text-[11px] text-[#94A3B8]"
                            >
                              {reqIds.length > 0 && (
                                <>
                                  <span className="font-mono font-semibold text-blue-300">
                                    {reqIds.join(", ")}
                                  </span>
                                  <ArrowRight className="h-3 w-3 text-[#94A3B8]" />
                                </>
                              )}
                              <span className="font-medium text-[#F1F5F9]">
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
                      <p className="font-medium text-[#F1F5F9]">Deliverables</p>
                      {phase.deliverables.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[#94A3B8]">
                          {phase.deliverables.map((d, i) => (
                            <li key={i}>{d}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-[#94A3B8]/70">None specified</p>
                      )}
                    </div>

                    <div>
                      <p className="font-medium text-[#F1F5F9]">Dependencies</p>
                      {phase.dependencies.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[#94A3B8]">
                          {phase.dependencies.map((d, i) => (
                            <li key={i}>{d}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-[#94A3B8]/70">None specified</p>
                      )}
                    </div>

                    <div>
                      <p className="font-medium text-[#F1F5F9]">
                        Customer Responsibilities
                      </p>
                      {phase.customerResponsibilities.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[#94A3B8]">
                          {phase.customerResponsibilities.map((c, i) => (
                            <li key={i}>{c}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-[#94A3B8]/70">None specified</p>
                      )}
                    </div>
                  </div>

                  {phase.acceptanceGate && (
                    <div className="mt-3 flex items-center gap-1.5 border-t border-[#1E2D45] pt-2.5 text-xs text-[#94A3B8]">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <span className="font-medium text-[#F1F5F9]">
                        Acceptance Gate:
                      </span>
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
