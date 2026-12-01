import assert from "node:assert/strict"
import test from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { v4 as uuidv4 } from "uuid"

import { getDb } from "../lib/db"
import {
  saveRfpAnalysis,
  saveScopeDraftText,
  getRfpAnalysisForProject,
  getProject,
} from "../lib/actions"
import { OriginalSourceRequirementsCard } from "../components/scope-workspace"

function createTempProject(db: ReturnType<typeof getDb>): string {
  const id = uuidv4()
  db.prepare(
    `INSERT INTO projects (id, name, client_name, description, status)
     VALUES (?, ?, ?, ?, 'draft')`
  ).run(id, `Source Text Test ${id.slice(0, 8)}`, "Test Client", "Automated source-text persistence test")
  return id
}

function cleanupTempProject(db: ReturnType<typeof getDb>, projectId: string) {
  db.prepare("DELETE FROM rfp_analyses WHERE project_id = ?").run(projectId)
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId)
}

test("Source requirements persistence and plain-text display", async (t) => {
  const db = getDb()

  await t.test("1 & 2. pasted text with Unicode, paragraphs, and line breaks is persisted exactly", async () => {
    const projectId = createTempProject(db)
    const sampleRequirements = [
      "Paragraph 1: Build a Healthcare Portal — HIPAA & SOC2 compliant (€50k–€120k budget).",
      "",
      "Paragraph 2: Key features:\n• Single Sign-On (SAML 2.0 / OIDC)\n• Multilingual UI (日本語, Español, Français)",
      "• Audit trail & role-based access control 🚀",
    ].join("\n")

    try {
      const analysisId = await saveRfpAnalysis({
        projectId,
        filename: "pasted-text.txt",
        fileSize: Buffer.byteLength(sampleRequirements, "utf8"),
        analysisJson: JSON.stringify({ projectTitle: "Healthcare Portal", summary: "Summary 1" }),
        sourceText: sampleRequirements,
      })

      assert.ok(analysisId)

      const loaded = await getRfpAnalysisForProject(projectId)
      assert.ok(loaded)
      assert.equal(loaded.id, analysisId)
      assert.equal(loaded.source_text, sampleRequirements)
      assert.ok(loaded.source_text?.includes("日本語"))
      assert.ok(loaded.source_text?.includes("\n\nParagraph 2:"))
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("3. source text is available after navigation/reload and collapsed by default", async () => {
    const projectId = createTempProject(db)
    const source = "Line 1: Core API\n\nLine 2: Admin Dashboard"

    try {
      await saveRfpAnalysis({
        projectId,
        filename: "requirements-input.txt",
        fileSize: source.length,
        analysisJson: JSON.stringify({ projectTitle: "API + Dashboard", summary: "Reload test" }),
        sourceText: source,
      })

      // Simulate reload via fresh DB read
      const reloaded = await getRfpAnalysisForProject(projectId)
      assert.ok(reloaded)
      assert.equal(reloaded.source_text, source)

      // Collapsed by default: header visible, body not expanded yet
      const collapsedHtml = renderToStaticMarkup(
        React.createElement(OriginalSourceRequirementsCard, {
          sourceText: reloaded.source_text,
        })
      )
      assert.ok(collapsedHtml.includes("Original Source Requirements"))
      assert.ok(!collapsedHtml.includes("Line 1: Core API"))

      // Expanded: source text visible with preserved formatting
      const expandedHtml = renderToStaticMarkup(
        React.createElement(OriginalSourceRequirementsCard, {
          sourceText: reloaded.source_text,
          defaultExpanded: true,
        })
      )
      assert.ok(expandedHtml.includes("Line 1: Core API"))
      assert.ok(expandedHtml.includes("Line 2: Admin Dashboard"))
      assert.ok(expandedHtml.includes("whitespace-pre-wrap"))
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("4. failed wizard analysis preserves text for retry and clears on later success", async () => {
    const projectId = createTempProject(db)
    const wizardText = "Wizard pasted requirements:\n1. Mobile intake\n2. Offline sync"

    try {
      // Simulate wizard saving draft text after initial AI failure
      await saveScopeDraftText(projectId, wizardText)

      const projAfterFail = await getProject(projectId)
      assert.ok(projAfterFail)
      assert.equal(projAfterFail.scope_draft_text, wizardText)

      // Simulate retry succeeding in ScopeWorkspace
      await saveRfpAnalysis({
        projectId,
        filename: "pasted-text.txt",
        fileSize: wizardText.length,
        analysisJson: JSON.stringify({ projectTitle: "Mobile Intake", summary: "Retry succeeded" }),
        sourceText: wizardText,
      })

      const projAfterSuccess = await getProject(projectId)
      assert.equal(projAfterSuccess?.scope_draft_text, null)

      const savedAnalysis = await getRfpAnalysisForProject(projectId)
      assert.equal(savedAnalysis?.source_text, wizardText)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("5. a second analysis displays its matching source text without pairing older analysis", async () => {
    const projectId = createTempProject(db)

    try {
      const source1 = "First requirements block: Legacy CRM migration"
      await saveRfpAnalysis({
        projectId,
        filename: "pasted-text.txt",
        fileSize: source1.length,
        analysisJson: JSON.stringify({ projectTitle: "First Analysis", summary: "First summary" }),
        sourceText: source1,
      })

      const source2 = "Second requirements block: Real-time IoT Telemetry Platform"
      await saveRfpAnalysis({
        projectId,
        filename: "pasted-text.txt",
        fileSize: source2.length,
        analysisJson: JSON.stringify({ projectTitle: "Second Analysis", summary: "Second summary" }),
        sourceText: source2,
      })

      const latest = await getRfpAnalysisForProject(projectId)
      assert.ok(latest)
      const parsed = JSON.parse(latest.analysis_json)
      assert.equal(parsed.projectTitle, "Second Analysis")
      assert.equal(latest.source_text, source2)
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("6. legacy analysis rows with no source text load safely with neutral message", async () => {
    const projectId = createTempProject(db)

    try {
      // Insert legacy row with NULL source_text
      db.prepare(
        `INSERT INTO rfp_analyses (id, project_id, filename, file_size, analysis_json, source_text)
         VALUES (?, ?, 'legacy.pdf', 1024, ?, NULL)`
      ).run(uuidv4(), projectId, JSON.stringify({ projectTitle: "Legacy Bid", summary: "Old analysis" }))

      const loaded = await getRfpAnalysisForProject(projectId)
      assert.ok(loaded)
      assert.equal(loaded.source_text, null)

      const html = renderToStaticMarkup(
        React.createElement(OriginalSourceRequirementsCard, {
          sourceText: loaded.source_text,
          defaultExpanded: true,
        })
      )
      assert.ok(html.includes("Original source requirements were not saved for this analysis."))
    } finally {
      cleanupTempProject(db, projectId)
    }
  })

  await t.test("7. UI renders source text as plain text, not executable HTML", () => {
    const maliciousInput = `<script>alert('xss')</script><img src="x" onerror="alert(1)" />`
    const html = renderToStaticMarkup(
      React.createElement(OriginalSourceRequirementsCard, {
        sourceText: maliciousInput,
        defaultExpanded: true,
      })
    )

    assert.ok(!html.includes("<script>"), "Raw <script> tag must never be emitted")
    assert.ok(!html.includes("<img "), "Raw <img> tag must never be emitted")
    assert.ok(html.includes("&lt;script&gt;alert(&#x27;xss&#x27;)&lt;/script&gt;"))
  })
})
