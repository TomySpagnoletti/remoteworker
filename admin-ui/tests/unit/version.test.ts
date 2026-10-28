import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { readProductVersion } from "@/lib/version"

const directory = mkdtempSync(join(tmpdir(), "version-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const versionFile = (content: string) => {
  const path = join(directory, "VERSION")
  writeFileSync(path, content)
  return path
}

describe("readProductVersion", () => {
  it("reads the single product version from the VERSION file at the repository root", () => {
    expect(readProductVersion(versionFile("1.0.0\n"))).toBe("1.0.0")
    expect(readProductVersion(versionFile("12.3.40"))).toBe("12.3.40")
  })

  it.each(["", "1.0\n", "v1.0.0\n", "1.0.0\n\n", "1.0.0-rc.1\n", " 1.0.0\n"])("fails the build on %j", (content) => {
    expect(() => readProductVersion(versionFile(content))).toThrow("does not hold a version x.y.z")
  })

  it("fails the build without the file", () => {
    expect(() => readProductVersion(join(directory, "absent"))).toThrow()
  })
})
