import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server"
import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { APP_ENV } from "../support/app-env"
import { createSessionToken, deriveSessionKey, SESSION_COOKIE, SESSION_TTL_SECONDS } from "@/lib/auth/session"
import { vncSocketSource } from "@/lib/worker/commands"

const tailnet = vi.hoisted(() => ({ value: { domain: "example.ts.net" } as { domain: string } | { error: string }, reads: 0 }))

vi.mock("@/lib/site", async (original) => ({
  ...(await original<typeof import("@/lib/site")>()),
  recentTailnetDomain: async () => {
    tailnet.reads++
    return tailnet.value
  },
}))

const { config, proxy } = await import("@/proxy")

beforeEach(() => {
  tailnet.value = { domain: "example.ts.net" }
  tailnet.reads = 0
})

const KEY = deriveSessionKey(APP_ENV.SESSION_SECRET, APP_ENV.ADMIN_PASSWORD_HASH)

function request(path: string, { login = APP_ENV.ADMIN_TAILSCALE_LOGIN as string | null, cookie, cookieHeader }: { login?: string | null; cookie?: string; cookieHeader?: string } = {}) {
  const headers = new Headers()
  if (login !== null) headers.set("Tailscale-User-Login", login)
  if (cookie !== undefined) headers.set("Cookie", `${SESSION_COOKIE}=${cookie}`)
  if (cookieHeader !== undefined) headers.set("Cookie", cookieHeader)
  return new NextRequest(`http://127.0.0.1:3100${path}`, { headers })
}

const passes = (response: Response) => response.headers.get("x-middleware-next") === "1"

describe("proxy", () => {
  it("returns 403 without the Tailscale identity, even with a valid session", async () => {
    const cookie = createSessionToken(KEY, Date.now())
    expect((await proxy(request("/login", { login: null }))).status).toBe(403)
    expect((await proxy(request("/", { login: null, cookie }))).status).toBe(403)
    expect((await proxy(request("/", { login: "intruder@example.test", cookie }))).status).toBe(403)
    expect((await proxy(request("/", { login: APP_ENV.ADMIN_TAILSCALE_LOGIN.toUpperCase(), cookie }))).status).toBe(403)
  })

  it("lets the login page through without a session", async () => {
    expect(passes(await proxy(request("/login")))).toBe(true)
  })

  it("redirects pages and rejects the API without a session", async () => {
    const page = await proxy(request("/projects/alpha"))
    expect(page.status).toBe(307)
    expect(new URL(page.headers.get("location")!).pathname).toBe("/login")
    expect((await proxy(request("/api/jobs/00000000-0000-4000-8000-000000000000"))).status).toBe(401)
  })

  it("rejects a forged session", async () => {
    const [expiry, nonce] = createSessionToken(KEY, Date.now()).split(".")
    const forged = createSessionToken(deriveSessionKey("x".repeat(64), APP_ENV.ADMIN_PASSWORD_HASH), Date.now())
    expect((await proxy(request("/", { cookie: forged }))).status).toBe(307)
    expect((await proxy(request("/", { cookie: `${expiry}.${nonce}.AAAA` }))).status).toBe(307)
    expect((await proxy(request("/api/jobs/x", { cookie: "garbage" }))).status).toBe(401)
  })

  it("rejects an expired session", async () => {
    const expired = createSessionToken(KEY, Date.now() - (SESSION_TTL_SECONDS + 60) * 1000)
    expect((await proxy(request("/", { cookie: expired }))).status).toBe(307)
  })

  it("passes a valid session and sends it away from the login page", async () => {
    const cookie = createSessionToken(KEY, Date.now())
    expect(passes(await proxy(request("/", { cookie })))).toBe(true)
    expect(passes(await proxy(request("/api/jobs/x", { cookie })))).toBe(true)
    const login = await proxy(request("/login", { cookie }))
    expect(login.status).toBe(307)
    expect(new URL(login.headers.get("location")!).pathname).toBe("/")
  })
})

describe("session cookie", () => {
  it("reads only the __Host- cookie, so a cookie a sibling host sets for the whole tailnet neither opens nor blocks the session", async () => {
    const cookie = createSessionToken(KEY, Date.now())
    expect((await proxy(request("/", { cookieHeader: `admin_session=${cookie}` }))).status).toBe(307)
    expect(passes(await proxy(request("/", { cookieHeader: `admin_session=x; ${SESSION_COOKIE}=${cookie}; admin_session=y` })))).toBe(true)
  })
})

describe("content security policy", () => {
  const directives = (response: Response) => Object.fromEntries(response.headers.get("content-security-policy")!.split("; ").map((directive) => [directive.split(" ")[0], directive.split(" ").slice(1)]))
  const forwarded = (response: Response, header: string) => response.headers.get(`x-middleware-request-${header}`)

  it("allows only this origin, scripts carrying the request nonce, and the VNC bridge of the tailnet's containers", async () => {
    const response = await proxy(request("/projects/alpha", { cookie: createSessionToken(KEY, Date.now()) }))
    const nonce = forwarded(response, "x-nonce")!
    const policy = directives(response)
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(forwarded(response, "content-security-policy")).toBe(response.headers.get("content-security-policy"))
    expect(policy["default-src"]).toEqual(["'self'"])
    expect(policy["script-src"]).toEqual([`'nonce-${nonce}'`, "'strict-dynamic'"])
    expect(policy["style-src"]).toEqual(["'self'", `'nonce-${nonce}'`])
    expect(policy["connect-src"]).toEqual(["'self'", vncSocketSource("example.ts.net")])
    expect(vncSocketSource("example.ts.net")).toMatch(/^wss:\/\/\*\.example\.ts\.net:\d+$/)
    for (const directive of ["object-src", "base-uri", "frame-ancestors"]) expect(policy[directive]).toEqual(["'none'"])
    expect(policy["form-action"]).toEqual(["'self'"])
    expect(response.headers.get("content-security-policy")).not.toContain("unsafe-eval")
    expect(Object.entries(policy).filter(([, sources]) => sources.includes("'unsafe-inline'")).map(([directive]) => directive)).toEqual(["style-src-attr"])
  })

  it("draws a fresh nonce for every request", async () => {
    const cookie = createSessionToken(KEY, Date.now())
    const [first, second] = await Promise.all([proxy(request("/", { cookie })), proxy(request("/", { cookie }))])
    expect(forwarded(first, "x-nonce")).not.toBe(forwarded(second, "x-nonce"))
  })

  it("allows the VNC bridge from the login page on, which signs in by a client navigation that keeps the policy of its document", async () => {
    expect(directives(await proxy(request("/login")))["connect-src"]).toEqual(["'self'", vncSocketSource("example.ts.net")])
  })

  it("opens no VNC source while the tailnet domain is unreadable, and reads nothing for a request without the identity", async () => {
    tailnet.value = { error: "tailscaled not running" }
    expect(directives(await proxy(request("/", { cookie: createSessionToken(KEY, Date.now()) })))["connect-src"]).toEqual(["'self'"])
    tailnet.reads = 0
    await proxy(request("/", { login: null }))
    expect(tailnet.reads).toBe(0)
  })
})

describe("proxy matcher", () => {
  it("runs on every page, API route and the image endpoint except static assets, the app icons the login page shows, and the file transfers of a project, which authenticate themselves", async () => {
    for (const url of ["/", "/login", "/projects/alpha", "/api/jobs/x", "/api/filesystem", "/api/file/x", "/_next/image?url=%2Fapple-icon.png&w=64&q=75", "/api/files/alpha/x", "/api/files/", "/icon.svg.map", "/iconXsvg", "/apple-icon.png/x"]) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(true)
    for (const url of ["/api/files/alpha", "/api/files/alpha?path=%2Fetc%2Fhostname", "/_next/static/chunk.js", "/icon.svg", "/icon.svg?6b4d1c0e2f9a3b57", "/apple-icon.png", "/apple-icon.png?6b4d1c0e2f9a3b57"]) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(false)
  })
})
