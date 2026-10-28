import "../support/worker-env"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import type { Server } from "node:https"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Agent, request } from "undici"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { IncusClient } from "@/lib/incus/client"
import { compareAndWrite, MISSING_FILE_BASE, REPO_PATH_FILE, resolveLinks } from "@/lib/worker/commands"

const OWNED = mkdtempSync(join(tmpdir(), "fixture-incus-"))
process.env.E2E_DIR = OWNED
const { certificate } = await import("../support/certificate")
const { startFakeIncus } = await import("../support/fixture/fake-incus")
const { FIXTURE_CERTS, FIXTURE_DIR, FIXTURE_SERVER_NAME, rootfs } = await import("../support/fixture/paths")
const { prepareFixture } = await import("../support/fixture/prepare")
const { connectIncus } = await import("@/lib/incus")

const OUTSIDE = join(FIXTURE_DIR, "outside")
const SECRET = join(OUTSIDE, "secret")
const STRANGER = join(FIXTURE_DIR, "stranger")
const OWNER = { uid: 1000, gid: 1000, mode: "0644" }

let server: Server | undefined
let url: string
let client: IncusClient

afterAll(async () => {
  if (server) {
    server.closeAllConnections()
    await new Promise((resolve) => server!.close(resolve))
  }
  rmSync(OWNED, { recursive: true, force: true })
})

beforeAll(async () => {
  prepareFixture()
  mkdirSync(OUTSIDE)
  writeFileSync(SECRET, "outside the fixture root\n")
  symlinkSync(OUTSIDE, join(rootfs("alpha"), "escape"))
  symlinkSync("../../..", join(rootfs("alpha"), "up"))
  mkdirSync(STRANGER)
  certificate(STRANGER, "client", "stranger")
  server = await startFakeIncus(0)
  url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`
  client = connectIncus({ INCUS_URL: url, INCUS_SERVER_NAME: FIXTURE_SERVER_NAME, INCUS_CA: join(FIXTURE_CERTS, "server.crt"), INCUS_CERT: join(FIXTURE_CERTS, "client.crt"), INCUS_KEY: join(FIXTURE_CERTS, "client.key") })
})


const hash = (content: string) => createHash("sha256").update(content).digest("hex")

describe("fixture Incus", () => {
  it("serves only the client certificate of the fixture", async () => {
    const instances = `${url}/1.0/instances?project=projects`
    const connect = (cert?: string) => new Agent({ connect: { ca: readFileSync(join(FIXTURE_CERTS, "server.crt")), servername: FIXTURE_SERVER_NAME, ...(cert && { cert: readFileSync(join(cert, "client.crt")), key: readFileSync(join(cert, "client.key")) }) } })
    for (const dispatcher of [connect(), connect(STRANGER)]) {
      await expect(request(instances, { dispatcher }).then((response) => response.body.text())).rejects.toThrow()
      await dispatcher.close()
    }
    const fixture = connect(FIXTURE_CERTS)
    expect((await request(instances, { dispatcher: fixture })).statusCode).toBe(200)
    await fixture.close()
  })

  it("serves the files of the container root", async () => {
    expect(await client.readFile("alpha", REPO_PATH_FILE)).toBe("/home/dev/src/alpha\n")
    expect(await client.readFile("alpha", `/../../..${REPO_PATH_FILE}`)).toBe("/home/dev/src/alpha\n")
    expect(await client.readFile("alpha", "/../../../outside/secret")).toBeNull()
  })

  it("reads, writes and deletes nothing outside the container root, through a link or a write parent", async () => {
    for (const path of ["/escape/secret", "/up/outside/secret"]) await expect(client.readFile("alpha", path)).rejects.toThrow(/leaves the root of alpha/)
    await expect(client.writeFile("alpha", "/escape/planted", "x", OWNER)).rejects.toThrow(/leaves the root of alpha/)
    await expect(client.writeFile("alpha", "/up/outside/planted", "x", OWNER)).rejects.toThrow(/leaves the root of alpha/)
    await expect(client.writeFile("alpha", "/escape", "x", OWNER)).rejects.toThrow(/not a regular file/)
    await expect(client.createDirectory("alpha", "/escape/made", OWNER)).rejects.toThrow(/leaves the root of alpha/)
    await expect(client.createDirectory("alpha", "/up/outside/made/deeper", OWNER)).rejects.toThrow(/leaves the root of alpha/)
    await expect(client.deleteFile("alpha", "/escape/secret")).rejects.toThrow(/leaves the root of alpha/)
    expect(readFileSync(SECRET, "utf8")).toBe("outside the fixture root\n")
    for (const name of ["planted", "made"]) expect(existsSync(join(OUTSIDE, name))).toBe(false)
  })

  it("resolves, compares and writes, and links nothing outside the container root", async () => {
    const resolved = await client.run("alpha", resolveLinks(["/escape"]))
    expect(resolved.exitCode).toBe(1)
    expect(resolved.stderr).toContain("resolves outside the root of alpha")
    const written = await client.run("alpha", compareAndWrite("/escape/secret", hash("outside the fixture root\n"), hash("planted\n")), { input: "planted\n" })
    expect(written.exitCode).toBe(1)
    expect(written.stderr).toContain("leaves the root of alpha")
    const created = await client.run("alpha", compareAndWrite("/up/outside/planted", MISSING_FILE_BASE, hash("planted\n")), { input: "planted\n" })
    expect(created.stderr).toContain("leaves the root of alpha")
    const linked = await client.run("alpha", { argv: ["ln", "-T", "--", "/escape/secret", "/stolen"] })
    expect(linked.exitCode).toBe(1)
    expect(existsSync(join(rootfs("alpha"), "stolen"))).toBe(false)
    const throughLink = await client.run("alpha", { argv: ["ln", "-T", "--", "/escape", "/stolen"] })
    expect(throughLink.stderr).toContain("not a regular file")
    expect(existsSync(join(rootfs("alpha"), "stolen"))).toBe(false)
    expect(readFileSync(SECRET, "utf8")).toBe("outside the fixture root\n")
    expect(existsSync(join(OUTSIDE, "planted"))).toBe(false)
  })
})
