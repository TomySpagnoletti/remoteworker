import { createConnection } from "node:net"
import { hostname } from "node:os"
import { Agent } from "undici"
import { Admission, boundedRequest, type HttpChannel } from "@/lib/bounded-request"
import { isProjectName } from "@/lib/validation"

export type DeletionEvent = { project: string; repo: string; deletedAt: Date }

const TIMEOUT_MS = 10_000

const text = (key: string, value: string) => ({ key, value: { stringValue: value } })

export function deletionLogs(event: DeletionEvent) {
  const nanos = `${event.deletedAt.getTime()}000000`
  return {
    resourceLogs: [
      {
        resource: { attributes: [text("service.name", "admin-ui"), text("host.name", hostname())] },
        scopeLogs: [
          {
            scope: { name: "admin-ui" },
            logRecords: [
              {
                timeUnixNano: nanos,
                observedTimeUnixNano: nanos,
                severityNumber: 9,
                severityText: "INFO",
                eventName: "project.deleted",
                body: { stringValue: `project ${event.project} deleted` },
                attributes: [text("event.name", "project.deleted"), text("project.name", event.project), text("project.deleted_at", event.deletedAt.toISOString()), text("project.repo", event.repo)],
              },
            ],
          },
        ],
      },
    ],
  }
}

const CONNECTIONS = 4

export function otlpChannel(): HttpChannel {
  return { dispatcher: new Agent({ connect: { timeout: TIMEOUT_MS }, headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS, connections: CONNECTIONS }), admission: new Admission(CONNECTIONS) }
}

export function sendDeletionEvent(url: string, channel: HttpChannel, event: DeletionEvent): Promise<void> {
  return boundedRequest({
    channel,
    url,
    options: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(deletionLogs(event)) },
    read: async (response) => {
      const body = await response.body.text()
      if (response.statusCode < 200 || response.statusCode >= 300) throw new Error(`OTLP ${url} answered ${response.statusCode}: ${body.trim()}`)
      const rejected = body.trim() === "" ? 0 : Number((JSON.parse(body) as { partialSuccess?: { rejectedLogRecords?: string | number } }).partialSuccess?.rejectedLogRecords ?? 0)
      if (rejected !== 0) throw new Error(`OTLP ${url} rejected ${rejected} log record: ${body.trim()}`)
    },
    deadlineMs: TIMEOUT_MS,
    timedOut: () => new Error(`OTLP ${url}: no complete answer within ${TIMEOUT_MS} ms`),
  })
}

const PURGE_SOCKET = "/run/signoz-purge.sock"
const PURGE_TIMEOUT_MS = 30 * 60_000
const PURGE_STATUS = /^signoz-purge-status (\d+)$/m

export function requestPurge(socketPath: string, project: string, timeoutMs: number): Promise<void> {
  if (!isProjectName(project)) return Promise.reject(new Error(`refusing to purge ${project}`))
  return new Promise((resolve, reject) => {
    let output = ""
    const socket = createConnection(socketPath)
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error(`no answer from ${socketPath} within ${timeoutMs} ms`))
    }, timeoutMs)
    socket.setEncoding("utf8")
    socket.on("connect", () => socket.write(`${project}\n`))
    socket.on("data", (chunk: string) => (output += chunk))
    socket.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    socket.on("close", () => {
      clearTimeout(timer)
      const status = output.match(PURGE_STATUS)?.[1]
      const report = output.replace(PURGE_STATUS, "").trim().split("\n").slice(-3).join("\n")
      if (status === "0") resolve()
      else reject(new Error(status === undefined ? `purge ended without a status: ${report}` : `purge exited with ${status}: ${report}`))
    })
  })
}

export function purgeTelemetry(project: string): Promise<void> {
  return requestPurge(PURGE_SOCKET, project, PURGE_TIMEOUT_MS)
}
