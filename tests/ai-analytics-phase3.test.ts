import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import { extractProviderUsage } from "../lib/ai-provider"
import {
  aggregateAiAnalytics,
  computeModelCost,
  computePresalesEconomics,
  formatModelCost,
  type AiModelPricingConfig,
} from "../lib/ai-analytics-helpers"
import {
  createEstimateVersion,
  getPresalesBaseline,
  getProjectAiUsageEvents,
  recordAiUsageEvent,
  resetAiAnalyticsForDemo,
  restoreEstimateVersion,
  savePresalesBaseline,
  upsertModelPricingConfig,
} from "../lib/actions"
import { POST as aiRecommendPost } from "../app/api/projects/[id]/ai-recommend/route"
import { POST as proposalGeneratePost } from "../app/api/projects/[id]/proposal/generate/route"

function createTempAnalyticsProject(db: ReturnType<typeof getDb>): string {
  const projectId = uuidv4()
  db.prepare(
    `INSERT INTO projects (
      id, name, client_name, description, status,
      timeline_mode, timeline_duration_value, timeline_duration_unit, timeline_start
    ) VALUES (?, ?, ?, ?, 'draft', 'duration', 8, 'weeks', '2027-03-01')`
  ).run(projectId, `Analytics Test ${projectId.slice(0, 8)}`, "Northwind", "Analytics test")

  db.prepare(
    `INSERT INTO overhead_config (id, project_id, ba_enabled, ba_percent, qa_enabled, qa_percent, pm_enabled, pm_percent, project_contingency_percent)
     VALUES (?, ?, 1, 10, 1, 15, 1, 10, 10)`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO wbs_components (
      id, project_id, category, component_name, description,
      complexity, story_points, base_hours, confidence_level, sort_order
    ) VALUES (?, ?, 'Backend', 'Auth API', 'Auth', 'medium', 5, 80, 'medium', 1)`
  ).run(uuidv4(), projectId)

  return projectId
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM ai_usage_events WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM presales_productivity_baselines WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM estimate_versions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM proposal_sections WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM project_ai_recommendations WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM overhead_config WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM wbs_components WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("Phase 3: AI Usage, Cost & Presales Productivity Analytics", async (t) => {
  const db = getDb()

  await t.test("1. Provider usage extraction captures authoritative tokens and marks missing usage unavailable without inventing counts", () => {
    const prov = extractProviderUsage({
      prompt_tokens: 1200,
      completion_tokens: 450,
      total_tokens: 1650,
    })
    assert.equal(prov.usageSource, "provider")
    assert.deepEqual(prov.usage, {
      inputTokens: 1200,
      outputTokens: 450,
      totalTokens: 1650,
    })

    const unavail = extractProviderUsage(null)
    assert.equal(unavail.usageSource, "unavailable")
    assert.deepEqual(unavail.usage, {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
    })
  })

  await t.test("2. Model pricing formulas, missing pricing handling, and immutable historical snapshots", async () => {
    const unpriced = computeModelCost(10000, 2000, null, false)
    assert.equal(unpriced.pricingConfigured, false)
    assert.equal(unpriced.totalCost, null)
    assert.equal(formatModelCost(unpriced.totalCost), "Pricing not configured")

    const pricing: AiModelPricingConfig = {
      id: "p1",
      provider: "nvidia-nim",
      model: "minimaxai/minimax-m3.1-flash",
      effective_date: "2026-12-01",
      currency: "USD",
      input_price_per_million: 0.2,
      output_price_per_million: 0.8,
      notes: "Test rate",
      enabled: 1,
    }
    const priced = computeModelCost(1_000_000, 500_000, pricing, false)
    assert.equal(priced.pricingConfigured, true)
    assert.ok(Math.abs((priced.inputCost ?? 0) - 0.2) < 1e-9)
    assert.ok(Math.abs((priced.outputCost ?? 0) - 0.4) < 1e-9)
    assert.ok(Math.abs((priced.totalCost ?? 0) - 0.6) < 1e-9)

    const cachedCost = computeModelCost(10000, 2000, pricing, true)
    assert.equal(cachedCost.totalCost, 0)

    // Historical event cost must not change if pricing is updated later
    const projectId = createTempAnalyticsProject(db)
    const testModel = `test-model-${uuidv4().slice(0, 8)}`
    try {
      await upsertModelPricingConfig({
        provider: "nvidia-nim",
        model: testModel,
        effectiveDate: "2026-12-01",
        inputPricePerMillion: 1.0,
        outputPricePerMillion: 2.0,
      })

      await recordAiUsageEvent({
        projectId,
        workflow: "overhead_recommendation",
        operation: "generate",
        provider: "nvidia-nim",
        model: testModel,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        totalTokens: 2_000_000,
        usageSource: "provider",
        elapsedMs: 500,
        attempts: 1,
        result: "success",
      })

      // Update pricing later
      await upsertModelPricingConfig({
        provider: "nvidia-nim",
        model: testModel,
        effectiveDate: "2026-12-02",
        inputPricePerMillion: 10.0,
        outputPricePerMillion: 20.0,
      })

      const events = await getProjectAiUsageEvents(projectId)
      assert.equal(events.length, 1)
      assert.ok(Math.abs((events[0].estimated_total_cost ?? 0) - 3.0) < 1e-9)
      assert.ok(events[0].pricing_snapshot_json?.includes('"inputPricePerMillion":1'))
    } finally {
      db.prepare("DELETE FROM ai_model_pricing WHERE model = ?").run(testModel)
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("3. Failed AI calls record one sanitized error event across workflows", async () => {
    const projectId = createTempAnalyticsProject(db)
    const origKey = process.env.NVIDIA_API_KEY
    process.env.NVIDIA_API_KEY = ""

    try {
      const req1 = new Request("http://localhost/api/projects/test/ai-recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tab: "overhead", regenerate: false }),
      })
      await aiRecommendPost(req1, { params: Promise.resolve({ id: projectId }) })

      const req2 = new Request("http://localhost/api/projects/test/proposal/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sectionKey: "executive_summary", regenerate: true }),
      })
      await proposalGeneratePost(req2, { params: Promise.resolve({ id: projectId }) })

      const events = await getProjectAiUsageEvents(projectId)
      assert.equal(events.length, 2)
      const propEv = events.find((e) => e.workflow === "proposal_section_generation")!
      const ovhEv = events.find((e) => e.workflow === "overhead_recommendation")!
      assert.equal(propEv.result, "error")
      assert.equal(propEv.operation, "regenerate")
      assert.equal(propEv.regenerated, 1)
      assert.equal(propEv.section_key, "executive_summary")
      assert.equal(propEv.error_category, "NOT_CONFIGURED")
      assert.equal(ovhEv.result, "error")
      assert.equal(ovhEv.operation, "generate")
    } finally {
      if (origKey !== undefined) process.env.NVIDIA_API_KEY = origKey
      else delete process.env.NVIDIA_API_KEY
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("4. Analytics aggregation separates workflows, proposal sections, cached calls, and real latency", async () => {
    const projectId = createTempAnalyticsProject(db)
    try {
      await recordAiUsageEvent({
        projectId,
        workflow: "scope_analysis",
        operation: "generate",
        provider: "nvidia-nim",
        model: "m1",
        inputTokens: 1000,
        outputTokens: 500,
        totalTokens: 1500,
        usageSource: "provider",
        elapsedMs: 1200,
        attempts: 1,
        result: "success",
      })
      await recordAiUsageEvent({
        projectId,
        workflow: "duration_recommendation",
        operation: "cached_response",
        provider: "nvidia-nim",
        model: "m1",
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        usageSource: "unavailable",
        elapsedMs: 5,
        attempts: 0,
        result: "success",
        cached: true,
      })
      await recordAiUsageEvent({
        projectId,
        workflow: "proposal_section_generation",
        operation: "generate",
        sectionKey: "executive_summary",
        provider: "nvidia-nim",
        model: "m1",
        inputTokens: 800,
        outputTokens: 400,
        totalTokens: 1200,
        usageSource: "provider",
        elapsedMs: 800,
        attempts: 1,
        result: "success",
      })

      const events = await getProjectAiUsageEvents(projectId)
      const summary = aggregateAiAnalytics(events)
      assert.equal(summary.totalCalls, 3)
      assert.equal(summary.realCalls, 2)
      assert.equal(summary.cachedCalls, 1)
      assert.equal(summary.totalTokens, 2700)
      assert.equal(summary.providerReportedTokens, 2700)
      // Cached 5ms must be excluded from averageRealLatencyMs: (1200 + 800) / 2 = 1000
      assert.equal(summary.averageRealLatencyMs, 1000)
      assert.equal(summary.proposalSections.length, 1)
      assert.equal(summary.proposalSections[0].sectionKey, "executive_summary")
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("5. Human presales baseline calculations handle zero/missing/negative values safely", async () => {
    const projectId = createTempAnalyticsProject(db)
    try {
      await savePresalesBaseline(projectId, {
        manualPresalesHours: 24,
        humanLoadedHourlyRate: 100,
        assistedReviewHours: 5,
        reviewTimerMinutes: 300,
      })
      const saved = await getPresalesBaseline(projectId)
      const econ = computePresalesEconomics(saved, 4.5, true)
      assert.equal(econ.isReady, true)
      assert.equal(econ.manualPresalesCost, 2400)
      assert.equal(econ.assistedHumanCost, 500)
      assert.equal(econ.totalSkynetAssistedCost, 504.5)
      assert.equal(econ.estimatedHoursSaved, 19)
      assert.equal(econ.estimatedCostAvoided, 1895.5)
      assert.ok(Math.abs((econ.humanEffortReductionPercent ?? 0) - 79.1666) < 0.01)
      assert.ok(Math.abs((econ.costReductionPercent ?? 0) - 78.9791) < 0.01)

      // Zero manual hours -> no division by zero
      const zeroManual = computePresalesEconomics(
        {
          project_id: projectId,
          manual_presales_hours: 0,
          human_loaded_hourly_rate: 100,
          assisted_review_hours: 2,
          review_timer_minutes: 0,
          currency: "USD",
          notes: null,
        },
        1.0,
        true
      )
      assert.equal(zeroManual.humanEffortReductionPercent, null)
      assert.equal(zeroManual.costReductionPercent, null)

      // Negative values clamped safely on save
      await savePresalesBaseline(projectId, {
        manualPresalesHours: -5,
        humanLoadedHourlyRate: -100,
        assistedReviewHours: 2,
      })
      const clamped = await getPresalesBaseline(projectId)
      assert.equal(clamped?.manual_presales_hours, 0)
      assert.equal(clamped?.human_loaded_hourly_rate, 0)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("6. Estimate versioning preserves immutable AI usage events while restoring baseline", async () => {
    const projectId = createTempAnalyticsProject(db)
    try {
      await savePresalesBaseline(projectId, {
        manualPresalesHours: 20,
        humanLoadedHourlyRate: 120,
        assistedReviewHours: 4,
      })
      const v1Id = await createEstimateVersion(projectId, "V1", "With baseline")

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
        elapsedMs: 300,
        attempts: 1,
        result: "success",
      })
      await savePresalesBaseline(projectId, {
        manualPresalesHours: 40,
        humanLoadedHourlyRate: 120,
        assistedReviewHours: 8,
      })

      await restoreEstimateVersion(projectId, v1Id)
      const restoredBaseline = await getPresalesBaseline(projectId)
      assert.equal(restoredBaseline?.manual_presales_hours, 20)

      // Audit telemetry must NOT be deleted on version restore
      const events = await getProjectAiUsageEvents(projectId)
      assert.equal(events.length, 1)

      // Demo reset clears only events
      const resetRes = await resetAiAnalyticsForDemo(projectId)
      assert.equal(resetRes.success, true)
      assert.equal(resetRes.deletedEvents, 1)
      assert.equal((await getProjectAiUsageEvents(projectId)).length, 0)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("7. AI Analytics UI uses Skynet theme mechanism, required disclaimer, and never exposes prompts", () => {
    const uiPath = path.resolve(process.cwd(), "components/ai-analytics-workspace.tsx")
    const source = fs.readFileSync(uiPath, "utf8")
    assert.equal(source.includes("dangerouslySetInnerHTML"), false)
    assert.equal(source.includes("next-themes"), false)
    assert.equal(source.includes("dark:"), false)
    assert.equal(source.includes("bg-[#111827]"), true)
    assert.equal(source.includes("bg-[#0D1526]"), true)
    assert.equal(source.includes("border-[#1E2D45]"), true)
    assert.equal(
      source.includes(
        "Comparisons are planning estimates based on user-provided labor assumptions and configured model pricing. They do not measure proposal quality or guarantee savings."
      ),
      true
    )
  })
})
