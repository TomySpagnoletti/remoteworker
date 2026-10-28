import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import { createServer as createNetServer, type Server as NetServer } from "node:net"
import { join } from "node:path"
import { hostname, tmpdir } from "node:os"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { deletionLogs, otlpChannel, requestPurge, sendDeletionEvent } from "@/lib/telemetry"

const EVENT = { project: "alpha", repo: "octocat/alpha", deletedAt: new Date("2026-09-30T10:00:00.123Z") }

describe("deletionLogs", () => {
  it("writes one OTLP log under the admin UI's own service, out of reach of a purge of the project, with the project, date and repository", () => {
    const [resource] = deletionLogs(EVENT).resourceLogs
    expect(resource.resource.attributes).toEqual([{ key: "service.name", value: { stringValue: "admin-ui" } }, { key: "host.name", value: { stringValue: hostname() } }])
    const [record] = resource.scopeLogs[0].logRecords
    expect(record).toMatchObject({ timeUnixNano: "1790762400123000000", severityText: "INFO", eventName: "project.deleted", body: { stringValue: "project alpha deleted" } })
    expect(record.attributes).toEqual([
      { key: "event.name", value: { stringValue: "project.deleted" } },
      { key: "project.name", value: { stringValue: "alpha" } },
      { key: "project.deleted_at", value: { stringValue: "2026-09-30T10:00:00.123Z" } },
      { key: "project.repo", value: { stringValue: "octocat/alpha" } },
    ])
  })
})

describe("sendDeletionEvent", () => {
  let server: Server
  let url: string
  let reply: { status: number; body: string }
  let received: { path: string; type: string; body: unknown }[]

  beforeEach(async () => {
    received = []
    server = createServer((request, response) => {
      let body = ""
      request.on("data", (chunk) => (body += chunk))
      request.on("end", () => {
        received.push({ path: request.url ?? "", type: request.headers["content-type"] ?? "", body: JSON.parse(body) })
        response.writeHead(reply.status, { "content-type": "application/json" })
        response.end(reply.body)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address()
    url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1/logs`
  })

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  it("posts the event as OTLP JSON and accepts a full success", async () => {
    reply = { status: 200, body: "{}" }
    await sendDeletionEvent(url, otlpChannel(), EVENT)
    expect(received).toEqual([{ path: "/v1/logs", type: "application/json", body: deletionLogs(EVENT) }])
  })

  it.each([
    [{ status: 503, body: "busy" }, "answered 503: busy"],
    [{ status: 200, body: '{"partialSuccess":{"rejectedLogRecords":"1","errorMessage":"bad"}}' }, "rejected 1 log record"],
  ])("fails explicitly on %j", async (answer, message) => {
    reply = answer
    await expect(sendDeletionEvent(url, otlpChannel(), EVENT)).rejects.toThrow(message)
  })
})

describe("requestPurge", () => {
  let server: NetServer | undefined
  let directory: string
  const received: string[] = []

  beforeEach(async () => {
    received.length = 0
    directory = await mkdtemp(join(tmpdir(), "admin-ui-purge-"))
  })

  afterEach(async () => {
    if (server) await new Promise((resolve) => server!.close(resolve))
    server = undefined
    await rm(directory, { recursive: true, force: true })
  })

  async function answer(lines: string): Promise<string> {
    const path = join(directory, "purge.sock")
    server = createNetServer((socket) => {
      socket.setEncoding("utf8")
      socket.once("data", (request: string) => {
        received.push(request)
        socket.end(lines)
      })
    })
    await new Promise<void>((resolve) => server!.listen(path, resolve))
    return path
  }

  it("sends the project name alone and accepts a zero status", async () => {
    const path = await answer("DELETE FROM signoz_logs.logs_v2\nsignoz-purge: done\nsignoz-purge-status 0\n")
    await requestPurge(path, "alpha", 2000)
    expect(received).toEqual(["alpha\n"])
  })

  it.each([
    ["signoz-purge: 3 unfinished ClickHouse mutations\nsignoz-purge-status 1\n", "purge exited with 1: signoz-purge: 3 unfinished ClickHouse mutations"],
    ["DELETE FROM signoz_logs.logs_v2\n", "purge ended without a status: DELETE FROM signoz_logs.logs_v2"],
  ])("reports %j explicitly", async (lines, message) => {
    await expect(requestPurge(await answer(lines), "alpha", 2000)).rejects.toThrow(message)
  })

  it("refuses a malformed name without connecting, and fails when nothing listens", async () => {
    await expect(requestPurge(join(directory, "none.sock"), "a;b", 2000)).rejects.toThrow("refusing to purge a;b")
    await expect(requestPurge(join(directory, "none.sock"), "alpha", 2000)).rejects.toThrow(/ENOENT/)
  })
})
