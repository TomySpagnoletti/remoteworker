import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ACCOUNT_LOGOUTS, type AccountLogout } from "@/lib/worker/commands"

let bin: string

beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "twg-logout-"))
  for (const [name, body] of [
    ["twg", 'printf "%s" "$TWG_OUTPUT"\nexit "$TWG_EXIT"'],
    ["timeout", 'shift\nexec "$@"'],
  ]) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
})

afterAll(() => {
  rmSync(bin, { recursive: true, force: true })
})

const script = (command: AccountLogout["loggedIn"]) => {
  const argv = command.argv
  const index = argv.lastIndexOf("-c")
  expect(argv.slice(0, 4)).toEqual(["sudo", "-H", "-u", "dev"])
  expect(argv[index - 1]).toBe("sh")
  return argv[index + 1]
}

function run(command: AccountLogout["loggedIn"], output: string, exit = 0): number {
  try {
    execFileSync("sh", ["-c", script(command)], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, TWG_OUTPUT: output, TWG_EXIT: String(exit) }, stdio: "ignore" })
    return 0
  } catch (error) {
    return (error as { status: number }).status
  }
}

describe("TWG logout at project deletion", () => {
  const { loggedIn, logout } = ACCOUNT_LOGOUTS.logoutTwg

  it("logs out only when TWG holds credentials, exit 1 meaning the step is skipped", () => {
    expect(run(loggedIn, JSON.stringify({ data: { authority: "none", reason: "no-storage" } }))).toBe(1)
    expect(run(loggedIn, JSON.stringify({ data: { authority: "file" } }))).toBe(0)
    expect(run(loggedIn, JSON.stringify({ data: { authority: "native" } }))).toBe(0)
  })

  it("fails the login check on a status it cannot read", () => {
    expect(run(loggedIn, "not json", 2)).not.toBe(0)
    expect(run(loggedIn, "", 1)).not.toBe(0)
  })

  it("succeeds when the tokens were revoked, and fails when TWG only warns that it could not revoke them, whatever its exit code", () => {
    expect(run(logout, JSON.stringify({ command: "logout", success: true, oauthRevoked: true, credentialsCleared: true, warnings: [] }))).toBe(0)
    expect(run(logout, JSON.stringify({ command: "logout", success: true, oauthRevoked: false, credentialsCleared: true, warnings: ["Could not revoke OAuth refresh token: x"] }))).not.toBe(0)
    expect(run(logout, JSON.stringify({ command: "logout", success: false, warnings: ["Could not update auth.conf: x", "Logout was not completed because stored credentials may still be usable."] }), 1)).not.toBe(0)
    expect(run(logout, "Error: boom", 1)).not.toBe(0)
  })
})
