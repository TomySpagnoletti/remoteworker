import { describe, expect, it } from "vitest"
import { opensOperations } from "@/lib/jobs/kinds"
import { KEPT_MOUNTED, PROJECT_TABS, projectTab } from "@/lib/project-tabs"

describe("project tabs", () => {
  it("opens the tab named in the address, the first one otherwise", () => {
    expect(PROJECT_TABS[0]).toBe("overview")
    for (const tab of PROJECT_TABS) expect(projectTab(tab)).toBe(tab)
    expect(projectTab(undefined)).toBe("overview")
    expect(projectTab("unknown")).toBe("overview")
    expect(projectTab(["connections", "guidance"])).toBe("overview")
  })

  it("keeps the guidance editors, the file explorer and the operations mounted across tab changes, never the screen connection", () => {
    expect([...KEPT_MOUNTED].sort()).toEqual(["files", "guidance", "operations"])
  })

  it("opens the operations for what the administrator follows there, never for what its own tab shows", () => {
    for (const kind of ["claudeLogin", "codexLogin", "happierPair", "vercelLogin", "m365Login", "gwsLogin", "twgLogin", "updateAgents", "fullUpdate", "provision", "delete"] as const) expect(opensOperations(kind), kind).toBe(true)
    for (const kind of ["browserOn", "browserOff", "browserReset", "remoteControlStart", "remoteControlStop", "githubLogin", "supabaseLogin"] as const) expect(opensOperations(kind), kind).toBe(false)
  })
})
