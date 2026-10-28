import { createServer as createHttpServer, type Server as HttpServer } from "node:http"
import { createServer as createTcpServer, type Server as TcpServer, type Socket } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { Agent } from "undici"
import { Readable } from "node:stream"
import { Admission, boundedRequest, streamingRequest, type HttpChannel } from "@/lib/bounded-request"

const servers: (HttpServer | TcpServer)[] = []
const sockets: Socket[] = []
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(async () => {
  sockets.forEach((socket) => socket.destroy())
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
})

async function listen(server: HttpServer | TcpServer): Promise<number> {
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  return typeof address === "object" && address ? address.port : 0
}

function channel(limit: number, connectMs = 5000): HttpChannel {
  return { dispatcher: new Agent({ connect: { timeout: connectMs }, headersTimeout: 5000, bodyTimeout: 5000, connections: limit }), admission: new Admission(limit) }
}

const read = async (response: { body: { text(): Promise<string> } }) => response.body.text()
const timedOut = () => new Error("deadline")

describe("boundedRequest", () => {
  it("never sends a request that expired while waiting for admission, even once a stuck handshake ends", async () => {
    let connections = 0
    const port = await listen(
      createTcpServer((socket) => {
        connections++
        sockets.push(socket)
      })
    )
    const stuck = channel(1, 400)
    const started = Date.now()
    const calls = Array.from({ length: 8 }, () => boundedRequest({ channel: stuck, url: `https://127.0.0.1:${port}/`, options: { method: "GET", headers: {} }, read, deadlineMs: 100, timedOut }))
    const results = await Promise.allSettled(calls)
    expect(results.every((result) => result.status === "rejected" && (result.reason as Error).message === "deadline")).toBe(true)
    expect(Date.now() - started).toBeLessThan(400)
    expect(stuck.admission.pending).toBe(0)
    await pause(1000)
    expect(connections).toBe(1)
  })

  it("never sends a request that expired behind a slow one, once the slow one answers", async () => {
    let received = 0
    const port = await listen(
      createHttpServer((_request, response) => {
        received++
        setTimeout(() => response.end("slow"), 400)
      })
    )
    const busy = channel(1)
    const calls = Array.from({ length: 8 }, () => boundedRequest({ channel: busy, url: `http://127.0.0.1:${port}/`, options: { method: "GET", headers: {} }, read, deadlineMs: 100, timedOut }))
    expect((await Promise.allSettled(calls)).every((result) => result.status === "rejected")).toBe(true)
    await pause(1200)
    expect(received).toBe(1)
    expect(busy.admission.pending).toBe(0)
  })

  it("admits waiting requests in order as earlier ones finish", async () => {
    const order: string[] = []
    const port = await listen(
      createHttpServer((request, response) => {
        order.push(request.url ?? "")
        setTimeout(() => response.end(request.url), 50)
      })
    )
    const single = channel(1)
    const call = (path: string) => boundedRequest({ channel: single, url: `http://127.0.0.1:${port}${path}`, options: { method: "GET", headers: {} }, read, deadlineMs: 2000, timedOut })
    expect(await Promise.all([call("/a"), call("/b"), call("/c")])).toEqual(["/a", "/b", "/c"])
    expect(order).toEqual(["/a", "/b", "/c"])
  })

  it("discards a response that arrives after the deadline without an unhandled error", async () => {
    const errors: unknown[] = []
    const record = (error: unknown) => errors.push(error)
    process.on("uncaughtException", record)
    process.on("unhandledRejection", record)
    try {
      const port = await listen(createHttpServer((_request, response) => setTimeout(() => response.end("late"), 150)))
      const late = channel(1)
      await expect(boundedRequest({ channel: late, url: `http://127.0.0.1:${port}/`, options: { method: "GET", headers: {} }, read, deadlineMs: 50, timedOut })).rejects.toThrow("deadline")
      await pause(400)
      expect(errors).toEqual([])
      expect(await boundedRequest({ channel: late, url: `http://127.0.0.1:${port}/`, options: { method: "GET", headers: {} }, read, deadlineMs: 2000, timedOut })).toBe("late")
    } finally {
      process.off("uncaughtException", record)
      process.off("unhandledRejection", record)
    }
  })
})

describe("streamingRequest", () => {
  it("holds its admission slot until the response body is consumed or destroyed, without any overall deadline", async () => {
    const port = await listen(
      createHttpServer((request, response) => {
        let body = ""
        request.on("data", (chunk) => (body += chunk))
        request.on("end", () => setTimeout(() => response.end(`${request.method} ${body}`), 100))
      })
    )
    const single = channel(1)
    const url = `http://127.0.0.1:${port}/`
    const first = await streamingRequest({ channel: single, url, options: { method: "POST", headers: { "content-length": "4" }, body: Readable.from([Buffer.from("ab"), Buffer.from("cd")]) } })
    const second = streamingRequest({ channel: single, url, options: { method: "GET", headers: {} } })
    await pause(200)
    expect(single.admission.pending).toBe(1)
    expect(await first.body.text()).toBe("POST abcd")
    const next = await second
    expect(single.admission.pending).toBe(0)
    next.body.destroy()
    await pause(20)
    const third = await streamingRequest({ channel: single, url, options: { method: "GET", headers: {} } })
    expect(await third.body.text()).toBe("GET ")
  })

  it("releases its slot when the request fails", async () => {
    const single = channel(1, 200)
    const port = await listen(createHttpServer(() => undefined))
    servers.at(-1)!.close()
    await expect(streamingRequest({ channel: single, url: `http://127.0.0.1:${port}/`, options: { method: "GET", headers: {} } })).rejects.toThrow()
    expect(single.admission.pending).toBe(0)
    const live = await listen(createHttpServer((_request, response) => response.end("ok")))
    expect(await (await streamingRequest({ channel: single, url: `http://127.0.0.1:${live}/`, options: { method: "GET", headers: {} } })).body.text()).toBe("ok")
  })
})
