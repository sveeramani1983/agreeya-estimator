"use client"

import React, { useMemo, useRef, useState } from "react"
import {
  Sparkles,
  RefreshCw,
  Pencil,
  Check,
  CheckCircle2,
  Eye,
  FileText,
  AlertTriangle,
  Clock,
  ShieldCheck,
  Calendar,
  DollarSign,
  X,
} from "lucide-react"
import { toast } from "sonner"
import {
  buildProposalPreview,
  buildProposalSectionViews,
  computeProposalReadiness,
  getBatchTargetSections,
  PROPOSAL_SECTION_DEFINITIONS,
  runProposalDraftBatch,
  type BatchGenerationItemResult,
  type BatchGenerationSummary,
  type ProposalSectionRecord,
  type ProposalSectionStatus,
  type ProposalSectionView,
  type ProposalSourceSnapshot,
} from "@/lib/proposal-helpers"
import { computePhaseDateRange } from "@/lib/ai-schedule-helpers"
import { saveProposalSection } from "@/lib/actions"

interface ProposalWorkspaceProps {
  projectId: string
  initialRecords: ProposalSectionRecord[]
  snapshot: ProposalSourceSnapshot
}

function StatusBadge({
  status,
  hasHumanEdits,
}: {
  status: ProposalSectionStatus
  hasHumanEdits?: boolean
}) {
  const badgeMap: Record<
    ProposalSectionStatus,
    { label: string; className: string }
  > = {
    not_generated: {
      label: "Not Generated",
      className: "border border-[#1E2D45] bg-[#1E2D45] text-[#94A3B8]",
    },
    ai_draft: {
      label: "AI Draft",
      className: "border border-purple-500/30 bg-purple-900/20 text-purple-300",
    },
    reviewed: {
      label: "Reviewed",
      className: "border border-blue-500/30 bg-blue-900/20 text-blue-300",
    },
    approved: {
      label: "Approved",
      className: "border border-emerald-500/30 bg-emerald-900/20 text-emerald-300",
    },
    stale: {
      label: "Stale – source estimate changed",
      className: "border border-amber-800/50 bg-amber-900/20 text-amber-300",
    },
  }

  const cfg = badgeMap[status] || badgeMap.not_generated

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${cfg.className}`}
      >
        {cfg.label}
      </span>
      {hasHumanEdits && (
        <span className="inline-flex items-center rounded-full border border-blue-500/30 bg-blue-900/20 px-2 py-0.5 text-[11px] font-medium text-blue-300">
          Human Edited
        </span>
      )}
    </span>
  )
}

export function ProposalWorkspace({
  projectId,
  initialRecords,
  snapshot,
}: ProposalWorkspaceProps) {
  const [records, setRecords] = useState<ProposalSectionRecord[]>(initialRecords)
  const [activeKey, setActiveKey] = useState<string>(
    PROPOSAL_SECTION_DEFINITIONS[0].key
  )
  const [viewMode, setViewMode] = useState<"editor" | "preview">("editor")

  // Generation state per section
  const [generatingKey, setGeneratingKey] = useState<string | null>(null)
  const [sectionErrors, setSectionErrors] = useState<Record<string, string>>({})
  const [confirmRegenerateKey, setConfirmRegenerateKey] = useState<string | null>(
    null
  )
  const inFlightRef = useRef(false)
  const batchInFlightRef = useRef(false)

  // Batch "Generate Proposal Draft" state
  const [batchGenerating, setBatchGenerating] = useState(false)
  const [batchProgress, setBatchProgress] = useState<{
    completedCount: number
    totalCount: number
    currentSectionTitle: string
  } | null>(null)
  const [batchSummary, setBatchSummary] =
    useState<BatchGenerationSummary | null>(null)

  // Editing state
  const [isEditing, setIsEditing] = useState(false)
  const [draftEditText, setDraftEditText] = useState("")
  const [saving, setSaving] = useState(false)

  const sections = useMemo(
    () => buildProposalSectionViews(records, snapshot),
    [records, snapshot]
  )

  const readiness = useMemo(
    () => computeProposalReadiness(sections, snapshot),
    [sections, snapshot]
  )

  const preview = useMemo(
    () => buildProposalPreview(sections, snapshot),
    [sections, snapshot]
  )

  const activeSection: ProposalSectionView =
    sections.find((s) => s.sectionKey === activeKey) || sections[0]
  const activeDef =
    PROPOSAL_SECTION_DEFINITIONS.find((d) => d.key === activeSection.sectionKey) ||
    PROPOSAL_SECTION_DEFINITIONS[0]
  const batchTargets = useMemo(
    () => getBatchTargetSections(sections),
    [sections]
  )

  const upsertLocalRecord = (
    sectionKey: string,
    patch: Partial<ProposalSectionRecord>
  ) => {
    setRecords((prev) => {
      const idx = prev.findIndex((r) => r.section_key === sectionKey)
      const def = PROPOSAL_SECTION_DEFINITIONS.find((d) => d.key === sectionKey)!
      if (idx === -1) {
        const created: ProposalSectionRecord = {
          id: `local-${sectionKey}`,
          project_id: projectId,
          section_key: sectionKey,
          title: def.title,
          sort_order: def.sortOrder,
          generated_text: null,
          edited_text: null,
          status: "not_generated",
          context_hash: null,
          grounding_json: "[]",
          generated_at: null,
          edited_at: null,
          updated_at: new Date().toISOString(),
          ...patch,
        }
        return [...prev, created]
      }
      const next = [...prev]
      next[idx] = { ...next[idx], ...patch, updated_at: new Date().toISOString() }
      return next
    })
  }

  const handleGenerateSection = async (
    sectionKey: string,
    regenerate = false
  ) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setGeneratingKey(sectionKey)
    setConfirmRegenerateKey(null)
    setSectionErrors((prev) => {
      const next = { ...prev }
      delete next[sectionKey]
      return next
    })

    try {
      const res = await fetch(`/api/projects/${projectId}/proposal/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sectionKey, regenerate }),
      })

      const json = await res.json().catch(() => null)
      if (!res.ok || json?.status !== "ready") {
        const msg =
          json?.error || "Unable to generate proposal section right now."
        setSectionErrors((prev) => ({ ...prev, [sectionKey]: msg }))
        return
      }

      upsertLocalRecord(sectionKey, {
        generated_text: json.content,
        status: "ai_draft",
        context_hash: json.contextHash,
        grounding_json: JSON.stringify(json.groundingRefs || []),
        generated_at: new Date().toISOString(),
      })
      toast.success(
        json.cached ? "Loaded up-to-date AI draft" : "Proposal section drafted"
      )
    } catch {
      setSectionErrors((prev) => ({
        ...prev,
        [sectionKey]: "Network connection failed. Please try again.",
      }))
    } finally {
      setGeneratingKey(null)
      inFlightRef.current = false
    }
  }

  const handleGenerateProposalDraft = async () => {
    if (batchInFlightRef.current || inFlightRef.current) return
    const targets = getBatchTargetSections(sections)
    if (targets.length === 0) {
      toast.info("All sections are already drafted or edited.")
      return
    }

    batchInFlightRef.current = true
    inFlightRef.current = true
    setBatchGenerating(true)
    setBatchSummary(null)
    setIsEditing(false)

    try {
      const summary = await runProposalDraftBatch(
        targets,
        async (sec): Promise<BatchGenerationItemResult> => {
          setGeneratingKey(sec.sectionKey)
          setSectionErrors((prev) => {
            const next = { ...prev }
            delete next[sec.sectionKey]
            return next
          })

          try {
            const res = await fetch(
              `/api/projects/${projectId}/proposal/generate`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  sectionKey: sec.sectionKey,
                  regenerate: false,
                }),
              }
            )
            const json = await res.json().catch(() => null)
            if (!res.ok || json?.status !== "ready") {
              const errMsg =
                json?.error || "Unable to generate proposal section right now."
              setSectionErrors((prev) => ({
                ...prev,
                [sec.sectionKey]: errMsg,
              }))
              return {
                sectionKey: sec.sectionKey,
                title: sec.title,
                ok: false,
                error: errMsg,
                errorCategory: json?.errorCategory,
              }
            }

            upsertLocalRecord(sec.sectionKey, {
              generated_text: json.content,
              status: "ai_draft",
              context_hash: json.contextHash,
              grounding_json: JSON.stringify(json.groundingRefs || []),
              generated_at: new Date().toISOString(),
            })

            return {
              sectionKey: sec.sectionKey,
              title: sec.title,
              ok: true,
              content: json.content,
              contextHash: json.contextHash,
              groundingRefs: json.groundingRefs,
            }
          } catch {
            const errMsg = "Network connection failed. Please try again."
            setSectionErrors((prev) => ({
              ...prev,
              [sec.sectionKey]: errMsg,
            }))
            return {
              sectionKey: sec.sectionKey,
              title: sec.title,
              ok: false,
              error: errMsg,
              errorCategory: "NETWORK",
            }
          }
        },
        (progress) => {
          setBatchProgress({
            completedCount: progress.completedCount,
            totalCount: progress.totalCount,
            currentSectionTitle: progress.currentSection.title,
          })
        }
      )

      setBatchSummary(summary)
      if (summary.failedCount === 0) {
        toast.success(
          `Proposal Draft Generated (${summary.succeededCount} of ${summary.totalTargets} sections)`
        )
      } else {
        toast.warning(
          `Generated ${summary.succeededCount} of ${summary.totalTargets} sections; ${summary.failedCount} require retry.`
        )
      }
    } finally {
      setGeneratingKey(null)
      setBatchGenerating(false)
      setBatchProgress(null)
      batchInFlightRef.current = false
      inFlightRef.current = false
    }
  }

  const startEditing = () => {
    setDraftEditText(activeSection.effectiveText)
    setIsEditing(true)
  }

  const handleSaveEdits = async () => {
    setSaving(true)
    try {
      const nextStatus: ProposalSectionStatus =
        activeSection.persistedStatus === "not_generated"
          ? "ai_draft"
          : activeSection.persistedStatus === "approved"
          ? "reviewed"
          : activeSection.persistedStatus

      await saveProposalSection(projectId, activeSection.sectionKey, {
        editedText: draftEditText,
        status: nextStatus,
        contextHash: activeSection.currentContextHash,
        groundingRefs: activeSection.groundingRefs,
        markEditedNow: true,
      })

      upsertLocalRecord(activeSection.sectionKey, {
        edited_text: draftEditText,
        status: nextStatus,
        context_hash: activeSection.currentContextHash,
        edited_at: new Date().toISOString(),
      })
      setIsEditing(false)
      toast.success("Section edits saved")
    } catch {
      toast.error("Failed to save section edits")
    } finally {
      setSaving(false)
    }
  }

  const handleTransitionStatus = async (targetStatus: "reviewed" | "approved") => {
    if (!activeSection.effectiveText.trim()) {
      toast.error("Generate or write section content first.")
      return
    }
    setSaving(true)
    try {
      await saveProposalSection(projectId, activeSection.sectionKey, {
        status: targetStatus,
        contextHash: activeSection.currentContextHash,
        groundingRefs: activeSection.groundingRefs,
      })
      upsertLocalRecord(activeSection.sectionKey, {
        status: targetStatus,
        context_hash: activeSection.currentContextHash,
      })
      toast.success(
        targetStatus === "approved" ? "Section approved" : "Section marked reviewed"
      )
    } catch {
      toast.error("Failed to update section status")
    } finally {
      setSaving(false)
    }
  }

  const readinessColorMap: Record<string, string> = {
    "Not Started": "border-[#1E2D45] bg-[#1E2D45] text-[#94A3B8]",
    Drafting: "border-purple-500/30 bg-purple-900/20 text-purple-300",
    "Needs Review": "border-amber-800/50 bg-amber-900/20 text-amber-300",
    "Ready for Approval": "border-blue-500/30 bg-blue-900/20 text-blue-300",
    Approved: "border-emerald-500/30 bg-emerald-900/20 text-emerald-300",
  }

  return (
    <div className="space-y-6 pb-10">
      {/* Proposal Readiness Header */}
      <div className="rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
        <div className="flex flex-col gap-4 border-b border-[#1E2D45] pb-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <FileText className="h-5 w-5 text-blue-400" />
              <h1 className="text-lg font-semibold text-[#F1F5F9]">
                Proposal Writer
              </h1>
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  readinessColorMap[readiness.state] || readinessColorMap["Not Started"]
                }`}
              >
                {readiness.state}
              </span>
            </div>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Section-by-section proposal drafting grounded strictly in accepted Skynet estimate data.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleGenerateProposalDraft}
              disabled={batchGenerating || generatingKey !== null || batchTargets.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-purple-700 disabled:opacity-50"
            >
              {batchGenerating ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {batchGenerating
                ? "Generating Proposal Draft..."
                : batchTargets.length > 0
                ? `Generate Proposal Draft (${batchTargets.length})`
                : "Generate Proposal Draft"}
            </button>
            <button
              type="button"
              onClick={() => setViewMode("editor")}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                viewMode === "editor"
                  ? "border-blue-500 bg-blue-900/20 text-blue-300"
                  : "border-[#1E2D45] bg-[#0D1526] text-[#94A3B8] hover:bg-[#1E2D45]"
              }`}
            >
              <Pencil className="h-3.5 w-3.5" />
              Section Editor
            </button>
            <button
              type="button"
              onClick={() => {
                setIsEditing(false)
                setViewMode("preview")
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                viewMode === "preview"
                  ? "border-blue-500 bg-blue-900/20 text-blue-300"
                  : "border-[#1E2D45] bg-[#0D1526] text-[#94A3B8] hover:bg-[#1E2D45]"
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              Consolidated Preview
            </button>
          </div>
        </div>

        {/* Readiness Metrics */}
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[11px] text-[#94A3B8]">Sections Generated</p>
            <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
              {readiness.generatedCount} / {readiness.totalSections}
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[11px] text-[#94A3B8]">Reviewed</p>
            <p className="mt-1 text-base font-semibold text-blue-300">
              {readiness.reviewedCount} / {readiness.totalSections}
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[11px] text-[#94A3B8]">Approved</p>
            <p className="mt-1 text-base font-semibold text-emerald-300">
              {readiness.approvedCount} / {readiness.totalSections}
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[11px] text-[#94A3B8]">Stale Sections</p>
            <p className="mt-1 text-base font-semibold text-amber-300">
              {readiness.staleCount}
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[11px] text-[#94A3B8]">Critical Discovery Qs</p>
            <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
              {readiness.unresolvedCriticalQuestions}
            </p>
          </div>
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
            <p className="text-[11px] text-[#94A3B8]">Open High/Crit Risks</p>
            <p className="mt-1 text-base font-semibold text-red-300">
              {readiness.openCriticalHighRisks}
            </p>
          </div>
        </div>

        {readiness.missingMandatoryInputs.length > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-800/50 bg-amber-900/20 px-3 py-2 text-xs text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Missing mandatory inputs:{" "}
              {readiness.missingMandatoryInputs.join(", ")}.
            </span>
          </div>
        )}

        {/* Batch Generation Live Progress */}
        {batchGenerating && batchProgress && (
          <div className="mt-3 space-y-2 rounded-lg border border-purple-500/40 bg-purple-900/10 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[#F1F5F9]">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-purple-300" />
                <span>Generating Proposal Draft</span>
              </div>
              <span className="font-medium text-purple-300">
                {batchProgress.completedCount} of {batchProgress.totalCount} sections complete
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1E2D45]">
              <div
                className="h-full bg-purple-600 transition-all duration-300"
                style={{
                  width: `${Math.round(
                    (batchProgress.completedCount / Math.max(1, batchProgress.totalCount)) * 100
                  )}%`,
                }}
              />
            </div>
            <p className="text-[#94A3B8]">
              Current section:{" "}
              <strong className="text-[#F1F5F9]">
                {batchProgress.currentSectionTitle}
              </strong>
            </p>
          </div>
        )}

        {/* Batch Generation Completion Summary */}
        {!batchGenerating && batchSummary && (
          <div
            className={`mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5 text-xs ${
              batchSummary.failedCount > 0
                ? "border-amber-800/50 bg-amber-900/20 text-amber-300"
                : "border-emerald-500/30 bg-emerald-900/20 text-emerald-300"
            }`}
          >
            <div className="space-y-0.5">
              <p className="font-semibold">Proposal Draft Generated</p>
              <p className="opacity-90">
                {batchSummary.succeededCount} of {batchSummary.totalTargets} sections generated
                {batchSummary.failedCount > 0
                  ? ` • ${batchSummary.failedCount} ${
                      batchSummary.failedCount === 1 ? "section requires" : "sections require"
                    } retry`
                  : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBatchSummary(null)}
              className="rounded border border-[#1E2D45] bg-[#111827] px-2.5 py-1 text-[11px] text-[#F1F5F9] hover:bg-[#1E2D45]"
            >
              Dismiss
            </button>
          </div>
        )}
      </div>

      {viewMode === "editor" ? (
        <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
          {/* Section List Sidebar */}
          <div className="space-y-1.5 rounded-xl border border-[#1E2D45] bg-[#111827] p-3">
            <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">
              Proposal Sections ({sections.length})
            </p>
            {sections.map((sec) => {
              const isSelected = sec.sectionKey === activeSection.sectionKey
              return (
                <button
                  key={sec.sectionKey}
                  type="button"
                  onClick={() => {
                    setActiveKey(sec.sectionKey)
                    setIsEditing(false)
                    setConfirmRegenerateKey(null)
                  }}
                  className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                    isSelected
                      ? "border-blue-500/50 bg-[#162032]"
                      : "border-transparent bg-transparent hover:bg-[#1E2D45]/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-[#F1F5F9]">
                      {sec.sortOrder}. {sec.title}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {generatingKey === sec.sectionKey ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-purple-500/30 bg-purple-900/20 px-2 py-0.5 text-[11px] font-medium text-purple-300">
                        <RefreshCw className="h-2.5 w-2.5 animate-spin" />
                        Generating
                      </span>
                    ) : sectionErrors[sec.sectionKey] ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-red-800 bg-red-900/20 px-2 py-0.5 text-[11px] font-medium text-red-300">
                        Failed / Retry Available
                      </span>
                    ) : (
                      <StatusBadge
                        status={sec.effectiveStatus}
                        hasHumanEdits={sec.hasHumanEdits}
                      />
                    )}
                  </div>
                </button>
              )
            })}
          </div>

          {/* Active Section Workspace */}
          <div className="space-y-4 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
            <div className="flex flex-col gap-3 border-b border-[#1E2D45] pb-4 md:flex-row md:items-start md:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-base font-semibold text-[#F1F5F9]">
                    {activeSection.sortOrder}. {activeSection.title}
                  </h2>
                  <StatusBadge
                    status={activeSection.effectiveStatus}
                    hasHumanEdits={activeSection.hasHumanEdits}
                  />
                </div>
                <p className="mt-1 text-xs text-[#94A3B8]">
                  {activeDef.description}
                </p>
                {(activeSection.generatedAt || activeSection.editedAt) && (
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-[#94A3B8]">
                    {activeSection.generatedAt && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        AI Generated:{" "}
                        {new Date(activeSection.generatedAt).toLocaleString()}
                      </span>
                    )}
                    {activeSection.editedAt && (
                      <span className="inline-flex items-center gap-1">
                        <Pencil className="h-3 w-3" />
                        Last Edited:{" "}
                        {new Date(activeSection.editedAt).toLocaleString()}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {activeSection.generatedText ? (
                  <button
                    type="button"
                    disabled={batchGenerating || generatingKey === activeSection.sectionKey || saving}
                    onClick={() => {
                      if (activeSection.hasHumanEdits) {
                        setConfirmRegenerateKey(activeSection.sectionKey)
                      } else {
                        handleGenerateSection(activeSection.sectionKey, true)
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-purple-500/40 bg-[#0D1526] px-3 py-1.5 text-xs font-medium text-purple-300 hover:bg-purple-900/20 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${
                        generatingKey === activeSection.sectionKey ? "animate-spin" : ""
                      }`}
                    />
                    {generatingKey === activeSection.sectionKey
                      ? "Regenerating..."
                      : "Regenerate"}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={batchGenerating || generatingKey === activeSection.sectionKey || saving}
                    onClick={() =>
                      handleGenerateSection(activeSection.sectionKey, false)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-purple-700 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {generatingKey === activeSection.sectionKey
                      ? "Generating..."
                      : "Generate"}
                  </button>
                )}

                {!isEditing && (
                  <button
                    type="button"
                    onClick={startEditing}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-1.5 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleTransitionStatus("reviewed")}
                  disabled={saving || !activeSection.effectiveText.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-900/20 px-3 py-1.5 text-xs font-medium text-blue-300 hover:bg-blue-900/30 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  Mark Reviewed
                </button>

                <button
                  type="button"
                  onClick={() => handleTransitionStatus("approved")}
                  disabled={saving || !activeSection.effectiveText.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve
                </button>
              </div>
            </div>

            {/* Grounding Metadata */}
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
              <p className="text-[11px] font-medium text-[#94A3B8]">
                Grounding Sources ({activeDef.groundingSources.join(" • ")})
              </p>
              {activeSection.groundingRefs.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {activeSection.groundingRefs.map((ref, i) => (
                    <span
                      key={i}
                      className="rounded border border-[#1E2D45] bg-[#111827] px-2 py-0.5 text-[11px] text-[#94A3B8]"
                    >
                      {ref}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-1 text-[11px] text-[#94A3B8]/70">
                  No accepted items recorded for these sources yet.
                </p>
              )}
            </div>

            {/* Stale Banner */}
            {activeSection.isStale && (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-800/50 bg-amber-900/20 p-3 text-xs text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">Stale – source estimate changed</p>
                  <p className="mt-0.5 opacity-90">
                    Underlying accepted Skynet data changed after this section was drafted. Review or click Regenerate when ready.
                  </p>
                </div>
              </div>
            )}

            {/* Confirm Regenerate over Human Edits */}
            {confirmRegenerateKey === activeSection.sectionKey && (
              <div className="flex flex-col gap-3 rounded-lg border border-amber-800/50 bg-amber-900/20 p-4 text-xs text-amber-300 md:flex-row md:items-center md:justify-between">
                <div>
                  <p className="font-semibold">Human edits detected</p>
                  <p className="mt-0.5 opacity-90">
                    Regenerating updates the underlying AI draft while preserving your saved manual edits. Proceed?
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      handleGenerateSection(activeSection.sectionKey, true)
                    }
                    className="rounded-md bg-purple-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-purple-700"
                  >
                    Confirm Regenerate
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRegenerateKey(null)}
                    className="inline-flex items-center gap-1 rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
                  >
                    <X className="h-3 w-3" />
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Sanitized Error Card */}
            {sectionErrors[activeSection.sectionKey] && (
              <div className="flex items-start justify-between gap-3 rounded-lg border border-red-800 bg-red-900/20 p-4 text-xs text-red-300">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <div>
                    <p className="font-medium">Section Generation Failed</p>
                    <p className="mt-0.5 opacity-90">
                      {sectionErrors[activeSection.sectionKey]}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleGenerateSection(activeSection.sectionKey, true)
                  }
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-red-800 bg-[#111827] px-2.5 py-1.5 text-xs font-medium text-red-300 hover:bg-red-900/30"
                >
                  <RefreshCw className="h-3 w-3" />
                  Retry
                </button>
              </div>
            )}

            {/* Content Editor / Reader */}
            {isEditing ? (
              <div className="space-y-3">
                <textarea
                  rows={14}
                  value={draftEditText}
                  onChange={(e) => setDraftEditText(e.target.value)}
                  className="w-full rounded-lg border border-[#1E2D45] bg-[#0D1526] p-4 text-sm leading-relaxed text-[#F1F5F9] focus:border-blue-500 focus:outline-none"
                  placeholder="Write or refine this proposal section..."
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    className="rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-1.5 text-xs font-medium text-[#94A3B8] hover:text-[#F1F5F9]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveEdits}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Save Edits
                  </button>
                </div>
              </div>
            ) : activeSection.effectiveText ? (
              <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-5 text-sm leading-relaxed whitespace-pre-wrap text-[#F1F5F9]">
                {activeSection.effectiveText}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-[#1E2D45] bg-[#0D1526]/50 p-10 text-center">
                <Sparkles className="mx-auto h-7 w-7 text-[#94A3B8]" />
                <p className="mt-2 text-sm font-medium text-[#F1F5F9]">
                  Section not generated yet
                </p>
                <p className="mt-1 text-xs text-[#94A3B8]">
                  Click Generate to draft this section from accepted Skynet context, or click Edit to author it manually.
                </p>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Consolidated Proposal Preview */
        <div className="space-y-6 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
          <div className="border-b border-[#1E2D45] pb-4">
            <h2 className="text-xl font-bold text-[#F1F5F9]">
              {preview.projectName} — Proposal Draft Preview
            </h2>
            {preview.clientName && (
              <p className="mt-1 text-sm text-[#94A3B8]">
                Prepared for: {preview.clientName}
              </p>
            )}
          </div>

          {/* Assembled Sections */}
          <div className="space-y-5">
            {preview.sections.map((sec) => (
              <div
                key={sec.sectionKey}
                className="rounded-lg border border-[#1E2D45] bg-[#0D1526]/50 p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2D45] pb-2.5">
                  <h3 className="text-base font-semibold text-[#F1F5F9]">
                    {sec.sortOrder}. {sec.title}
                  </h3>
                  <div className="flex items-center gap-2">
                    {sec.isStale && (
                      <span className="rounded-full border border-amber-800/50 bg-amber-900/20 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
                        Stale
                      </span>
                    )}
                    {sec.needsReview && (
                      <span className="rounded-full border border-[#1E2D45] bg-[#1E2D45] px-2.5 py-0.5 text-[11px] font-medium text-[#94A3B8]">
                        Needs Review
                      </span>
                    )}
                    {sec.status === "approved" && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-900/20 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                        <ShieldCheck className="h-3 w-3" />
                        Approved
                      </span>
                    )}
                  </div>
                </div>
                {sec.content ? (
                  <div className="mt-3 text-sm leading-relaxed whitespace-pre-wrap text-[#F1F5F9]">
                    {sec.content}
                  </div>
                ) : (
                  <p className="mt-3 text-xs italic text-[#94A3B8]">
                    [Section not yet drafted]
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* Accepted Preliminary Delivery Schedule Table */}
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-5">
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4 text-blue-400" />
              <h3 className="text-sm font-semibold text-[#F1F5F9]">
                Preliminary Delivery Schedule (Accepted)
              </h3>
            </div>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Dates are tentative and subject to confirmation during project mobilization.
            </p>
            {preview.schedulePhases.length > 0 ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1E2D45] text-[#94A3B8]">
                    <tr>
                      <th className="py-2 pr-3">Phase</th>
                      <th className="py-2 pr-3">Timing</th>
                      <th className="py-2 pr-3">Key Deliverables</th>
                      <th className="py-2">Acceptance Gate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2D45]">
                    {preview.schedulePhases.map((p) => {
                      const range = computePhaseDateRange(
                        p.startPeriod,
                        p.endPeriod,
                        p.periodUnit || preview.durationUnit,
                        preview.tentativeStartDate
                      )
                      return (
                        <tr key={p.id}>
                          <td className="py-2 pr-3 font-medium text-[#F1F5F9]">
                            {p.name}
                          </td>
                          <td className="py-2 pr-3 text-[#94A3B8]">
                            {range.relativeLabel}
                            {range.calendarLabel ? ` (${range.calendarLabel})` : ""}
                          </td>
                          <td className="py-2 pr-3 text-[#94A3B8]">
                            {p.deliverables.join("; ") || "—"}
                          </td>
                          <td className="py-2 text-[#94A3B8]">
                            {p.acceptanceGate || "—"}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-2 text-xs text-[#94A3B8]">
                No accepted Preliminary Delivery Schedule yet.
              </p>
            )}
          </div>

          {/* Accepted Commercials & Milestones Table */}
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-5">
            <div className="flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-[#F1F5F9]">
                Commercial Summary &amp; Payment Milestones (Accepted)
              </h3>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <div className="rounded border border-[#1E2D45] bg-[#111827] p-3 text-xs">
                <p className="text-[#94A3B8]">Total Estimated Effort</p>
                <p className="mt-1 font-semibold text-[#F1F5F9]">
                  {Math.round(preview.commercialSummary.totalEstimatedHours).toLocaleString()} hrs
                </p>
              </div>
              <div className="rounded border border-[#1E2D45] bg-[#111827] p-3 text-xs">
                <p className="text-[#94A3B8]">Total Quote</p>
                <p className="mt-1 font-semibold text-emerald-300">
                  ${Math.round(preview.commercialSummary.totalCost).toLocaleString()}
                </p>
              </div>
              <div className="rounded border border-[#1E2D45] bg-[#111827] p-3 text-xs">
                <p className="text-[#94A3B8]">Target Margin</p>
                <p className="mt-1 font-semibold text-[#F1F5F9]">
                  {preview.commercialSummary.targetMarginPercent}%
                </p>
              </div>
            </div>

            {preview.commercialSummary.milestones.length > 0 && (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1E2D45] text-[#94A3B8]">
                    <tr>
                      <th className="py-2 pr-3">Milestone</th>
                      <th className="py-2 pr-3">Trigger</th>
                      <th className="py-2 pr-3">Percentage</th>
                      <th className="py-2">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2D45]">
                    {preview.commercialSummary.milestones.map((m, idx) => (
                      <tr key={idx}>
                        <td className="py-2 pr-3 font-medium text-[#F1F5F9]">
                          {m.title}
                        </td>
                        <td className="py-2 pr-3 text-[#94A3B8]">
                          {m.triggerType || "custom"}
                        </td>
                        <td className="py-2 pr-3 text-emerald-300">
                          {m.percentage}%
                        </td>
                        <td className="py-2 text-[#F1F5F9]">
                          {typeof m.amount === "number"
                            ? `$${Math.round(m.amount).toLocaleString()}`
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
