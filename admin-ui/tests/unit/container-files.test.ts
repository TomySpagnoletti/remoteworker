import { randomBytes } from "node:crypto"
import { afterEach, describe, expect, it } from "vitest"
import { checkDownload, contentDisposition, downloadFile, FilesProblem, filesFailure, listDirectory, parseLinkTargets, receiveUpload, requireOrigin, sortEntries, type FileEntry } from "@/lib/container-files"
import { FILES_ERROR_HEADER, UPLOAD_AREA, UPLOAD_LIMIT_BYTES, UPLOAD_TIME_LIMIT_MS } from "@/lib/container-paths"
import { FAKE_MODIFIED_ISO, fakeIncusFiles, type FakeIncus, type FakeNode } from "../support/fake-incus-files"

const dir = (uid = 0): FakeNode => ({ type: "directory", uid, gid: uid })
const file = (content: string | Buffer): FakeNode => ({ type: "file", content: Buffer.from(content) })
const AREA = `/${UPLOAD_AREA}`
const TEMP = `${AREA.replace(/[.-]/g, "\\$&")}/[0-9a-f]{16}`
const tempOf = (requests: string[]) => requests.find((request) => new RegExp(`^POST ${TEMP}$`).test(request))!.slice(5)
const TREE: Record<string, FakeNode> = {
  "/": dir(),
  "/home": dir(),
  "/home/dev": dir(1000),
  "/home/dev/src": dir(1000),
  "/home/dev/src/b.txt": file("bee"),
  "/home/dev/src/A10.md": file("a10"),
  "/home/dev/src/A9.md": file("a9"),
  "/home/dev/src/zeta": dir(1000),
  "/home/dev/src/to-zeta": { type: "symlink", target: "zeta" },
  "/home/dev/src/to-b": { type: "symlink", target: "/home/dev/src/b.txt" },
  "/home/dev/src/dangling": { type: "symlink", target: "../nowhere" },
}

let fake: FakeIncus | undefined

async function start(extra: Record<string, FakeNode> = {}, connections?: number): Promise<FakeIncus> {
  fake = await fakeIncusFiles({ ...TREE, ...extra }, connections)
  return fake
}

afterEach(async () => {
  await fake?.close()
  fake = undefined
})

const stream = (...chunks: (string | Buffer)[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(Buffer.from(chunk)))
      controller.close()
    },
  })

const problem = (code: string) => expect.objectContaining({ name: "FilesProblem", code })

describe("listDirectory", () => {
  it("lists folders first, in natural order, with size, date and resolved link targets", async () => {
    const { client } = await start()
    const listing = await listDirectory(client, "p", "/home/dev/src")
    expect(listing.path).toBe("/home/dev/src")
    expect(listing.entries.map((entry) => entry.name)).toEqual(["to-zeta", "zeta", "A9.md", "A10.md", "b.txt", "dangling", "to-b"])
    expect(listing.entries.find((entry) => entry.name === "b.txt")).toEqual({ name: "b.txt", path: "/home/dev/src/b.txt", type: "file", size: 3, modified: FAKE_MODIFIED_ISO, target: null })
    expect(listing.entries.find((entry) => entry.name === "zeta")).toMatchObject({ type: "directory", size: null, target: null })
    expect(listing.entries.find((entry) => entry.name === "to-zeta")).toMatchObject({ type: "symlink", size: null, target: { path: "/home/dev/src/zeta", type: "directory" } })
    expect(listing.entries.find((entry) => entry.name === "to-b")).toMatchObject({ target: { path: "/home/dev/src/b.txt", type: "file" } })
    expect(listing.entries.find((entry) => entry.name === "dangling")).toMatchObject({ target: { path: "/home/dev/nowhere", type: "missing" } })
  })

  it("follows chains of links to their final target, and names broken and looping links", async () => {
    const { client } = await start({
      "/l": dir(),
      "/l/one": { type: "symlink", target: "two" },
      "/l/two": { type: "symlink", target: "/home/dev/src/to-b" },
      "/l/hop": { type: "symlink", target: "../home/dev/src/to-zeta" },
      "/l/broken": { type: "symlink", target: "two-broken" },
      "/l/two-broken": { type: "symlink", target: "/nowhere" },
      "/l/loop-a": { type: "symlink", target: "loop-b" },
      "/l/loop-b": { type: "symlink", target: "/l/loop-a" },
      "/l/self": { type: "symlink", target: "./self" },
    })
    const targets = Object.fromEntries((await listDirectory(client, "p", "/l")).entries.map((entry) => [entry.name, entry.target]))
    expect(targets).toEqual({
      one: { path: "/home/dev/src/b.txt", type: "file" },
      two: { path: "/home/dev/src/b.txt", type: "file" },
      hop: { path: "/home/dev/src/zeta", type: "directory" },
      broken: { path: "/nowhere", type: "missing" },
      "two-broken": { path: "/nowhere", type: "missing" },
      "loop-a": { path: "/l/loop-a", type: "cycle" },
      "loop-b": { path: "/l/loop-b", type: "cycle" },
      self: { path: "/l/self", type: "cycle" },
    })
  })

  it("resolves .. against the real parent of a link reached through a linked folder", async () => {
    const { client } = await start({ "/srv": dir(), "/srv/app": dir(), "/srv/app/sub": dir(), "/srv/app/config.json": file("{}"), "/home/dev/alias": { type: "symlink", target: "/srv/app/sub" }, "/home/dev/link": { type: "symlink", target: "alias/../config.json" } })
    const entries = (await listDirectory(client, "p", "/home/dev")).entries
    expect(entries.find((entry) => entry.name === "link")?.target).toEqual({ path: "/srv/app/config.json", type: "file" })
    expect(entries.find((entry) => entry.name === "alias")?.target).toEqual({ path: "/srv/app/sub", type: "directory" })
  })

  it("reads the resolution output strictly, link by link", () => {
    expect(parseLinkTargets("/a\0file\0/b\0/c\0cycle\0/c\0", ["/a", "/c"])).toEqual(new Map([["/a", { path: "/b", type: "file" }], ["/c", { path: "/c", type: "cycle" }]]))
    for (const output of ["/a\0file\0/b", "/a\0socket\0/b\0", "/x\0file\0/b\0", "/a\0file\0b\0"]) expect(() => parseLinkTargets(output, ["/a"]), output).toThrow("unexpected link resolution")
  })

  it("lists the root and an empty folder", async () => {
    const { client } = await start({ "/empty": dir() })
    expect((await listDirectory(client, "p", "/")).entries.map((entry) => entry.name)).toEqual(["empty", "home"])
    expect((await listDirectory(client, "p", "/empty")).entries).toEqual([])
  })

  it("refuses a missing path, a file, and a non-canonical path without asking Incus", async () => {
    const { client, requests } = await start()
    await expect(listDirectory(client, "p", "/nope")).rejects.toEqual(problem("pathNotFound"))
    await expect(listDirectory(client, "p", "/home/dev/src/b.txt")).rejects.toEqual(problem("notDirectory"))
    expect(requests).toEqual(["HEAD /nope", "HEAD /home/dev/src/b.txt"])
    for (const path of ["/home/../etc", "home", "/home/"]) await expect(listDirectory(client, "p", path)).rejects.toEqual(problem("invalidInput"))
    expect(requests).toHaveLength(2)
  })

  it("never reads a file body while listing", async () => {
    const { client, requests } = await start({ "/home/dev/src/huge.bin": file(randomBytes(1024 * 1024)) })
    await listDirectory(client, "p", "/home/dev/src")
    expect(requests.filter((request) => request.startsWith("GET"))).toEqual(["GET /home/dev/src"])
    const resolved = requests.filter((request) => request.startsWith("RESOLVE "))
    expect(resolved).toHaveLength(1)
    expect(resolved[0].split(" ").slice(1).sort()).toEqual(["/home/dev/src/dangling", "/home/dev/src/to-b", "/home/dev/src/to-zeta"])
  })

  it("sorts folders and links to folders before files", () => {
    const entry = (name: string, type: FileEntry["type"], target: FileEntry["target"] = null): FileEntry => ({ name, path: `/${name}`, type, size: null, modified: FAKE_MODIFIED_ISO, target })
    expect(sortEntries([entry("b", "file"), entry("a", "symlink", { path: "/x", type: "file" }), entry("c", "directory"), entry("B", "symlink", { path: "/y", type: "directory" })]).map((item) => item.name)).toEqual(["B", "c", "a", "b"])
  })
})

describe("downloads", () => {
  it("streams a regular file as an attachment with its exact length", async () => {
    const content = randomBytes(3 * 1024 * 1024)
    const { client } = await start({ "/home/dev/src/données.bin": file(content) })
    const response = await downloadFile(client, "p", "/home/dev/src/données.bin")
    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "application/octet-stream",
      "content-length": String(content.length),
      "content-disposition": "attachment; filename=\"donn_es.bin\"; filename*=UTF-8''donn%C3%A9es.bin",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    })
    expect(Buffer.from(await response.arrayBuffer()).equals(content)).toBe(true)
  })

  it("releases its Incus connection once the body is consumed or cancelled", async () => {
    const { client, admission } = await start({ "/f": file(randomBytes(256 * 1024)) }, 1)
    const cancelled = await downloadFile(client, "p", "/f")
    await cancelled.body!.cancel()
    const partial = (await downloadFile(client, "p", "/f")).body!.getReader()
    expect((await partial.read()).done).toBe(false)
    await partial.cancel()
    const consumed = await downloadFile(client, "p", "/f")
    expect((await consumed.arrayBuffer()).byteLength).toBe(256 * 1024)
    expect(admission.pending).toBe(0)
    expect((await checkDownload(client, "p", "/f")).headers.get("content-length")).toBe(String(256 * 1024))
  })

  it("refuses folders, links, missing files and invalid paths", async () => {
    const { client } = await start()
    await expect(downloadFile(client, "p", "/home/dev/src")).rejects.toEqual(problem("notFile"))
    await expect(downloadFile(client, "p", "/home/dev/src/to-b")).rejects.toEqual(problem("notFile"))
    await expect(downloadFile(client, "p", "/home/dev/src/gone")).rejects.toEqual(problem("pathNotFound"))
    await expect(checkDownload(client, "p", "/home/dev/src/gone")).rejects.toEqual(problem("pathNotFound"))
    for (const path of [null, "/", "/home/dev/../etc/shadow", "relative"]) await expect(downloadFile(client, "p", path)).rejects.toEqual(problem("invalidInput"))
  })

  it("quotes any file name safely", () => {
    expect(contentDisposition('a"b\\c%d.txt')).toBe("attachment; filename=\"a_b_c_d.txt\"; filename*=UTF-8''a%22b%5Cc%25d.txt")
    expect(contentDisposition("it's (1)*.txt")).toBe("attachment; filename=\"it's (1)*.txt\"; filename*=UTF-8''it%27s%20%281%29%2A.txt")
  })
})

describe("uploads", () => {
  const upload = (overrides: Partial<Parameters<typeof receiveUpload>[2]> = {}) => ({ directory: "/home/dev/src", name: "new.txt", length: "11", body: stream("hello", " world"), ...overrides })
  const temps = (nodes: Map<string, unknown>) => [...nodes.keys()].filter((path) => path.startsWith(`${AREA}/`))

  it("streams the body into a temporary file as dev, mode 644, in the upload area at the root of the folder's file system, then links it under its name without replacement", async () => {
    const { client, nodes, requests } = await start()
    expect(await receiveUpload(client, "p", upload())).toBe("/home/dev/src/new.txt")
    expect(nodes.get("/home/dev/src/new.txt")).toMatchObject({ type: "file", content: Buffer.from("hello world"), uid: 1000, gid: 1000, mode: "0644" })
    const temp = tempOf(requests)
    expect(temp).toMatch(new RegExp(`^${TEMP}$`))
    expect(nodes.get(AREA)).toMatchObject({ type: "directory", uid: 0, gid: 0, mode: "0700" })
    expect(requests).toContain("FINDMNT /home/dev/src")
    expect(requests.slice(-2)).toEqual([`LINK ${temp} /home/dev/src/new.txt`, `DELETE ${temp}`])
    expect(temps(nodes)).toEqual([])
  })

  it("carries a body beyond the 10 MB that a proxy would buffer", async () => {
    const content = randomBytes(12 * 1024 * 1024)
    const { client, nodes } = await start()
    await receiveUpload(client, "p", upload({ name: "big.bin", length: String(content.length), body: stream(content.subarray(0, 5_000_000), content.subarray(5_000_000)) }))
    expect((nodes.get("/home/dev/src/big.bin") as { content: Buffer }).content.equals(content)).toBe(true)
  })

  it("never replaces an existing entry", async () => {
    const { client, nodes } = await start()
    await expect(receiveUpload(client, "p", upload({ name: "b.txt" }))).rejects.toEqual(problem("fileExists"))
    await expect(receiveUpload(client, "p", upload({ name: "zeta" }))).rejects.toEqual(problem("fileExists"))
    expect((nodes.get("/home/dev/src/b.txt") as { content: Buffer }).content.toString()).toBe("bee")
  })

  it("refuses invalid targets and sizes before sending anything", async () => {
    const { client, requests } = await start()
    for (const [overrides, code] of [
      [{ name: ".." }, "invalidInput"],
      [{ name: "a/b" }, "invalidInput"],
      [{ name: null }, "invalidInput"],
      [{ directory: "/home/dev/../root" }, "invalidInput"],
      [{ body: null }, "invalidInput"],
      [{ length: null }, "lengthRequired"],
      [{ length: "1e3" }, "lengthRequired"],
      [{ length: String(UPLOAD_LIMIT_BYTES + 1) }, "uploadTooLarge"],
    ] as const) {
      await expect(receiveUpload(client, "p", upload(overrides)), JSON.stringify(overrides)).rejects.toEqual(problem(code))
    }
    expect(requests).toEqual([])
    await expect(receiveUpload(client, "p", upload({ directory: "/missing" }))).rejects.toEqual(problem("pathNotFound"))
    await expect(receiveUpload(client, "p", upload({ directory: "/home/dev/src/b.txt" }))).rejects.toEqual(problem("notDirectory"))
    expect(requests.some((request) => request.startsWith("POST"))).toBe(false)
  })

  it.each([
    ["shorter", "hello"],
    ["longer", "hello world, and more"],
  ])("removes only its temporary file for a body %s than announced", async (_case, body) => {
    const { client, nodes, requests } = await start()
    await expect(receiveUpload(client, "p", upload({ body: stream(body) }))).rejects.toEqual(problem("sizeMismatch"))
    expect(nodes.has("/home/dev/src/new.txt")).toBe(false)
    expect(temps(nodes)).toEqual([])
    expect(requests.filter((request) => request.startsWith("DELETE") || request.startsWith("LINK"))).toEqual([`DELETE ${tempOf(requests)}`])
  })

  const broken = (chunks: number) => {
    let sent = 0
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < chunks) controller.enqueue(new Uint8Array(64 * 1024))
        else controller.error(new Error("connection reset by the browser"))
      },
    })
  }

  it("ends the Incus request cleanly and only then removes its temporary file when the browser connection breaks", async () => {
    const { client, nodes, requests } = await start()
    await expect(receiveUpload(client, "p", upload({ length: String(1024 * 1024), body: broken(3) }))).rejects.toThrow("connection reset by the browser")
    expect(nodes.has("/home/dev/src/new.txt")).toBe(false)
    expect(temps(nodes)).toEqual([])
    const temp = tempOf(requests)
    expect(requests.filter((request) => request.includes(temp))).toEqual([`POST ${temp}`, `DELETE ${temp}`])
  })

  it("removes the temporary files a crash left idle beyond twice the upload time limit, never one an upload may still write", async () => {
    const now = Date.now()
    const { client, nodes } = await start({
      [AREA]: { type: "directory", mode: "0700" },
      [`${AREA}/0123456789abcdef`]: { ...file("orphan"), modified: new Date(now - 2 * UPLOAD_TIME_LIMIT_MS - 60_000) },
      [`${AREA}/aaaaaaaaaaaaaaaa`]: { ...file("slow"), modified: new Date(now - UPLOAD_TIME_LIMIT_MS) },
      [`${AREA}/fedcba9876543210`]: { ...file("live"), modified: new Date(now) },
    })
    await receiveUpload(client, "p", upload())
    expect(temps(nodes).sort()).toEqual([`${AREA}/aaaaaaaaaaaaaaaa`, `${AREA}/fedcba9876543210`])
  })

  it("keeps the file of a concurrent upload that succeeded when another one to the same name breaks", async () => {
    const { client, nodes, requests } = await start()
    let release: () => void = () => undefined
    const published = new Promise<void>((resolve) => (release = resolve))
    let sent = 0
    const late = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent++ === 0) return controller.enqueue(new Uint8Array(64 * 1024))
        await published
        controller.error(new Error("connection reset by the browser"))
      },
    })
    const failing = receiveUpload(client, "p", upload({ length: String(1024 * 1024), body: late }))
    await expect.poll(() => requests.filter((request) => request.startsWith(`POST ${AREA}/`)).length).toBe(1)
    await expect(receiveUpload(client, "p", upload())).resolves.toBe("/home/dev/src/new.txt")
    release()
    await expect(failing).rejects.toThrow("connection reset by the browser")
    expect((nodes.get("/home/dev/src/new.txt") as { content: Buffer }).content.toString()).toBe("hello world")
    expect(temps(nodes)).toEqual([])
  })

  it("publishes only the first of two complete concurrent uploads to the same name, the other refused", async () => {
    const { client, nodes } = await start()
    const results = await Promise.allSettled([receiveUpload(client, "p", upload({ length: "10", body: stream("first", " body") })), receiveUpload(client, "p", upload({ length: "10", body: stream("other", " body") }))])
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: problem("fileExists") })
    expect(["first body", "other body"]).toContain((nodes.get("/home/dev/src/new.txt") as { content: Buffer }).content.toString())
    expect(temps(nodes)).toEqual([])
  })
})

describe("filesFailure", () => {
  it("answers each problem with its status and code, and any other error as an Incus failure with its message", async () => {
    for (const [code, status] of [
      ["crossOrigin", 403],
      ["invalidInput", 400],
      ["notFound", 404],
      ["pathNotFound", 404],
      ["notFile", 400],
      ["fileExists", 409],
      ["uploadTooLarge", 413],
      ["lengthRequired", 411],
    ] as const) {
      const response = filesFailure(new FilesProblem(code))
      expect(response.status).toBe(status)
      expect(response.headers.get(FILES_ERROR_HEADER)).toBe(code)
      expect(await response.json()).toEqual({ ok: false, error: code })
    }
    const other = filesFailure(new Error("socket hang up"))
    expect(other.status).toBe(502)
    expect(await other.json()).toEqual({ ok: false, error: "incusFailed", detail: "socket hang up" })
  })
})

describe("upload cleanup failure", () => {

  it("reports both the upload failure and the temporary file left behind", async () => {
    const { client, nodes, requests } = await start()
    client.deleteFile = async () => {
      throw new Error("delete refused")
    }
    await expect(receiveUpload(client, "p", { directory: "/home/dev/src", name: "n.txt", length: "4", body: stream("ab") })).rejects.toThrow(new RegExp(`^sizeMismatch; the temporary upload ${TEMP} could not be removed: delete refused$`))
    expect(nodes.has(tempOf(requests))).toBe(true)
    expect(nodes.has("/home/dev/src/n.txt")).toBe(false)
  })

  it("reports a published file whose temporary link could not be removed", async () => {
    const { client, nodes } = await start()
    client.deleteFile = async () => {
      throw new Error("delete refused")
    }
    await expect(receiveUpload(client, "p", { directory: "/home/dev/src", name: "n.txt", length: "2", body: stream("ab") })).rejects.toThrow(new RegExp(`^the temporary upload ${TEMP} could not be removed: delete refused$`))
    expect(nodes.has("/home/dev/src/n.txt")).toBe(true)
  })
})

describe("requireOrigin", () => {
  it("accepts only the exact public origin of the administration interface", () => {
    const admin = "https://s-0a1b2c3d.example.ts.net"
    expect(() => requireOrigin(admin, admin)).not.toThrow()
    for (const origin of [null, "null", "", "https://proj-alpha.example.ts.net", "http://s-0a1b2c3d.example.ts.net", "https://s-0a1b2c3d.example.ts.net:443", "https://s-0a1b2c3d.example.ts.net/", "https://s-0a1b2c3d.example.ts.net.evil.test"]) expect(() => requireOrigin(origin, admin), String(origin)).toThrow(problem("crossOrigin"))
  })
})
