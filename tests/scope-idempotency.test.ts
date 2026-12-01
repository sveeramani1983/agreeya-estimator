import assert from "node:assert/strict"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import {
  acceptScopeAndPopulateEstimate,
  getWBSComponents,
  getRisks,
  getAssumptions,
  SuggestedWBSComponent,
} from "../lib/actions"

function createTempProject(db: ReturnType<typeof getDb>): string {
  const id = uuidv4()
  db.prepare(
    `INSERT INTO projects (id, name, client_name, description, status)
     VALUES (?, ?, ?, ?, 'draft')`
  ).run(id, `Idempotency Test ${id.slice(0, 8)}`, "Test Client", "Automated scope idempotency test")
  return id
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM wbs_components WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM assumptions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("acceptScopeAndPopulateEstimate: first acceptance, repeat idempotency, manual preservation, new addition, and rollback", async (t) => {
  const db = getDb()

  // Pick a real library component to verify library idempotency & times_used
  const libRow = db
    .prepare("SELECT id, category, component_name, complexity, story_points, base_hours, COALESCE(times_used, 0) as times_used FROM component_library LIMIT 1")
    .get() as
    | {
        id: string
        category: string
        component_name: string
        complexity: SuggestedWBSComponent["complexity"]
        story_points: number
        base_hours: number
        times_used: number
      }
    | undefined

  const baseComponents: SuggestedWBSComponent[] = [
    ...(libRow
      ? [
          {
            source: "library" as const,
            libraryComponentId: libRow.id,
            category: libRow.category,
            componentName: libRow.component_name,
            description: "Matched library component",
            complexity: libRow.complexity,
            storyPoints: libRow.story_points,
            baseHours: libRow.base_hours,
            confidence: "high" as const,
            rationale: "Matches core requirement",
          },
        ]
      : []),
    {
      source: "custom",
      libraryComponentId: null,
      category: "Backend",
      componentName: "Auth API Gateway",
      description: "Custom authentication gateway",
      complexity: "medium",
      storyPoints: 5,
      baseHours: 20,
      confidence: "medium",
      rationale: "Custom integration layer",
    },
  ]

  const baseRedFlags = [
    {
      severity: "high" as const,
      title: "Uncapped Liability Clause",
      description: "Section 12 requires uncapped liability.",
      recommendation: "Cap liability at 1x fees.",
    },
  ]

  const baseQuestions = [
    {
      category: "Security",
      question: "Does the client require SAML 2.0 or OIDC for SSO?",
      importance: "critical" as const,
    },
  ]

  await t.test("1. first acceptance inserts expected records", async () => {
    const projectId = createTempProject(db)
    const initialTimesUsed = libRow?.times_used ?? 0

    try {
      const res = await acceptScopeAndPopulateEstimate(
        projectId,
        baseComponents,
        baseRedFlags,
        baseQuestions
      )

      assert.equal(res.inserted.components, baseComponents.length)
      assert.equal(res.inserted.risks, 1)
      assert.equal(res.inserted.questions, 1)
      assert.equal(res.skipped.components, 0)
      assert.equal(res.skipped.risks, 0)
      assert.equal(res.skipped.questions, 0)

      const wbs = await getWBSComponents(projectId)
      const risks = await getRisks(projectId)
      const assumptions = await getAssumptions(projectId)
      assert.equal(wbs.length, baseComponents.length)
      assert.equal(risks.length, 1)
      assert.equal(assumptions.filter((a) => a.type === "assumption").length, 1)

      if (libRow) {
        const afterLib = db
          .prepare("SELECT times_used FROM component_library WHERE id = ?")
          .get(libRow.id) as { times_used: number }
        assert.equal(afterLib.times_used, initialTimesUsed + 1)
      }
    } finally {
      if (libRow) {
        db.prepare("UPDATE component_library SET times_used = ? WHERE id = ?").run(initialTimesUsed, libRow.id)
      }
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("2. identical second acceptance creates no duplicates", async () => {
    const projectId = createTempProject(db)
    const initialTimesUsed = libRow?.times_used ?? 0

    try {
      await acceptScopeAndPopulateEstimate(projectId, baseComponents, baseRedFlags, baseQuestions)

      // Repeat with normalized whitespace/casing variations
      const repeatComponents = baseComponents.map((c) => ({
        ...c,
        componentName: `  ${c.componentName.toUpperCase()}  `,
      }))
      const repeatFlags = baseRedFlags.map((f) => ({
        ...f,
        title: `  ${f.title.toLowerCase()}  `,
      }))
      const repeatQuestions = baseQuestions.map((q) => ({
        ...q,
        question: `  ${q.question}  `,
      }))

      const res2 = await acceptScopeAndPopulateEstimate(
        projectId,
        repeatComponents,
        repeatFlags,
        repeatQuestions
      )

      assert.equal(res2.inserted.components, 0)
      assert.equal(res2.inserted.risks, 0)
      assert.equal(res2.inserted.questions, 0)
      assert.equal(res2.skipped.components, baseComponents.length)
      assert.equal(res2.skipped.risks, 1)
      assert.equal(res2.skipped.questions, 1)

      const wbs = await getWBSComponents(projectId)
      const risks = await getRisks(projectId)
      const assumptions = await getAssumptions(projectId)
      assert.equal(wbs.length, baseComponents.length)
      assert.equal(risks.length, 1)
      assert.equal(assumptions.filter((a) => a.type === "assumption").length, 1)

      if (libRow) {
        const afterLib = db
          .prepare("SELECT times_used FROM component_library WHERE id = ?")
          .get(libRow.id) as { times_used: number }
        assert.equal(afterLib.times_used, initialTimesUsed + 1)
      }
    } finally {
      if (libRow) {
        db.prepare("UPDATE component_library SET times_used = ? WHERE id = ?").run(initialTimesUsed, libRow.id)
      }
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("3. manually created records are preserved and similar-named items are not merged", async () => {
    const projectId = createTempProject(db)

    try {
      // Seed manual WBS component & manual risk
      const manualWbsId = uuidv4()
      db.prepare(
        `INSERT INTO wbs_components (id, project_id, category, component_name, description, complexity, story_points, base_hours, confidence_level, notes, sort_order)
         VALUES (?, ?, 'Frontend', 'Manual Custom Header', 'Hand-built header', 'simple', 2, 12, 'high', 'Manual note', 1)`
      ).run(manualWbsId, projectId)

      const manualRiskId = uuidv4()
      db.prepare(
        `INSERT INTO assumptions (id, project_id, type, title, description, category, likelihood, impact, risk_score, status, sort_order)
         VALUES (?, ?, 'risk', 'Manual Budget Risk', 'Client fiscal year ends Q4', 'Commercial', 'medium', 'high', 6, 'open', 1)`
      ).run(manualRiskId, projectId)

      // Accept AI items, including a legitimately different component with a similar name ("Auth API Gateway Admin")
      const similarButDifferent: SuggestedWBSComponent[] = [
        ...baseComponents,
        {
          source: "custom",
          libraryComponentId: null,
          category: "Backend",
          componentName: "Auth API Gateway Admin",
          description: "Admin console for auth gateway",
          complexity: "simple",
          storyPoints: 2,
          baseHours: 8,
          confidence: "high",
          rationale: "Distinct admin capability",
        },
      ]

      const res = await acceptScopeAndPopulateEstimate(projectId, similarButDifferent, baseRedFlags, baseQuestions)
      assert.equal(res.inserted.components, similarButDifferent.length)

      const wbs = await getWBSComponents(projectId)
      const risks = await getRisks(projectId)

      // Manual items still exist untouched
      const manualWbs = wbs.find((w) => w.id === manualWbsId)
      assert.ok(manualWbs, "Manual WBS item should be preserved")
      assert.equal(manualWbs.base_hours, 12)
      assert.equal(manualWbs.notes, "Manual note")

      const manualRisk = risks.find((r) => r.id === manualRiskId)
      assert.ok(manualRisk, "Manual risk should be preserved")

      // Both "Auth API Gateway" and "Auth API Gateway Admin" exist separately
      assert.ok(wbs.some((w) => w.component_name === "Auth API Gateway"))
      assert.ok(wbs.some((w) => w.component_name === "Auth API Gateway Admin"))
    } finally {
      if (libRow) {
        db.prepare("UPDATE component_library SET times_used = ? WHERE id = ?").run(libRow.times_used, libRow.id)
      }
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("4. genuinely new AI recommendation can be added after prior acceptance", async () => {
    const projectId = createTempProject(db)

    try {
      await acceptScopeAndPopulateEstimate(projectId, baseComponents, baseRedFlags, baseQuestions)

      const newComponent: SuggestedWBSComponent = {
        source: "custom",
        libraryComponentId: null,
        category: "Integration",
        componentName: "FHIR Patient Sync Adapter",
        description: "New requirement from addendum",
        complexity: "complex",
        storyPoints: 13,
        baseHours: 52,
        confidence: "low",
        rationale: "Added in RFP addendum 2",
      }

      const res = await acceptScopeAndPopulateEstimate(
        projectId,
        [...baseComponents, newComponent],
        baseRedFlags,
        baseQuestions
      )

      assert.equal(res.inserted.components, 1)
      assert.equal(res.skipped.components, baseComponents.length)
      assert.equal(res.skipped.risks, 1)
      assert.equal(res.skipped.questions, 1)

      const wbs = await getWBSComponents(projectId)
      assert.equal(wbs.length, baseComponents.length + 1)
      assert.ok(wbs.some((w) => w.component_name === "FHIR Patient Sync Adapter"))
    } finally {
      if (libRow) {
        db.prepare("UPDATE component_library SET times_used = ? WHERE id = ?").run(libRow.times_used, libRow.id)
      }
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("5. transaction rollback works if an insertion fails mid-acceptance", async () => {
    const projectId = createTempProject(db)

    // Create a temporary SQLite trigger that aborts any INSERT into assumptions for this test project
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS fail_assumption_insert_test
      BEFORE INSERT ON assumptions
      WHEN NEW.project_id = '${projectId}'
      BEGIN
        SELECT RAISE(ABORT, 'Simulated DB failure on assumptions insert');
      END;
    `)

    try {
      await assert.rejects(
        () => acceptScopeAndPopulateEstimate(projectId, baseComponents, baseRedFlags, baseQuestions),
        /Simulated DB failure on assumptions insert/
      )

      // Verify WBS components inserted earlier in the same transaction were rolled back
      const wbsAfterFailure = await getWBSComponents(projectId)
      const risksAfterFailure = await getRisks(projectId)
      assert.equal(wbsAfterFailure.length, 0, "WBS inserts must roll back when assumptions insert fails")
      assert.equal(risksAfterFailure.length, 0)
    } finally {
      db.exec("DROP TRIGGER IF EXISTS fail_assumption_insert_test;")
      cleanupTempProject(db, projectId)
    }
  })
})
