import "server-only"
import { randomBytes } from "node:crypto"
import { Readable } from "node:stream"
import type { ReadableStream as NodeReadableStream } from "node:stream/web"
import { childPath, FILES_ERROR_HEADER, isContainerPath, isEntryName, SERVER_REQUEST_TIMEOUT_MS, UPLOAD_AREA, UPLOAD_LIMIT_BYTES, UPLOAD_TIME_LIMIT_MS } from "@/lib/container-paths"
import type { ExecCommand, FileType, IncusClient } from "@/lib/incus/client"
import { DEV_HOME, LINK_KINDS, resolveLinks } from "@/lib/worker/commands"

export type FilesError = "crossOrigin" | "invalidInput" | "notFound" | "pathNotFound" | "notDirectory" | "notFile" | "fileExists" | "uploadTooLarge" | "lengthRequired" | "sizeMismatch" | "servicesUnreadable" | "tailnetDomainUnreadable" | "incusFailed"

export class FilesProblem extends Error {
  constructor(readonly code: FilesError) {
    super(code)
    this.name = "FilesProblem"
  }
}

export type LinkTarget = { path: string; type: (typeof LINK_KINDS)[number] }

export type FileEntry = { name: string; path: string; type: FileType; size: number | null; modified: string; target: LinkTarget | null }

export type DirectoryListing = { path: string; entries: FileEntry[] }

const STATUS: Record<FilesError, number> = { crossOrigin: 403, invalidInput: 400, notFound: 404, pathNotFound: 404, notDirectory: 400, notFile: 400, fileExists: 409, uploadTooLarge: 413, lengthRequired: 411, sizeMismatch: 400, servicesUnreadable: 503, tailnetDomainUnreadable: 503, incusFailed: 502 }
const INFO_CONCURRENCY = 8
const UPLOAD_MODE = "0644"
// undici starts its headers timer when the request is dispatched and refreshes it only on backpressure: it must outlast the slowest upload the server lets through
const UPLOAD_HEADERS_TIMEOUT_MS = SERVER_REQUEST_TIMEOUT_MS + 60_000
const EXEC_DEADLINE_MS = 30_000
const STALE_UPLOAD_MS = 2 * UPLOAD_TIME_LIMIT_MS
const AREA_OWNER = { uid: 0, gid: 0, mode: "0700" }

export function requireOrigin(origin: string | null, expected: string): void {
  if (origin !== expected) throw new FilesProblem("crossOrigin")
}

export function mountPointOf(directory: string): ExecCommand {
  return { argv: ["findmnt", "--noheadings", "--output", "TARGET", "--target", directory] }
}

export function publishUpload(temp: string, path: string): ExecCommand {
  return { argv: ["ln", "-T", "--", temp, path] }
}

async function mapLimit<T, R>(items: T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await map(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

async function describeEntry(client: IncusClient, project: string, directory: string, name: string): Promise<FileEntry | null> {
  const path = childPath(directory, name)
  const info = await client.fileInfo(project, path)
  return info && { name, path, ...info, target: null }
}

export function parseLinkTargets(output: string, links: string[]): Map<string, LinkTarget> {
  const fields = output.split("\0")
  if (fields.pop() !== "" || fields.length !== links.length * 3) throw new Error(`unexpected link resolution output for ${links.length} links: ${JSON.stringify(output.slice(0, 200))}`)
  const targets = new Map<string, LinkTarget>()
  for (let index = 0; index < fields.length; index += 3) {
    const [link, kind, path] = fields.slice(index, index + 3)
    if (link !== links[index / 3] || !(LINK_KINDS as readonly string[]).includes(kind) || !isContainerPath(path)) throw new Error(`unexpected link resolution for ${links[index / 3]}: ${JSON.stringify([link, kind, path])}`)
    targets.set(link, { path, type: kind as LinkTarget["type"] })
  }
  return targets
}

async function resolveTargets(client: IncusClient, project: string, entries: FileEntry[]): Promise<FileEntry[]> {
  const links = entries.filter((entry) => entry.type === "symlink").map((entry) => entry.path)
  if (links.length === 0) return entries
  const result = await client.run(project, resolveLinks(links), { deadline: { ms: EXEC_DEADLINE_MS, label: "link resolution" } })
  if (result.exitCode !== 0) throw new Error(`link resolution exited with ${result.exitCode}: ${result.stderr.trim()}`)
  const targets = parseLinkTargets(result.stdout, links)
  return entries.map((entry) => (entry.type === "symlink" ? { ...entry, target: targets.get(entry.path)! } : entry))
}

const isFolder = (entry: FileEntry) => entry.type === "directory" || entry.target?.type === "directory"

export function sortEntries(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => Number(isFolder(b)) - Number(isFolder(a)) || a.name.localeCompare(b.name, "en", { numeric: true }))
}

async function requireDirectory(client: IncusClient, project: string, path: string): Promise<void> {
  const info = await client.fileInfo(project, path)
  if (!info) throw new FilesProblem("pathNotFound")
  if (info.type !== "directory") throw new FilesProblem("notDirectory")
}

export async function listDirectory(client: IncusClient, project: string, path: string): Promise<DirectoryListing> {
  if (!isContainerPath(path)) throw new FilesProblem("invalidInput")
  await requireDirectory(client, project, path)
  const names = await client.listDirectory(project, path)
  const entries = await mapLimit(names, INFO_CONCURRENCY, (name) => describeEntry(client, project, path, name))
  return { path, entries: sortEntries(await resolveTargets(client, project, entries.filter((entry) => entry !== null))) }
}

export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, "_")
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

async function requireFile(client: IncusClient, project: string, path: string | null): Promise<{ path: string; size: number }> {
  if (path === null || path === "/" || !isContainerPath(path)) throw new FilesProblem("invalidInput")
  const info = await client.fileInfo(project, path)
  if (!info) throw new FilesProblem("pathNotFound")
  if (info.type !== "file" || info.size === null) throw new FilesProblem("notFile")
  return { path, size: info.size }
}

function webStream(body: Readable): ReadableStream<Uint8Array> {
  const chunks = body[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await chunks.next()
      if (next.done) controller.close()
      else controller.enqueue(next.value as Buffer)
    },
    cancel() {
      body.destroy()
    },
  })
}

export async function checkDownload(client: IncusClient, project: string, path: string | null): Promise<Response> {
  const file = await requireFile(client, project, path)
  return new Response(null, { headers: { "content-length": String(file.size), "cache-control": "no-store" } })
}

export async function downloadFile(client: IncusClient, project: string, path: string | null): Promise<Response> {
  const checked = await requireFile(client, project, path)
  const file = await client.openFile(project, checked.path)
  if (!file) throw new FilesProblem("pathNotFound")
  return new Response(webStream(file.body), {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(file.size),
      "content-disposition": contentDisposition(checked.path.slice(checked.path.lastIndexOf("/") + 1)),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  })
}

export type UploadRequest = { directory: string | null; name: string | null; length: string | null; body: ReadableStream<Uint8Array> | null }

// a broken or oversized browser body still ends the Incus request cleanly, so Incus has finished writing before the partial file is removed
function bounded(source: Readable, size: number): { body: Readable; failure: () => unknown } {
  let received = 0
  let failure: unknown = null
  let ended = false
  const body = new Readable({ read: () => void source.resume() })
  const end = (problem: unknown) => {
    if (ended) return
    ended = true
    failure = problem
    body.push(null)
  }
  source.on("data", (chunk: Buffer) => {
    if (ended) return
    received += chunk.length
    if (received > size) {
      end(new FilesProblem("sizeMismatch"))
      source.destroy()
    } else if (!body.push(chunk)) source.pause()
  })
  source.once("end", () => end(received === size ? null : new FilesProblem("sizeMismatch")))
  source.once("error", (error) => end(error))
  return { body, failure: () => failure }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function receiveUpload(client: IncusClient, project: string, upload: UploadRequest): Promise<string> {
  const { directory, name, length, body } = upload
  if (directory === null || name === null || body === null || !isContainerPath(directory) || !isEntryName(name)) throw new FilesProblem("invalidInput")
  if (length === null || !/^\d+$/.test(length)) throw new FilesProblem("lengthRequired")
  const size = Number(length)
  if (size > UPLOAD_LIMIT_BYTES) throw new FilesProblem("uploadTooLarge")
  await requireDirectory(client, project, directory)
  const path = childPath(directory, name)
  if (await client.fileInfo(project, path)) throw new FilesProblem("fileExists")
  const home = await client.fileOwner(project, DEV_HOME)
  if (!home) throw new Error(`${DEV_HOME} missing in ${project}`)
  const temp = childPath(await uploadArea(client, project, directory), randomBytes(8).toString("hex"))
  const transfer = bounded(Readable.fromWeb(body as NodeReadableStream<Uint8Array>), size)
  let failure = await client.uploadFile(project, temp, { body: transfer.body, owner: { uid: home.uid, gid: home.gid, mode: UPLOAD_MODE }, headersTimeoutMs: UPLOAD_HEADERS_TIMEOUT_MS }).then(transfer.failure, (error: unknown) => error)
  if (failure === null) failure = await publish(client, project, temp, path).then(() => null, (error: unknown) => error)
  try {
    await client.deleteFile(project, temp)
  } catch (cleanup) {
    throw new Error(`${failure === null ? "" : `${message(failure)}; `}the temporary upload ${temp} could not be removed: ${message(cleanup)}`)
  }
  if (failure !== null) throw failure
  return path
}

async function uploadArea(client: IncusClient, project: string, directory: string): Promise<string> {
  const found = await client.run(project, mountPointOf(directory), { deadline: { ms: EXEC_DEADLINE_MS, label: `mount point of ${directory}` } })
  const mount = found.stdout.trim()
  if (found.exitCode !== 0 || !isContainerPath(mount)) throw new Error(`no mount point found for ${directory}: ${found.stderr.trim()}`)
  const area = childPath(mount, UPLOAD_AREA)
  if ((await client.fileInfo(project, area)) === null) await client.createDirectory(project, area, AREA_OWNER).catch(async (error: unknown) => {
    if ((await client.fileInfo(project, area))?.type !== "directory") throw error
  })
  const info = await client.fileInfo(project, area)
  if (info?.type !== "directory") throw new Error(`${area} is not a directory`)
  const now = Date.now()
  for (const name of await client.listDirectory(project, area)) {
    const stale = await client.fileInfo(project, childPath(area, name))
    if (stale !== null && now - Date.parse(stale.modified) > STALE_UPLOAD_MS) await client.deleteFile(project, childPath(area, name))
  }
  return area
}

async function publish(client: IncusClient, project: string, temp: string, path: string): Promise<void> {
  const result = await client.run(project, publishUpload(temp, path), { deadline: { ms: EXEC_DEADLINE_MS, label: `publication of ${path}` } })
  if (result.exitCode === 0) return
  if (await client.fileInfo(project, path)) throw new FilesProblem("fileExists")
  throw new Error(`publishing ${path} failed with exit code ${result.exitCode}: ${result.stderr.trim()}`)
}

export function filesFailure(error: unknown): Response {
  const code: FilesError = error instanceof FilesProblem ? error.code : "incusFailed"
  const body = code === "incusFailed" ? { ok: false, error: code, detail: message(error) } : { ok: false, error: code }
  return Response.json(body, { status: STATUS[code], headers: { [FILES_ERROR_HEADER]: code, "cache-control": "no-store" } })
}
