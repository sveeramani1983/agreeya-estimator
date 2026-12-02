import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import {
  compareVersionSnapshots,
  extractVersionBaselineSummary,
  parseVersionSnapshot,
} from "../lib/versions-history-helpers"
import {
  approveProjectResponse,
  createEstimateVersion,
  getAssumptions,
  getBillingMilestones,
  getEstimateVersions,
  getHighLevelSchedule,
  getProjectAiUsageEvents,
  getProposalSections,
  getResponseApprovals,
  getReviewApprovalBundle,
  getVersionsHistoryBundle,
  getWBSComponents,
  recordAiUsageEvent,
  restoreEstimateVersion,
  saveHighLevelSchedule,
  saveProposalSection,
  saveReviewNotes,
  upsertAssumption,
} from "../lib/actions"

function createTempVersionProject(db: ReturnType<typeof getDb>) {
  const projectId = uuidv4()
  const wbsId = uuidv4()
  const resId = uuidv4()

  db.prepare(
    `INSERT INTO projects (
      id, name, client_name, description, status,
      timeline_mode, timeline_duration_value, timeline_duration_unit, timeline_start
    ) VALUES (?, ?, 'Globex', 'Versions test', 'draft', 'duration', 8, 'weeks', '2027-05-01')`
  ).run(projectId, `Versions Test ${projectId.slice(0, 8)}`)

  db.prepare(
    `INSERT INTO overhead_config (id, project_id, ba_enabled, ba_percent, qa_enabled, qa_percent, pm_enabled, pm_percent, project_contingency_percent)
     VALUES (?, ?, 1, 10, 1, 15, 1, 10, 10)`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO commercials_config (id, project_id, margin_percent, rates_include_margin, show_margin_to_client, quote_narrative)
     VALUES (?, ?, 20, 0, 0, 'Initial quote')`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO wbs_components (
      id, project_id, category, component_name, description,
      complexity, story_points, base_hours, confidence_level, sort_order, source_requirement_ids
    ) VALUES (?, ?, 'Backend', 'Ledger API', 'Core ledger', 'medium', 8, 120, 'high', 1, '["REQ-001"]')`
  ).run(wbsId, projectId)

  db.prepare(
    `INSERT INTO resources (id, project_id, name, role, rate_per_hour, allocation_start, allocation_end, location)
     VALUES (?, ?, 'Dev 1', 'Senior Engineer', 100, '2027-05-01', '2027-06-26', 'offshore')`
  ).run(resId, projectId)

  db.prepare(
    `INSERT INTO resource_loading (id, resource_id, project_id, period_label, hours)
     VALUES (?, ?, ?, '2027-05-03', 160)`
  ).run(uuidv4(), resId, projectId)

  db.prepare(
    `INSERT INTO billing_milestones (id, project_id, title, percentage, amount, trigger_type, sort_order)
     VALUES (?, ?, 'Kickoff', 100, 19200, 'contract_signing', 1)`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO rfp_analyses (id, project_id, filename, file_size, analysis_json, source_text)
     VALUES (?, ?, 'rfp.txt', 100, ?, 'SENSITIVE_RAW_SOURCE_TEXT_DO_NOT_DUPLICATE')`
  ).run(uuidv4(), projectId, JSON.stringify({ summary: "Ledger modernization", requirements: [{ id: "REQ-001" }] }))

  return { projectId, wbsId, resId }
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM ai_usage_events WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM response_approvals WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM estimate_versions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM proposal_sections WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM high_level_schedules WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM rfp_analyses WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM billing_milestones WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM commercials_config WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM resource_loading WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM resources WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM assumptions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM overhead_config WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM wbs_components WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("Versions & History Hardening", async (t) => {
  const db = getDb()

  await t.test("1. Sequential numbering (v1, v2), full baseline capture, and no raw source_text duplication", async () => {
    const { projectId, wbsId } = createTempVersionProject(db)
    try {
      await saveHighLevelSchedule(
        projectId,
        [
          {
            id: "p1",
            name: "Phase 1",
            objective: "Build",
            startPeriod: 1,
            endPeriod: 4,
            periodUnit: "weeks",
            wbsComponentIds: [wbsId],
            deliverables: ["API"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "QA",
          },
        ],
        "ai"
      )
      await saveProposalSection(projectId, "executive_summary", {
        generatedText: "Exec summary v1",
        status: "reviewed",
        contextHash: "h1",
      })
      await saveReviewNotes(projectId, "Internal v1 note")

      const v1Id = await createEstimateVersion(projectId, "Initial AI Estimate", "Baseline v1", "Alice")
      const v2Id = await createEstimateVersion(projectId, "Discovery Updates", "Baseline v2", "Bob")

      const versions = await getEstimateVersions(projectId)
      assert.equal(versions.length, 2)
      // Ordered newest first
      assert.equal(versions[0].id, v2Id)
      assert.equal(versions[0].version_number, 2)
      assert.equal(versions[0].created_by, "Bob")
      assert.equal(versions[1].id, v1Id)
      assert.equal(versions[1].version_number, 1)
      assert.equal(versions[1].created_by, "Alice")

      // Must not duplicate raw source_text
      assert.equal(
        versions[0].snapshot.includes("SENSITIVE_RAW_SOURCE_TEXT_DO_NOT_DUPLICATE"),
        false
      )

      const snap = parseVersionSnapshot(versions[0].snapshot)
      assert.equal(snap.wbsComponents?.length, 1)
      assert.equal(snap.billingMilestones?.length, 1)
      assert.equal(snap.proposalSections?.length, 1)
      assert.equal(snap.reviewState?.reviewNotes, "Internal v1 note")

      const sum = extractVersionBaselineSummary(versions[0])
      assert.equal(sum.wbsCount, 1)
      assert.equal(sum.schedulePhaseCount, 1)
      assert.equal(sum.proposalGeneratedCount, 1)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("2. Deterministic compare (version-to-version & version-to-current) with safe zero-baseline percentages", async () => {
    const { projectId, wbsId } = createTempVersionProject(db)
    try {
      await createEstimateVersion(projectId, "Baseline v1", null, "Alice")

      // Mutate WBS, resources, commercials, governance, proposal
      const newWbsId = uuidv4()
      db.prepare(
        `INSERT INTO wbs_components (id, project_id, category, component_name, complexity, story_points, base_hours, confidence_level, sort_order)
         VALUES (?, ?, 'Frontend', 'Admin UI', 'medium', 5, 80, 'medium', 2)`
      ).run(newWbsId, projectId)
      db.prepare("UPDATE commercials_config SET margin_percent = 25 WHERE project_id = ?").run(projectId)
      await upsertAssumption(projectId, {
        id: uuidv4(),
        project_id: projectId,
        type: "risk",
        title: "New High Risk",
        description: "Desc",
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

      const bundle = await getVersionsHistoryBundle(projectId)
      const v1Snap = parseVersionSnapshot(bundle.versions[0].snapshot)
      const diff = compareVersionSnapshots(v1Snap, bundle.currentSnapshot)

      assert.ok(diff.totalMaterialChanges > 0)
      const estGroup = diff.groups.find((g) => g.group === "Scope / Estimate")!
      assert.ok(estGroup.textChanges.some((t) => t.includes("Added WBS: Admin UI")))
      const finalHoursDelta = estGroup.metrics.find((m) => m.label === "Final Hours")!
      assert.equal(finalHoursDelta.from < finalHoursDelta.to, true)

      const govGroup = diff.groups.find((g) => g.group === "Governance")!
      const highRiskDelta = govGroup.metrics.find((m) => m.label === "Open High Risks")!
      assert.equal(highRiskDelta.from, 0)
      assert.equal(highRiskDelta.to, 1)
      // Zero baseline must yield null percentChange (never Infinity/NaN)
      assert.equal(highRiskDelta.percentChange, null)
      assert.ok(wbsId)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("3. Restore creates recovery backup, restores state, preserves immutable AI telemetry & approvals, and handles legacy snapshots", async () => {
    const { projectId, wbsId } = createTempVersionProject(db)
    try {
      await saveProposalSection(projectId, "executive_summary", {
        generatedText: "V1 Exec Summary",
        status: "reviewed",
        contextHash: "hash-v1",
      })
      const v1Id = await createEstimateVersion(projectId, "v1 Baseline", null, "Alice")

      // Add immutable AI usage event + approval record AFTER v1
      await recordAiUsageEvent({
        projectId,
        workflow: "scope_analysis",
        operation: "generate",
        provider: "nvidia-nim",
        model: "m1",
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        usageSource: "provider",
        elapsedMs: 250,
        attempts: 1,
        result: "success",
      })
      await approveProjectResponse(projectId, {
        approvedBy: "Approver",
        approvalNote: "Approved later",
        approvalContextHash: "later-hash",
      })

      // Mutate WBS & billing milestones
      db.prepare("UPDATE wbs_components SET base_hours = 300 WHERE id = ?").run(wbsId)
      db.prepare("DELETE FROM billing_milestones WHERE project_id = ?").run(projectId)

      // Restore v1 -> creates auto-backup, restores v1 WBS & milestones, keeps AI events & approvals
      await restoreEstimateVersion(projectId, v1Id)

      const versionsAfter = await getEstimateVersions(projectId)
      assert.ok(
        versionsAfter.some((v) =>
          v.version_label.includes("Auto-backup before restoring v1")
        )
      )

      const restoredWbs = await getWBSComponents(projectId)
      assert.equal(restoredWbs[0].base_hours, 120)
      const restoredMilestones = await getBillingMilestones(projectId)
      assert.equal(restoredMilestones.length, 1)
      const restoredProp = await getProposalSections(projectId)
      assert.equal(restoredProp[0].generated_text, "V1 Exec Summary")

      // Immutable history preserved!
      assert.equal((await getProjectAiUsageEvents(projectId)).length, 1)
      assert.ok((await getResponseApprovals(projectId)).length >= 1)

      // Approval becomes outdated when restored content hash differs
      const reviewBundle = (await getReviewApprovalBundle(projectId))!
      assert.equal(reviewBundle.evaluation.approvalOutdated, true)

      // Legacy snapshot without new fields restores safely
      const legacyId = uuidv4()
      db.prepare(
        "INSERT INTO estimate_versions (id, project_id, version_number, version_label, snapshot, total_hours, total_cost, total_sp) VALUES (?, ?, 99, 'Legacy', ?, 100, 10000, 5)"
      ).run(legacyId, projectId, JSON.stringify({ wbsComponents: [] }))
      const legacyRes = await restoreEstimateVersion(projectId, legacyId)
      assert.equal(legacyRes.success, true)
      assert.equal((await getAssumptions(projectId)).length >= 0, true)
      assert.ok(await getHighLevelSchedule(projectId))
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("4. UI uses Versions & History tab, single Save Version action, confirmation on restore, and Skynet theme", () => {
    const tabsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "components/project-tabs.tsx"),
      "utf8"
    )
    assert.equal(tabsSrc.includes("Versions & History"), true)

    const uiSrc = fs.readFileSync(
      path.resolve(process.cwd(), "components/versions-workspace.tsx"),
      "utf8"
    )
    assert.equal(uiSrc.includes("Save Version"), true)
    assert.equal(uiSrc.includes("Confirm Restore"), true)
    assert.equal(uiSrc.includes("dangerouslySetInnerHTML"), false)
    assert.equal(uiSrc.includes("next-themes"), false)
    assert.equal(uiSrc.includes("dark:"), false)
    assert.equal(uiSrc.includes("bg-[#111827]"), true)
  })
})
