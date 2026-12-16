import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { verify } from "@node-rs/argon2"
import { afterAll, describe, expect, it } from "vitest"
import { parseEnv } from "@/lib/env"
import { APP_ENV } from "../support/app-env"

const bin = (name: string) => join(import.meta.dirname, "../../bin", name)

describe("hash-password", () => {
  const run = (input: string) => spawnSync(process.execPath, [bin("hash-password.mjs")], { input, encoding: "utf8" })

  it("refuses a password shorter than 12 characters, its newline not counted", () => {
    const short = run("elevenchars\n")
    expect(short.status).toBe(1)
    expect(short.stderr).toBe("password must be at least 12 characters\n")
    expect(short.stdout).toBe("")
  })

  it.each([["a trailing newline", "\n"], ["a trailing CRLF", "\r\n"], ["no newline", ""]])("hashes the bare password given with %s, as argon2id the UI accepts at startup", async (_, ending) => {
    const hashed = run(`correct horse battery${ending}`)
    expect(hashed.status).toBe(0)
    const hash = hashed.stdout.replace(/\n$/, "")
    expect(await verify(hash, "correct horse battery")).toBe(true)
    expect(await verify(hash, `correct horse battery${ending}`)).toBe(ending === "")
    expect(parseEnv({ ...APP_ENV, ADMIN_PASSWORD_HASH: hash }).ADMIN_PASSWORD_HASH).toBe(hash)
  })

  it("strips one newline only", async () => {
    const hash = run("twelve chars\n\n").stdout.replace(/\n$/, "")
    expect(await verify(hash, "twelve chars\n")).toBe(true)
  })
})

describe("isolated-tmp", () => {
  const tmp = mkdtempSync(join(tmpdir(), "isolated-tmp-test-"))
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))
  const wrapped = (...args: string[]) => [bin("isolated-tmp.mjs"), process.execPath, "-e", ...args]

  it("gives the command its own TMPDIR, returns its exit code, then removes that directory", () => {
    const result = spawnSync(process.execPath, wrapped('console.log(process.env.TMPDIR); require("node:fs").writeFileSync(process.env.TMPDIR + "/left", "x"); process.exit(7)'), { encoding: "utf8" })
    const dir = result.stdout.trim()
    expect(result.status).toBe(7)
    expect(dir).toMatch(/admin-ui-test-/)
    expect(existsSync(dir)).toBe(false)
  })

  it("fails with a clear message when the command cannot be started, its directory removed", () => {
    const result = spawnSync(process.execPath, [bin("isolated-tmp.mjs"), "/nonexistent/command", "arg"], { encoding: "utf8", env: { ...process.env, TMPDIR: tmp } })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/^isolated-tmp: cannot run \/nonexistent\/command: spawn \/nonexistent\/command ENOENT\n$/)
    expect(readdirSync(tmp)).toEqual([])
  })

  it("forwards a termination signal to the command and fails, its directory removed", async () => {
    const wrapper = spawn(process.execPath, wrapped('console.log(process.env.TMPDIR); setInterval(() => undefined, 1000)'), { stdio: ["ignore", "pipe", "inherit"] })
    const dir = await new Promise<string>((resolve) => wrapper.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString().trim())))
    expect(existsSync(dir)).toBe(true)
    const exited = new Promise<number | null>((resolve) => wrapper.once("exit", (code) => resolve(code)))
    wrapper.kill("SIGTERM")
    expect(await exited).toBe(1)
    expect(existsSync(dir)).toBe(false)
  })
})
