import assert from "node:assert/strict"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import { reconcileSuggestedWBS } from "../app/api/analyze-rfp/route"
import {
  acceptScopeAndPopulateEstimate,
  getWBSComponents,
  updateWBSComponents,
  createEstimateVersion,
  restoreEstimateVersion,
  SuggestedWBSComponent,
} from "../lib/actions"

function createTempProject(db: ReturnType<typeof getDb>): string {
  const id = uuidv4()
  db.prepare(
    `INSERT INTO projects (id, name, client_name, description, status)
     VALUES (?, ?, ?, ?, 'draft')`
  ).run(id, `Traceability Test ${id.slice(0, 8)}`, "Test Client", "Automated traceability test")
  return id
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM estimate_versions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM wbs_components WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM assumptions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("Requirement-to-WBS traceability normalization, persistence, autosave, and versioning", async (t) => {
  const db = getDb()

  const sampleRequirements = [
    { id: "REQ-001", title: "SSO Login" },
    { id: "REQ-002", title: "Patient Portal" },
    { id: "REQ-004", title: "Audit Logging" },
  ]

  await t.test("1-4. reconcileSuggestedWBS retains valid IDs, strips invented/malformed IDs, deduplicates, and labels cross-cutting", () => {
    const rawWbs = [
      {
        source: "custom",
        category: "Security",
        componentName: "SSO & Audit Module",
        complexity: "medium",
        storyPoints: 5,
        baseHours: 20,
        confidence: "high",
        sourceRequirementIds: [" req-001 ", "REQ-999", "REQ-001", "not-an-id", 123, null, "REQ-004"],
        rationale: "  Covers SSO login and audit trail requirements.  ",
      },
      {
        source: "custom",
        category: "Infrastructure",
        componentName: "CI/CD Pipeline",
        complexity: "medium",
        storyPoints: 5,
        baseHours: 20,
        confidence: "medium",
        sourceRequirementIds: "REQ-002", // malformed non-array
        rationale: "",
      },
    ]

    const reconciled = reconcileSuggestedWBS(rawWbs, [], sampleRequirements)
    assert.equal(reconciled.length, 2)

    // Item 1: valid canonical IDs retained & deduplicated, invented/malformed removed
    assert.deepEqual(reconciled[0].sourceRequirementIds, ["REQ-001", "REQ-004"])
    assert.equal(reconciled[0].rationale, "Covers SSO login and audit trail requirements.")

    // Item 2: malformed/empty linkage becomes cross-cutting with default rationale
    assert.deepEqual(reconciled[1].sourceRequirementIds, [])
    assert.equal(reconciled[1].rationale, "Cross-cutting technical need.")
  })

  await t.test("5-7. traceability persists, repeat acceptance creates no duplicates, and manual edits are preserved", async () => {
    const projectId = createTempProject(db)

    try {
      const initialItems: SuggestedWBSComponent[] = [
        {
          source: "custom",
          libraryComponentId: null,
          category: "Security",
          componentName: "SSO & Audit Module",
          description: "SSO integration",
          complexity: "medium",
          storyPoints: 5,
          baseHours: 20,
          confidence: "high",
          sourceRequirementIds: ["REQ-001", "REQ-004"],
          rationale: "Drives SSO and audit requirements.",
        },
        {
          source: "custom",
          libraryComponentId: null,
          category: "Frontend",
          componentName: "Patient Dashboard",
          description: "Portal UI",
          complexity: "medium",
          storyPoints: 5,
          baseHours: 20,
          confidence: "medium",
          sourceRequirementIds: [],
          rationale: "",
        },
      ]

      const firstRes = await acceptScopeAndPopulateEstimate(projectId, initialItems)
      assert.equal(firstRes.inserted.components, 2)

      let wbs = await getWBSComponents(projectId)
      const ssoRow = wbs.find((w) => w.component_name === "SSO & Audit Module")
      assert.ok(ssoRow)
      assert.deepEqual(ssoRow.source_requirement_ids, ["REQ-001", "REQ-004"])
      assert.equal(ssoRow.notes, "Drives SSO and audit requirements.")

      // Simulate manual estimator edit to hours and complexity on SSO row
      await updateWBSComponents(
        projectId,
        wbs.map((w) =>
          w.id === ssoRow.id
            ? { ...w, base_hours: 36, complexity: "complex", is_hours_overridden: true }
            : w
        )
      )

      // Repeat acceptance: SSO already has traceability -> skipped; Dashboard has empty traceability -> backfilled only
      const repeatItems: SuggestedWBSComponent[] = [
        {
          ...initialItems[0],
          baseHours: 20,
          complexity: "simple",
          sourceRequirementIds: ["REQ-001", "REQ-002", "REQ-004"],
          rationale: "Updated rationale should not overwrite existing notes",
        },
        {
          ...initialItems[1],
          sourceRequirementIds: ["REQ-002"],
          rationale: "Added traceability for Patient Portal.",
        },
      ]

      const secondRes = await acceptScopeAndPopulateEstimate(projectId, repeatItems)
      assert.equal(secondRes.inserted.components, 0, "Repeat acceptance must create zero duplicates")
      assert.equal(secondRes.skipped.components, 1)
      assert.equal(secondRes.updated.components, 1)

      wbs = await getWBSComponents(projectId)
      assert.equal(wbs.length, 2)

      const ssoAfter = wbs.find((w) => w.component_name === "SSO & Audit Module")!
      assert.equal(ssoAfter.base_hours, 36, "Manual hours edit must be preserved")
      assert.equal(ssoAfter.complexity, "complex", "Manual complexity edit must be preserved")
      assert.deepEqual(ssoAfter.source_requirement_ids, ["REQ-001", "REQ-004"], "Existing traceability must not be overwritten")

      const dashAfter = wbs.find((w) => w.component_name === "Patient Dashboard")!
      assert.deepEqual(dashAfter.source_requirement_ids, ["REQ-002"], "Empty traceability should be backfilled")
      assert.equal(dashAfter.notes, "Added traceability for Patient Portal.")
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("8 & 9. WBS autosave and version creation/restoration preserve traceability", async () => {
    const projectId = createTempProject(db)

    try {
      const items: SuggestedWBSComponent[] = [
        {
          source: "custom",
          libraryComponentId: null,
          category: "Backend",
          componentName: "FHIR Sync Service",
          description: "Syncs clinical records",
          complexity: "complex",
          storyPoints: 13,
          baseHours: 52,
          confidence: "medium",
          sourceRequirementIds: ["REQ-002", "REQ-004"],
          rationale: "Required for clinical data exchange.",
        },
      ]

      await acceptScopeAndPopulateEstimate(projectId, items)
      let wbs = await getWBSComponents(projectId)
      assert.equal(wbs.length, 1)

      // 8. WBS autosave preserves source_requirement_ids and notes
      await updateWBSComponents(
        projectId,
        wbs.map((w) => ({ ...w, base_hours: 60 }))
      )
      wbs = await getWBSComponents(projectId)
      assert.equal(wbs[0].base_hours, 60)
      assert.deepEqual(wbs[0].source_requirement_ids, ["REQ-002", "REQ-004"])
      assert.equal(wbs[0].notes, "Required for clinical data exchange.")

      // 9. Version creation & restoration preserves source_requirement_ids and notes
      const versionId = await createEstimateVersion(projectId, "v1 Baseline", "With traceability")

      // Mutate WBS (clear rows / change hours)
      await updateWBSComponents(projectId, [])
      assert.equal((await getWBSComponents(projectId)).length, 0)

      // Restore version
      await restoreEstimateVersion(projectId, versionId)
      const restoredWbs = await getWBSComponents(projectId)
      assert.equal(restoredWbs.length, 1)
      assert.equal(restoredWbs[0].base_hours, 60)
      assert.deepEqual(restoredWbs[0].source_requirement_ids, ["REQ-002", "REQ-004"])
      assert.equal(restoredWbs[0].notes, "Required for clinical data exchange.")
    } finally {
      cleanupTempProject(db, projectId)
    }
  })
})
