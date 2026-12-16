import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"
import { workerReleases } from "@/lib/worker/releases"

const directory = mkdtempSync(join(tmpdir(), "releases-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
afterEach(() => vi.unstubAllEnvs())

function fakeWorker(name: string, body: string): string {
  const path = join(directory, name)
  writeFileSync(path, `#!/bin/sh\n[ "$*" = releases ] || exit 64\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

describe("workerReleases", () => {
  it("returns the one-line manifest of worker releases, newline-terminated for stdin", async () => {
    const manifest = '{"otelcol": "v0.162.0", "happier": "0.2.13"}'
    expect(await workerReleases(fakeWorker("ok", `echo '${manifest}'`), "")()).toBe(`${manifest}\n`)
  })

  it("fails on a failed resolution or an output that is not one manifest line", async () => {
    await expect(workerReleases(fakeWorker("failing", "echo 'worker: GitHub answered 503' >&2; exit 1"), "")()).rejects.toThrow()
    await expect(workerReleases(fakeWorker("two", "echo '{}'; echo '{}'"), "")()).rejects.toThrow("no single-line manifest")
    await expect(workerReleases(fakeWorker("text", "echo releases"), "")()).rejects.toThrow()
  })

  it("hands the worker command only PATH and the GitHub token, never the rest of the UI environment", async () => {
    vi.stubEnv("SESSION_SECRET", "unit-session-secret")
    const printed = await workerReleases(fakeWorker("env", `printf '{"token": "%s", "secret": "%s", "path": %s}\\n' "$GITHUB_TOKEN" "\${SESSION_SECRET-unset}" "$([ -n "$PATH" ] && echo true || echo false)"`), "github_pat_unit")()
    expect(JSON.parse(printed)).toEqual({ token: "github_pat_unit", secret: "unset", path: true })
  })
})
