import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import {
  buildProposalPreview,
  buildProposalSectionViews,
  buildSectionContext,
  computeProposalReadiness,
  getBatchTargetSections,
  PROPOSAL_SECTION_DEFINITIONS,
  runProposalDraftBatch,
  stripInternalIdsForPrompt,
} from "../lib/proposal-helpers"
import {
  createEstimateVersion,
  getProposalSections,
  getProposalSourceSnapshot,
  restoreEstimateVersion,
  saveHighLevelSchedule,
  saveProposalSection,
} from "../lib/actions"
import { POST as proposalGeneratePost } from "../app/api/projects/[id]/proposal/generate/route"

function createTempProposalProject(db: ReturnType<typeof getDb>) {
  const projectId = uuidv4()
  const wbsId = uuidv4()
  const resId = uuidv4()

  db.prepare(
    `INSERT INTO projects (
      id, name, client_name, description, status,
      timeline_mode, timeline_duration_value, timeline_duration_unit, timeline_start
    ) VALUES (?, ?, ?, ?, 'draft', 'duration', 10, 'weeks', '2027-02-01')`
  ).run(projectId, `Proposal Test ${projectId.slice(0, 8)}`, "Contoso Health", "Portal modernization")

  db.prepare(
    `INSERT INTO overhead_config (id, project_id, ba_enabled, ba_percent, qa_enabled, qa_percent, pm_enabled, pm_percent, project_contingency_percent)
     VALUES (?, ?, 1, 10, 1, 15, 1, 10, 10)`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO commercials_config (id, project_id, margin_percent, rates_include_margin, show_margin_to_client, quote_narrative)
     VALUES (?, ?, 22, 0, 0, 'Fixed-price milestone delivery.')`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO billing_milestones (id, project_id, title, percentage, amount, trigger_type, sort_order)
     VALUES (?, ?, 'Project Kickoff', 30, 45000, 'contract_signing', 1)`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO wbs_components (
      id, project_id, category, component_name, description,
      complexity, story_points, base_hours, confidence_level, sort_order, source_requirement_ids
    ) VALUES (?, ?, 'Backend', 'Claims Ingestion API', 'HIPAA-ready ingestion', 'complex', 13, 180, 'medium', 1, '["REQ-001"]')`
  ).run(wbsId, projectId)

  db.prepare(
    `INSERT INTO resources (id, project_id, name, role, rate_per_hour, allocation_start, allocation_end, location)
     VALUES (?, ?, 'Lead Architect', 'Solution Architect', 150, '2027-02-01', '2027-04-12', 'onsite')`
  ).run(resId, projectId)

  db.prepare(
    `INSERT INTO assumptions (id, project_id, type, title, description, likelihood, impact, mitigation, status)
     VALUES (?, ?, 'risk', 'Legacy API Latency', 'Slow upstream responses', 'medium', 'high', 'Add caching layer', 'open')`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO rfp_analyses (id, project_id, filename, file_size, analysis_json, source_text)
     VALUES (?, ?, 'rfp.txt', 120, ?, ?)`
  ).run(
    uuidv4(),
    projectId,
    JSON.stringify({
      summary: "Modernize claims portal",
      requirements: [{ id: "REQ-001", title: "Claims API", priority: "high" }],
      discoveryQuestions: [{ question: "Confirm SSO provider", priority: "high" }],
      ambiguities: ["Retention window TBD"],
      outOfScope: ["Mobile native app"],
    }),
    "Original pasted RFP requirements for Contoso Health."
  )

  return { projectId, wbsId, resId }
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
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

test("Proposal Writer MVP & Schedule Page Cleanup", async (t) => {
  const db = getDb()

  await t.test("1. Legacy ScheduleWorkspace no longer renders on Estimator Schedule page", () => {
    const schedulePagePath = path.resolve(
      process.cwd(),
      "app/projects/[id]/schedule/page.tsx"
    )
    const content = fs.readFileSync(schedulePagePath, "utf8")
    assert.equal(content.includes("HighLevelSchedulePanel"), true)
    assert.equal(content.includes("ScheduleWorkspace"), false)
  })

  await t.test("2. Grounding, human edits, approval, and AI error preservation", async () => {
    const { projectId } = createTempProposalProject(db)
    const origKey = process.env.NVIDIA_API_KEY
    process.env.NVIDIA_API_KEY = ""

    try {
      const snapshot = await getProposalSourceSnapshot(projectId)
      assert.ok(snapshot)

      const { contextHash, groundingRefs } = buildSectionContext("executive_summary", snapshot!)
      assert.ok(groundingRefs.some((g) => g.includes("Contoso Health")))
      assert.ok(groundingRefs.includes("REQ-001"))

      // Simulate saving an AI draft (never auto-approved)
      await saveProposalSection(projectId, "executive_summary", {
        generatedText: "AI drafted executive summary for Contoso Health.",
        status: "ai_draft",
        contextHash,
        groundingRefs,
        markGeneratedNow: true,
      })

      let records = await getProposalSections(projectId)
      let views = buildProposalSectionViews(records, snapshot!)
      let exec = views.find((v) => v.sectionKey === "executive_summary")!
      assert.equal(exec.effectiveStatus, "ai_draft")
      assert.equal(exec.hasHumanEdits, false)

      // Save human edit
      await saveProposalSection(projectId, "executive_summary", {
        editedText: "Human refined executive summary.",
        status: "reviewed",
        contextHash,
        markEditedNow: true,
      })

      // Approve
      await saveProposalSection(projectId, "executive_summary", {
        status: "approved",
        contextHash,
      })

      records = await getProposalSections(projectId)
      views = buildProposalSectionViews(records, snapshot!)
      exec = views.find((v) => v.sectionKey === "executive_summary")!
      assert.equal(exec.effectiveStatus, "approved")
      assert.equal(exec.hasHumanEdits, true)
      assert.equal(exec.effectiveText, "Human refined executive summary.")

      // AI failure must preserve human edits & approved content
      const req = new Request("http://localhost/api/projects/test/proposal/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sectionKey: "executive_summary", regenerate: true }),
      })
      const res = await proposalGeneratePost(req, { params: Promise.resolve({ id: projectId }) })
      const json = await res.json()
      assert.equal(json.status, "error")
      assert.equal(/NVIDIA_API_KEY|nvidia/i.test(json.error), false)

      const afterErrRecords = await getProposalSections(projectId)
      const afterErrViews = buildProposalSectionViews(afterErrRecords, snapshot!)
      const afterErrExec = afterErrViews.find((v) => v.sectionKey === "executive_summary")!
      assert.equal(afterErrExec.effectiveText, "Human refined executive summary.")
      assert.equal(afterErrExec.effectiveStatus, "approved")
    } finally {
      if (origKey !== undefined) {
        process.env.NVIDIA_API_KEY = origKey
      } else {
        delete process.env.NVIDIA_API_KEY
      }
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("3. Targeted stale detection on WBS, Resource, Schedule, and Commercial changes", async () => {
    const { projectId, wbsId, resId } = createTempProposalProject(db)

    try {
      await saveHighLevelSchedule(
        projectId,
        [
          {
            id: "p1",
            name: "Discovery",
            objective: "Baseline",
            startPeriod: 1,
            endPeriod: 2,
            periodUnit: "weeks",
            wbsComponentIds: [wbsId],
            deliverables: ["Charter"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "Charter sign-off",
          },
        ],
        "ai"
      )

      const snapshot1 = (await getProposalSourceSnapshot(projectId))!
      for (const def of PROPOSAL_SECTION_DEFINITIONS) {
        const ctx = buildSectionContext(def.key, snapshot1)
        await saveProposalSection(projectId, def.key, {
          generatedText: `Draft for ${def.title}`,
          status: "reviewed",
          contextHash: ctx.contextHash,
          groundingRefs: ctx.groundingRefs,
          markGeneratedNow: true,
        })
      }

      // A) WBS change -> stales solution & traceability, NOT risks or commercials
      db.prepare("UPDATE wbs_components SET base_hours = 260 WHERE id = ?").run(wbsId)
      const snapshotWbs = (await getProposalSourceSnapshot(projectId))!
      let views = buildProposalSectionViews(await getProposalSections(projectId), snapshotWbs)
      assert.equal(views.find((v) => v.sectionKey === "proposed_solution")!.isStale, true)
      assert.equal(views.find((v) => v.sectionKey === "scope_traceability")!.isStale, true)
      assert.equal(views.find((v) => v.sectionKey === "risks_mitigations")!.isStale, false)
      assert.equal(views.find((v) => v.sectionKey === "understanding_requirements")!.isStale, false)
      assert.equal(views.find((v) => v.sectionKey === "delivery_schedule")!.isStale, false)

      // B) Resource change -> stales team_delivery_model & delivery_approach, NOT risks
      db.prepare("UPDATE resources SET rate_per_hour = 175 WHERE id = ?").run(resId)
      const snapshotRes = (await getProposalSourceSnapshot(projectId))!
      views = buildProposalSectionViews(await getProposalSections(projectId), snapshotRes)
      assert.equal(views.find((v) => v.sectionKey === "team_delivery_model")!.isStale, true)
      assert.equal(views.find((v) => v.sectionKey === "delivery_approach")!.isStale, true)
      assert.equal(views.find((v) => v.sectionKey === "risks_mitigations")!.isStale, false)

      // C) Schedule change -> stales delivery_schedule, NOT understanding_requirements
      await saveHighLevelSchedule(
        projectId,
        [
          {
            id: "p1",
            name: "Discovery & Architecture",
            objective: "Updated",
            startPeriod: 1,
            endPeriod: 3,
            periodUnit: "weeks",
            wbsComponentIds: [wbsId],
            deliverables: ["Charter"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "Charter sign-off",
          },
        ],
        "manual"
      )
      const snapshotSched = (await getProposalSourceSnapshot(projectId))!
      views = buildProposalSectionViews(await getProposalSections(projectId), snapshotSched)
      assert.equal(views.find((v) => v.sectionKey === "delivery_schedule")!.isStale, true)
      assert.equal(views.find((v) => v.sectionKey === "understanding_requirements")!.isStale, false)

      // D) Commercial change -> stales commercials_milestones, NOT understanding_requirements
      db.prepare("UPDATE billing_milestones SET percentage = 40 WHERE project_id = ?").run(projectId)
      const snapshotComm = (await getProposalSourceSnapshot(projectId))!
      views = buildProposalSectionViews(await getProposalSections(projectId), snapshotComm)
      assert.equal(views.find((v) => v.sectionKey === "commercials_milestones")!.isStale, true)
      assert.equal(views.find((v) => v.sectionKey === "understanding_requirements")!.isStale, false)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("4. Readiness metrics, consolidated preview ordering, deterministic schedule/commercials, and no fabricated facts", async () => {
    const { projectId, wbsId } = createTempProposalProject(db)
    try {
      await saveHighLevelSchedule(
        projectId,
        [
          {
            id: "p1",
            name: "Mobilization",
            objective: "Kickoff",
            startPeriod: 1,
            endPeriod: 2,
            periodUnit: "weeks",
            wbsComponentIds: [wbsId],
            deliverables: ["Plan"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "Sign-off",
          },
        ],
        "ai"
      )
      const snapshot = (await getProposalSourceSnapshot(projectId))!
      const views = buildProposalSectionViews([], snapshot)

      const readiness = computeProposalReadiness(views, snapshot)
      assert.equal(readiness.totalSections, 13)
      assert.equal(readiness.generatedCount, 0)
      assert.equal(readiness.unresolvedCriticalQuestions, 1)
      assert.equal(readiness.openCriticalHighRisks, 1)
      assert.equal(readiness.state, "Not Started")

      const preview = buildProposalPreview(views, snapshot)
      assert.equal(preview.sections.length, 13)
      assert.equal(preview.sections[0].title, "Executive Summary")
      assert.equal(preview.sections[12].title, "Next Steps")
      assert.equal(preview.schedulePhases.length, 1)
      assert.equal(preview.schedulePhases[0].name, "Mobilization")
      assert.equal(preview.commercialSummary.targetMarginPercent, 22)
      assert.equal(preview.commercialSummary.milestones[0].title, "Project Kickoff")
      assert.equal(preview.commercialSummary.milestones[0].percentage, 30)
      // Deterministic code must not synthesize nonexistent narrative text
      assert.equal(preview.sections[0].content, "")
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("5. Versioning snapshots and restores proposal sections, and legacy snapshots restore safely", async () => {
    const { projectId } = createTempProposalProject(db)
    try {
      const snapshot = (await getProposalSourceSnapshot(projectId))!
      const ctx = buildSectionContext("executive_summary", snapshot)
      await saveProposalSection(projectId, "executive_summary", {
        generatedText: "V1 Executive Summary",
        editedText: "V1 Edited Summary",
        status: "approved",
        contextHash: ctx.contextHash,
        markGeneratedNow: true,
        markEditedNow: true,
      })

      const v1Id = await createEstimateVersion(projectId, "Proposal V1", "Snapshot with proposal")

      // Mutate proposal section
      await saveProposalSection(projectId, "executive_summary", {
        editedText: "Mutated Summary",
        status: "ai_draft",
      })

      await restoreEstimateVersion(projectId, v1Id)
      const restored = await getProposalSections(projectId)
      assert.equal(restored.length, 1)
      assert.equal(restored[0].edited_text, "V1 Edited Summary")
      assert.equal(restored[0].status, "approved")

      // Legacy snapshot without proposalSections restores safely
      const legacyId = uuidv4()
      db.prepare(
        "INSERT INTO estimate_versions (id, project_id, version_number, version_label, snapshot, total_hours, total_cost, total_sp) VALUES (?, ?, 99, 'Legacy', ?, 0, 0, 0)"
      ).run(legacyId, projectId, JSON.stringify({ wbsComponents: [] }))
      const legacyRestore = await restoreEstimateVersion(projectId, legacyId)
      assert.equal(legacyRestore.success, true)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("6. Proposal UI renders plain text and uses Skynet data-theme dark/light classes", () => {
    const componentPath = path.resolve(process.cwd(), "components/proposal-workspace.tsx")
    const source = fs.readFileSync(componentPath, "utf8")
    assert.equal(source.includes("dangerouslySetInnerHTML"), false)
    assert.equal(source.includes("next-themes"), false)
    assert.equal(source.includes("dark:"), false)
    assert.equal(source.includes("bg-[#111827]"), true)
    assert.equal(source.includes("bg-[#0D1526]"), true)
    assert.equal(source.includes("border-[#1E2D45]"), true)
    assert.equal(source.includes("batchInFlightRef"), true)
    assert.equal(source.includes("Generate Proposal Draft"), true)
  })

  await t.test("7. Generate Proposal Draft batch processes Not Generated sequentially, skips drafted/edited/reviewed/approved/stale, and isolates failures", async () => {
    const { projectId } = createTempProposalProject(db)
    try {
      const snapshot = (await getProposalSourceSnapshot(projectId))!
      const views = buildProposalSectionViews([], snapshot)

      // Mark 5 sections with different non-eligible states:
      // 0: ai_draft, 1: human edited, 2: reviewed, 3: approved, 4: stale
      views[0].effectiveStatus = "ai_draft"
      views[1].effectiveStatus = "ai_draft"
      views[1].hasHumanEdits = true
      views[2].effectiveStatus = "reviewed"
      views[3].effectiveStatus = "approved"
      views[4].effectiveStatus = "stale"

      const targets = getBatchTargetSections(views)
      assert.equal(targets.length, 8) // 13 - 5 = 8 not_generated sections
      assert.equal(targets.some((s) => s.sectionKey === views[0].sectionKey), false)
      assert.equal(targets.some((s) => s.sectionKey === views[1].sectionKey), false)
      assert.equal(targets.some((s) => s.sectionKey === views[2].sectionKey), false)
      assert.equal(targets.some((s) => s.sectionKey === views[3].sectionKey), false)
      assert.equal(targets.some((s) => s.sectionKey === views[4].sectionKey), false)

      let activeCount = 0
      let maxConcurrent = 0
      const progressEvents: Array<{ completedCount: number; totalCount: number; key: string }> = []
      const failKey = targets[2].sectionKey

      const summary = await runProposalDraftBatch(
        targets,
        async (sec) => {
          activeCount += 1
          maxConcurrent = Math.max(maxConcurrent, activeCount)
          await new Promise((r) => setTimeout(r, 2))
          activeCount -= 1

          if (sec.sectionKey === failKey) {
            return {
              sectionKey: sec.sectionKey,
              title: sec.title,
              ok: false,
              error: "Temporary error",
              errorCategory: "BUSY",
            }
          }
          return {
            sectionKey: sec.sectionKey,
            title: sec.title,
            ok: true,
            content: `Draft for ${sec.title}`,
          }
        },
        (info) => {
          progressEvents.push({
            completedCount: info.completedCount,
            totalCount: info.totalCount,
            key: info.currentSection.sectionKey,
          })
        }
      )

      assert.equal(maxConcurrent, 1) // Strictly sequential
      assert.equal(summary.totalTargets, 8)
      assert.equal(summary.succeededCount, 7)
      assert.equal(summary.failedCount, 1)
      assert.equal(summary.stoppedEarly, false)
      assert.equal(progressEvents[0].completedCount, 0)
      assert.equal(progressEvents[progressEvents.length - 1].completedCount, 8)

      // Failed section can be retried independently
      const retryTarget = targets.filter((t) => t.sectionKey === failKey)
      const retrySummary = await runProposalDraftBatch(retryTarget, async (sec) => ({
        sectionKey: sec.sectionKey,
        title: sec.title,
        ok: true,
        content: "Retried draft",
      }))
      assert.equal(retrySummary.succeededCount, 1)
      assert.equal(retrySummary.failedCount, 0)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("8. Executive Summary grounding handles empty project.description, includes source requirements, reports genuine gaps, and strips internal UUIDs", async () => {
    const { projectId, wbsId } = createTempProposalProject(db)
    try {
      // Case A: project.description is null, but source_text + scopeSummary + requirements exist
      db.prepare("UPDATE projects SET description = NULL WHERE id = ?").run(projectId)
      const snapshot = (await getProposalSourceSnapshot(projectId))!
      const execCtx = buildSectionContext("executive_summary", snapshot)

      assert.equal("description" in execCtx.contextData, false)
      assert.equal("projectDescription" in execCtx.contextData, false)
      assert.equal(execCtx.contextData.sourceRequirementsAvailable, true)
      assert.equal(
        execCtx.contextData.sourceRequirementsText,
        "Original pasted RFP requirements for Contoso Health."
      )
      assert.ok(Array.isArray(execCtx.contextData.extractedRequirements))

      // Case B: real missing information (no rfp_analyses)
      db.prepare("DELETE FROM rfp_analyses WHERE project_id = ?").run(projectId)
      const missingSnapshot = (await getProposalSourceSnapshot(projectId))!
      const missingCtx = buildSectionContext("executive_summary", missingSnapshot)
      assert.equal(missingCtx.contextData.sourceRequirementsAvailable, false)

      // Customer-facing prompt strips internal DB UUIDs while keeping REQ-001
      const solCtx = buildSectionContext("proposed_solution", snapshot)
      const stripped = stripInternalIdsForPrompt({
        ...solCtx.contextData,
        reqIdSample: { id: "REQ-001", dbId: wbsId },
      }) as Record<string, unknown>
      const serialized = JSON.stringify(stripped)
      assert.equal(serialized.includes(wbsId), false)
      assert.equal(serialized.includes("REQ-001"), true)

      // Verify prompt instructions in route.ts
      const routeSrc = fs.readFileSync(
        path.resolve(process.cwd(), "app/api/projects/[id]/proposal/generate/route.ts"),
        "utf8"
      )
      assert.equal(
        routeSrc.includes("An empty optional project description does not mean requirements are absent"),
        true
      )
      assert.equal(routeSrc.includes("stripInternalIdsForPrompt"), true)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })
})
