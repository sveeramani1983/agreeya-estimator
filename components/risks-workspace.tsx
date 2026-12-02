"use client"

import React, { useMemo, useState } from "react"
import { v4 as uuidv4 } from "uuid"
import {
  Plus,
  Trash2,
  Pencil,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  MessageSquare,
  ChevronDown,
  ChevronUp,
  Check,
  X,
  RotateCcw,
} from "lucide-react"
import { toast } from "sonner"
import type {
  Assumption,
  AssumptionItemStatus,
  AssumptionItemType,
  ImpactClassification,
  WBSComponent,
} from "@/lib/types"
import {
  calcRiskScore,
  computeGovernanceSummary,
  draftAssumptionFromResponse,
  getEffectiveAssumptionType,
  getRiskSeverity,
  isRiskItem,
} from "@/lib/risks-assumptions-helpers"
import {
  confirmClarificationAsAssumption,
  deleteAssumption,
  upsertAssumption,
} from "@/lib/actions"

interface RisksWorkspaceProps {
  projectId: string
  initialItems: Assumption[]
  wbsComponents?: WBSComponent[]
}

const CATEGORIES = [
  "Scope",
  "Technical",
  "Resource",
  "Client",
  "Timeline",
  "Commercial",
  "Third Party",
  "Regulatory",
  "Client Scope Clarification",
  "Scope & Requirements",
]

const IMPACT_LEVELS: ImpactClassification[] = ["none", "low", "medium", "high"]

function parseReqIds(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
}

function ImpactBadges({ item }: { item: Assumption }) {
  const entries: Array<{ label: string; val: ImpactClassification | undefined }> = [
    { label: "Est", val: item.estimate_impact },
    { label: "Sched", val: item.schedule_impact },
    { label: "Comm", val: item.commercial_impact },
    { label: "Prop", val: item.proposal_impact },
  ]
  const active = entries.filter((e) => e.val && e.val !== "none")
  if (active.length === 0) return null

  const colorFor = (val: ImpactClassification) =>
    val === "high"
      ? "border-red-800 bg-red-900/20 text-red-300"
      : val === "medium"
      ? "border-amber-800/50 bg-amber-900/20 text-amber-300"
      : "border-[#1E2D45] bg-[#1E2D45] text-[#94A3B8]"

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {active.map((e) => (
        <span
          key={e.label}
          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium capitalize ${colorFor(
            e.val!
          )}`}
        >
          {e.label}: {e.val}
        </span>
      ))}
    </span>
  )
}

function StatusBadge({ status }: { status: AssumptionItemStatus }) {
  const map: Record<string, string> = {
    open: "border-blue-500/30 bg-blue-900/20 text-blue-300",
    confirmed: "border-emerald-500/30 bg-emerald-900/20 text-emerald-300",
    accepted: "border-emerald-500/30 bg-emerald-900/20 text-emerald-300",
    mitigating: "border-purple-500/30 bg-purple-900/20 text-purple-300",
    rejected: "border-red-800 bg-red-900/20 text-red-300",
    superseded: "border-[#1E2D45] bg-[#1E2D45] text-[#94A3B8]",
    resolved: "border-[#1E2D45] bg-[#1E2D45] text-[#94A3B8]",
    closed: "border-[#1E2D45] bg-[#1E2D45] text-[#94A3B8]",
    transferred: "border-amber-800/50 bg-amber-900/20 text-amber-300",
  }
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${
        map[status] || map.open
      }`}
    >
      {status}
    </span>
  )
}

export function RisksWorkspace({
  projectId,
  initialItems,
  wbsComponents = [],
}: RisksWorkspaceProps) {
  const [items, setItems] = useState<Assumption[]>(initialItems)
  const [activeTab, setActiveTab] = useState<"assumptions" | "risks">("assumptions")
  const [assumptionFilter, setAssumptionFilter] = useState<
    "all" | "open" | "clarifications" | "confirmed" | "closed"
  >("all")
  const [riskFilter, setRiskFilter] = useState<
    "open" | "high" | "medium" | "low" | "resolved" | "all"
  >("open")

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [editingItem, setEditingItem] = useState<Assumption | null>(null)
  const [reqIdsText, setReqIdsText] = useState("")
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [confirmTitleDraft, setConfirmTitleDraft] = useState("")
  const [saving, setSaving] = useState(false)

  const governance = useMemo(() => computeGovernanceSummary(items), [items])

  const wbsById = useMemo(() => {
    const map = new Map<string, WBSComponent>()
    for (const w of wbsComponents) map.set(w.id, w)
    return map
  }, [wbsComponents])

  const assumptionsList = useMemo(
    () => items.filter((i) => !isRiskItem(i)),
    [items]
  )
  const risksList = useMemo(() => items.filter((i) => isRiskItem(i)), [items])

  const filteredAssumptions = useMemo(() => {
    return assumptionsList.filter((item) => {
      const effType = getEffectiveAssumptionType(item)
      if (assumptionFilter === "open") return item.status === "open"
      if (assumptionFilter === "clarifications") return effType === "clarification"
      if (assumptionFilter === "confirmed")
        return item.status === "confirmed" || item.status === "accepted"
      if (assumptionFilter === "closed")
        return item.status === "rejected" || item.status === "superseded"
      return true
    })
  }, [assumptionsList, assumptionFilter])

  const filteredRisks = useMemo(() => {
    return risksList.filter((item) => {
      const sev = getRiskSeverity(item.risk_score, item.likelihood, item.impact)
      const isResolved = item.status === "resolved" || item.status === "closed"
      if (riskFilter === "open") return !isResolved
      if (riskFilter === "resolved") return isResolved
      if (riskFilter === "high") return !isResolved && sev === "high"
      if (riskFilter === "medium") return !isResolved && sev === "medium"
      if (riskFilter === "low") return !isResolved && sev === "low"
      return true
    })
  }, [risksList, riskFilter])

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const startNewAssumption = () => {
    const fresh: Assumption = {
      id: uuidv4(),
      project_id: projectId,
      type: "assumption",
      title: "",
      description: "",
      category: "Scope",
      likelihood: "medium",
      impact: "medium",
      risk_score: null,
      mitigation: null,
      owner: null,
      status: "open",
      sort_order: items.length + 1,
      source: "manual",
      source_requirement_ids: [],
      related_wbs_ids: [],
      customer_response: "",
      estimate_impact: "none",
      schedule_impact: "none",
      commercial_impact: "none",
      proposal_impact: "none",
      notes: "",
      created_at: new Date().toISOString(),
    }
    setEditingItem(fresh)
    setReqIdsText("")
    setActiveTab("assumptions")
  }

  const startNewRisk = () => {
    const fresh: Assumption = {
      id: uuidv4(),
      project_id: projectId,
      type: "risk",
      title: "",
      description: "",
      category: "Technical",
      likelihood: "medium",
      impact: "medium",
      risk_score: 4,
      mitigation: "",
      owner: "",
      status: "open",
      sort_order: items.length + 1,
      source: "manual",
      source_requirement_ids: [],
      related_wbs_ids: [],
      customer_response: null,
      estimate_impact: "none",
      schedule_impact: "none",
      commercial_impact: "none",
      proposal_impact: "none",
      notes: "",
      created_at: new Date().toISOString(),
    }
    setEditingItem(fresh)
    setReqIdsText("")
    setActiveTab("risks")
  }

  const startEditing = (item: Assumption) => {
    setEditingItem({
      ...item,
      source_requirement_ids: [...(item.source_requirement_ids || [])],
      related_wbs_ids: [...(item.related_wbs_ids || [])],
    })
    setReqIdsText((item.source_requirement_ids || []).join(", "))
  }

  const handleSaveEdit = async () => {
    if (!editingItem || !editingItem.title.trim()) {
      toast.error("Title is required")
      return
    }
    setSaving(true)
    try {
      const updated: Assumption = {
        ...editingItem,
        title: editingItem.title.trim(),
        source_requirement_ids: parseReqIds(reqIdsText),
        risk_score:
          editingItem.type === "risk"
            ? calcRiskScore(editingItem.likelihood, editingItem.impact)
            : editingItem.risk_score,
        updated_at: new Date().toISOString(),
      }
      await upsertAssumption(projectId, updated)
      setItems((prev) => {
        const exists = prev.some((i) => i.id === updated.id)
        return exists
          ? prev.map((i) => (i.id === updated.id ? updated : i))
          : [...prev, updated]
      })
      setEditingItem(null)
      toast.success(
        updated.type === "risk" ? "Risk saved" : "Assumption / Clarification saved"
      )
    } catch {
      toast.error("Failed to save record")
    } finally {
      setSaving(false)
    }
  }

  const handleQuickStatus = async (
    item: Assumption,
    nextStatus: AssumptionItemStatus
  ) => {
    setSaving(true)
    try {
      const updated: Assumption = {
        ...item,
        status: nextStatus,
        updated_at: new Date().toISOString(),
      }
      await upsertAssumption(projectId, updated)
      setItems((prev) => prev.map((i) => (i.id === item.id ? updated : i)))
      toast.success(`Updated status to ${nextStatus}`)
    } catch {
      toast.error("Failed to update status")
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmClarification = async (item: Assumption) => {
    const nextTitle = confirmTitleDraft.trim()
    if (!nextTitle) {
      toast.error("Confirmed assumption statement cannot be empty")
      return
    }
    setSaving(true)
    try {
      await confirmClarificationAsAssumption(projectId, item.id, nextTitle)
      setItems((prev) =>
        prev.map((i) =>
          i.id === item.id
            ? {
                ...i,
                type: "assumption",
                status: "confirmed",
                title: nextTitle,
                updated_at: new Date().toISOString(),
              }
            : i
        )
      )
      setConfirmingId(null)
      toast.success("Confirmed as authoritative assumption")
    } catch {
      toast.error("Failed to confirm assumption")
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (id: string) => {
    setSaving(true)
    try {
      await deleteAssumption(projectId, id)
      setItems((prev) => prev.filter((i) => i.id !== id))
      if (editingItem?.id === id) setEditingItem(null)
      toast.success("Record deleted")
    } catch {
      toast.error("Failed to delete record")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6 pb-10">
      {/* Top Risk & Assumption Summary Header */}
      <div className="rounded-xl border border-[#1E2D45] bg-[#111827] p-6 shadow-sm">
        <div className="flex flex-col gap-4 border-b border-[#1E2D45] pb-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="h-5 w-5 text-blue-400" />
              <h1 className="text-lg font-semibold text-[#F1F5F9]">
                Risks &amp; Assumptions Governance
              </h1>
            </div>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Track clarifications, confirmed assumptions, dependencies, and deterministic risk scoring before Proposal and Final Review.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={startNewAssumption}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E2D45] bg-[#0D1526] px-3 py-1.5 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2D45]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Assumption / Clarification
            </button>
            <button
              type="button"
              onClick={startNewRisk}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Risk
            </button>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3.5">
            <p className="font-medium text-[#94A3B8]">Assumptions &amp; Clarifications</p>
            <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
              {governance.openAssumptionCount} Open • {governance.confirmedAssumptionCount} Confirmed
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              {governance.openClarificationCount} open clarifications ({governance.openMaterialClarificationCount} material)
            </p>
          </div>

          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3.5">
            <p className="font-medium text-[#94A3B8]">Risks by Severity</p>
            <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
              <span className="text-red-300">{governance.riskHighTotal} High</span> •{" "}
              <span className="text-amber-300">{governance.riskMediumTotal} Medium</span> •{" "}
              <span className="text-emerald-300">{governance.riskLowTotal} Low</span>
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              {governance.openRiskCount} active • {governance.resolvedRiskCount} resolved
            </p>
          </div>

          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3.5">
            <p className="font-medium text-[#94A3B8]">High-Impact Assumptions</p>
            <p className="mt-1 text-base font-semibold text-[#F1F5F9]">
              Est: {governance.assumptionsHighEstimateImpact} • Sched: {governance.assumptionsHighScheduleImpact} • Comm: {governance.assumptionsHighCommercialImpact}
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              Inform decisions without auto-altering totals
            </p>
          </div>

          <div className="rounded-lg border border-[#1E2D45] bg-[#0D1526] p-3.5">
            <p className="font-medium text-[#94A3B8]">Governance Blockers</p>
            <p
              className={`mt-1 text-base font-semibold ${
                governance.criticalGovernanceBlockers.length > 0
                  ? "text-red-300"
                  : "text-emerald-300"
              }`}
            >
              {governance.criticalGovernanceBlockers.length}{" "}
              {governance.criticalGovernanceBlockers.length === 1 ? "Blocker" : "Blockers"}
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              High commercial/estimate open items or unmitigated high risks
            </p>
          </div>
        </div>

        {/* Presales Governance Signals */}
        {governance.signals.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {governance.signals.map((sig, i) => (
              <span
                key={i}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-800/50 bg-amber-900/20 px-3 py-1 text-[11px] font-medium text-amber-300"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                {sig}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Inline Editor Drawer */}
      {editingItem && (
        <div className="space-y-4 rounded-xl border border-blue-500/40 bg-blue-900/10 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              {editingItem.type === "risk"
                ? "Edit / Add Risk"
                : "Edit / Add Assumption or Clarification"}
            </h2>
            <button
              type="button"
              onClick={() => setEditingItem(null)}
              className="text-xs text-[#94A3B8] hover:text-[#F1F5F9]"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-3 md:grid-cols-4">
            <div className="md:col-span-2">
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Title / Statement
              </label>
              <input
                type="text"
                value={editingItem.title}
                onChange={(e) =>
                  setEditingItem({ ...editingItem, title: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>

            {editingItem.type !== "risk" && (
              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  Type
                </label>
                <select
                  value={editingItem.type}
                  onChange={(e) =>
                    setEditingItem({
                      ...editingItem,
                      type: e.target.value as AssumptionItemType,
                    })
                  }
                  className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                >
                  <option value="clarification">Clarification</option>
                  <option value="assumption">Assumption</option>
                  <option value="dependency">Dependency</option>
                  <option value="constraint">Constraint</option>
                </select>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Category
              </label>
              <select
                value={editingItem.category || "Scope"}
                onChange={(e) =>
                  setEditingItem({ ...editingItem, category: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">
              Description
            </label>
            <textarea
              rows={2}
              value={editingItem.description || ""}
              onChange={(e) =>
                setEditingItem({ ...editingItem, description: e.target.value })
              }
              className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            />
          </div>

          {editingItem.type !== "risk" ? (
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Customer Response / Resolution
              </label>
              <textarea
                rows={2}
                value={editingItem.customer_response || ""}
                onChange={(e) =>
                  setEditingItem({
                    ...editingItem,
                    customer_response: e.target.value,
                  })
                }
                placeholder="Record customer clarification answer here..."
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-4">
              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  Likelihood
                </label>
                <select
                  value={editingItem.likelihood}
                  onChange={(e) =>
                    setEditingItem({
                      ...editingItem,
                      likelihood: e.target.value as "low" | "medium" | "high",
                    })
                  }
                  className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                >
                  <option value="low">Low (1)</option>
                  <option value="medium">Medium (2)</option>
                  <option value="high">High (3)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  Impact
                </label>
                <select
                  value={editingItem.impact}
                  onChange={(e) =>
                    setEditingItem({
                      ...editingItem,
                      impact: e.target.value as "low" | "medium" | "high",
                    })
                  }
                  className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                >
                  <option value="low">Low (1)</option>
                  <option value="medium">Medium (2)</option>
                  <option value="high">High (3)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  Calculated Score &amp; Severity
                </label>
                <div className="mt-1 rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]">
                  {(() => {
                    const sc = calcRiskScore(editingItem.likelihood, editingItem.impact)
                    const sev = getRiskSeverity(sc)
                    return `Score: ${sc} (${sev.toUpperCase()})`
                  })()}
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  Owner
                </label>
                <input
                  type="text"
                  value={editingItem.owner || ""}
                  onChange={(e) =>
                    setEditingItem({ ...editingItem, owner: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                />
              </div>
              <div className="md:col-span-4">
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  Mitigation Plan
                </label>
                <textarea
                  rows={2}
                  value={editingItem.mitigation || ""}
                  onChange={(e) =>
                    setEditingItem({ ...editingItem, mitigation: e.target.value })
                  }
                  className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                />
              </div>
            </div>
          )}

          {/* 4-Dimension Impact Classifications */}
          <div className="grid gap-3 md:grid-cols-4">
            {(
              [
                ["Estimate Impact", "estimate_impact"],
                ["Schedule Impact", "schedule_impact"],
                ["Commercial Impact", "commercial_impact"],
                ["Proposal Impact", "proposal_impact"],
              ] as const
            ).map(([label, field]) => (
              <div key={field}>
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  {label}
                </label>
                <select
                  value={editingItem[field] || "none"}
                  onChange={(e) =>
                    setEditingItem({
                      ...editingItem,
                      [field]: e.target.value as ImpactClassification,
                    })
                  }
                  className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs capitalize text-[#F1F5F9]"
                >
                  {IMPACT_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {/* Traceability & Notes */}
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Related Requirement IDs (comma-separated, e.g. REQ-001, REQ-004)
              </label>
              <input
                type="text"
                value={reqIdsText}
                onChange={(e) => setReqIdsText(e.target.value)}
                placeholder="REQ-001, REQ-003"
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Governance Notes
              </label>
              <input
                type="text"
                value={editingItem.notes || ""}
                onChange={(e) =>
                  setEditingItem({ ...editingItem, notes: e.target.value })
                }
                className="mt-1 w-full rounded-md border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
              />
            </div>
          </div>

          {editingItem.type === "risk" && wbsComponents.length > 0 && (
            <div>
              <label className="block text-[11px] font-medium text-[#94A3B8]">
                Related WBS Components
              </label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {wbsComponents.map((wbs) => {
                  const selected = (editingItem.related_wbs_ids || []).includes(
                    wbs.id
                  )
                  return (
                    <button
                      key={wbs.id}
                      type="button"
                      onClick={() => {
                        const cur = editingItem.related_wbs_ids || []
                        const next = selected
                          ? cur.filter((id) => id !== wbs.id)
                          : [...cur, wbs.id]
                        setEditingItem({ ...editingItem, related_wbs_ids: next })
                      }}
                      className={`rounded border px-2 py-0.5 text-[11px] ${
                        selected
                          ? "border-blue-500 bg-blue-900/20 text-blue-300 font-medium"
                          : "border-[#1E2D45] bg-[#111827] text-[#94A3B8]"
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
              onClick={handleSaveEdit}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Save
            </button>
          </div>
        </div>
      )}

      {/* Internal View Switcher: Assumptions | Risks */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("assumptions")}
            className={`rounded-lg border px-3.5 py-1.5 text-xs font-medium ${
              activeTab === "assumptions"
                ? "border-blue-500 bg-blue-900/20 text-blue-300"
                : "border-[#1E2D45] bg-[#111827] text-[#94A3B8] hover:bg-[#1E2D45]"
            }`}
          >
            Assumptions &amp; Clarifications ({assumptionsList.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("risks")}
            className={`rounded-lg border px-3.5 py-1.5 text-xs font-medium ${
              activeTab === "risks"
                ? "border-blue-500 bg-blue-900/20 text-blue-300"
                : "border-[#1E2D45] bg-[#111827] text-[#94A3B8] hover:bg-[#1E2D45]"
            }`}
          >
            Risks ({risksList.length})
          </button>
        </div>

        {/* Filters */}
        {activeTab === "assumptions" ? (
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ["all", "All"],
                ["open", "Open"],
                ["clarifications", "Clarifications"],
                ["confirmed", "Confirmed"],
                ["closed", "Rejected / Superseded"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setAssumptionFilter(val)}
                className={`rounded-md border px-2.5 py-1 text-[11px] ${
                  assumptionFilter === val
                    ? "border-blue-500 bg-blue-900/20 text-blue-300"
                    : "border-[#1E2D45] bg-[#111827] text-[#94A3B8]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ["open", "Open"],
                ["high", "High"],
                ["medium", "Medium"],
                ["low", "Low"],
                ["resolved", "Resolved"],
                ["all", "All"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setRiskFilter(val)}
                className={`rounded-md border px-2.5 py-1 text-[11px] ${
                  riskFilter === val
                    ? "border-blue-500 bg-blue-900/20 text-blue-300"
                    : "border-[#1E2D45] bg-[#111827] text-[#94A3B8]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* List Content */}
      {activeTab === "assumptions" ? (
        <div className="space-y-3">
          {filteredAssumptions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#1E2D45] bg-[#111827] p-8 text-center text-xs text-[#94A3B8]">
              No assumptions or clarifications match this filter.
            </div>
          ) : (
            filteredAssumptions.map((item) => {
              const effType = getEffectiveAssumptionType(item)
              const expanded = Boolean(expandedIds[item.id])

              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-[#1E2D45] bg-[#111827] p-4 shadow-sm"
                >
                  <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                          {effType}
                        </span>
                        <StatusBadge status={item.status} />
                        {item.category && (
                          <span className="rounded bg-[#1E2D45] px-2 py-0.5 text-[10px] text-[#94A3B8]">
                            {item.category}
                          </span>
                        )}
                        <ImpactBadges item={item} />
                        {(item.source_requirement_ids || []).map((reqId) => (
                          <span
                            key={reqId}
                            className="rounded border border-blue-500/30 bg-blue-900/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-300"
                          >
                            {reqId}
                          </span>
                        ))}
                      </div>
                      <h3 className="text-sm font-medium text-[#F1F5F9]">
                        {item.title}
                      </h3>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => startEditing(item)}
                        className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-[#F1F5F9]"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit / Response
                      </button>

                      {item.status === "open" && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmingId(item.id)
                              setConfirmTitleDraft(
                                item.customer_response
                                  ? draftAssumptionFromResponse(
                                      item.title,
                                      item.customer_response
                                    )
                                  : item.title.replace(/^\[Clarification\]\s*/i, "")
                              )
                            }}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-900/20 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-900/30"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            Confirm as Assumption
                          </button>
                          <button
                            type="button"
                            onClick={() => handleQuickStatus(item, "rejected")}
                            className="rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-1 text-[11px] text-red-300 hover:bg-red-900/20"
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            onClick={() => handleQuickStatus(item, "superseded")}
                            className="rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-1 text-[11px] text-[#94A3B8] hover:bg-[#1E2D45]"
                          >
                            Superseded
                          </button>
                        </>
                      )}

                      {item.status !== "open" && (
                        <button
                          type="button"
                          onClick={() => handleQuickStatus(item, "open")}
                          className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-[#F1F5F9]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reopen
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => toggleExpand(item.id)}
                        className="rounded border border-[#1E2D45] bg-[#0D1526] p-1 text-[#94A3B8] hover:text-[#F1F5F9]"
                        aria-label="Toggle details"
                      >
                        {expanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Explicit Confirm as Assumption Bar */}
                  {confirmingId === item.id && (
                    <div className="mt-3 space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-900/10 p-3 text-xs">
                      <p className="font-medium text-emerald-300">
                        Confirm Authoritative Assumption Statement
                      </p>
                      <input
                        type="text"
                        value={confirmTitleDraft}
                        onChange={(e) => setConfirmTitleDraft(e.target.value)}
                        className="w-full rounded border border-[#1E2D45] bg-[#111827] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmingId(null)}
                          className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#111827] px-2.5 py-1 text-[11px] text-[#94A3B8]"
                        >
                          <X className="h-3 w-3" />
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleConfirmClarification(item)}
                          disabled={saving}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
                        >
                          <Check className="h-3 w-3" />
                          Confirm
                        </button>
                      </div>
                    </div>
                  )}

                  {expanded && (
                    <div className="mt-3 space-y-2 border-t border-[#1E2D45] pt-3 text-xs text-[#94A3B8]">
                      {item.description && (
                        <p className="whitespace-pre-wrap">{item.description}</p>
                      )}
                      {item.customer_response && (
                        <div className="rounded border border-[#1E2D45] bg-[#0D1526] p-2.5">
                          <p className="flex items-center gap-1 font-medium text-[#F1F5F9]">
                            <MessageSquare className="h-3 w-3 text-blue-400" />
                            Customer Response
                          </p>
                          <p className="mt-1 whitespace-pre-wrap">
                            {item.customer_response}
                          </p>
                        </div>
                      )}
                      {item.notes && <p>Notes: {item.notes}</p>}
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => handleDelete(item.id)}
                          className="inline-flex items-center gap-1 text-[11px] text-red-400 hover:text-red-300"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredRisks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#1E2D45] bg-[#111827] p-8 text-center text-xs text-[#94A3B8]">
              No risks match this filter.
            </div>
          ) : (
            filteredRisks.map((item) => {
              const score =
                item.risk_score ?? calcRiskScore(item.likelihood, item.impact)
              const sev = getRiskSeverity(score, item.likelihood, item.impact)
              const expanded = Boolean(expandedIds[item.id])
              const sevBadge =
                sev === "high"
                  ? "border-red-800 bg-red-900/20 text-red-300"
                  : sev === "medium"
                  ? "border-amber-800/50 bg-amber-900/20 text-amber-300"
                  : "border-emerald-500/30 bg-emerald-900/20 text-emerald-300"

              const isResolved =
                item.status === "resolved" || item.status === "closed"

              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-[#1E2D45] bg-[#111827] p-4 shadow-sm"
                >
                  <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${sevBadge}`}
                        >
                          {sev} (Score {score})
                        </span>
                        <StatusBadge status={item.status} />
                        {item.category && (
                          <span className="rounded bg-[#1E2D45] px-2 py-0.5 text-[10px] text-[#94A3B8]">
                            {item.category}
                          </span>
                        )}
                        {item.owner && (
                          <span className="text-[11px] text-[#94A3B8]">
                            Owner: <strong className="text-[#F1F5F9]">{item.owner}</strong>
                          </span>
                        )}
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] ${
                            item.mitigation && item.mitigation.trim()
                              ? "bg-emerald-900/20 text-emerald-300"
                              : "bg-red-900/20 text-red-300"
                          }`}
                        >
                          {item.mitigation && item.mitigation.trim()
                            ? "Mitigated"
                            : "No Mitigation"}
                        </span>
                        <ImpactBadges item={item} />
                      </div>
                      <h3 className="text-sm font-medium text-[#F1F5F9]">
                        {item.title}
                      </h3>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#94A3B8]">
                        <span>
                          Likelihood: <strong className="capitalize">{item.likelihood}</strong> • Impact:{" "}
                          <strong className="capitalize">{item.impact}</strong>
                        </span>
                        {(item.source_requirement_ids || []).map((reqId) => (
                          <span
                            key={reqId}
                            className="rounded border border-blue-500/30 bg-blue-900/20 px-1.5 py-0.5 font-mono text-[10px] text-blue-300"
                          >
                            {reqId}
                          </span>
                        ))}
                        {(item.related_wbs_ids || []).map((wId) => {
                          const wbs = wbsById.get(wId)
                          if (!wbs) return null
                          return (
                            <span
                              key={wId}
                              className="rounded border border-[#1E2D45] bg-[#0D1526] px-1.5 py-0.5 text-[10px] text-[#94A3B8]"
                            >
                              WBS: {wbs.component_name}
                            </span>
                          )
                        })}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => startEditing(item)}
                        className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-[#F1F5F9]"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </button>

                      {!isResolved ? (
                        <>
                          {item.status !== "mitigating" && (
                            <button
                              type="button"
                              onClick={() => handleQuickStatus(item, "mitigating")}
                              className="rounded border border-purple-500/30 bg-purple-900/20 px-2 py-1 text-[11px] text-purple-300"
                            >
                              Mitigating
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleQuickStatus(item, "resolved")}
                            className="rounded border border-emerald-500/30 bg-emerald-900/20 px-2 py-1 text-[11px] text-emerald-300"
                          >
                            Resolve
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleQuickStatus(item, "open")}
                          className="inline-flex items-center gap-1 rounded border border-[#1E2D45] bg-[#0D1526] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-[#F1F5F9]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reopen
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => toggleExpand(item.id)}
                        className="rounded border border-[#1E2D45] bg-[#0D1526] p-1 text-[#94A3B8] hover:text-[#F1F5F9]"
                        aria-label="Toggle risk details"
                      >
                        {expanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {expanded && (
                    <div className="mt-3 space-y-2 border-t border-[#1E2D45] pt-3 text-xs text-[#94A3B8]">
                      {item.description && (
                        <p className="whitespace-pre-wrap">{item.description}</p>
                      )}
                      {item.mitigation && (
                        <div className="rounded border border-[#1E2D45] bg-[#0D1526] p-2.5">
                          <p className="font-medium text-[#F1F5F9]">Mitigation Plan</p>
                          <p className="mt-1 whitespace-pre-wrap">{item.mitigation}</p>
                        </div>
                      )}
                      {item.notes && <p>Notes: {item.notes}</p>}
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => handleDelete(item.id)}
                          className="inline-flex items-center gap-1 text-[11px] text-red-400 hover:text-red-300"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
