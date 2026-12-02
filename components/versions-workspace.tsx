"use client"

import React, { useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { format } from "date-fns"
import {
  History,
  Camera,
  RotateCcw,
  GitCompare,
  Eye,
  Clock,
  ShieldCheck,
  AlertTriangle,
  Check,
  X,
} from "lucide-react"
import { toast } from "sonner"
import type { EstimateVersion } from "@/lib/types"
import {
  compareVersionSnapshots,
  extractVersionBaselineSummary,
  parseVersionSnapshot,
  type NumericDelta,
  type ParsedVersionSnapshot,
  type VersionBaselineSummary,
} from "@/lib/versions-history-helpers"
import { createEstimateVersion, restoreEstimateVersion } from "@/lib/actions"

interface VersionsWorkspaceProps {
  projectId: string
  initialVersions: EstimateVersion[]
  currentSnapshot: ParsedVersionSnapshot
  currentSummary: VersionBaselineSummary
  defaultCreator: string
}

function formatCost(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—"
  return `$${Math.round(value).toLocaleString("en-US")}`
}

function formatDatetime(iso: string): string {
  try {
    return format(new Date(iso), "MMM d, yyyy 'at' h:mm a")
  } catch {
    return iso
  }
}

function formatDeltaValue(m: NumericDelta): string {
  const fmt = (n: number) => {
    if (m.unit === "currency") return `$${n.toLocaleString()}`
    if (m.unit === "hours") return `${n.toLocaleString()} h`
    if (m.unit === "percent") return `${n}%`
    return `${n}`
  }
  const sign = m.delta > 0 ? "+" : ""
  const deltaStr =
    m.unit === "currency"
      ? `${m.delta < 0 ? "-" : "+"}$${Math.abs(m.delta).toLocaleString()}`
      : `${sign}${fmt(m.delta)}`
  const pctStr =
    m.percentChange !== null
      ? ` (${m.percentChange > 0 ? "+" : ""}${m.percentChange}%)`
      : ""
  return `${fmt(m.from)} → ${fmt(m.to)} (${deltaStr}${pctStr})`
}

export function VersionsWorkspace({
  projectId,
  initialVersions,
  currentSnapshot,
  currentSummary,
  defaultCreator,
}: VersionsWorkspaceProps) {
  const router = useRouter()

  const [versions] = useState<EstimateVersion[]>(initialVersions)

  // Save Version dialog state
  const [saveDialogOpen, setSaveDialogOpen] = useState(false)
  const [saveLabel, setSaveLabel] = useState("")
  const [saveNotes, setSaveNotes] = useState("")
  const [saving, setSaving] = useState(false)

  // View (read-only) state
  const [viewTarget, setViewTarget] = useState<EstimateVersion | null>(null)

  // Compare state
  const [compareOpen, setCompareOpen] = useState(false)
  const [leftVersionId, setLeftVersionId] = useState<string>(
    initialVersions[0]?.id || ""
  )
  const [rightTargetId, setRightTargetId] = useState<string>("__current__")

  // Restore confirmation state
  const [restoreTarget, setRestoreTarget] = useState<EstimateVersion | null>(null)
  const [restoring, setRestoring] = useState(false)

  const nextVersionNumber = useMemo(
    () =>
      versions.reduce((max, v) => Math.max(max, v.version_number), 0) + 1,
    [versions]
  )

  const sortedVersions = useMemo(
    () =>
      [...versions].sort((a, b) => b.version_number - a.version_number),
    [versions]
  )

  const handleSaveVersion = async () => {
    if (!saveLabel.trim()) {
      toast.error("Version name is required.")
      return
    }
    setSaving(true)
    try {
      await createEstimateVersion(
        projectId,
        saveLabel.trim(),
        saveNotes.trim() || null,
        defaultCreator
      )
      toast.success(`Saved v${nextVersionNumber} – ${saveLabel.trim()}`)
      setSaveDialogOpen(false)
      setSaveLabel("")
      setSaveNotes("")
      router.refresh()
    } catch {
      toast.error("Failed to save version.")
    } finally {
      setSaving(false)
    }
  }

  const handleRestoreConfirm = async () => {
    if (!restoreTarget) return
    setRestoring(true)
    try {
      await restoreEstimateVersion(projectId, restoreTarget.id)
      toast.success(
        `Restored v${restoreTarget.version_number} – ${restoreTarget.version_label}. An automatic recovery backup was saved.`
      )
      setRestoreTarget(null)
      router.refresh()
    } catch {
      toast.error("Failed to restore version. Current state and backup were preserved.")
    } finally {
      setRestoring(false)
    }
  }

  const comparison = useMemo(() => {
    if (!compareOpen || !leftVersionId) return null
    const leftVer = versions.find((v) => v.id === leftVersionId)
    if (!leftVer) return null
    const leftSnap = parseVersionSnapshot(leftVer.snapshot)
    const rightSnap =
      rightTargetId === "__current__"
        ? currentSnapshot
        : parseVersionSnapshot(
            versions.find((v) => v.id === rightTargetId)?.snapshot || "{}"
          )
    return compareVersionSnapshots(leftSnap, rightSnap)
  }, [compareOpen, leftVersionId, rightTargetId, versions, currentSnapshot])

  const viewedSnapshot = useMemo(
    () => (viewTarget ? parseVersionSnapshot(viewTarget.snapshot) : null),
    [viewTarget]
  )
  const viewedSummary = useMemo(
    () => (viewTarget ? extractVersionBaselineSummary(viewTarget) : null),
    [viewTarget]
  )

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <div className="flex flex-col gap-4 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <History className="h-5 w-5 text-blue-400" />
            <h1 className="text-lg font-semibold text-[#F1F5F9]">
              Versions &amp; History
            </h1>
          </div>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Immutable response baselines across Scope, Estimate, Resources, Commercials, Schedule, Risks &amp; Assumptions, Proposal, and Review state.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {versions.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setLeftVersionId(sortedVersions[0]?.id || "")
                setRightTargetId("__current__")
                setCompareOpen((v) => !v)
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3.5 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
            >
              <GitCompare className="h-3.5 w-3.5 text-blue-400" />
              Compare
            </button>
          )}
          <button
            type="button"
            onClick={() => setSaveDialogOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-blue-700"
          >
            <Camera className="h-3.5 w-3.5" />
            Save Version
          </button>
        </div>
      </div>

      {/* Save Version Dialog */}
      {saveDialogOpen && (
        <div className="space-y-4 rounded-xl border border-blue-500/40 bg-blue-900/10 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              Save Version (v{nextVersionNumber})
            </h2>
            <button
              type="button"
              onClick={() => setSaveDialogOpen(false)}
              className="text-xs text-[#94A3B8] hover:text-[#F1F5F9]"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Version Name *
              </label>
              <input
                type="text"
                value={saveLabel}
                onChange={(e) => setSaveLabel(e.target.value)}
                placeholder="e.g., Commercial review with 25% margin"
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Description / Note (optional)
              </label>
              <input
                type="text"
                value={saveNotes}
                onChange={(e) => setSaveNotes(e.target.value)}
                placeholder="Context for this baseline..."
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
          </div>

          <div className="rounded-lg border border-[#1E2D45] bg-[#111827] p-3 text-xs">
            <p className="font-medium text-[#94A3B8]">Current Baseline Summary</p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              <div>
                <span className="text-[#94A3B8]">Final Hours:</span>{" "}
                <strong className="text-[#F1F5F9]">
                  {Math.round(currentSummary.finalHours)}h
                </strong>
              </div>
              <div>
                <span className="text-[#94A3B8]">Quoted Price:</span>{" "}
                <strong className="text-emerald-300">
                  {formatCost(currentSummary.quotedPrice)}
                </strong>
              </div>
              <div>
                <span className="text-[#94A3B8]">Margin:</span>{" "}
                <strong className="text-[#F1F5F9]">
                  {currentSummary.marginPercent}%
                </strong>
              </div>
              <div>
                <span className="text-[#94A3B8]">Duration:</span>{" "}
                <strong className="text-[#F1F5F9]">
                  {currentSummary.durationLabel}
                </strong>
              </div>
              <div>
                <span className="text-[#94A3B8]">Team Size:</span>{" "}
                <strong className="text-[#F1F5F9]">
                  {currentSummary.teamSize}
                </strong>
              </div>
              <div>
                <span className="text-[#94A3B8]">Open High Risks:</span>{" "}
                <strong className="text-red-300">
                  {currentSummary.openHighRisks}
                </strong>
              </div>
              <div>
                <span className="text-[#94A3B8]">Proposal:</span>{" "}
                <strong className="text-[#F1F5F9]">
                  {currentSummary.proposalGeneratedCount}/13
                </strong>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setSaveDialogOpen(false)}
              className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-xs text-[#94A3B8]"
            >
              <X className="h-3 w-3" />
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveVersion}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Save Version
            </button>
          </div>
        </div>
      )}

      {/* Deterministic Compare Panel */}
      {compareOpen && versions.length > 0 && (
        <div className="space-y-4 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
          <div className="flex flex-col gap-3 border-b border-[#1E2D45] pb-4 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F5F9]">
                Compare Versions (Deterministic Diff)
              </h2>
              {comparison && (
                <p className="mt-0.5 text-xs text-blue-300">
                  {comparison.totalMaterialChanges} material{" "}
                  {comparison.totalMaterialChanges === 1 ? "change" : "changes"} detected
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={leftVersionId}
                onChange={(e) => setLeftVersionId(e.target.value)}
                className="rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              >
                {sortedVersions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number} – {v.version_label}
                  </option>
                ))}
              </select>
              <span className="text-[#94A3B8]">vs.</span>
              <select
                value={rightTargetId}
                onChange={(e) => setRightTargetId(e.target.value)}
                className="rounded-md border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              >
                <option value="__current__">Current Working State</option>
                {sortedVersions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number} – {v.version_label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setCompareOpen(false)}
                className="rounded border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-[#94A3B8] hover:text-[#F1F5F9]"
              >
                Close
              </button>
            </div>
          </div>

          {comparison && (
            <div className="grid gap-3 md:grid-cols-2">
              {comparison.groups.map((grp) => (
                <div
                  key={grp.group}
                  className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-4 text-xs"
                >
                  <div className="flex items-center justify-between border-b border-[#1E2D45] pb-2">
                    <span className="font-semibold text-[#F1F5F9]">
                      {grp.group}
                    </span>
                    <span className="rounded bg-[#1E2D45] px-2 py-0.5 text-[10px] text-[#94A3B8]">
                      {grp.changeCount} changes
                    </span>
                  </div>
                  <div className="mt-2 space-y-1 text-[#94A3B8]">
                    {grp.metrics
                      .filter((m) => m.delta !== 0)
                      .map((m) => (
                        <p key={m.label}>
                          <strong className="text-[#F1F5F9]">{m.label}:</strong>{" "}
                          {formatDeltaValue(m)}
                        </p>
                      ))}
                    {grp.textChanges.map((t, i) => (
                      <p key={i}>• {t}</p>
                    ))}
                    {grp.changeCount === 0 && (
                      <p className="italic opacity-70">No changes in this area</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Read-Only Version View */}
      {viewTarget && viewedSnapshot && viewedSummary && (
        <div className="space-y-4 rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
          <div className="flex items-center justify-between border-b border-[#1E2D45] pb-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F5F9]">
                Read-Only Snapshot: v{viewTarget.version_number} –{" "}
                {viewTarget.version_label}
              </h2>
              <p className="text-[11px] text-[#94A3B8]">
                Captured {formatDatetime(viewTarget.created_at)}
                {viewTarget.created_by ? ` by ${viewTarget.created_by}` : ""}. Viewing does not alter current project state.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setViewTarget(null)}
              className="rounded border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1 text-xs text-[#94A3B8] hover:text-[#F1F5F9]"
            >
              Close View
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
              <p className="text-[#94A3B8]">Scope / WBS</p>
              <p className="mt-1 font-semibold text-[#F1F5F9]">
                {viewedSummary.wbsCount} components • {Math.round(viewedSummary.baseHours)}h base / {Math.round(viewedSummary.finalHours)}h final
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
              <p className="text-[#94A3B8]">Resources &amp; Schedule</p>
              <p className="mt-1 font-semibold text-[#F1F5F9]">
                {viewedSummary.teamSize} roles • {viewedSummary.durationLabel} • {viewedSummary.schedulePhaseCount} phases
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
              <p className="text-[#94A3B8]">Commercials</p>
              <p className="mt-1 font-semibold text-emerald-300">
                {formatCost(viewedSummary.quotedPrice)} ({viewedSummary.marginPercent}% margin)
              </p>
            </div>
            <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3">
              <p className="text-[#94A3B8]">Governance &amp; Proposal</p>
              <p className="mt-1 font-semibold text-[#F1F5F9]">
                {viewedSummary.openHighRisks} high risks • {viewedSummary.proposalGeneratedCount}/13 proposal • {viewedSummary.approvalState || viewedSummary.readinessState}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Restore Confirmation Modal */}
      {restoreTarget && (
        <div className="space-y-3 rounded-xl border border-amber-800/50 bg-amber-900/20 p-5 text-xs text-amber-300">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1.5">
              <p className="text-sm font-semibold">
                Restore v{restoreTarget.version_number} – {restoreTarget.version_label}?
              </p>
              <p>
                This will replace the CURRENT WORKING STATE for WBS &amp; estimate, Overheads, Resources &amp; loading, Commercials &amp; milestones, High-Level Schedule, Risks &amp; Assumptions, Proposal sections, and current Review Notes.
              </p>
              <p className="font-medium text-[#F1F5F9]">
                An automatic recovery backup (“Auto-backup before restoring v{restoreTarget.version_number}”) will be created first. Historical versions, AI usage telemetry, and approval-history events will NOT be deleted.
              </p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRestoreTarget(null)}
              disabled={restoring}
              className="rounded border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-[#F1F5F9]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleRestoreConfirm}
              disabled={restoring}
              className="rounded bg-amber-600 px-3.5 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {restoring ? "Restoring..." : "Confirm Restore"}
            </button>
          </div>
        </div>
      )}

      {/* Chronological Version List */}
      {sortedVersions.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#1E2D45] bg-[#111827] p-10 text-center">
          <History className="mx-auto h-8 w-8 text-[#94A3B8]" />
          <p className="mt-2 text-sm font-medium text-[#F1F5F9]">
            No saved versions yet
          </p>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Click Save Version to capture an immutable baseline of your current estimate, schedule, governance, and proposal.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {sortedVersions.map((ver) => {
            const sum = extractVersionBaselineSummary(ver)
            return (
              <div
                key={ver.id}
                className="rounded-xl border border-[#1E2D45] bg-[#111827] p-4 shadow-sm"
              >
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-blue-900/20 px-2 py-0.5 font-mono text-xs font-semibold text-blue-300">
                        v{ver.version_number}
                      </span>
                      <h3 className="text-sm font-semibold text-[#F1F5F9]">
                        {ver.version_label}
                      </h3>
                      <span className="rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-0.5 text-[10px] capitalize text-[#94A3B8]">
                        {sum.projectStatus}
                      </span>
                      {sum.approvalState === "approved" && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-900/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          <ShieldCheck className="h-3 w-3" />
                          Approved
                          {sum.approvedBy ? ` by ${sum.approvedBy}` : ""}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#94A3B8]">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {formatDatetime(ver.created_at)}
                      </span>
                      {ver.created_by && <span>By: {ver.created_by}</span>}
                      {sum.approvedAt && sum.approvalState === "approved" && (
                        <span>
                          Approved at: {formatDatetime(sum.approvedAt)}
                        </span>
                      )}
                    </div>

                    {ver.notes && (
                      <p className="text-xs text-[#94A3B8]">{ver.notes}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-[#94A3B8]">
                      <span>
                        Final Hours:{" "}
                        <strong className="text-[#F1F5F9]">
                          {Math.round(sum.finalHours)}h
                        </strong>
                      </span>
                      <span>
                        Quote:{" "}
                        <strong className="text-emerald-300">
                          {formatCost(sum.quotedPrice)}
                        </strong>
                      </span>
                      <span>
                        Margin:{" "}
                        <strong className="text-[#F1F5F9]">
                          {sum.marginPercent}%
                        </strong>
                      </span>
                      <span>
                        Duration:{" "}
                        <strong className="text-[#F1F5F9]">
                          {sum.durationLabel}
                        </strong>
                      </span>
                      <span>
                        Team:{" "}
                        <strong className="text-[#F1F5F9]">
                          {sum.teamSize} roles
                        </strong>
                      </span>
                      <span>
                        High Risks:{" "}
                        <strong className="text-red-300">
                          {sum.openHighRisks}
                        </strong>
                      </span>
                      <span>
                        Proposal:{" "}
                        <strong className="text-[#F1F5F9]">
                          {sum.proposalGeneratedCount}/13 ({sum.proposalReviewedCount} rev)
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setViewTarget(ver)}
                      className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9] hover:bg-[#1E2D45]"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      View
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLeftVersionId(ver.id)
                        setRightTargetId("__current__")
                        setCompareOpen(true)
                      }}
                      className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5 text-xs text-[#F1F5F9] hover:bg-[#1E2D45]"
                    >
                      <GitCompare className="h-3.5 w-3.5" />
                      Compare
                    </button>
                    <button
                      type="button"
                      onClick={() => setRestoreTarget(ver)}
                      className="inline-flex items-center gap-1 rounded border border-amber-800/50 bg-amber-900/20 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-900/30"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restore
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
