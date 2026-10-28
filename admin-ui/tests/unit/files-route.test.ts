import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ admin: true, services: true, tailnetDomain: { domain: "example.ts.net" } as { domain: string } | { error: string }, incusCalls: [] as string[] }))

vi.mock("@/lib/auth/guard", () => ({ isAdmin: async () => state.admin }))
vi.mock("@/lib/site", async (original) => {
  const { FIXTURE_SERVICES } = await import("../support/services")
  return { ...(await original<typeof import("@/lib/site")>()), tailnetDomain: async () => state.tailnetDomain, adminServices: async () => (state.services ? { services: FIXTURE_SERVICES } : { error: "/etc/worker/site/services.env: missing SERVICE_ADMIN" }) }
})
vi.mock("@/lib/server", () => ({
  incus: () =>
    new Proxy(
      {},
      {
        get: (_target, method) => {
          state.incusCalls.push(String(method))
          if (method === "getInstance") return async () => null
          throw new Error(`Incus reached through ${String(method)}`)
        },
      }
    ),
}))

const route = await import("@/app/api/files/[name]/route")
const { adminServiceUrl } = await import("@/lib/site")
const { FIXTURE_SERVICES } = await import("../support/services")
const ADMIN_ORIGIN = adminServiceUrl("example.ts.net", FIXTURE_SERVICES, "admin")
const context = { params: Promise.resolve({ name: "alpha" }) }

function upload(origin: string | null) {
  const headers = new Headers({ "content-type": "text/plain" })
  if (origin !== null) headers.set("origin", origin)
  return new NextRequest("http://127.0.0.1:3100/api/files/alpha?directory=%2Fhome%2Fdev&name=x.txt", { method: "POST", headers, body: "payload" })
}

beforeEach(() => {
  state.admin = true
  state.services = true
  state.tailnetDomain = { domain: "example.ts.net" }
  state.incusCalls.length = 0
})

describe("file transfer route", () => {
  it.each([null, "null", "https://proj-alpha.example.ts.net", adminServiceUrl("example.ts.net", FIXTURE_SERVICES, "signoz"), "http://127.0.0.1:3100", `${adminServiceUrl("example.ts.net", FIXTURE_SERVICES, "admin")}.evil.test`])("refuses an upload with origin %s before reaching Incus", async (origin) => {
    const response = await route.POST(upload(origin), context)
    expect(response.status).toBe(403)
    expect(response.headers.get("x-files-error")).toBe("crossOrigin")
    expect(await response.json()).toEqual({ ok: false, error: "crossOrigin" })
    expect(state.incusCalls).toEqual([])
  })

  it("refuses every upload while the admin service name is unreadable, before reaching Incus", async () => {
    state.services = false
    const response = await route.POST(upload(ADMIN_ORIGIN), context)
    expect(response.status).toBe(503)
    expect(response.headers.get("x-files-error")).toBe("servicesUnreadable")
    expect(state.incusCalls).toEqual([])
  })

  it("refuses every upload while the tailnet domain is unreadable, naming that cause, before reaching Incus", async () => {
    state.tailnetDomain = { error: "tailscale status: tailscaled is not running" }
    const response = await route.POST(upload(ADMIN_ORIGIN), context)
    expect(response.status).toBe(503)
    expect(response.headers.get("x-files-error")).toBe("tailnetDomainUnreadable")
    expect(state.incusCalls).toEqual([])
  })

  it("lets an upload from the administration interface through to the project check", async () => {
    const response = await route.POST(upload(ADMIN_ORIGIN), context)
    expect(response.status).toBe(404)
    expect(response.headers.get("x-files-error")).toBe("notFound")
    expect(state.incusCalls).toEqual(["getInstance"])
  })

  it("reads without an origin, since downloads change nothing", async () => {
    const request = new NextRequest("http://127.0.0.1:3100/api/files/alpha?path=%2Fetc%2Fhostname")
    expect((await route.GET(request, context)).status).toBe(404)
    expect((await route.HEAD(request, context)).status).toBe(404)
  })

  it("answers 401 without a session, whatever the origin", async () => {
    state.admin = false
    expect((await route.POST(upload(ADMIN_ORIGIN), context)).status).toBe(401)
    expect((await route.GET(new NextRequest("http://127.0.0.1:3100/api/files/alpha?path=%2Fetc%2Fhostname"), context)).status).toBe(401)
    expect(state.incusCalls).toEqual([])
  })
})
