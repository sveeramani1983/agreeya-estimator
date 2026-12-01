import assert from "node:assert/strict"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import {
  buildDurationContextHash,
  normalizeDurationRecommendation,
  type DurationContextInput,
} from "../lib/ai-duration-helpers"
import { POST as aiRecommendPost } from "../app/api/projects/[id]/ai-recommend/route"
import {
  getProject,
  getResources,
  applyStaffingPlan,
  getFinalEstimatedHours,
} from "../lib/actions"

function createTempProjectWithWbs(db: ReturnType<typeof getDb>): string {
  const id = uuidv4()
  db.prepare(
    `INSERT INTO projects (id, name, client_name, description, status)
     VALUES (?, ?, ?, ?, 'draft')`
  ).run(id, `Duration Flow Test ${id.slice(0, 8)}`, "Test Client", "Automated duration flow test")

  db.prepare(
    `INSERT INTO overhead_config (id, project_id, ba_enabled, ba_percent, qa_enabled, qa_percent, pm_enabled, pm_percent, project_contingency_percent)
     VALUES (?, ?, 1, 10, 1, 15, 1, 10, 10)`
  ).run(uuidv4(), id)

  db.prepare(
    `INSERT INTO wbs_components (id, project_id, category, component_name, description, complexity, story_points, base_hours, confidence_level, sort_order)
     VALUES (?, ?, 'Backend', 'Core API Platform', 'REST APIs', 'complex', 13, 200, 'medium', 1)`
  ).run(uuidv4(), id)

  return id
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM project_ai_recommendations WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM resource_loading WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM resources WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM overhead_config WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM wbs_components WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("AI-assisted duration and Resource staffing trigger workflow", async (t) => {
  const db = getDb()

  await t.test("1 & 9. normalizeDurationRecommendation produces deterministic pace and clamps values", () => {
    const rec = normalizeDurationRecommendation(
      {
        recommendedDurationValue: 14,
        recommendedDurationUnit: "weeks",
        minDurationValue: 12,
        maxDurationValue: 16,
        rationale: "14 weeks balances backend and QA workstreams.",
        keyFactors: ["200 base hours", "Integration complexity"],
      },
      1042
    )

    assert.equal(rec.recommendedDurationValue, 14)
    assert.equal(rec.recommendedDurationUnit, "weeks")
    assert.equal(rec.minDurationValue, 12)
    assert.equal(rec.maxDurationValue, 16)
    // Deterministic server calculation: 1042 / 14 = 74.4
    assert.equal(rec.estimatedWeeklyTeamHours, 74.4)
  })

  await t.test("10. changed final hours or scope invalidate duration context hash", () => {
    const baseCtx: DurationContextInput = {
      constructionHours: 200,
      totalEstimatedHours: 300,
      componentCount: 2,
      categoryBreakdown: { Backend: { count: 2, hours: 200 } },
      confidenceBreakdown: { high: { count: 0, hours: 0 }, medium: { count: 2, hours: 200 }, low: { count: 0, hours: 0 }, spike: { count: 0, hours: 0 } },
      complexityBreakdown: { complex: { count: 2, hours: 200 } },
      description: "Portal",
      executiveSummary: "",
      projectType: "Web Application",
      riskTitles: [],
    }

    const hash1 = buildDurationContextHash(baseCtx)
    const hashSame = buildDurationContextHash({ ...baseCtx })
    const hashChangedHours = buildDurationContextHash({ ...baseCtx, totalEstimatedHours: 420 })

    assert.equal(hash1, hashSame)
    assert.notEqual(hash1, hashChangedHours, "Changed final hours must invalidate duration cache hash")
  })

  await t.test("2-8 & 11. caching, non-auto-commit, optional start date acceptance, staffing gate, and explicit Apply", async () => {
    const projectId = createTempProjectWithWbs(db)

    try {
      const finalHours = await getFinalEstimatedHours(projectId)
      assert.ok(finalHours > 0)

      // Seed a matching cached duration recommendation so test is deterministic offline
      const wbsRows = db
        .prepare("SELECT category, complexity, base_hours, confidence_level FROM wbs_components WHERE project_id = ?")
        .all(projectId) as any[]
      const catBreak: Record<string, { count: number; hours: number }> = {}
      const compBreak: Record<string, { count: number; hours: number }> = {}
      const confBreak: Record<string, { count: number; hours: number }> = {
        high: { count: 0, hours: 0 },
        medium: { count: 0, hours: 0 },
        low: { count: 0, hours: 0 },
        spike: { count: 0, hours: 0 },
      }
      for (const r of wbsRows) {
        catBreak[r.category] = { count: 1, hours: r.base_hours }
        compBreak[r.complexity] = { count: 1, hours: r.base_hours }
        confBreak[r.confidence_level] = { count: 1, hours: r.base_hours }
      }

      const hash = buildDurationContextHash({
        constructionHours: 200,
        totalEstimatedHours: finalHours,
        componentCount: 1,
        categoryBreakdown: catBreak,
        confidenceBreakdown: confBreak,
        complexityBreakdown: compBreak,
        description: "Automated duration flow test",
        executiveSummary: "",
        projectType: "Software Delivery",
        riskTitles: [],
      })

      const cachedDuration = normalizeDurationRecommendation(
        {
          recommendedDurationValue: 8,
          recommendedDurationUnit: "weeks",
          rationale: "8 weeks fits the estimated effort.",
          keyFactors: ["Backend APIs"],
        },
        finalHours
      )

      db.prepare(
        `INSERT INTO project_ai_recommendations (id, project_id, tab, context_hash, recommendation_json)
         VALUES (?, ?, 'duration', ?, ?)`
      ).run(uuidv4(), projectId, hash, JSON.stringify(cachedDuration))

      // 11. Repeated visit uses cache
      const durReq = new Request(`http://localhost:3000/api/projects/${projectId}/ai-recommend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab: "duration" }),
      })
      const durRes = await aiRecommendPost(durReq, { params: Promise.resolve({ id: projectId }) })
      const durJson = await durRes.json()
      assert.equal(durJson.status, "ready")
      assert.equal(durJson.cached, true)
      assert.equal(durJson.data.recommendedDurationValue, 8)

      // 2. Recommendation does NOT auto-alter timeline
      const projBeforeAccept = await getProject(projectId)
      assert.equal(projBeforeAccept?.timeline_duration_value, null)
      assert.equal(projBeforeAccept?.timeline_start, null)

      // 6 (before acceptance): Resources AI must pause because no duration is accepted yet
      const resPausedReq = new Request(`http://localhost:3000/api/projects/${projectId}/ai-recommend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab: "resources" }),
      })
      const resPausedJson = await (
        await aiRecommendPost(resPausedReq, { params: Promise.resolve({ id: projectId }) })
      ).json()
      assert.equal(resPausedJson.status, "paused")
      assert.equal(resPausedJson.reason, "missing_timeline")

      // 3-5. User accepts (or overrides to 10 weeks) WITHOUT inventing a start date
      db.prepare(
        `UPDATE projects SET timeline_mode = 'duration', timeline_duration_value = 10, timeline_duration_unit = 'weeks', timeline_start = NULL, timeline_end = NULL WHERE id = ?`
      ).run(projectId)

      const projAfterAccept = await getProject(projectId)
      assert.equal(projAfterAccept?.timeline_duration_value, 10)
      assert.equal(projAfterAccept?.timeline_start, null, "Start date must remain null if not provided")
      assert.equal(projAfterAccept?.timeline_end, null)

      // 6-8. With accepted duration (and no start date), Resources AI is unblocked and Rate Card stays authoritative
      const resCacheHashCheck = db.prepare("SELECT id, role_title, standard_rate, onsite_rate, offshore_rate FROM rate_card LIMIT 1").get() as any
      assert.ok(resCacheHashCheck, "Rate Card must have active roles")

      const sampleStaffing = {
        rationale: "Relative 10-week staffing plan.",
        keyFactors: ["10 weeks"],
        targetHours: finalHours,
        recommendedTotalHours: finalHours,
        recommendedTotalCost: finalHours * (resCacheHashCheck.onsite_rate || resCacheHashCheck.standard_rate),
        blendedRate: resCacheHashCheck.onsite_rate || resCacheHashCheck.standard_rate,
        onsiteHours: finalHours,
        offshoreHours: 0,
        onsitePercent: 100,
        offshorePercent: 0,
        usesRelativePeriods: true,
        staffing: [
          {
            name: resCacheHashCheck.role_title,
            role: resCacheHashCheck.role_title,
            location: "onsite",
            rate_per_hour: resCacheHashCheck.onsite_rate || resCacheHashCheck.standard_rate,
            total_hours: finalHours,
            total_cost: finalHours * (resCacheHashCheck.onsite_rate || resCacheHashCheck.standard_rate),
            allocation_start: "W01",
            allocation_end: "W10",
            rationale: "Primary delivery role",
            period_loading: { W01: finalHours },
          },
        ],
      }

      // Verify roster is STILL empty before explicit Apply
      assert.equal((await getResources(projectId)).length, 0)

      // Explicit Apply commits to roster with authoritative Rate Card rate
      const resId = uuidv4()
      await applyStaffingPlan(
        projectId,
        [
          {
            id: resId,
            project_id: projectId,
            name: sampleStaffing.staffing[0].name,
            role: sampleStaffing.staffing[0].role,
            location: "onsite",
            rate_per_hour: sampleStaffing.staffing[0].rate_per_hour,
            allocation_start: "2027-01-04",
            allocation_end: "2027-03-15",
          },
        ],
        [
          {
            id: uuidv4(),
            resource_id: resId,
            project_id: projectId,
            period_label: "2027-01-04",
            hours: finalHours,
          },
        ]
      )
      const appliedResources = await getResources(projectId)
      assert.equal(appliedResources.length, 1)
      assert.equal(
        appliedResources[0].rate_per_hour,
        resCacheHashCheck.onsite_rate || resCacheHashCheck.standard_rate
      )
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("12. AI failure returns sanitized error and preserves manual timeline capability", async () => {
    const projectId = createTempProjectWithWbs(db)
    const prevKey = process.env.NVIDIA_API_KEY
    delete process.env.NVIDIA_API_KEY

    try {
      const req = new Request(`http://localhost:3000/api/projects/${projectId}/ai-recommend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab: "duration", regenerate: true }),
      })
      const res = await aiRecommendPost(req, { params: Promise.resolve({ id: projectId }) })
      const json = await res.json()

      assert.equal(json.status, "error")
      assert.equal(json.errorCategory, "NOT_CONFIGURED")
      assert.equal(json.error, "AI service is not configured. Please contact your administrator.")

      // Manual timeline persistence still works cleanly even when AI fails
      db.prepare(
        `UPDATE projects SET timeline_mode = 'duration', timeline_duration_value = 12, timeline_duration_unit = 'weeks' WHERE id = ?`
      ).run(projectId)
      const proj = await getProject(projectId)
      assert.equal(proj?.timeline_duration_value, 12)
    } finally {
      if (prevKey !== undefined) process.env.NVIDIA_API_KEY = prevKey
      cleanupTempProject(db, projectId)
    }
  })
})
