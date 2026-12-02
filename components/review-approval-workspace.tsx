"use client"

import React, { useState } from "react"
import Link from "next/link"
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ArrowRight,
  ShieldCheck,
  RotateCcw,
  Printer,
  Download,
  Copy,
  FileText,
  Lock,
  Check,
  X,
} from "lucide-react"
import { format } from "date-fns"
import * as XLSX from "xlsx"
import { toast } from "sonner"
import type {
  AdditionalCost,
  Assumption,
  Project,
  WBSComponent,
} from "@/lib/types"
import type { ProposalReadinessSummary } from "@/lib/proposal-helpers"
import type {
  ResponseApprovalRecord,
  ReviewReadinessEvaluation,
} from "@/lib/review-approval-helpers"
import {
  approveProjectResponse,
  reopenProjectResponse,
  saveReviewNotes,
} from "@/lib/actions"

interface ReviewApprovalWorkspaceProps {
  project: Project
  initialEvaluation: ReviewReadinessEvaluation
  proposalReadiness: ProposalReadinessSummary
  proposalExecSummary: string | null
  wbsComponents: WBSComponent[]
  laborCosts: Array<{
    name: string
    role: string | null
    total_hours: number
    rate_per_hour: number
    total_cost: number
  }>
  additionalCosts: AdditionalCost[]
  assumptions: Assumption[]
  risks: Assumption[]
  initialApprovals: ResponseApprovalRecord[]
  initialLatestApproval: ResponseApprovalRecord | null
  initialReviewNotes: string
  defaultApproverName: string
}

export function ReviewApprovalWorkspace({
  project,
  initialEvaluation,
  proposalReadiness,
  proposalExecSummary,
  wbsComponents,
  laborCosts,
  additionalCosts,
  assumptions,
  risks,
  initialApprovals,
  initialLatestApproval,
  initialReviewNotes,
  defaultApproverName,
}: ReviewApprovalWorkspaceProps) {
  const [approvals, setApprovals] = useState<ResponseApprovalRecord[]>(
    initialApprovals
  )
  const [latestApproval, setLatestApproval] =
    useState<ResponseApprovalRecord | null>(initialLatestApproval)
  const [reviewNotes, setReviewNotes] = useState(initialReviewNotes)
  const [savingNotes, setSavingNotes] = useState(false)

  // Approval confirmation modal/panel state
  const [showApproveForm, setShowApproveForm] = useState(false)
  const [approverName, setApproverName] = useState(defaultApproverName)
  const [approvalNote, setApprovalNote] = useState("")
  const [submittingApproval, setSubmittingApproval] = useState(false)

  // Reopen state
  const [showReopenForm, setShowReopenForm] = useState(false)
  const [reopenReason, setReopenReason] = useState("")

  // Derive live state based on latestApproval updates
  const isApproved =
    latestApproval?.state === "approved" &&
    latestApproval.approval_context_hash ===
      initialEvaluation.approvalContextHash &&
    initialEvaluation.blockers.length === 0

  const isApprovalOutdated =
    latestApproval?.state === "approved" &&
    latestApproval.approval_context_hash !==
      initialEvaluation.approvalContextHash

  const effectiveState = isApproved
    ? "Approved"
    : initialEvaluation.state === "Approved" && !isApproved
    ? initialEvaluation.blockers.length === 0
      ? "Ready for Approval"
      : "Needs Review"
    : initialEvaluation.state

  const stateBadgeStyle =
    effectiveState === "Approved"
      ? "border-emerald-500/40 bg-emerald-900/20 text-emerald-300"
      : effectiveState === "Ready for Approval"
      ? "border-blue-500/40 bg-blue-900/20 text-blue-300"
      : effectiveState === "Not Ready"
      ? "border-[#1E2D45] bg-[#1E2D45] text-[#94A3B8]"
      : "border-amber-800/50 bg-amber-900/20 text-amber-300"

  const handleSaveNotes = async () => {
    setSavingNotes(true)
    try {
      await saveReviewNotes(project.id, reviewNotes)
      toast.success("Internal review notes saved")
    } catch {
      toast.error("Failed to save review notes")
    } finally {
      setSavingNotes(false)
    }
  }

  const handleApprove = async () => {
    if (!approverName.trim()) {
      toast.error("Approver name is required")
      return
    }
    setSubmittingApproval(true)
    try {
      const res = await approveProjectResponse(project.id, {
        approvedBy: approverName.trim(),
        approvalNote,
        approvalContextHash: initialEvaluation.approvalContextHash,
      })
      setLatestApproval(res.approval)
      setApprovals((prev) => [res.approval, ...prev])
      setShowApproveForm(false)
      setApprovalNote("")
      toast.success("Response approved")
    } catch {
      toast.error("Failed to approve response")
    } finally {
      setSubmittingApproval(false)
    }
  }

  const handleReopen = async () => {
    setSubmittingApproval(true)
    try {
      const res = await reopenProjectResponse(project.id, {
        reopenedBy: approverName.trim() || defaultApproverName,
        reopenReason,
      })
      if (res.approval) {
        setLatestApproval(res.approval)
        setApprovals((prev) =>
          prev.map((a) => (a.id === res.approval!.id ? res.approval! : a))
        )
      }
      setShowReopenForm(false)
      setReopenReason("")
      toast.success("Response reopened for changes")
    } catch {
      toast.error("Failed to reopen response")
    } finally {
      setSubmittingApproval(false)
    }
  }

  // Functional internal exports
  const handleExportInternalPdf = () => {
    toast.info(
      "Opening Internal Estimate PDF preview. In print settings: paper = A4, enable background graphics."
    )
    window.open(`/projects/${project.id}/pdf`, "_blank", "noopener,noreferrer")
  }

  const handleExportExcel = () => {
    const fin = initialEvaluation.financialSummary
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet([
        { Field: "Project Name", Value: project.name },
        { Field: "Client", Value: project.client_name },
        { Field: "Date", Value: format(new Date(), "MMMM d, yyyy") },
        { Field: "Base Hours", Value: fin.baseHours },
        { Field: "Final Estimated Hours", Value: fin.finalEstimatedHours },
        { Field: "Total Labor Cost", Value: fin.laborCost },
        { Field: "Total Additional Costs", Value: fin.additionalCosts },
        { Field: "Total Project Cost", Value: fin.totalProjectCost },
        { Field: "Quoted Price", Value: fin.quotedPrice },
      ]),
      "Summary"
    )
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        wbsComponents.map((c) => ({
          Category: c.category,
          Component: c.component_name,
          "Story Points": c.story_points,
          Complexity: c.complexity,
          "Base Hours": c.base_hours,
          Confidence: c.confidence_level,
        }))
      ),
      "WBS"
    )
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        laborCosts.map((l) => ({
          Resource: l.name,
          Role: l.role,
          "Total Hours": l.total_hours,
          Rate: l.rate_per_hour,
          "Total Cost": l.total_cost,
        }))
      ),
      "Labor"
    )
    const addData = additionalCosts.map((a) => ({
      Label: a.label,
      Type: a.cost_type,
      Amount: a.amount,
      Duration: a.cost_type === "monthly" ? a.duration_months : 1,
      Total: a.cost_type === "monthly" ? a.amount * a.duration_months : a.amount,
    }))
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(addData),
      "Additional Costs"
    )
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        assumptions.map((a, i) => ({
          "#": i + 1,
          Title: a.title,
          Status: a.status,
          "Customer Response": a.customer_response ?? "",
        }))
      ),
      "Assumptions"
    )
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        risks.map((r, i) => ({
          "#": i + 1,
          Title: r.title,
          Likelihood: r.likelihood,
          Impact: r.impact,
          Score: r.risk_score ?? "",
          Mitigation: r.mitigation ?? "",
          Owner: r.owner ?? "",
          Status: r.status,
        }))
      ),
      "Risk Register"
    )
    XLSX.writeFile(
      wb,
      `${project.name.replace(/[/\\:*?"<>|\s]+/g, "_").slice(0, 100)}_Estimate.xlsx`
    )
  }

  const handleCopyMarkdown = () => {
    const fin = initialEvaluation.financialSummary
    let md = `# Estimate Summary: ${project.name}\n**Client:** ${project.client_name}\n**Readiness:** ${effectiveState}\n\n`
    if (proposalExecSummary) {
      md += `## Proposal Executive Summary\n${proposalExecSummary}\n\n`
    }
    md += `## Financial Summary\n- **Base Hours:** ${Math.round(fin.baseHours)}h\n- **Final Estimated Hours:** ${Math.round(fin.finalEstimatedHours)}h\n- **Labor Cost:** $${Math.round(fin.laborCost).toLocaleString()}\n- **Quoted Price:** $${Math.round(fin.quotedPrice).toLocaleString()}\n\n`
    navigator.clipboard
      .writeText(md)
      .then(() => toast.success("Summary copied to clipboard"))
      .catch(() => toast.error("Failed to copy to clipboard"))
  }

  const fin = initialEvaluation.financialSummary
  const scope = initialEvaluation.scopeSummary

  return (
    <div className="space-y-6 pb-10">
      {/* Top Response Readiness & Approval Header */}
      <div className="rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
        <div className="flex flex-col gap-4 border-b border-[#1E2D45] pb-4 md:flex-row md:items-start md:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <ShieldCheck className="h-5 w-5 text-blue-400" />
              <h1 className="text-lg font-semibold text-[#F1F5F9]">
                Response Readiness &amp; Approval
              </h1>
              <span
                className={`inline-flex items-center rounded-full border px-3 py-0.5 text-xs font-semibold uppercase tracking-wide ${stateBadgeStyle}`}
              >
                {effectiveState}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-[#94A3B8]">
              {initialEvaluation.completedAreasCount} /{" "}
              {initialEvaluation.totalAreasCount} readiness areas complete •{" "}
              <strong className="text-[#F1F5F9]">
                {initialEvaluation.blockers.length}
              </strong>{" "}
              {initialEvaluation.blockers.length === 1 ? "blocker" : "blockers"} •{" "}
              <strong className="text-[#F1F5F9]">
                {initialEvaluation.warnings.length}
              </strong>{" "}
              {initialEvaluation.warnings.length === 1 ? "warning" : "warnings"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isApproved ? (
              <button
                type="button"
                onClick={() => setShowReopenForm(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3.5 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reopen for Changes
              </button>
            ) : (
              <button
                type="button"
                disabled={effectiveState !== "Ready for Approval"}
                onClick={() => setShowApproveForm(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-40"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Approve Response
              </button>
            )}
          </div>
        </div>

        {/* Outdated Approval Banner */}
        {isApprovalOutdated && latestApproval && (
          <div className="mt-4 flex items-start gap-3 rounded-lg border border-amber-800/50 bg-amber-900/20 p-4 text-xs text-amber-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">
                Approval Outdated – Changes Since Approval
              </p>
              <p className="mt-0.5 opacity-90">
                Prior approval by {latestApproval.approved_by} on{" "}
                {new Date(latestApproval.approved_at).toLocaleString()} is no longer current because accepted estimate, schedule, governance, or proposal inputs changed. A new Review &amp; Approval cycle is required.
              </p>
            </div>
          </div>
        )}

        {/* Current Approved Details */}
        {isApproved && latestApproval && (
          <div className="mt-4 flex flex-col gap-2 rounded-lg border border-emerald-500/30 bg-emerald-900/20 p-4 text-xs text-emerald-300">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4" />
              <span>APPROVED</span>
            </div>
            <p>
              Approved by: <strong>{latestApproval.approved_by}</strong> • Approved
              at: <strong>{new Date(latestApproval.approved_at).toLocaleString()}</strong>
            </p>
            {latestApproval.approval_note && (
              <p className="opacity-90">Note: {latestApproval.approval_note}</p>
            )}
          </div>
        )}

        {/* Explicit Approval Confirmation Form */}
        {showApproveForm && !isApproved && (
          <div className="mt-4 space-y-3 rounded-xl border border-emerald-500/40 bg-emerald-900/10 p-4 text-xs">
            <p className="font-semibold text-emerald-300">
              Confirm Final Response Approval
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  Approver Name
                </label>
                <input
                  type="text"
                  value={approverName}
                  onChange={(e) => setApproverName(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  Approval Note (optional)
                </label>
                <input
                  type="text"
                  value={approvalNote}
                  onChange={(e) => setApprovalNote(e.target.value)}
                  placeholder="Sign-off conditions or context..."
                  className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowApproveForm(false)}
                className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-[#94A3B8]"
              >
                <X className="h-3 w-3" />
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApprove}
                disabled={submittingApproval}
                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3.5 py-1.5 font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                Confirm Approval
              </button>
            </div>
          </div>
        )}

        {/* Reopen Confirmation Form */}
        {showReopenForm && (
          <div className="mt-4 space-y-3 rounded-xl border border-amber-800/50 bg-amber-900/10 p-4 text-xs">
            <p className="font-semibold text-amber-300">
              Reopen Response for Changes
            </p>
            <input
              type="text"
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Reason for reopening (optional)..."
              className="w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowReopenForm(false)}
                className="rounded border border-[#1E2D45] bg-[#111827] px-3 py-1.5 text-[#94A3B8]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleReopen}
                disabled={submittingApproval}
                className="rounded bg-amber-600 px-3.5 py-1.5 font-medium text-white hover:bg-amber-700"
              >
                Confirm Reopen
              </button>
            </div>
          </div>
        )}

        {/* Major Readiness Cards */}
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          {initialEvaluation.areaCards.map((card) => {
            const Icon =
              card.status === "ready"
                ? CheckCircle2
                : card.status === "warning"
                ? AlertTriangle
                : XCircle
            const cls =
              card.status === "ready"
                ? "border-emerald-500/30 bg-[#0D1526] text-emerald-300"
                : card.status === "warning"
                ? "border-amber-800/50 bg-[#0D1526] text-amber-300"
                : "border-red-800 bg-red-900/10 text-red-300"

            return (
              <Link
                key={card.area}
                href={card.href}
                className={`block rounded-lg border p-3 transition-colors hover:bg-[#162032] ${cls}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[#F1F5F9]">
                    {card.area}
                  </span>
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                </div>
                <p className="mt-1 text-[11px] font-medium">{card.statusLabel}</p>
                <div className="mt-1.5 space-y-0.5 text-[10px] text-[#94A3B8]">
                  {card.summaryLines.map((line, i) => (
                    <p key={i} className="truncate">
                      {line}
                    </p>
                  ))}
                </div>
              </Link>
            )
          })}
        </div>
      </div>

      {/* Items Requiring Attention: Blockers & Warnings */}
      <div className="rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
        <h2 className="text-sm font-semibold text-[#F1F5F9]">
          Items Requiring Attention
        </h2>

        {initialEvaluation.blockers.length === 0 &&
        initialEvaluation.warnings.length === 0 ? (
          <p className="mt-3 text-xs text-emerald-300">
            All readiness checks passed with zero blockers or warnings.
          </p>
        ) : (
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {/* Blockers */}
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-red-300">
                Blockers ({initialEvaluation.blockers.length})
              </p>
              {initialEvaluation.blockers.length === 0 ? (
                <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3 text-xs text-[#94A3B8]">
                  No blockers remaining.
                </div>
              ) : (
                initialEvaluation.blockers.map((b) => (
                  <div
                    key={b.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-red-800 bg-red-900/15 p-3 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-red-300">{b.area}</span>
                      <p className="mt-0.5 text-[#F1F5F9]">{b.message}</p>
                    </div>
                    <Link
                      href={b.href}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-red-800 bg-[#111827] px-2.5 py-1 text-[11px] font-medium text-red-300 hover:bg-red-900/30"
                    >
                      {b.nextAction}
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>
                ))
              )}
            </div>

            {/* Warnings */}
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-amber-300">
                Warnings ({initialEvaluation.warnings.length})
              </p>
              {initialEvaluation.warnings.length === 0 ? (
                <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3 text-xs text-[#94A3B8]">
                  No warnings.
                </div>
              ) : (
                initialEvaluation.warnings.map((w) => (
                  <div
                    key={w.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-amber-800/50 bg-amber-900/15 p-3 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-amber-300">
                        {w.area}
                      </span>
                      <p className="mt-0.5 text-[#F1F5F9]">{w.message}</p>
                    </div>
                    <Link
                      href={w.href}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-800/50 bg-[#111827] px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-900/30"
                    >
                      {w.nextAction}
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Read-Only Summaries Grid */}
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Commercial / Estimate Summary */}
        <div className="space-y-3 rounded-xl border border-[#1E2D45] bg-[#111827] p-5 shadow-sm">
          <h2 className="border-b border-[#1E2D45] pb-2.5 text-sm font-semibold text-[#F1F5F9]">
            Commercial &amp; Effort Summary (Read-Only)
          </h2>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Base / Final Hours</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {Math.round(fin.baseHours)}h / {Math.round(fin.finalEstimatedHours)}h
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Staffing Hours</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {Math.round(fin.staffingHours)}h
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Duration / Team</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {fin.durationLabel} • {fin.teamSize} roles
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Onsite / Offshore</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {fin.onsitePercent}% / {fin.offshorePercent}%
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Labor Cost</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                ${Math.round(fin.laborCost).toLocaleString()}
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Quoted Price</p>
              <p className="mt-0.5 font-semibold text-emerald-300">
                ${Math.round(fin.quotedPrice).toLocaleString()}
              </p>
            </div>
            <div className="col-span-2 rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Margin</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {fin.marginPercent}% (${Math.round(fin.marginAmount).toLocaleString()})
              </p>
            </div>
          </div>
        </div>

        {/* Scope & Traceability Summary */}
        <div className="space-y-3 rounded-xl border border-[#1E2D45] bg-[#111827] p-5 shadow-sm">
          <h2 className="border-b border-[#1E2D45] pb-2.5 text-sm font-semibold text-[#F1F5F9]">
            Scope &amp; Governance Summary
          </h2>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Requirements</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {scope.requirementsCount} identified
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Mapped to WBS</p>
              <p className="mt-0.5 font-semibold text-blue-300">
                {scope.mappedRequirementsCount} / {scope.requirementsCount}
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">WBS Components</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {scope.wbsCount} ({scope.overallConfidence} conf.)
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Open High Risks</p>
              <p className="mt-0.5 font-semibold text-red-300">
                {scope.openHighRisks}
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Open Clarifications</p>
              <p className="mt-0.5 font-semibold text-amber-300">
                {scope.openClarifications}
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Confirmed Assump.</p>
              <p className="mt-0.5 font-semibold text-emerald-300">
                {scope.confirmedAssumptions}
              </p>
            </div>
          </div>
        </div>

        {/* Proposal Readiness & Authoritative Exec Summary Preview */}
        <div className="space-y-3 rounded-xl border border-[#1E2D45] bg-[#111827] p-5 shadow-sm">
          <div className="flex items-center justify-between border-b border-[#1E2D45] pb-2.5">
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              Proposal Readiness
            </h2>
            <Link
              href={`/projects/${project.id}/proposal`}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
            >
              Open Proposal
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Generated</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {proposalReadiness.generatedCount} / {proposalReadiness.totalSections}
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Reviewed / Approved</p>
              <p className="mt-0.5 font-semibold text-blue-300">
                {proposalReadiness.reviewedCount} / {proposalReadiness.approvedCount}
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">Stale Sections</p>
              <p className="mt-0.5 font-semibold text-amber-300">
                {proposalReadiness.staleCount}
              </p>
            </div>
            <div className="rounded bg-[#0D1526] p-2.5 border border-[#1E2D45]">
              <p className="text-[#94A3B8]">State</p>
              <p className="mt-0.5 font-semibold text-[#F1F5F9]">
                {proposalReadiness.state}
              </p>
            </div>
          </div>

          {proposalExecSummary && (
            <div className="rounded border border-[#1E2D45] bg-[#0D1526] p-2.5 text-xs">
              <p className="font-medium text-[#94A3B8]">
                Proposal Executive Summary (Read-Only)
              </p>
              <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[#F1F5F9]">
                {proposalExecSummary}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Internal Review Notes & Export Center */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Internal Review Notes */}
        <div className="space-y-3 rounded-xl border border-[#1E2D45] bg-[#111827] p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-[#F1F5F9]">
                Internal Review Notes
              </h2>
            </div>
            <span className="text-[11px] text-[#94A3B8]">
              Internal only — never included in customer Proposal
            </span>
          </div>
          <textarea
            rows={4}
            value={reviewNotes}
            onChange={(e) => setReviewNotes(e.target.value)}
            placeholder="Capture internal review feedback, sign-off conditions, or deal-desk notes..."
            className="w-full rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3 text-xs text-[#F1F5F9] focus:border-blue-500 focus:outline-none"
          />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleSaveNotes}
              disabled={savingNotes}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Save Review Notes
            </button>
          </div>
        </div>

        {/* Exports Center */}
        <div className="space-y-3 rounded-xl border border-[#1E2D45] bg-[#111827] p-5 shadow-sm">
          <div className="flex items-center gap-2 border-b border-[#1E2D45] pb-2.5">
            <FileText className="h-4 w-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-[#F1F5F9]">Exports</h2>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleExportInternalPdf}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
            >
              <Printer className="h-3.5 w-3.5" />
              Export Internal Estimate PDF
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
            >
              <Download className="h-3.5 w-3.5" />
              Export Estimate Excel
            </button>
            <button
              type="button"
              onClick={handleCopyMarkdown}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy Markdown
            </button>
          </div>

          <div className="rounded-lg border border-dashed border-[#1E2D45] bg-[#0D1526]/50 p-3 text-xs text-[#94A3B8]">
            <p className="font-medium text-[#F1F5F9]">Proposal Document Export</p>
            <p className="mt-0.5">Coming in next phase</p>
          </div>

          {approvals.length > 0 && (
            <div className="pt-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                Approval History ({approvals.length})
              </p>
              <div className="mt-1.5 space-y-1 text-[11px] text-[#94A3B8]">
                {approvals.slice(0, 5).map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between rounded border border-[#1E2D45] bg-[#0D1526] px-2.5 py-1.5"
                  >
                    <span>
                      <strong className="capitalize text-[#F1F5F9]">{a.state}</strong>{" "}
                      by {a.approved_by}
                    </span>
                    <span>{new Date(a.approved_at).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
