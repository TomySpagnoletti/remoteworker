import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(import.meta.dirname, "../..")

describe("toolchain telemetry", () => {
  it("runs every Next.js command of the package with its telemetry off", () => {
    const scripts = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts
    const next = Object.entries(scripts).filter(([, command]) => /(^|\s)next\s/.test(command))
    expect(next.map(([name]) => name).sort()).toEqual(["build", "dev", "typecheck"])
    for (const [name, command] of next) expect(command, name).toMatch(/^NEXT_TELEMETRY_DISABLED=1 next /)
  })

  it("keeps npm from checking for its own updates, asking for funding or sending the dependency tree for an audit", () => {
    const config = (key: string) => execFileSync("npm", ["config", "get", key], { cwd: root, encoding: "utf8" }).trim()
    expect(["update-notifier", "fund", "audit"].map(config)).toEqual(["false", "false", "false"])
    expect(readFileSync(join(root, ".npmrc"), "utf8")).toBe("update-notifier=false\nfund=false\naudit=false\n")
  })
})
