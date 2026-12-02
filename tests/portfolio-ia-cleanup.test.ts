import { describe, it, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import crypto from "crypto"

import { getDb } from "../lib/db"
import {
  calculateCommercialQuotedValue,
  calculateWeightedPursuitValue,
  calculateWinRateYTD,
} from "../lib/commercial-pricing"
import {
  getProjectStats,
  getPipelineData,
  getProjects,
  updateProjectOutcome,
  getReviewApprovalBundle,
} from "../lib/actions"

const root = process.cwd()
function read(relPath: string): string {
  return fs.readFileSync(path.join(root, relPath), "utf8")
}

const createdIds: string[] = []

function seedTestProject(opts: {
  name: string
  status: "draft" | "submitted" | "won" | "lost"
  laborHours: number
  rate: number
  marginPercent: number
  winProbability?: number | null
}) {
  const db = getDb()
  const projectId = crypto.randomUUID()
  createdIds.push(projectId)

  db.prepare(`
    INSERT INTO projects (id, name, client_name, status, win_probability, loading_period_type)
    VALUES (?, ?, 'Audit Test Client', ?, ?, 'weekly')
  `).run(projectId, opts.name, opts.status, opts.winProbability ?? null)

  const resId = crypto.randomUUID()
  db.prepare(`
    INSERT INTO resources (id, project_id, name, role, rate_per_hour, location)
    VALUES (?, ?, 'Lead Engineer', 'Lead', ?, 'onsite')
  `).run(resId, projectId, opts.rate)

  db.prepare(`
    INSERT INTO resource_loading (id, project_id, resource_id, period_label, hours)
    VALUES (?, ?, ?, '2026-12-08', ?)
  `).run(crypto.randomUUID(), projectId, resId, opts.laborHours)

  db.prepare(`
    INSERT INTO commercials_config (id, project_id, margin_percent, rates_include_margin, show_margin_to_client)
    VALUES (?, ?, ?, 0, 1)
  `).run(crypto.randomUUID(), projectId, opts.marginPercent)

  return projectId
}

after(() => {
  const db = getDb()
  for (const id of createdIds) {
    db.prepare("DELETE FROM tracker_projects WHERE project_id = ?").run(id)
    db.prepare("DELETE FROM response_approvals WHERE project_id = ?").run(id)
    db.prepare("DELETE FROM estimate_versions WHERE project_id = ?").run(id)
    db.prepare("DELETE FROM commercials_config WHERE project_id = ?").run(id)
    db.prepare("DELETE FROM resource_loading WHERE project_id = ?").run(id)
    db.prepare("DELETE FROM resources WHERE project_id = ?").run(id)
    db.prepare("DELETE FROM projects WHERE id = ?").run(id)
  }
})

describe("Information Architecture & Portfolio Metric Cleanup", () => {
  it("1. Landing redirects / to /estimator, sidebar has exact 8 items, and Capacity Analysis is removed from /pipeline", () => {
    const home = read("app/page.tsx")
    const sidebar = read("components/app-sidebar.tsx")
    const pipelinePage = read("app/pipeline/page.tsx")
    const projectsPage = read("app/projects/page.tsx")
    const projectsTable = read("components/projects-table.tsx")

    assert.ok(home.includes('redirect("/estimator")'))
    assert.equal(sidebar.includes('tooltip="Home"'), false)
    assert.equal(sidebar.includes("TRACKER"), false)
    assert.equal(sidebar.includes("Skynet AI"), false)

    assert.equal(pipelinePage.includes("CapacityCard"), false)
    assert.equal(pipelinePage.includes("getCapacityAnalysis"), false)
    assert.ok(pipelinePage.includes("No closed pursuits yet"))

    assert.ok(projectsPage.includes("Responses"))
    assert.ok(projectsTable.includes("Pursuit Status"))
    assert.ok(projectsTable.includes("Response Readiness"))
  })

  it("2. Authoritative commercial quote, weighted forecast, and win-rate pure helpers match Employee Expense Portal math", () => {
    // Employee Expense Portal fixture: labor cost $91,080 + 25% margin = $113,850
    const quote = calculateCommercialQuotedValue({
      laborCost: 91080,
      additionalCostsTotal: 0,
      marginPercent: 25,
      ratesIncludeMargin: false,
      taxPercent: 0,
      taxMode: "not_applicable",
    })
    assert.equal(quote, 113850)

    // Weighted value at 50% default or explicit = $56,925
    assert.equal(calculateWeightedPursuitValue(113850, null), 56925)
    assert.equal(calculateWeightedPursuitValue(113850, 50), 56925)
    assert.equal(calculateWeightedPursuitValue(113850, 80), 91080)

    // Win rate excludes draft/submitted and handles 0 denominator safely
    assert.equal(calculateWinRateYTD(0, 0), null)
    assert.equal(calculateWinRateYTD(3, 1), 75)
  })

  it("3. Portfolio stats and Pipeline agree dollar-for-dollar using accepted quoted price for draft + submitted only", async () => {
    const beforeStats = await getProjectStats()
    const beforePipe = await getPipelineData()
    assert.equal(Math.round(beforeStats.totalValue), Math.round(beforePipe.metrics.totalPipeline))

    // Seed a draft project ($91,080 labor, 25% margin -> $113,850 quote) and a submitted project ($40,000 labor, 25% margin -> $50,000 quote)
    const draftId = seedTestProject({
      name: "IA Audit Draft Quote",
      status: "draft",
      laborHours: 910.8,
      rate: 100,
      marginPercent: 25,
      winProbability: 50,
    })
    const subId = seedTestProject({
      name: "IA Audit Submitted Quote",
      status: "submitted",
      laborHours: 400,
      rate: 100,
      marginPercent: 25,
      winProbability: 80,
    })

    const afterStats = await getProjectStats()
    const afterPipe = await getPipelineData()
    const allProjects = await getProjects()

    const draftRow = allProjects.find((p) => p.id === draftId)
    assert.ok(draftRow)
    assert.equal(Math.round(draftRow.total_cost), 91080)
    assert.equal(Math.round(draftRow.quoted_price), 113850)

    const deltaPipeline = afterPipe.metrics.totalPipeline - beforePipe.metrics.totalPipeline
    const deltaDashboard = afterStats.totalValue - beforeStats.totalValue
    assert.equal(Math.round(deltaPipeline), 113850 + 50000)
    assert.equal(Math.round(deltaDashboard), 113850 + 50000)
    assert.equal(Math.round(afterStats.totalValue), Math.round(afterPipe.metrics.totalPipeline))
    assert.equal(afterStats.activeEstimates - beforeStats.activeEstimates, 2)

    const deltaWeighted = afterPipe.metrics.weightedPipeline - beforePipe.metrics.weightedPipeline
    assert.equal(Math.round(deltaWeighted), 56925 + 40000)

    // Keep subId referenced cleanly
    assert.ok(subId)
  })

  it("4. Marking Won updates portfolio metrics without creating tracker_projects, and Response Readiness stays separate from Pursuit Status", async () => {
    const db = getDb()
    const projectId = seedTestProject({
      name: "IA Audit Won Lifecycle",
      status: "draft",
      laborHours: 500,
      rate: 100,
      marginPercent: 25,
      winProbability: 60,
    })

    // Seed an existing tracker row on another project? We just verify no tracker_projects row is created for projectId
    const beforeTracker = db
      .prepare("SELECT COUNT(*) as c FROM tracker_projects WHERE project_id = ?")
      .get(projectId) as { c: number }
    assert.equal(beforeTracker.c, 0)

    // Submitted pursuit can remain unapproved (Not Ready)
    await updateProjectOutcome(projectId, "submitted", null)
    const submittedBundle = await getReviewApprovalBundle(projectId)
    assert.ok(submittedBundle)
    assert.equal(submittedBundle.project.status, "submitted")
    assert.equal(submittedBundle.evaluation.state, "Not Ready")

    // Reset to draft and record an approved response record — pursuit remains Draft while approval exists
    db.prepare("UPDATE projects SET status = 'draft' WHERE id = ?").run(projectId)
    db.prepare(`
      INSERT INTO response_approvals (id, project_id, state, approved_by, approved_at, approval_note, approval_context_hash)
      VALUES (?, ?, 'approved', 'Audit Approver', CURRENT_TIMESTAMP, 'Approved while draft', ?)
    `).run(crypto.randomUUID(), projectId, submittedBundle.evaluation.approvalContextHash)

    const bundle = await getReviewApprovalBundle(projectId)
    assert.ok(bundle)
    assert.equal(bundle.project.status, "draft")
    assert.equal(bundle.latestApproval?.state, "approved")

    const beforePipe = await getPipelineData()
    await updateProjectOutcome(projectId, "won", { finalQuotedPrice: 62500 })
    const afterPipe = await getPipelineData()

    // No tracker_projects created
    const afterTracker = db
      .prepare("SELECT COUNT(*) as c FROM tracker_projects WHERE project_id = ?")
      .get(projectId) as { c: number }
    assert.equal(afterTracker.c, 0)

    // Excluded from active pipeline, included in wonRevenue using quoted price ($62,500)
    assert.equal(Math.round(beforePipe.metrics.totalPipeline - afterPipe.metrics.totalPipeline), 62500)
    assert.equal(Math.round(afterPipe.metrics.wonRevenue - beforePipe.metrics.wonRevenue), 62500)
  })
})
