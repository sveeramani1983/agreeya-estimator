import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import {
  calcRiskScore,
  computeGovernanceSummary,
  getEffectiveAssumptionType,
  getRiskSeverity,
} from "../lib/risks-assumptions-helpers"
import {
  buildProposalSectionViews,
  buildSectionContext,
} from "../lib/proposal-helpers"
import {
  confirmClarificationAsAssumption,
  createEstimateVersion,
  getAllAssumptionsAndRisks,
  getAssumptions,
  getFinalEstimatedHours,
  getProposalSections,
  getProposalSourceSnapshot,
  getRisks,
  restoreEstimateVersion,
  saveProposalSection,
  upsertAssumption,
} from "../lib/actions"

function createTempGovProject(db: ReturnType<typeof getDb>) {
  const projectId = uuidv4()
  const wbsId = uuidv4()

  db.prepare(
    `INSERT INTO projects (id, name, client_name, description, status)
     VALUES (?, ?, 'Fabrikam', 'Governance test', 'draft')`
  ).run(projectId, `Risks Gov Test ${projectId.slice(0, 8)}`)

  db.prepare(
    `INSERT INTO overhead_config (id, project_id, ba_enabled, ba_percent, qa_enabled, qa_percent, pm_enabled, pm_percent, project_contingency_percent)
     VALUES (?, ?, 1, 10, 1, 15, 1, 10, 10)`
  ).run(uuidv4(), projectId)

  db.prepare(
    `INSERT INTO wbs_components (id, project_id, category, component_name, description, complexity, story_points, base_hours, confidence_level, sort_order)
     VALUES (?, ?, 'Backend', 'Identity Sync', 'Entra ID sync', 'medium', 5, 100, 'medium', 1)`
  ).run(wbsId, projectId)

  return { projectId, wbsId }
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM estimate_versions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM proposal_sections WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM assumptions WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM overhead_config WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM wbs_components WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("Risks & Assumptions Governance", async (t) => {
  const db = getDb()

  await t.test("1. Legacy assumptions and risks load safely and open clarifications remain open", async () => {
    const { projectId } = createTempGovProject(db)
    try {
      const clarId = uuidv4()
      const riskId = uuidv4()

      db.prepare(
        `INSERT INTO assumptions (id, project_id, type, title, description, category, likelihood, impact, risk_score, status, sort_order)
         VALUES (?, ?, 'assumption', '[Clarification] Who owns SSO?', 'Who owns SSO?', 'Client Scope Clarification', 'medium', 'high', 6, 'open', 1)`
      ).run(clarId, projectId)

      db.prepare(
        `INSERT INTO assumptions (id, project_id, type, title, description, category, likelihood, impact, risk_score, status, sort_order)
         VALUES (?, ?, 'risk', 'Legacy Risk', 'Missing SLA', 'Scope', 'high', 'high', 9, 'open', 2)`
      ).run(riskId, projectId)

      const all = await getAllAssumptionsAndRisks(projectId)
      assert.equal(all.length, 2)
      const clar = all.find((i) => i.id === clarId)!
      assert.equal(clar.status, "open")
      assert.equal(getEffectiveAssumptionType(clar), "clarification")
      assert.equal(clar.estimate_impact, "none")
      assert.deepEqual(clar.source_requirement_ids, [])
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("2. Assumption workflow: customer response, explicit confirmation, reject/superseded, impacts, and zero side-effects on hours", async () => {
    const { projectId } = createTempGovProject(db)
    try {
      const beforeHours = await getFinalEstimatedHours(projectId)
      const id = uuidv4()

      await upsertAssumption(projectId, {
        id,
        project_id: projectId,
        type: "clarification",
        title: "What is the manager assignment source?",
        description: "Need authoritative source",
        category: "Scope",
        likelihood: "medium",
        impact: "high",
        risk_score: null,
        mitigation: null,
        owner: null,
        status: "open",
        sort_order: 1,
        source_requirement_ids: ["REQ-003", "REQ-007"],
        customer_response: "Manager relationships will come from Microsoft Entra ID.",
        estimate_impact: "high",
        schedule_impact: "medium",
        commercial_impact: "low",
        proposal_impact: "high",
        created_at: new Date().toISOString(),
      })

      // Recording customer response must NOT auto-confirm
      let loaded = (await getAssumptions(projectId)).find((a) => a.id === id)!
      assert.equal(loaded.status, "open")
      assert.equal(loaded.customer_response, "Manager relationships will come from Microsoft Entra ID.")
      assert.deepEqual(loaded.source_requirement_ids, ["REQ-003", "REQ-007"])
      assert.equal(loaded.estimate_impact, "high")

      // Explicit confirmation transitions to confirmed assumption
      await confirmClarificationAsAssumption(
        projectId,
        id,
        "Employee-to-manager relationships will be sourced from Microsoft Entra ID."
      )
      loaded = (await getAssumptions(projectId)).find((a) => a.id === id)!
      assert.equal(loaded.type, "assumption")
      assert.equal(loaded.status, "confirmed")
      assert.equal(
        loaded.title,
        "Employee-to-manager relationships will be sourced from Microsoft Entra ID."
      )

      // Estimate hours must NOT change due to impact classification
      const afterHours = await getFinalEstimatedHours(projectId)
      assert.equal(afterHours, beforeHours)

      // Reject & Superseded persist
      await upsertAssumption(projectId, { ...loaded, status: "rejected" })
      assert.equal((await getAssumptions(projectId))[0].status, "rejected")
      await upsertAssumption(projectId, { ...loaded, status: "superseded" })
      assert.equal((await getAssumptions(projectId))[0].status, "superseded")
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("3. Risk scoring, severity bands, traceability, resolved visibility, and governance blockers", async () => {
    assert.equal(calcRiskScore("low", "low"), 1)
    assert.equal(getRiskSeverity(1), "low")
    assert.equal(calcRiskScore("medium", "medium"), 4)
    assert.equal(getRiskSeverity(4), "medium")
    assert.equal(calcRiskScore("high", "high"), 9)
    assert.equal(getRiskSeverity(9), "high")

    const { projectId, wbsId } = createTempGovProject(db)
    try {
      const r1Id = uuidv4()
      await upsertAssumption(projectId, {
        id: r1Id,
        project_id: projectId,
        type: "risk",
        title: "Entra ID API Throttling",
        description: "Rate limits on directory sync",
        category: "Technical",
        likelihood: "high",
        impact: "high",
        risk_score: 9,
        mitigation: "",
        owner: "Tech Lead",
        status: "open",
        sort_order: 1,
        source_requirement_ids: ["REQ-003"],
        related_wbs_ids: [wbsId],
        commercial_impact: "high",
        created_at: new Date().toISOString(),
      })

      let items = await getAllAssumptionsAndRisks(projectId)
      let gov = computeGovernanceSummary(items)
      assert.equal(gov.openHighRiskCount, 1)
      assert.equal(gov.criticalGovernanceBlockers.length, 1) // Open High risk without mitigation

      // Add mitigation and resolve -> remains visible, no longer open blocker
      const r1 = items[0]
      await upsertAssumption(projectId, {
        ...r1,
        mitigation: "Implement delta query caching",
        status: "resolved",
      })

      const risks = await getRisks(projectId)
      assert.equal(risks.length, 1)
      assert.equal(risks[0].status, "resolved")
      assert.deepEqual(risks[0].related_wbs_ids, [wbsId])

      items = await getAllAssumptionsAndRisks(projectId)
      gov = computeGovernanceSummary(items)
      assert.equal(gov.openHighRiskCount, 0)
      assert.equal(gov.resolvedRiskCount, 1)
      assert.equal(gov.criticalGovernanceBlockers.length, 0)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("4. Proposal integration separates confirmed assumptions from open clarifications and triggers targeted stale detection", async () => {
    const { projectId } = createTempGovProject(db)
    try {
      const clarId = uuidv4()
      const riskId = uuidv4()
      await upsertAssumption(projectId, {
        id: clarId,
        project_id: projectId,
        type: "clarification",
        title: "Clarify retention policy",
        description: "Open question",
        category: "Scope",
        likelihood: "medium",
        impact: "medium",
        risk_score: null,
        mitigation: null,
        owner: null,
        status: "open",
        sort_order: 1,
        created_at: new Date().toISOString(),
      })
      await upsertAssumption(projectId, {
        id: riskId,
        project_id: projectId,
        type: "risk",
        title: "Fixed Price Margin Risk",
        description: "Scope creep exposure",
        category: "Commercial",
        likelihood: "medium",
        impact: "high",
        risk_score: 6,
        mitigation: "Strict change control",
        owner: "Deal Desk",
        status: "open",
        sort_order: 2,
        commercial_impact: "high",
        created_at: new Date().toISOString(),
      })

      const snap1 = (await getProposalSourceSnapshot(projectId))!
      const ctx1 = buildSectionContext("assumptions_dependencies", snap1)
      assert.equal((ctx1.contextData.confirmedAssumptions as unknown[]).length, 0)
      assert.equal((ctx1.contextData.openClarificationsNeedingConfirmation as unknown[]).length, 1)

      // Save drafts for assumptions_dependencies, commercials_milestones, and understanding_requirements
      for (const key of ["assumptions_dependencies", "commercials_milestones", "understanding_requirements"]) {
        const c = buildSectionContext(key, snap1)
        await saveProposalSection(projectId, key, {
          generatedText: `Draft ${key}`,
          status: "reviewed",
          contextHash: c.contextHash,
          markGeneratedNow: true,
        })
      }

      // Confirm clarification -> assumptions_dependencies becomes stale, understanding_requirements does NOT
      await confirmClarificationAsAssumption(projectId, clarId, "Receipts retained for 7 years.")
      const snap2 = (await getProposalSourceSnapshot(projectId))!
      const views2 = buildProposalSectionViews(await getProposalSections(projectId), snap2)
      assert.equal(views2.find((v) => v.sectionKey === "assumptions_dependencies")!.isStale, true)
      assert.equal(views2.find((v) => v.sectionKey === "understanding_requirements")!.isStale, false)

      // Commercial risk change -> commercials_milestones becomes stale, understanding_requirements does NOT
      const riskItem = (await getRisks(projectId))[0]
      await upsertAssumption(projectId, { ...riskItem, mitigation: "Updated milestone cap" })
      const snap3 = (await getProposalSourceSnapshot(projectId))!
      const views3 = buildProposalSectionViews(await getProposalSections(projectId), snap3)
      assert.equal(views3.find((v) => v.sectionKey === "commercials_milestones")!.isStale, true)
      assert.equal(views3.find((v) => v.sectionKey === "understanding_requirements")!.isStale, false)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("5. Versioning preserves new assumption/risk fields and UI uses Skynet theme & renamed tab", async () => {
    const { projectId } = createTempGovProject(db)
    try {
      const id = uuidv4()
      await upsertAssumption(projectId, {
        id,
        project_id: projectId,
        type: "assumption",
        title: "Versioned Assumption",
        description: "Desc",
        category: "Technical",
        likelihood: "medium",
        impact: "medium",
        risk_score: null,
        mitigation: null,
        owner: null,
        status: "confirmed",
        sort_order: 1,
        source_requirement_ids: ["REQ-001"],
        customer_response: "Confirmed via email",
        estimate_impact: "high",
        created_at: new Date().toISOString(),
      })

      const v1 = await createEstimateVersion(projectId, "Gov V1", "Snapshot")
      await upsertAssumption(projectId, {
        ...(await getAssumptions(projectId))[0],
        title: "Mutated Title",
        status: "rejected",
      })
      await restoreEstimateVersion(projectId, v1)

      const restored = (await getAssumptions(projectId))[0]
      assert.equal(restored.title, "Versioned Assumption")
      assert.equal(restored.status, "confirmed")
      assert.equal(restored.estimate_impact, "high")
      assert.deepEqual(restored.source_requirement_ids, ["REQ-001"])

      const tabsSrc = fs.readFileSync(
        path.resolve(process.cwd(), "components/project-tabs.tsx"),
        "utf8"
      )
      assert.equal(tabsSrc.includes("Risks & Assumptions"), true)

      const uiSrc = fs.readFileSync(
        path.resolve(process.cwd(), "components/risks-workspace.tsx"),
        "utf8"
      )
      assert.equal(uiSrc.includes("dangerouslySetInnerHTML"), false)
      assert.equal(uiSrc.includes("next-themes"), false)
      assert.equal(uiSrc.includes("dark:"), false)
      assert.equal(uiSrc.includes("bg-[#111827]"), true)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })
})
