import type { Readable } from "node:stream"
import { WebSocket, type Dispatcher } from "undici"
import { boundedRequest, streamingRequest, type HttpChannel } from "@/lib/bounded-request"

export type IncusInstance = {
  name: string
  status: string
  profiles: string[]
  config: Record<string, string>
  expanded_config: Record<string, string>
}

export type ExecCommand = { argv: string[]; cwd?: string }


export type ProjectResources = Record<"instances" | "memory", { Limit: number; Usage: number }>

export type IncusProfile = { name: string; config: Record<string, string> }

export type ExecResult = { exitCode: number; stdout: string; stderr: string }

export type ExecHandle = {
  write(data: string): void
  end(): void
  terminate(): void
  result: Promise<ExecResult>
}

export type ExecDeadline = { ms: number; label: string }

export type ExecOptions = { stdin?: boolean; onOutput?: (chunk: string) => void; signal?: AbortSignal; deadline?: ExecDeadline }

export type RunOptions = Omit<ExecOptions, "stdin"> & { input?: string }

export const STREAM_CAP_BYTES = 1024 * 1024
export const FILE_READ_LIMIT_BYTES = 256 * 1024
const KILL_GRACE_MS = 5000

export type FileOwner = { uid: number; gid: number; mode: string }

export type FileType = "file" | "directory" | "symlink"

export type FileInfo = { type: FileType; size: number | null; modified: string }

export type FileDownload = { size: number; body: Readable }

export type FileUpload = { body: Readable; owner: FileOwner; headersTimeoutMs: number }

type ResponseHeaders = Dispatcher.ResponseData["headers"]

const INCUS_MODIFIED = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))? ([+-]\d{2})(\d{2}) \S+$/

export function parseIncusModified(value: string): string {
  const match = INCUS_MODIFIED.exec(value)
  if (!match) throw new IncusError(`unexpected X-Incus-Modified: ${value}`, 502)
  const [, date, time, fraction, hours, minutes] = match
  return new Date(`${date}T${time}${fraction === undefined ? "" : `.${fraction.slice(0, 3).padEnd(3, "0")}`}${hours}:${minutes}`).toISOString()
}

function contentLength(headers: ResponseHeaders): number {
  const value = headers["content-length"]
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw new IncusError(`unexpected Content-Length: ${String(value)}`, 502)
  return Number(value)
}

export function parseFileInfo(headers: ResponseHeaders): FileInfo {
  const type = headers["x-incus-type"]
  if (type !== "file" && type !== "directory" && type !== "symlink") throw new IncusError(`unexpected X-Incus-Type: ${String(type)}`, 502)
  const modified = parseIncusModified(String(headers["x-incus-modified"]))
  return { type, size: type === "file" ? contentLength(headers) : null, modified }
}

type Envelope = {
  type: "sync" | "async" | "error"
  status_code: number
  error_code: number
  error: string
  operation: string
  metadata: unknown
}

type Operation = {
  id: string
  status_code: number
  err: string
  may_cancel?: boolean
  metadata: Record<string, unknown> | null
}

export type OperationOptions = { signal?: AbortSignal; deadlineMs?: number }

export const OPERATION_DEADLINE_MS = 5 * 60_000
export const OPERATION_POLL_SECONDS = 5
const RECONCILE_DEADLINE_MS = 60_000

function isTerminal(operation: Operation): boolean {
  return operation.status_code === 200 || operation.status_code >= 400
}

export class IncusError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = "IncusError"
  }
}

export class OutputCollector {
  private chunks: Uint8Array[] = []
  private size = 0
  private readonly decoder = new TextDecoder()

  constructor(
    private readonly cap: number,
    private readonly onOutput?: (chunk: string) => void
  ) {}

  push(bytes: Uint8Array) {
    this.chunks.push(bytes)
    this.size += bytes.length
    while (this.chunks.length > 1 && this.size - this.chunks[0].length >= this.cap) this.size -= this.chunks.shift()!.length
    if (!this.onOutput) return
    try {
      this.onOutput(this.decoder.decode(bytes, { stream: true }))
    } catch (error) {
      console.error("exec output listener failed", error)
    }
  }

  text(): string {
    const all = Buffer.concat(this.chunks)
    return all.subarray(Math.max(0, all.length - this.cap)).toString("utf8")
  }
}

function exitCodeOf(operation: Operation): number {
  const code = (operation.metadata as { return?: unknown } | null)?.return
  if (typeof code !== "number") throw new IncusError(`exec operation ${operation.id} returned no exit code`, 500)
  return code
}

function closeStream({ socket }: { socket: WebSocket }) {
  // never close a CONNECTING undici WebSocket: undici then spins the process out of memory
  if (socket.readyState === WebSocket.CONNECTING) socket.onopen = () => socket.close()
  else socket.close()
}

export function instancePath(name: string): string {
  return `/1.0/instances/${encodeURIComponent(name)}`
}

export function filePath(name: string, path: string): string {
  return `${instancePath(name)}/files?path=${encodeURIComponent(path)}`
}

export function execRequestBody(command: ExecCommand) {
  return {
    command: command.argv,
    cwd: command.cwd,
    environment: {},
    "wait-for-websocket": true,
    interactive: false,
  }
}

export function fileWriteHeaders(owner: FileOwner): Record<string, string> {
  return {
    "content-type": "application/octet-stream",
    "x-incus-uid": String(owner.uid),
    "x-incus-gid": String(owner.gid),
    "x-incus-mode": owner.mode,
    "x-incus-type": "file",
    "x-incus-write": "overwrite",
  }
}

export function scopedPath(path: string, project: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}project=${encodeURIComponent(project)}`
}

type Exchange = { body?: string; headers?: Record<string, string>; signal?: AbortSignal }

function errorEnvelope(text: string): Envelope | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === "object" && parsed !== null && (parsed as Envelope).type === "error" ? (parsed as Envelope) : null
  } catch {
    return null
  }
}

async function refusal(body: { text(): Promise<string> }, status: number): Promise<IncusError> {
  const text = await body.text()
  return new IncusError(errorEnvelope(text)?.error ?? text, status)
}

export class IncusClient {
  constructor(
    private readonly baseUrl: string,
    private readonly project: string,
    private readonly channel: HttpChannel,
    private readonly streams: Dispatcher,
    private readonly requestDeadlineMs: number
  ) {}

  private url(path: string): string {
    return `${this.baseUrl}${scopedPath(path, this.project)}`
  }

  private exchange<T>(method: Dispatcher.HttpMethod, path: string, read: (response: Dispatcher.ResponseData) => Promise<T>, init: Exchange = {}): Promise<T> {
    return boundedRequest({
      channel: this.channel,
      url: this.url(path),
      options: { method, body: init.body, headers: init.headers ?? {} },
      read,
      deadlineMs: this.requestDeadlineMs,
      timedOut: () => new IncusError(`${method} ${path}: no complete response within ${this.requestDeadlineMs} ms`, 408),
      signal: init.signal,
    })
  }

  private envelope(method: Dispatcher.HttpMethod, path: string, init: Exchange = {}): Promise<Envelope> {
    return this.exchange(method, path, (response) => response.body.json() as Promise<Envelope>, init)
  }

  private async call<T>(method: Dispatcher.HttpMethod, path: string, body?: unknown, options: OperationOptions = {}): Promise<T> {
    options.signal?.throwIfAborted()
    const envelope = await this.envelope(method, path, body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } })
    if (envelope.type === "error") throw new IncusError(envelope.error, envelope.error_code)
    if (envelope.type === "async") return (await this.settleOperation(envelope.operation, options)).metadata as T
    return envelope.metadata as T
  }

  private async operationStatus(operation: string): Promise<Operation> {
    const waited = await this.envelope("GET", `${operation}/wait?timeout=${OPERATION_POLL_SECONDS}`)
    if (waited.type !== "error") return waited.metadata as Operation
    const current = await this.envelope("GET", operation)
    if (current.type === "error") throw new IncusError(current.error, current.error_code)
    return current.metadata as Operation
  }

  private succeeded(operation: Operation): Operation {
    if (operation.status_code >= 400) throw new IncusError(operation.err || `operation ${operation.id} failed`, operation.status_code)
    return operation
  }

  private async settleOperation(operation: string, { signal, deadlineMs = OPERATION_DEADLINE_MS }: OperationOptions): Promise<Operation> {
    const deadline = Date.now() + deadlineMs
    for (;;) {
      const status = await this.operationStatus(operation)
      if (isTerminal(status)) return this.succeeded(status)
      if (signal?.aborted) {
        await this.reconcileOperation(operation, status.may_cancel === true)
        throw signal.reason
      }
      if (Date.now() >= deadline) {
        await this.reconcileOperation(operation, status.may_cancel === true)
        throw new IncusError(`operation ${operation} exceeded ${deadlineMs} ms`, 408)
      }
    }
  }

  private async reconcileOperation(operation: string, cancel: boolean): Promise<void> {
    if (cancel) await this.exchange("DELETE", operation, (response) => response.body.dump())
    const until = Date.now() + RECONCILE_DEADLINE_MS
    while (Date.now() < until) {
      try {
        if (isTerminal(await this.operationStatus(operation))) return
      } catch (error) {
        if (error instanceof IncusError && error.status === 404) return
        throw error
      }
    }
    throw new IncusError(`operation ${operation} still running ${RECONCILE_DEADLINE_MS} ms after being interrupted`, 409)
  }

  async waitOperation(operation: string, stopped?: AbortSignal): Promise<Operation> {
    for (;;) {
      stopped?.throwIfAborted()
      const status = await this.operationStatus(operation)
      if (isTerminal(status)) return this.succeeded(status)
    }
  }

  listInstances(): Promise<IncusInstance[]> {
    return this.call("GET", "/1.0/instances?recursion=1")
  }

  async projectResources(): Promise<ProjectResources> {
    return (await this.call<{ resources: ProjectResources }>("GET", `/1.0/projects/${encodeURIComponent(this.project)}/state`)).resources
  }

  getProfile(name: string): Promise<IncusProfile> {
    return this.call("GET", `/1.0/profiles/${encodeURIComponent(name)}`)
  }

  async getInstance(name: string): Promise<IncusInstance | null> {
    try {
      return await this.call<IncusInstance>("GET", instancePath(name))
    } catch (error) {
      if (error instanceof IncusError && error.status === 404) return null
      throw error
    }
  }

  async createFromImage(name: string, alias: string, profiles: string[], config: Record<string, string>, options: OperationOptions = {}): Promise<void> {
    await this.call("POST", "/1.0/instances", { name, source: { type: "image", alias }, profiles, config }, options)
  }

  async setConfig(name: string, config: Record<string, string>): Promise<void> {
    await this.call("PATCH", instancePath(name), { config })
  }

  async changeState(name: string, action: "start" | "stop", force = false, options: OperationOptions = {}): Promise<void> {
    await this.call("PUT", `${instancePath(name)}/state`, { action, force, timeout: 30 }, options)
  }

  async deleteInstance(name: string, options: OperationOptions = {}): Promise<void> {
    await this.call("DELETE", instancePath(name), undefined, options)
  }

  fileInfo(name: string, path: string): Promise<FileInfo | null> {
    return this.exchange("HEAD", filePath(name, path), async (response) => {
      await response.body.dump()
      if (response.statusCode === 404) return null
      if (response.statusCode !== 200) throw new IncusError(`HEAD ${path}: status ${response.statusCode}`, response.statusCode)
      return parseFileInfo(response.headers)
    })
  }

  listDirectory(name: string, path: string): Promise<string[]> {
    return this.exchange("GET", filePath(name, path), async (response) => {
      if (response.statusCode !== 200) throw await refusal(response.body, response.statusCode)
      if (response.headers["x-incus-type"] !== "directory") {
        await response.body.dump()
        throw new IncusError(`${path} is not a directory`, 400)
      }
      const envelope = (await response.body.json()) as Envelope
      if (envelope.type === "error") throw new IncusError(envelope.error, envelope.error_code)
      if (!Array.isArray(envelope.metadata) || !envelope.metadata.every((entry) => typeof entry === "string")) throw new IncusError(`${path}: unexpected directory listing`, 502)
      return envelope.metadata
    })
  }

  async openFile(name: string, path: string): Promise<FileDownload | null> {
    const response = await streamingRequest({ channel: this.channel, url: this.url(filePath(name, path)), options: { method: "GET", headers: {} } })
    if (response.statusCode === 404) {
      await response.body.dump()
      return null
    }
    if (response.statusCode !== 200) throw await refusal(response.body, response.statusCode)
    if (response.headers["x-incus-type"] !== "file") {
      await response.body.dump()
      throw new IncusError(`${path} is not a regular file`, 400)
    }
    try {
      return { size: contentLength(response.headers), body: response.body }
    } catch (error) {
      response.body.destroy()
      throw error
    }
  }

  async uploadFile(name: string, path: string, upload: FileUpload): Promise<void> {
    const response = await streamingRequest({ channel: this.channel, url: this.url(filePath(name, path)), options: { method: "POST", headers: fileWriteHeaders(upload.owner), body: upload.body }, headersTimeoutMs: upload.headersTimeoutMs })
    const envelope = (await response.body.json()) as Envelope
    if (envelope.type === "error") throw new IncusError(envelope.error, envelope.error_code)
  }

  async deleteFile(name: string, path: string): Promise<void> {
    try {
      await this.call("DELETE", filePath(name, path))
    } catch (error) {
      if (error instanceof IncusError && error.status === 404) return
      throw error
    }
  }

  fileOwner(name: string, path: string): Promise<FileOwner | null> {
    return this.exchange("GET", filePath(name, path), async (response) => {
      if (response.statusCode === 404) {
        await response.body.dump()
        return null
      }
      if (response.statusCode !== 200) throw await refusal(response.body, response.statusCode)
      await response.body.dump()
      return {
        uid: Number(response.headers["x-incus-uid"]),
        gid: Number(response.headers["x-incus-gid"]),
        mode: String(response.headers["x-incus-mode"]),
      }
    })
  }

  async readFile(name: string, path: string): Promise<string | null> {
    return (await this.readFileBytes(name, path))?.toString("utf8") ?? null
  }

  readFileBytes(name: string, path: string): Promise<Buffer | null> {
    return this.exchange("GET", filePath(name, path), async (response) => {
      if (response.statusCode === 404) {
        await response.body.dump()
        return null
      }
      if (response.statusCode !== 200) throw await refusal(response.body, response.statusCode)
      if (response.headers["x-incus-type"] !== "file") {
        await response.body.dump()
        throw new IncusError(`${path} is not a regular file`, 400)
      }
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of response.body) {
        size += chunk.length
        if (size > FILE_READ_LIMIT_BYTES) {
          response.body.destroy()
          throw new IncusError(`${path} exceeds ${FILE_READ_LIMIT_BYTES} bytes`, 413)
        }
        chunks.push(chunk)
      }
      return Buffer.concat(chunks)
    })
  }

  async writeFile(name: string, path: string, content: string, owner: FileOwner): Promise<void> {
    await this.writeEntry(name, path, content, fileWriteHeaders(owner))
  }

  async createDirectory(name: string, path: string, owner: FileOwner): Promise<void> {
    await this.writeEntry(name, path, "", { ...fileWriteHeaders(owner), "x-incus-type": "directory" })
  }

  private async writeEntry(name: string, path: string, body: string, headers: Record<string, string>) {
    const envelope = await this.envelope("POST", filePath(name, path), { body, headers })
    if (envelope.type === "error") throw new IncusError(envelope.error, envelope.error_code)
  }

  async exec(name: string, command: ExecCommand, options: ExecOptions = {}): Promise<ExecHandle> {
    const stop = new AbortController()
    const deadline = options.deadline && setTimeout((limit: ExecDeadline) => stop.abort(new IncusError(`${limit.label}: deadline of ${limit.ms} ms exceeded`, 408)), options.deadline.ms, options.deadline)
    const interrupted = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal
    const closed = new AbortController()
    const streams: ReturnType<IncusClient["openStream"]>[] = []
    const release = () => {
      clearTimeout(deadline)
      closed.abort()
      streams.forEach(closeStream)
    }
    const sendSignal = (signal: number) => {
      const control = streams[0]?.socket
      if (control?.readyState === WebSocket.OPEN) control.send(JSON.stringify({ command: "signal", signal }))
    }
    const stdoutCollector = new OutputCollector(STREAM_CAP_BYTES, options.onOutput)
    const stderrCollector = new OutputCollector(STREAM_CAP_BYTES, options.onOutput)
    let operation: string | undefined
    try {
      interrupted.throwIfAborted()
      const envelope = await this.envelope("POST", `${instancePath(name)}/exec`, { body: JSON.stringify(execRequestBody(command)), headers: { "content-type": "application/json" }, signal: interrupted })
      if (envelope.type === "error") throw new IncusError(envelope.error, envelope.error_code)
      operation = envelope.operation
      const fds = ((envelope.metadata as Operation).metadata as { fds: Record<string, string> }).fds
      interrupted.throwIfAborted()
      streams.push(this.openStream(operation, fds.control), this.openStream(operation, fds["0"]), this.openStream(operation, fds["1"], stdoutCollector), this.openStream(operation, fds["2"], stderrCollector))
      const aborted = new Promise<never>((_, reject) => {
        if (interrupted.aborted) reject(interrupted.reason)
        interrupted.addEventListener("abort", () => reject(interrupted.reason), { once: true })
      })
      aborted.catch(() => undefined)
      await Promise.race([Promise.all(streams.map((stream) => stream.opened)), aborted])
    } catch (error) {
      clearTimeout(deadline)
      if (operation !== undefined) {
        await Promise.race([Promise.allSettled(streams.map((stream) => stream.opened)), new Promise((resolve) => setTimeout(resolve, KILL_GRACE_MS))])
        sendSignal(9)
      }
      release()
      if (operation !== undefined) await this.reconcileOperation(operation, false)
      throw interrupted.aborted ? interrupted.reason : error
    }
    const started: string = operation
    const [, stdin, stdout, stderr] = streams
    const encoder = new TextEncoder()
    let stdinOpen = true
    const end = () => {
      if (!stdinOpen) return
      stdinOpen = false
      stdin.socket.send("")
    }
    if (!options.stdin) end()
    const completion = Promise.all([stdout.done, stderr.done, this.waitOperation(started, closed.signal)]).then(([, , op]) => ({
      exitCode: exitCodeOf(op),
      stdout: stdoutCollector.text(),
      stderr: stderrCollector.text(),
    }))
    const finished = completion.then(
      () => true,
      () => true
    )
    const within = (ms: number) => Promise.race([finished, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))])
    const result = new Promise<ExecResult>((resolve, reject) => {
      let interrupting = false
      const onInterrupt = async () => {
        if (interrupting) return
        interrupting = true
        sendSignal(15)
        if (!(await within(KILL_GRACE_MS))) {
          sendSignal(9)
          await within(KILL_GRACE_MS)
        }
        release()
        try {
          await this.reconcileOperation(started, false)
        } catch (error) {
          reject(error)
          return
        }
        reject(interrupted.reason)
      }
      interrupted.addEventListener("abort", onInterrupt, { once: true })
      if (interrupted.aborted) void onInterrupt()
      completion.then(
        (value) => {
          if (interrupting) return
          interrupted.removeEventListener("abort", onInterrupt)
          release()
          resolve(value)
        },
        (error) => {
          if (interrupting) return
          interrupted.removeEventListener("abort", onInterrupt)
          release()
          reject(error)
        }
      )
    })
    return {
      write: (data) => {
        if (stdinOpen) stdin.socket.send(encoder.encode(data))
      },
      end,
      terminate: () => sendSignal(15),
      result,
    }
  }

  async run(name: string, command: ExecCommand, options: RunOptions = {}): Promise<ExecResult> {
    const { input, ...rest } = options
    const handle = await this.exec(name, command, { ...rest, stdin: input !== undefined })
    if (input !== undefined) {
      handle.write(input)
      handle.end()
    }
    return handle.result
  }

  private openStream(operation: string, secret: string, collector?: OutputCollector) {
    const url = `${this.baseUrl.replace(/^http/, "ws")}${scopedPath(`${operation}/websocket?secret=${encodeURIComponent(secret)}`, this.project)}`
    const socket = new WebSocket(url, { dispatcher: this.streams })
    socket.binaryType = "arraybuffer"
    let opened = false
    const done = new Promise<void>((resolve) => {
      socket.onmessage = (event) => {
        if (typeof event.data !== "string") collector?.push(new Uint8Array(event.data as ArrayBuffer))
      }
      socket.onclose = () => resolve()
    })
    const ready = new Promise<void>((resolve, reject) => {
      socket.onopen = () => {
        opened = true
        resolve()
      }
      socket.onerror = () => {
        if (!opened) reject(new IncusError("cannot open exec stream", 500))
      }
    })
    return { socket, done, opened: ready }
  }
}
