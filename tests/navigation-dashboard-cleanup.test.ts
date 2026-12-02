import { describe, it } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

const root = process.cwd()
function read(relPath: string): string {
  return fs.readFileSync(path.join(root, relPath), "utf8")
}

describe("Navigation & Estimator Dashboard Cleanup", () => {
  it("removes TRACKER switcher, SKYNET AI section, and Home link from primary sidebar while preserving core links and direct /tracker nav", () => {
    const sidebar = read("components/app-sidebar.tsx")

    assert.equal(sidebar.includes("TRACKER"), false)
    assert.equal(sidebar.includes("ESTIMATOR"), false)
    assert.equal(sidebar.includes("Skynet AI"), false)
    assert.equal(sidebar.includes("Scope & RFP Analyzer"), false)
    assert.equal(sidebar.includes("/intelligence/rfp-analyzer"), false)
    assert.equal(sidebar.includes('tooltip="Home"'), false)

    for (const label of [
      "Dashboard",
      "Responses",
      "Pipeline",
      "Clients",
      "Component Library",
      "Rate Card",
      "Analytics",
      "Calibration",
    ]) {
      assert.ok(sidebar.includes(label), `Expected sidebar to include ${label}`)
    }

    assert.ok(sidebar.includes("navTracker"), "Expected direct /tracker navigation to remain preserved")
  })

  it("removes global New Estimate button from AppHeader while keeping branding, theme toggle, and user controls", () => {
    const header = read("components/app-header.tsx")

    assert.equal(header.includes("NewProjectModal"), false)
    assert.equal(header.includes("NewEstimateWizard"), false)
    assert.ok(header.includes("ThemeToggle"))
    assert.ok(header.includes("SidebarTrigger"))
    assert.ok(header.includes("Skynet 1.0"))
    assert.ok(header.includes("UserButton"))
  })

  it("removes Quick Action and placeholder Estimation Health from Response Dashboard and uses Response terminology", () => {
    const dashboard = read("app/estimator/page.tsx")

    assert.equal(dashboard.includes("Quick Action"), false)
    assert.equal(dashboard.includes("Estimation Health"), false)
    assert.equal(dashboard.includes("Placeholder"), false)
    assert.equal(dashboard.includes("+4.2%"), false)
    assert.equal(dashboard.includes("High Confidence Score"), false)
    assert.equal(dashboard.includes("Spike Awareness"), false)

    assert.ok(dashboard.includes("<NewProjectModal />"))
    assert.ok(dashboard.includes("Response Dashboard"))
    assert.ok(dashboard.includes("Total Responses"))
    assert.ok(dashboard.includes("Active Responses"))
    assert.ok(dashboard.includes("Won Pursuits"))
    assert.ok(dashboard.includes("Active Pipeline Value"))
    assert.ok(dashboard.includes("Recent Responses"))
    assert.ok(dashboard.includes("View All"))
  })

  it("uses the same NewEstimateWizard component across Response Dashboard and Responses list", () => {
    const dashboard = read("app/estimator/page.tsx")
    const projectsPage = read("app/projects/page.tsx")
    const alias = read("components/new-project-modal.tsx")
    const wizard = read("components/new-estimate-wizard.tsx")

    assert.ok(dashboard.includes("NewProjectModal"))
    assert.ok(projectsPage.includes("NewProjectModal"))
    assert.ok(alias.includes("NewProjectModal = NewEstimateWizard") || alias.includes("export { NewEstimateWizard, NewProjectModal }"))

    assert.ok(wizard.includes('"rfp"'))
    assert.ok(wizard.includes('"template"'))
    assert.ok(wizard.includes('"blank"'))
    assert.ok(wizard.includes("New Response"))
  })

  it("removes Tracker redirect banner from project layout and preserves /tracker and /intelligence routes", () => {
    const layout = read("app/projects/[id]/layout.tsx")

    assert.equal(layout.includes("/tracker/projects/"), false)
    assert.equal(layout.includes("/tracker/setup/"), false)

    assert.ok(fs.existsSync(path.join(root, "app/tracker/page.tsx")))
    assert.ok(fs.existsSync(path.join(root, "app/intelligence/rfp-analyzer/page.tsx")))
  })
})
