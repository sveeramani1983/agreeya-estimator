import { describe, it, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import crypto from "crypto"

import { getDb } from "../lib/db"
import {
  deleteProject,
  archiveResponse,
  restoreArchivedResponse,
  getProjects,
  getProjectStats,
  getPipelineData,
  duplicateProject,
} from "../lib/actions"

const root = process.cwd()
function read(relPath: string): string {
  return fs.readFileSync(path.join(root, relPath), "utf8")
}

const cleanupIds: string[] = []

function seedFullDraft(status: "draft" | "submitted" | "won" | "lost" = "draft") {
  const db = getDb()
  const projectId = crypto.randomUUID()
  cleanupIds.push(projectId)

  db.prepare(`
    INSERT INTO projects (id, name, client_name, status, win_probability, loading_period_type)
    VALUES (?, ?, 'Lifecycle Test Client', ?, 50, 'weekly')
  `).run(projectId, `Lifecycle Test ${status} ${projectId.slice(0, 6)}`, status)

  db.prepare(`
    INSERT INTO rfp_analyses (id, project_id, filename, source_text, analysis_json)
    VALUES (?, ?, 'test-rfp-lifecycle.txt', 'Req 1', '{}')
  `).run(crypto.randomUUID(), projectId)

  db.prepare(`
    INSERT INTO wbs_components (id, project_id, category, component_name, complexity, story_points, base_hours)
    VALUES (?, ?, 'Backend', 'API', 'medium', 5, 40)
  `).run(crypto.randomUUID(), projectId)

  const resId = crypto.randomUUID()
  db.prepare(`
    INSERT INTO resources (id, project_id, name, role, rate_per_hour, location)
    VALUES (?, ?, 'Dev', 'Engineer', 100, 'onsite')
  `).run(resId, projectId)
  db.prepare(`
    INSERT INTO resource_loading (id, project_id, resource_id, period_label, hours)
    VALUES (?, ?, ?, '2026-12-08', 40)
  `).run(crypto.randomUUID(), projectId, resId)

  db.prepare(`
    INSERT INTO commercials_config (id, project_id, margin_percent, rates_include_margin, show_margin_to_client)
    VALUES (?, ?, 25, 0, 1)
  `).run(crypto.randomUUID(), projectId)

  db.prepare(`
    INSERT INTO estimate_versions (id, project_id, version_number, version_label, snapshot)
    VALUES (?, ?, 1, 'v1', '{}')
  `).run(crypto.randomUUID(), projectId)

  db.prepare(`
    INSERT INTO ai_usage_events (id, project_id, workflow, operation, provider, model, result)
    VALUES (?, ?, 'scope_analysis', 'analyze', 'nvidia', 'test', 'success')
  `).run(crypto.randomUUID(), projectId)

  db.prepare(`
    INSERT INTO response_approvals (id, project_id, state, approved_by, approved_at, approval_context_hash)
    VALUES (?, ?, 'approved', 'Tester', CURRENT_TIMESTAMP, 'hash')
  `).run(crypto.randomUUID(), projectId)

  return projectId
}

after(() => {
  const db = getDb()
  for (const id of cleanupIds) {
    db.prepare("DELETE FROM tracker_projects WHERE project_id = ?").run(id)
    db.prepare("DELETE FROM rfp_analyses WHERE project_id = ?").run(id)
    db.prepare("DELETE FROM projects WHERE id = ?").run(id)
  }
})

describe("Delete & Archive Response Lifecycle", () => {
  it("1. Draft can be hard-deleted with zero orphan rows, while Submitted/Won/Lost are blocked", async () => {
    const db = getDb()
    const draftId = seedFullDraft("draft")

    await deleteProject(draftId)

    const countOf = (sql: string, ...params: string[]) =>
      (db.prepare(sql).get(...params) as { c: number }).c

    assert.equal(countOf("SELECT COUNT(*) as c FROM projects WHERE id = ?", draftId), 0)
    assert.equal(countOf("SELECT COUNT(*) as c FROM rfp_analyses WHERE project_id = ?", draftId), 0)
    assert.equal(countOf("SELECT COUNT(*) as c FROM rfp_analyses WHERE filename = 'test-rfp-lifecycle.txt' AND project_id IS NULL"), 0)
    assert.equal(countOf("SELECT COUNT(*) as c FROM wbs_components WHERE project_id = ?", draftId), 0)
    assert.equal(countOf("SELECT COUNT(*) as c FROM estimate_versions WHERE project_id = ?", draftId), 0)
    assert.equal(countOf("SELECT COUNT(*) as c FROM ai_usage_events WHERE project_id = ?", draftId), 0)
    assert.equal(countOf("SELECT COUNT(*) as c FROM response_approvals WHERE project_id = ?", draftId), 0)

    for (const st of ["submitted", "won", "lost"] as const) {
      const id = seedFullDraft(st)
      await assert.rejects(() => deleteProject(id), /Only Draft responses can be permanently deleted/i)
      assert.equal(countOf("SELECT COUNT(*) as c FROM projects WHERE id = ?", id), 1)
    }
  })

  it("2. Tracker-linked Draft is protected from hard delete", async () => {
    const db = getDb()
    const draftId = seedFullDraft("draft")
    db.prepare("INSERT INTO tracker_projects (id, project_id, baseline_snapshot) VALUES (?, ?, '{}')").run(
      crypto.randomUUID(),
      draftId
    )

    await assert.rejects(() => deleteProject(draftId), /active delivery record|Archive Response/i)
    assert.equal((db.prepare("SELECT COUNT(*) as c FROM projects WHERE id = ?").get(draftId) as { c: number }).c, 1)
  })

  it("3. Delete transaction rolls back if a dependent deletion fails", async () => {
    const db = getDb()
    const draftId = seedFullDraft("draft")
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS block_rfp_delete_test
      BEFORE DELETE ON rfp_analyses
      WHEN OLD.project_id = '${draftId}'
      BEGIN
        SELECT RAISE(ABORT, 'simulated failure');
      END;
    `)

    try {
      await assert.rejects(() => deleteProject(draftId), /simulated failure/)
      assert.equal((db.prepare("SELECT COUNT(*) as c FROM projects WHERE id = ?").get(draftId) as { c: number }).c, 1)
      assert.equal((db.prepare("SELECT COUNT(*) as c FROM wbs_components WHERE project_id = ?").get(draftId) as { c: number }).c, 1)
    } finally {
      db.exec("DROP TRIGGER IF EXISTS block_rfp_delete_test")
    }
  })

  it("4. Draft/Submitted/Won/Lost can archive, Restore preserves status, and lists/Dashboard/Pipeline filter archived properly", async () => {
    const db = getDb()
    const beforeStats = await getProjectStats()
    const beforePipe = await getPipelineData()

    const draftId = seedFullDraft("draft")
    const wonId = seedFullDraft("won")

    // Archive draft -> excluded from default getProjects(), Dashboard stats, and Active Pipeline
    await archiveResponse(draftId, "Tester")
    const rowDraft = db.prepare("SELECT status, archived_at, archived_by FROM projects WHERE id = ?").get(draftId) as {
      status: string
      archived_at: string | null
      archived_by: string | null
    }
    assert.equal(rowDraft.status, "draft")
    assert.ok(rowDraft.archived_at)
    assert.equal(rowDraft.archived_by, "Tester")

    const activeProjects = await getProjects()
    const allProjects = await getProjects({ includeArchived: true })
    assert.equal(activeProjects.some((p) => p.id === draftId), false)
    assert.equal(allProjects.some((p) => p.id === draftId), true)

    const statsDuringArchive = await getProjectStats()
    const pipeDuringArchive = await getPipelineData()
    assert.equal(statsDuringArchive.activeEstimates, beforeStats.activeEstimates)
    assert.equal(pipeDuringArchive.pipeline.some((p) => p.id === draftId), false)

    // Archive won -> excluded from Dashboard non-archived counts, preserved in historical wonThisYear
    await archiveResponse(wonId, "Tester")
    const pipeWithArchivedWon = await getPipelineData()
    assert.equal(pipeWithArchivedWon.wonThisYear.some((p) => p.id === wonId), true)

    // Restore won -> clears archived_at and preserves status = 'won'
    await restoreArchivedResponse(wonId)
    const restoredWon = db.prepare("SELECT status, archived_at FROM projects WHERE id = ?").get(wonId) as {
      status: string
      archived_at: string | null
    }
    assert.equal(restoredWon.status, "won")
    assert.equal(restoredWon.archived_at, null)

    // Restore draft -> returns to active list with status = 'draft'
    await restoreArchivedResponse(draftId)
    const activeAfterRestore = await getProjects()
    assert.equal(activeAfterRestore.some((p) => p.id === draftId), true)

    // Duplicate still works on active response
    const dup = await duplicateProject(draftId)
    cleanupIds.push(dup.id)
    assert.ok(dup.id)

    // Silence unused variable check
    assert.ok(beforePipe)
  })

  it("5. UI enforces Response terminology, Archive/Restore/Active filters, Type DELETE confirmation, and redirect on delete", () => {
    const table = read("components/projects-table.tsx")
    const menu = read("components/response-lifecycle-menu.tsx")

    assert.ok(table.includes("Delete Response"))
    assert.ok(table.includes("Archive Response"))
    assert.ok(table.includes("Restore Response"))
    assert.ok(table.includes("Type DELETE to confirm"))
    assert.ok(table.includes("Active ("))
    assert.ok(table.includes("Archived ("))
    assert.ok(table.includes('project.status === "draft"'))

    assert.ok(menu.includes('router.push("/projects")'))
    assert.ok(menu.includes("Type DELETE to confirm"))
    assert.ok(menu.includes("bg-[#111827]"))
  })
})
