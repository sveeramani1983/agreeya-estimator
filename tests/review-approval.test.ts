import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import {
  PROPOSAL_SECTION_DEFINITIONS,
  buildSectionContext,
} from "../lib/proposal-helpers"
import {
  approveProjectResponse,
  createEstimateVersion,
  getProposalSourceSnapshot,
  getResponseApprovals,
  getReviewApprovalBundle,
  reopenProjectResponse,
  restoreEstimateVersion,
  saveHighLevelSchedule,
  saveProposalSection,
  saveReviewNotes,
  upsertAssumption,
} from "../lib/actions"

function createTempReviewProject(db: ReturnType<typeof getDb>, empty = false) {
  const projectId = uuidv4()
  const wbsId = uuidv4()
  const resId = uuidv4()

  db.prepare(
    `INSERT INTO projects (
      id, name, client_name, description, status,
      timeline_mode, timeline_duration_value, timeline_duration_unit, timeline_start
    ) VALUES (?, ?, 'Acme', 'Review test', 'draft', 'duration', ?, 'weeks', '2027-04-01')`
  ).run(projectId, `Review Test ${projectId.slice(0, 8)}`, empty ? null : 8)

  db.prepare(
    `INSERT INTO overhead_config (id, project_id, ba_enabled, ba_percent, qa_enabled, qa_percent, pm_enabled, pm_percent, project_contingency_percent)
     VALUES (?, ?, 1, 10, 1, 15, 1, 10, 10)`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO commercials_config (id, project_id, margin_percent, rates_include_margin, show_margin_to_client, quote_narrative)
     VALUES (?, ?, 20, 0, 0, 'Standard quote')`
  ).run(uuidv4(), projectId)

  if (!empty) {
    db.prepare(
      `INSERT INTO wbs_components (
        id, project_id, category, component_name, description,
        complexity, story_points, base_hours, confidence_level, sort_order, source_requirement_ids
      ) VALUES (?, ?, 'Backend', 'API Core', 'REST APIs', 'medium', 8, 100, 'high', 1, '["REQ-001"]')`
    ).run(wbsId, projectId)

    db.prepare(
      `INSERT INTO resources (id, project_id, name, role, rate_per_hour, allocation_start, allocation_end, location)
       VALUES (?, ?, 'Dev 1', 'Senior Engineer', 100, '2027-04-01', '2027-05-27', 'offshore')`
    ).run(resId, projectId)

    db.prepare(
      `INSERT INTO resource_loading (id, resource_id, project_id, period_label, hours)
       VALUES (?, ?, ?, '2027-04-05', 140)`
    ).run(uuidv4(), resId, projectId)

    db.prepare(
      `INSERT INTO billing_milestones (id, project_id, title, percentage, amount, trigger_type, sort_order)
       VALUES (?, ?, 'Kickoff', 100, 16800, 'contract_signing', 1)`
    ).run(uuidv4(), projectId)
  }

  return { projectId, wbsId, resId }
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM response_approvals WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM estimate_versions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM proposal_sections WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM high_level_schedules WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM billing_milestones WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM commercials_config WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM resource_loading WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM resources WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM assumptions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM overhead_config WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM wbs_components WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("Review & Approval Quality Gate", async (t) => {
  const db = getDb()

  await t.test("1. Empty project = Not Ready; partial project = Needs Review; complete reviewed project = Ready for Approval", async () => {
    const emptyProj = createTempReviewProject(db, true)
    const fullProj = createTempReviewProject(db, false)

    try {
      const emptyBundle = (await getReviewApprovalBundle(emptyProj.projectId))!
      assert.equal(emptyBundle.evaluation.state, "Not Ready")
      assert.ok(emptyBundle.evaluation.blockers.length > 0)

      // Partial fullProj (no schedule, no proposal) -> Needs Review
      let fullBundle = (await getReviewApprovalBundle(fullProj.projectId))!
      assert.equal(fullBundle.evaluation.state, "Needs Review")

      // Add schedule + all 13 reviewed proposal sections
      await saveHighLevelSchedule(
        fullProj.projectId,
        [
          {
            id: "p1",
            name: "Delivery",
            objective: "Deliver API",
            startPeriod: 1,
            endPeriod: 8,
            periodUnit: "weeks",
            wbsComponentIds: [fullProj.wbsId],
            deliverables: ["API"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "UAT",
          },
        ],
        "ai"
      )

      const snap = (await getProposalSourceSnapshot(fullProj.projectId))!
      for (const def of PROPOSAL_SECTION_DEFINITIONS) {
        const ctx = buildSectionContext(def.key, snap)
        await saveProposalSection(fullProj.projectId, def.key, {
          generatedText: `Reviewed ${def.title}`,
          status: "reviewed",
          contextHash: ctx.contextHash,
          markGeneratedNow: true,
        })
      }

      fullBundle = (await getReviewApprovalBundle(fullProj.projectId))!
      assert.equal(
        fullBundle.evaluation.blockers.length,
        0,
        JSON.stringify(fullBundle.evaluation.blockers)
      )
      // Warnings (e.g., AI pricing unavailable, tentative start date) must NOT block Ready for Approval
      assert.ok(fullBundle.evaluation.warnings.length > 0)
      assert.equal(fullBundle.evaluation.state, "Ready for Approval")
    } finally {
      cleanupTempProject(db, emptyProj.projectId)
      cleanupTempProject(db, fullProj.projectId)
    }
  })

  await t.test("2. Governance blocker and stale Proposal prevent Ready for Approval", async () => {
    const { projectId, wbsId } = createTempReviewProject(db, false)
    try {
      await saveHighLevelSchedule(
        projectId,
        [
          {
            id: "p1",
            name: "Delivery",
            objective: "Deliver",
            startPeriod: 1,
            endPeriod: 8,
            periodUnit: "weeks",
            wbsComponentIds: [wbsId],
            deliverables: ["API"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "UAT",
          },
        ],
        "ai"
      )
      const snap = (await getProposalSourceSnapshot(projectId))!
      for (const def of PROPOSAL_SECTION_DEFINITIONS) {
        const ctx = buildSectionContext(def.key, snap)
        await saveProposalSection(projectId, def.key, {
          generatedText: `Reviewed ${def.title}`,
          status: "reviewed",
          contextHash: ctx.contextHash,
          markGeneratedNow: true,
        })
      }

      // Add governance blocker (open High risk without mitigation)
      await upsertAssumption(projectId, {
        id: uuidv4(),
        project_id: projectId,
        type: "risk",
        title: "Unmitigated Blocker",
        description: "No mitigation",
        category: "Technical",
        likelihood: "high",
        impact: "high",
        risk_score: 9,
        mitigation: "",
        owner: "Lead",
        status: "open",
        sort_order: 1,
        created_at: new Date().toISOString(),
      })

      const bundle = (await getReviewApprovalBundle(projectId))!
      assert.equal(bundle.evaluation.state, "Needs Review")
      assert.ok(
        bundle.evaluation.blockers.some((b) => b.area === "Risks & Assumptions")
      )
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("3. Approval, Reopen preserving history, non-material Review Notes, and material change invalidation", async () => {
    const { projectId, wbsId } = createTempReviewProject(db, false)
    try {
      await saveHighLevelSchedule(
        projectId,
        [
          {
            id: "p1",
            name: "Delivery",
            objective: "Deliver",
            startPeriod: 1,
            endPeriod: 8,
            periodUnit: "weeks",
            wbsComponentIds: [wbsId],
            deliverables: ["API"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "UAT",
          },
        ],
        "ai"
      )
      const snap = (await getProposalSourceSnapshot(projectId))!
      for (const def of PROPOSAL_SECTION_DEFINITIONS) {
        const ctx = buildSectionContext(def.key, snap)
        await saveProposalSection(projectId, def.key, {
          generatedText: `Reviewed ${def.title}`,
          status: "reviewed",
          contextHash: ctx.contextHash,
          markGeneratedNow: true,
        })
      }

      const readyBundle = (await getReviewApprovalBundle(projectId))!
      assert.equal(readyBundle.evaluation.state, "Ready for Approval")

      await approveProjectResponse(projectId, {
        approvedBy: "Jane Reviewer",
        approvalNote: "Approved for Equifax submission",
        approvalContextHash: readyBundle.evaluation.approvalContextHash,
      })

      let approvedBundle = (await getReviewApprovalBundle(projectId))!
      assert.equal(approvedBundle.evaluation.state, "Approved")
      assert.equal(approvedBundle.evaluation.approvalOutdated, false)

      // Non-material change (internal Review Notes) must NOT invalidate approval or enter Proposal grounding
      await saveReviewNotes(projectId, "Internal deal-desk note only")
      approvedBundle = (await getReviewApprovalBundle(projectId))!
      assert.equal(approvedBundle.evaluation.state, "Approved")
      assert.equal(approvedBundle.evaluation.approvalOutdated, false)
      assert.equal(approvedBundle.reviewNotes, "Internal deal-desk note only")
      const execCtx = buildSectionContext(
        "executive_summary",
        (await getProposalSourceSnapshot(projectId))!
      )
      assert.equal(
        JSON.stringify(execCtx.contextData).includes("Internal deal-desk note only"),
        false
      )

      // Material change (WBS hours) must mark approval outdated
      db.prepare("UPDATE wbs_components SET base_hours = 200 WHERE id = ?").run(wbsId)
      const outdatedBundle = (await getReviewApprovalBundle(projectId))!
      assert.equal(outdatedBundle.evaluation.approvalOutdated, true)
      assert.notEqual(outdatedBundle.evaluation.state, "Approved")

      // Reopen preserves approval history
      await reopenProjectResponse(projectId, {
        reopenedBy: "Jane Reviewer",
        reopenReason: "Updating WBS hours",
      })
      const history = await getResponseApprovals(projectId)
      assert.equal(history.length, 1)
      assert.equal(history[0].state, "reopened")
      assert.equal(history[0].approved_by, "Jane Reviewer")

      // Versioning snapshots reviewNotes while keeping response_approvals immutable
      const v1 = await createEstimateVersion(projectId, "V1", "Review snap")
      await saveReviewNotes(projectId, "Mutated note")
      await restoreEstimateVersion(projectId, v1)
      const restoredBundle = (await getReviewApprovalBundle(projectId))!
      assert.equal(restoredBundle.reviewNotes, "Internal deal-desk note only")
      assert.equal((await getResponseApprovals(projectId)).length, 1)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("4. UI, navigation, exports, legacy Executive Summary removal, and theme checks", () => {
    const tabsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "components/project-tabs.tsx"),
      "utf8"
    )
    assert.equal(tabsSrc.includes("Review & Approval"), true)

    const reviewPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), "app/projects/[id]/review/page.tsx"),
      "utf8"
    )
    assert.equal(reviewPageSrc.includes("ReviewApprovalWorkspace"), true)
    assert.equal(reviewPageSrc.includes("ProjectSummary"), false)

    const uiSrc = fs.readFileSync(
      path.resolve(process.cwd(), "components/review-approval-workspace.tsx"),
      "utf8"
    )
    assert.equal(uiSrc.includes("Export Internal Estimate PDF"), true)
    assert.equal(uiSrc.includes("Proposal Document Export"), true)
    assert.equal(uiSrc.includes("Coming in next phase"), true)
    assert.equal(uiSrc.includes("dangerouslySetInnerHTML"), false)
    assert.equal(uiSrc.includes("next-themes"), false)
    assert.equal(uiSrc.includes("dark:"), false)
    assert.equal(uiSrc.includes("bg-[#111827]"), true)
  })
})
