import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import { extractCleanJson } from "../lib/ai-provider"
import {
  buildScheduleContextHash,
  computePhaseDateRange,
  validateAndNormalizeSchedulePhases,
  type HighLevelSchedulePhase,
  type ScheduleContextInput,
} from "../lib/ai-schedule-helpers"
import {
  getHighLevelSchedule,
  saveHighLevelSchedule,
  createEstimateVersion,
  restoreEstimateVersion,
  getFinalEstimatedHours,
} from "../lib/actions"
import { POST as aiRecommendPost } from "../app/api/projects/[id]/ai-recommend/route"

function createTempScheduleProject(
  db: ReturnType<typeof getDb>,
  opts?: {
    withWbs?: boolean
    durationValue?: number | null
    durationUnit?: "weeks" | "months"
    timelineStart?: string | null
  }
): { projectId: string; wbsId: string } {
  const projectId = uuidv4()
  const wbsId = uuidv4()

  db.prepare(
    `INSERT INTO projects (
      id, name, client_name, description, status,
      timeline_mode, timeline_duration_value, timeline_duration_unit, timeline_start
    ) VALUES (?, ?, ?, ?, 'draft', 'duration', ?, ?, ?)`
  ).run(
    projectId,
    `Schedule MVP Test ${projectId.slice(0, 8)}`,
    "Acme Corp",
    "Schedule MVP automated test project",
    opts?.durationValue === undefined ? 12 : opts.durationValue,
    opts?.durationUnit ?? "weeks",
    opts?.timelineStart === undefined ? "2027-01-04" : opts.timelineStart
  )

  db.prepare(
    `INSERT INTO overhead_config (id, project_id, ba_enabled, ba_percent, qa_enabled, qa_percent, pm_enabled, pm_percent, project_contingency_percent)
     VALUES (?, ?, 1, 10, 1, 15, 1, 10, 10)`
  ).run(uuidv4(), projectId)

  if (opts?.withWbs !== false) {
    db.prepare(
      `INSERT INTO wbs_components (
        id, project_id, category, component_name, description,
        complexity, story_points, base_hours, confidence_level, sort_order, source_requirement_ids
      ) VALUES (?, ?, 'Backend', 'Core API Services', 'API layer', 'complex', 13, 240, 'medium', 1, '["REQ-001","REQ-002"]')`
    ).run(wbsId, projectId)
  }

  return { projectId, wbsId }
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM estimate_versions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM high_level_schedules WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM project_ai_recommendations WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM billing_milestones WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM assumptions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM overhead_config WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM wbs_components WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("High-Level Delivery Schedule MVP", async (t) => {
  const db = getDb()

  await t.test("1. Normalizes phases, clamps to duration, allows overlap, and strips invented WBS IDs", () => {
    const validWbs = [{ id: "wbs-1", component_name: "Core API Services" }]
    const phases = validateAndNormalizeSchedulePhases(
      [
        {
          id: "p1",
          name: "  Discovery &   Mobilization ",
          objective: "Align on architecture",
          startPeriod: -2,
          endPeriod: 3,
          wbsComponentIds: ["wbs-1", "invented-wbs-999"],
          deliverables: ["Architecture Blueprint", "Architecture Blueprint"],
          dependencies: ["VPN access"],
          customerResponsibilities: ["Provide SME availability"],
          acceptanceGate: "Sign-off on blueprint",
        },
        {
          id: "p2",
          name: "Core Build",
          objective: "Build APIs in parallel",
          startPeriod: 2,
          endPeriod: 20, // exceeds maxDuration=12
          wbsComponentIds: ["wbs-1"],
          deliverables: ["REST Endpoints"],
          dependencies: [],
          customerResponsibilities: [],
          acceptanceGate: "Integration tests pass",
        },
      ],
      validWbs,
      12,
      "weeks"
    )

    assert.equal(phases.length, 2)
    assert.equal(phases[0].name, "Discovery & Mobilization")
    assert.equal(phases[0].startPeriod, 1)
    assert.equal(phases[0].endPeriod, 3)
    assert.deepEqual(phases[0].wbsComponentIds, ["wbs-1"])
    assert.deepEqual(phases[0].deliverables, ["Architecture Blueprint"])

    // Overlapping phase allowed, endPeriod clamped to 12
    assert.equal(phases[1].startPeriod, 2)
    assert.equal(phases[1].endPeriod, 12)
  })

  await t.test("2. Computes deterministic calendar dates when start date exists, and relative weeks when absent", () => {
    const withStart = computePhaseDateRange(1, 2, "weeks", "2027-01-04")
    assert.equal(withStart.relativeLabel, "Week 1–2")
    assert.equal(withStart.calendarLabel, "Jan 4, 2027 – Jan 17, 2027")

    const withoutStart = computePhaseDateRange(1, 2, "weeks", null)
    assert.equal(withoutStart.relativeLabel, "Week 1–2")
    assert.equal(withoutStart.calendarLabel, null)
  })

  await t.test("3. Pauses AI schedule when duration is missing or WBS effort is 0", async () => {
    const { projectId } = createTempScheduleProject(db, {
      withWbs: true,
      durationValue: null,
      timelineStart: null,
    })

    try {
      const req = new Request("http://localhost/api/projects/test/ai-recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab: "schedule" }),
      })
      const res = await aiRecommendPost(req, { params: Promise.resolve({ id: projectId }) })
      const json = await res.json()
      assert.equal(res.status, 200)
      assert.equal(json.status, "paused")
      assert.ok(Array.isArray(json.missing) && json.missing.includes("Authoritative project duration"))
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("4. Persists applied AI schedule, manual edits, and survives reload", async () => {
    const { projectId, wbsId } = createTempScheduleProject(db)
    try {
      const aiPhases: HighLevelSchedulePhase[] = [
        {
          id: "phase-1",
          name: "Discovery",
          objective: "Kickoff",
          startPeriod: 1,
          endPeriod: 2,
          periodUnit: "weeks",
          wbsComponentIds: [wbsId],
          deliverables: ["Charter"],
          dependencies: [],
          customerResponsibilities: ["Kickoff attendance"],
          acceptanceGate: "Charter approved",
        },
      ]

      await saveHighLevelSchedule(projectId, aiPhases, "ai")
      const loaded1 = await getHighLevelSchedule(projectId)
      assert.equal(loaded1.source, "ai")
      assert.equal(loaded1.phases.length, 1)
      assert.equal(loaded1.phases[0].name, "Discovery")

      const editedPhases: HighLevelSchedulePhase[] = [
        {
          ...aiPhases[0],
          name: "Discovery & Architecture",
          endPeriod: 3,
        },
      ]
      await saveHighLevelSchedule(projectId, editedPhases, "manual")
      const loaded2 = await getHighLevelSchedule(projectId)
      assert.equal(loaded2.source, "manual")
      assert.equal(loaded2.phases[0].name, "Discovery & Architecture")
      assert.equal(loaded2.phases[0].endPeriod, 3)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("5. Estimate versioning snapshots and restores high-level schedule", async () => {
    const { projectId, wbsId } = createTempScheduleProject(db)
    try {
      const v1Phases: HighLevelSchedulePhase[] = [
        {
          id: "phase-v1",
          name: "Phase V1",
          objective: "Baseline delivery",
          startPeriod: 1,
          endPeriod: 4,
          periodUnit: "weeks",
          wbsComponentIds: [wbsId],
          deliverables: ["V1 Deliverable"],
          dependencies: [],
          customerResponsibilities: [],
          acceptanceGate: "V1 Gate",
        },
      ]
      await saveHighLevelSchedule(projectId, v1Phases, "ai")

      const versionId = await createEstimateVersion(projectId, "Baseline v1", "Test snapshot")
      assert.equal(typeof versionId, "string")
      assert.ok(versionId.length > 0)

      // Mutate current schedule
      await saveHighLevelSchedule(projectId, [], "manual")
      const mutated = await getHighLevelSchedule(projectId)
      assert.equal(mutated.phases.length, 0)

      // Restore version
      const restoreRes = await restoreEstimateVersion(projectId, versionId)
      assert.equal(restoreRes.success, true)

      const restored = await getHighLevelSchedule(projectId)
      assert.equal(restored.source, "ai")
      assert.equal(restored.phases.length, 1)
      assert.equal(restored.phases[0].name, "Phase V1")
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("6. Cache hit returns cached schedule and context hash invalidates on duration or WBS change", async () => {
    const { projectId, wbsId } = createTempScheduleProject(db, {
      durationValue: 12,
      durationUnit: "weeks",
      timelineStart: "2027-01-04",
    })

    try {
      const totalEstimatedHours = await getFinalEstimatedHours(projectId)
      const baseContext: ScheduleContextInput = {
        totalDurationValue: 12,
        durationUnit: "weeks",
        timelineStart: "2027-01-04",
        totalEstimatedHours,
        constructionHours: 240,
        wbsSignature: [
          {
            id: wbsId,
            name: "Core API Services",
            category: "Backend",
            hours: 240,
            complexity: "complex",
            confidence: "medium",
          },
        ],
        resourceSignature: [],
        riskTitles: [],
        assumptionTitles: [],
        milestoneTitles: [],
      }

      const hash1 = buildScheduleContextHash(baseContext)
      const hashDurationChanged = buildScheduleContextHash({
        ...baseContext,
        totalDurationValue: 16,
      })
      const hashWbsChanged = buildScheduleContextHash({
        ...baseContext,
        constructionHours: 300,
      })

      assert.notEqual(hash1, hashDurationChanged)
      assert.notEqual(hash1, hashWbsChanged)

      const cachedPayload = {
        summary: "Cached 12-week schedule",
        totalDurationValue: 12,
        durationUnit: "weeks" as const,
        phases: [
          {
            id: "cached-1",
            name: "Cached Phase",
            objective: "Cached objective",
            startPeriod: 1,
            endPeriod: 3,
            periodUnit: "weeks" as const,
            wbsComponentIds: [wbsId],
            deliverables: ["Cached Deliverable"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "Cached Gate",
          },
        ],
      }

      db.prepare(
        `INSERT INTO project_ai_recommendations (id, project_id, tab, context_hash, recommendation_json)
         VALUES (?, ?, 'schedule', ?, ?)`
      ).run(uuidv4(), projectId, hash1, JSON.stringify(cachedPayload))

      const req = new Request("http://localhost/api/projects/test/ai-recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab: "schedule", regenerate: false }),
      })

      const res = await aiRecommendPost(req, { params: Promise.resolve({ id: projectId }) })
      const json = await res.json()
      assert.equal(res.status, 200)
      assert.equal(json.status, "ready")
      assert.equal(json.cached, true)
      assert.equal(json.data.phases[0].name, "Cached Phase")
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("7. AI failure returns sanitized error and preserves existing accepted schedule", async () => {
    const { projectId, wbsId } = createTempScheduleProject(db)
    const origKey = process.env.NVIDIA_API_KEY
    process.env.NVIDIA_API_KEY = ""

    try {
      await saveHighLevelSchedule(
        projectId,
        [
          {
            id: "keep-1",
            name: "Preserved Phase",
            objective: "Must survive AI error",
            startPeriod: 1,
            endPeriod: 4,
            periodUnit: "weeks",
            wbsComponentIds: [wbsId],
            deliverables: ["Preserved Deliverable"],
            dependencies: [],
            customerResponsibilities: [],
            acceptanceGate: "Preserved Gate",
          },
        ],
        "manual"
      )

      const req = new Request("http://localhost/api/projects/test/ai-recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab: "schedule", regenerate: true }),
      })
      const res = await aiRecommendPost(req, { params: Promise.resolve({ id: projectId }) })
      const json = await res.json()

      assert.equal(json.status, "error")
      assert.ok(typeof json.error === "string" && json.error.length > 0)
      assert.equal(/NVIDIA_API_KEY|nvidia|stack/i.test(json.error), false)

      const preserved = await getHighLevelSchedule(projectId)
      assert.equal(preserved.phases.length, 1)
      assert.equal(preserved.phases[0].name, "Preserved Phase")
    } finally {
      if (origKey !== undefined) {
        process.env.NVIDIA_API_KEY = origKey
      } else {
        delete process.env.NVIDIA_API_KEY
      }
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("8. UI renders plain React text (no dangerouslySetInnerHTML), includes tentative notice, and keeps commercial milestones read-only", () => {
    const componentPath = path.resolve(
      process.cwd(),
      "components/high-level-schedule-panel.tsx"
    )
    const source = fs.readFileSync(componentPath, "utf8")

    assert.equal(source.includes("dangerouslySetInnerHTML"), false)
    assert.equal(source.includes("Preliminary Delivery Schedule"), true)
    assert.equal(
      source.includes("Dates are tentative and subject to confirmation during project mobilization."),
      true
    )
    assert.equal(source.includes("Commercial Milestones (Read-Only Alignment)"), true)
    assert.equal(source.includes("saveBillingMilestones"), false)
  })

  await t.test("9. Regression: string returned from extractCleanJson is JSON.parse'd before phase normalization", () => {
    const fencedAiResponse = [
      "Here is the schedule:",
      "```json",
      JSON.stringify({
        summary: "8-week phased delivery plan.",
        phases: [
          {
            id: "phase-1",
            name: "Mobilization & Discovery",
            objective: "Confirm scope and environment setup.",
            startPeriod: 1,
            endPeriod: 2,
            wbsComponentIds: ["wbs-1"],
            deliverables: ["Delivery Baseline"],
            dependencies: ["Cloud access"],
            customerResponsibilities: ["Provide stakeholders"],
            acceptanceGate: "Baseline sign-off",
          },
        ],
      }),
      "```",
    ].join("\n")

    const cleanJson = extractCleanJson(fencedAiResponse)
    assert.equal(typeof cleanJson, "string")

    const rawParsed = JSON.parse(cleanJson) as { summary?: unknown; phases?: unknown }
    const normalized = validateAndNormalizeSchedulePhases(
      rawParsed.phases,
      [{ id: "wbs-1", component_name: "Core API Services" }],
      8,
      "weeks"
    )

    assert.equal(normalized.length, 1)
    assert.equal(normalized[0].name, "Mobilization & Discovery")
    assert.equal(normalized[0].startPeriod, 1)
    assert.equal(normalized[0].endPeriod, 2)
    assert.deepEqual(normalized[0].wbsComponentIds, ["wbs-1"])
  })
})
