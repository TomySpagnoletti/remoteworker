import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { childEnv } from "@/lib/child-env"

const E2E = join(import.meta.dirname, "../support/e2e.ts")
const preset = mkdtempSync(join(tmpdir(), "e2e-dir-preset-"))
afterAll(() => rmSync(preset, { recursive: true, force: true }))

const run = (env: Record<string, string | undefined>, script: string) => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `const e2e = await import(${JSON.stringify(E2E)}); ${script}`], { encoding: "utf8", env: { ...childEnv(), TMPDIR: tmpdir(), ...env } })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

describe("directory of a test run", () => {
  it("is removed by the process that created it", () => {
    const dir = run({}, "console.log(e2e.E2E_DIR); e2e.removeOwnE2eDir()")
    expect(dir).toContain("admin-ui-e2e-")
    expect(existsSync(dir)).toBe(false)
  })

  it("is never removed when it was given by the environment, nor by a process that inherited it", () => {
    run({ E2E_DIR: preset }, "e2e.removeOwnE2eDir()")
    expect(existsSync(preset)).toBe(true)
    run({ E2E_DIR: preset, E2E_DIR_OWNER: "1" }, "e2e.removeOwnE2eDir()")
    expect(existsSync(preset)).toBe(true)
  })
})
