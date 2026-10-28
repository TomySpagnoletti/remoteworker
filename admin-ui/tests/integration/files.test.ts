import { createHash, randomBytes } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { checkDownload, downloadFile, listDirectory, receiveUpload } from "@/lib/container-files"
import { UPLOAD_AREA, UPLOAD_TIME_LIMIT_MS } from "@/lib/container-paths"
import type { IncusClient } from "@/lib/incus/client"
import { TEMPLATE_IMAGE } from "@/lib/site"
import { PROJECT_PROFILES } from "@/lib/worker/commands"
import { testIncus } from "../support/incus"
import { removeThrowaways, throwawayName, throwawayProject } from "../support/throwaway"

const NAME = throwawayName()
const ROOT = "/home/dev/src/files-test"
const BIG = randomBytes(20 * 1024 * 1024 + 123)
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex")
let client: IncusClient

const sh = async (script: string) => {
  const result = await client.run(NAME, { argv: ["sh", "-c", script] })
  expect(result.exitCode, result.stderr).toBe(0)
  return result.stdout
}

function body(data: Buffer, chunk = 256 * 1024): ReadableStream<Uint8Array> {
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (offset >= data.length) return controller.close()
      controller.enqueue(new Uint8Array(data.subarray(offset, offset + chunk)))
      offset += chunk
    },
  })
}

beforeAll(async () => {
  client = testIncus()
  await client.createFromImage(NAME, TEMPLATE_IMAGE, PROJECT_PROFILES, throwawayProject(NAME, "octocat/Hello-World"))
  await client.changeState(NAME, "start")
  await sh(`set -e
mkdir -p ${ROOT}/sub
printf 'hello\\n' > ${ROOT}/hello.txt
printf '' > ${ROOT}/empty
ln -s sub ${ROOT}/to-sub
ln -s hello.txt ${ROOT}/to-hello
ln -s ../nowhere ${ROOT}/dangling
mkdir -p ${ROOT}/links
ln -s ../to-hello ${ROOT}/links/chain-file
ln -s ../to-sub ${ROOT}/links/chain-dir
ln -s loop-b ${ROOT}/links/loop-a
ln -s loop-a ${ROOT}/links/loop-b
ln -s ../dangling ${ROOT}/links/chain-broken
mkdir -p /srv/app/sub
printf '{}' > /srv/app/config.json
ln -s /srv/app/sub ${ROOT}/links/alias
ln -s alias/../config.json ${ROOT}/links/through-alias
touch -d '2026-01-02 03:04:05 UTC' ${ROOT}/hello.txt
chown -R dev:dev ${ROOT}`)
})

afterAll(async () => {
  await removeThrowaways(client)
})

describe(`container files of ${NAME}`, () => {
  it("lists a folder with types, sizes, dates and resolved links", async () => {
    const listing = await listDirectory(client, NAME, ROOT)
    expect(listing.entries.map((entry) => [entry.name, entry.type, entry.size, entry.target])).toEqual([
      ["links", "directory", null, null],
      ["sub", "directory", null, null],
      ["to-sub", "symlink", null, { path: `${ROOT}/sub`, type: "directory" }],
      ["dangling", "symlink", null, { path: "/home/dev/src/nowhere", type: "missing" }],
      ["empty", "file", 0, null],
      ["hello.txt", "file", 6, null],
      ["to-hello", "symlink", null, { path: `${ROOT}/hello.txt`, type: "file" }],
    ])
    expect(listing.entries.find((entry) => entry.name === "hello.txt")?.modified).toBe("2026-01-02T03:04:05.000Z")
  })

  it("follows chains of links to their final target as the kernel does, .. against the real parent, and names broken and looping links", async () => {
    expect(Object.fromEntries((await listDirectory(client, NAME, `${ROOT}/links`)).entries.map((entry) => [entry.name, entry.target]))).toEqual({
      "chain-dir": { path: `${ROOT}/sub`, type: "directory" },
      "chain-file": { path: `${ROOT}/hello.txt`, type: "file" },
      "chain-broken": { path: "/home/dev/src/nowhere", type: "missing" },
      alias: { path: "/srv/app/sub", type: "directory" },
      "through-alias": { path: "/srv/app/config.json", type: "file" },
      "loop-a": { path: `${ROOT}/links/loop-a`, type: "cycle" },
      "loop-b": { path: `${ROOT}/links/loop-b`, type: "cycle" },
    })
  })

  it("lists the root, whose bin is a link to a folder", async () => {
    const root = await listDirectory(client, NAME, "/")
    expect(root.entries.find((entry) => entry.name === "bin")).toMatchObject({ type: "symlink", target: { path: "/usr/bin", type: "directory" } })
    expect(root.entries.find((entry) => entry.name === "home")).toMatchObject({ type: "directory" })
  })

  it("lists a large system folder in reasonable time", async () => {
    const started = Date.now()
    const listing = await listDirectory(client, NAME, "/usr/bin")
    const elapsed = Date.now() - started
    console.log(`/usr/bin: ${listing.entries.length} entries in ${elapsed} ms`)
    expect(listing.entries.length).toBeGreaterThan(300)
    expect(elapsed).toBeLessThan(30_000)
  })

  it("uploads a 20 MB file as dev, mode 644, then downloads it intact", async () => {
    const dev = (await sh("id -u dev; id -g dev")).trim().split("\n").map(Number)
    expect(await receiveUpload(client, NAME, { directory: ROOT, name: "big file.bin", length: String(BIG.length), body: body(BIG) })).toBe(`${ROOT}/big file.bin`)
    expect((await sh(`stat -c '%u %g %a %s' '${ROOT}/big file.bin' && sha256sum '${ROOT}/big file.bin' | cut -d' ' -f1`)).trim()).toBe(`${dev[0]} ${dev[1]} 644 ${BIG.length}\n${sha256(BIG)}`)
    expect((await checkDownload(client, NAME, `${ROOT}/big file.bin`)).headers.get("content-length")).toBe(String(BIG.length))
    const response = await downloadFile(client, NAME, `${ROOT}/big file.bin`)
    expect(response.headers.get("content-length")).toBe(String(BIG.length))
    expect(response.headers.get("content-disposition")).toBe("attachment; filename=\"big file.bin\"; filename*=UTF-8''big%20file.bin")
    expect(sha256(Buffer.from(await response.arrayBuffer()))).toBe(sha256(BIG))
  })

  it("never replaces an existing file", async () => {
    await expect(receiveUpload(client, NAME, { directory: ROOT, name: "hello.txt", length: "3", body: body(Buffer.from("new")) })).rejects.toMatchObject({ code: "fileExists" })
    expect(await sh(`cat ${ROOT}/hello.txt`)).toBe("hello\n")
  })

  it("leaves nothing behind when the body is shorter, longer or broken", async () => {
    await expect(receiveUpload(client, NAME, { directory: ROOT, name: "short.bin", length: String(BIG.length), body: body(BIG.subarray(0, 5_000_000)) })).rejects.toMatchObject({ code: "sizeMismatch" })
    await expect(receiveUpload(client, NAME, { directory: ROOT, name: "long.bin", length: "1000", body: body(BIG.subarray(0, 5_000_000)) })).rejects.toMatchObject({ code: "sizeMismatch" })
    let sent = 0
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 8) controller.enqueue(new Uint8Array(BIG.subarray(0, 256 * 1024)))
        else controller.error(new Error("browser gone"))
      },
    })
    await expect(receiveUpload(client, NAME, { directory: ROOT, name: "broken.bin", length: String(BIG.length), body: broken })).rejects.toThrow("browser gone")
    expect(await sh(`ls -A ${ROOT}`)).toBe("big file.bin\ndangling\nempty\nhello.txt\nlinks\nsub\nto-hello\nto-sub\n")
  })

  it("keeps the file of a concurrent upload that succeeded when another one to the same name breaks afterwards", async () => {
    let release: () => void = () => undefined
    const published = new Promise<void>((resolve) => (release = resolve))
    let sent = 0
    const late = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent++ < 4) return controller.enqueue(new Uint8Array(BIG.subarray(0, 256 * 1024)))
        await published
        controller.error(new Error("browser gone"))
      },
    })
    const failing = receiveUpload(client, NAME, { directory: ROOT, name: "race.bin", length: String(BIG.length), body: late })
    await expect.poll(async () => (await sh(`ls -A /${UPLOAD_AREA} | wc -l`)).trim(), { timeout: 30000 }).toBe("1")
    await receiveUpload(client, NAME, { directory: ROOT, name: "race.bin", length: "5", body: body(Buffer.from("small")) })
    release()
    await expect(failing).rejects.toThrow("browser gone")
    expect(await sh(`cat ${ROOT}/race.bin`)).toBe("small")
    await expect(receiveUpload(client, NAME, { directory: ROOT, name: "race.bin", length: "3", body: body(Buffer.from("new")) })).rejects.toMatchObject({ code: "fileExists" })
    expect(await sh(`ls -A /${UPLOAD_AREA}`)).toBe("")
    expect(await sh(`stat -c '%U %a' /${UPLOAD_AREA}`)).toBe("root 700\n")
    await sh(`rm ${ROOT}/race.bin`)
  })

  it("publishes through the upload area of the folder's own file system, and removes the stale temporaries a crash left", async () => {
    await sh(`set -e
mkdir -p /tmp/${UPLOAD_AREA} /${UPLOAD_AREA}
head -c 10 /dev/zero > /${UPLOAD_AREA}/0123456789abcdef
touch -d '-${(2 * UPLOAD_TIME_LIMIT_MS) / 60_000 + 1} minutes' /${UPLOAD_AREA}/0123456789abcdef
head -c 10 /dev/zero > /${UPLOAD_AREA}/fedcba9876543210`)
    await receiveUpload(client, NAME, { directory: "/tmp", name: "on-tmpfs.txt", length: "2", body: body(Buffer.from("ok")) })
    expect(await sh("cat /tmp/on-tmpfs.txt; findmnt -n -o FSTYPE -T /tmp")).toMatch(/^ok/)
    expect(await sh(`ls -A /tmp/${UPLOAD_AREA}`)).toBe("")
    await receiveUpload(client, NAME, { directory: ROOT, name: "stale-check.txt", length: "2", body: body(Buffer.from("ok")) })
    expect(await sh(`ls -A /${UPLOAD_AREA}`)).toBe("fedcba9876543210\n")
    await sh(`rm /${UPLOAD_AREA}/fedcba9876543210 ${ROOT}/stale-check.txt /tmp/on-tmpfs.txt`)
  })

  it("refuses folders and missing paths for download, and a file or a missing folder as upload target", async () => {
    await expect(downloadFile(client, NAME, `${ROOT}/sub`)).rejects.toMatchObject({ code: "notFile" })
    await expect(downloadFile(client, NAME, `${ROOT}/to-hello`)).rejects.toMatchObject({ code: "notFile" })
    await expect(downloadFile(client, NAME, `${ROOT}/missing`)).rejects.toMatchObject({ code: "pathNotFound" })
    await expect(listDirectory(client, NAME, `${ROOT}/hello.txt`)).rejects.toMatchObject({ code: "notDirectory" })
    await expect(receiveUpload(client, NAME, { directory: `${ROOT}/missing`, name: "x", length: "1", body: body(Buffer.from("x")) })).rejects.toMatchObject({ code: "pathNotFound" })
    await expect(receiveUpload(client, NAME, { directory: `${ROOT}/hello.txt`, name: "x", length: "1", body: body(Buffer.from("x")) })).rejects.toMatchObject({ code: "notDirectory" })
  })
})
