import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { workerReleases } from "@/lib/worker/releases"

const directory = mkdtempSync(join(tmpdir(), "releases-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

function fakeWorker(name: string, body: string): string {
  const path = join(directory, name)
  writeFileSync(path, `#!/bin/sh\n[ "$*" = releases ] || exit 64\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

describe("workerReleases", () => {
  it("returns the one-line manifest of worker releases, newline-terminated for stdin", async () => {
    const manifest = '{"otelcol": "v0.162.0", "happier": "0.2.13"}'
    expect(await workerReleases(fakeWorker("ok", `echo '${manifest}'`))()).toBe(`${manifest}\n`)
  })

  it("fails on a failed resolution or an output that is not one manifest line", async () => {
    await expect(workerReleases(fakeWorker("failing", "echo 'worker: GitHub answered 503' >&2; exit 1"))()).rejects.toThrow()
    await expect(workerReleases(fakeWorker("two", "echo '{}'; echo '{}'"))()).rejects.toThrow("no single-line manifest")
    await expect(workerReleases(fakeWorker("text", "echo releases"))()).rejects.toThrow()
  })
})
