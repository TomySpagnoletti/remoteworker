import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { APP_HOSTNAME, appServer } from "@/lib/app-server.mjs"
import { describe, expect, it } from "vitest"
import { breadcrumbs, childPath, downloadUrl, isContainerPath, isEntryName, parentPath, SERVER_REQUEST_TIMEOUT_MS, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_GIB, UPLOAD_TIME_LIMIT_MS, uploadUrl } from "@/lib/container-paths"

describe("container paths", () => {
  it("accepts only canonical absolute paths", () => {
    for (const path of ["/", "/home", "/home/dev/src/repo", "/a b/c's", "/é/日本"]) expect(isContainerPath(path), path).toBe(true)
    for (const path of ["", "home", "/home/", "//home", "/home//dev", "/home/./dev", "/home/../etc", "/..", "/a\0b", `/${"a".repeat(256)}`, `/${"a/".repeat(2048)}a`]) expect(isContainerPath(path), path).toBe(false)
  })

  it("accepts entry names without separators, dots-only names or more than 255 bytes", () => {
    for (const name of ["a", ".env", "..hidden", "with space", "é".repeat(127)]) expect(isEntryName(name), name).toBe(true)
    for (const name of ["", ".", "..", "a/b", "a\0b", "é".repeat(128)]) expect(isEntryName(name), name).toBe(false)
  })

  it("joins, climbs and splits paths", () => {
    expect(childPath("/", "etc")).toBe("/etc")
    expect(childPath("/home/dev", "src")).toBe("/home/dev/src")
    expect(parentPath("/")).toBeNull()
    expect(parentPath("/home")).toBe("/")
    expect(parentPath("/home/dev/src")).toBe("/home/dev")
    expect(breadcrumbs("/")).toEqual([{ name: "/", path: "/" }])
    expect(breadcrumbs("/home/dev")).toEqual([
      { name: "/", path: "/" },
      { name: "home", path: "/home" },
      { name: "dev", path: "/home/dev" },
    ])
  })

  it("encodes the project and the paths of transfer URLs", () => {
    expect(downloadUrl("p", "/home/dev/a&b c.txt")).toBe("/api/files/p?path=%2Fhome%2Fdev%2Fa%26b%20c.txt")
    expect(uploadUrl("p", "/home/dev", "x?y#z")).toBe("/api/files/p?directory=%2Fhome%2Fdev&name=x%3Fy%23z")
  })
})

describe("upload bounds", () => {
  it("bounds an upload to 1 GiB and 180 minutes, and lets the server and the Incus request outlast it", () => {
    expect(UPLOAD_LIMIT_BYTES).toBe(UPLOAD_LIMIT_GIB * 1024 ** 3)
    expect(UPLOAD_LIMIT_GIB).toBe(1)
    expect(UPLOAD_TIME_LIMIT_MS).toBe(180 * 60_000)
    expect(SERVER_REQUEST_TIMEOUT_MS).toBeGreaterThan(UPLOAD_TIME_LIMIT_MS)
  })

  it("serves the application with the request timeout that carries the upload limit, not Node's default", async () => {
    const server = appServer((_request: IncomingMessage, response: ServerResponse) => response.end("served"))
    expect(server.requestTimeout).toBe(SERVER_REQUEST_TIMEOUT_MS)
    expect(createServer().requestTimeout).toBeLessThan(UPLOAD_TIME_LIMIT_MS)
    await new Promise<void>((resolve) => server.listen(0, APP_HOSTNAME, resolve))
    try {
      expect(await (await fetch(`http://${APP_HOSTNAME}:${(server.address() as AddressInfo).port}/`)).text()).toBe("served")
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})
