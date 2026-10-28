import { NextResponse } from "next/server"
import { describe, expect, it } from "vitest"
import { FailureLimiter } from "@/lib/auth/rate-limit"
import { createSessionToken, deriveSessionKey, endedSessionCookieOptions, isAllowedLogin, SESSION_COOKIE, SESSION_TTL_SECONDS, sessionCookieOptions, verifySessionToken } from "@/lib/auth/session"

const HASH = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA"
const SECRET = deriveSessionKey("s".repeat(64), HASH)
const NOW = Date.UTC(2026, 8, 23, 12)

describe("session token", () => {
  it("verifies a fresh token", () => {
    expect(verifySessionToken(SECRET, createSessionToken(SECRET, NOW), NOW)).toBe(true)
  })

  it("expires after the TTL", () => {
    const token = createSessionToken(SECRET, NOW)
    expect(verifySessionToken(SECRET, token, NOW + SESSION_TTL_SECONDS * 1000 - 1000)).toBe(true)
    expect(verifySessionToken(SECRET, token, NOW + SESSION_TTL_SECONDS * 1000 + 1000)).toBe(false)
  })

  it("rejects another secret, tampering and garbage", () => {
    const token = createSessionToken(SECRET, NOW)
    const [expiry, nonce, signature] = token.split(".")
    expect(verifySessionToken(deriveSessionKey("t".repeat(64), HASH), token, NOW)).toBe(false)
    expect(verifySessionToken(SECRET, `${Number(expiry) + 999999}.${nonce}.${signature}`, NOW)).toBe(false)
    expect(verifySessionToken(SECRET, `${expiry}.${nonce}.${signature.slice(1)}`, NOW)).toBe(false)
    expect(verifySessionToken(SECRET, undefined, NOW)).toBe(false)
    expect(verifySessionToken(SECRET, "a.b", NOW)).toBe(false)
  })

  it("is revoked by a password change", () => {
    const token = createSessionToken(SECRET, NOW)
    expect(verifySessionToken(deriveSessionKey("s".repeat(64), HASH), token, NOW)).toBe(true)
    expect(verifySessionToken(deriveSessionKey("s".repeat(64), `${HASH}x`), token, NOW)).toBe(false)
  })

  it("uses a strict, secure, httpOnly cookie", () => {
    expect(sessionCookieOptions).toMatchObject({ httpOnly: true, secure: true, sameSite: "strict", path: "/" })
  })

  const setCookie = (value: string, options: typeof sessionCookieOptions | typeof endedSessionCookieOptions) => {
    const response = new NextResponse()
    response.cookies.set(SESSION_COOKIE, value, options)
    return response.headers.get("set-cookie")!
  }

  it("opens and ends the session with a __Host- cookie, which a sibling host of the tailnet can neither set nor overwrite", () => {
    const opened = setCookie(createSessionToken(SECRET, NOW), sessionCookieOptions)
    const ended = setCookie("", endedSessionCookieOptions)
    expect(SESSION_COOKIE).toMatch(/^__Host-/)
    for (const header of [opened, ended]) {
      const attributes = header.split("; ").slice(1).map((attribute) => attribute.toLowerCase())
      expect(header.startsWith(`${SESSION_COOKIE}=`)).toBe(true)
      expect(attributes).toEqual(expect.arrayContaining(["path=/", "secure", "httponly", "samesite=strict"]))
      expect(attributes.some((attribute) => attribute.startsWith("domain="))).toBe(false)
    }
    expect(opened.toLowerCase()).toContain(`max-age=${SESSION_TTL_SECONDS}`)
    expect(ended.toLowerCase()).toContain("max-age=0")
  })
})

describe("isAllowedLogin", () => {
  it("requires the exact Tailscale login", () => {
    expect(isAllowedLogin("admin@example.test", "admin@example.test")).toBe(true)
    expect(isAllowedLogin("admin@example.test", "Admin@example.test")).toBe(false)
    expect(isAllowedLogin("admin@example.test", "admin@example.test.evil")).toBe(false)
    expect(isAllowedLogin("admin@example.test", "")).toBe(false)
    expect(isAllowedLogin("admin@example.test", null)).toBe(false)
  })
})

describe("FailureLimiter", () => {
  it("blocks after the maximum failures within the window, then recovers", () => {
    const limiter = new FailureLimiter(3, 60_000)
    for (let i = 0; i < 3; i++) {
      expect(limiter.isBlocked(NOW + i)).toBe(false)
      limiter.recordFailure(NOW + i)
    }
    expect(limiter.isBlocked(NOW + 10)).toBe(true)
    expect(limiter.isBlocked(NOW + 60_003)).toBe(false)
  })

  it("resets after a success", () => {
    const limiter = new FailureLimiter(1, 60_000)
    limiter.recordFailure(NOW)
    limiter.reset()
    expect(limiter.isBlocked(NOW)).toBe(false)
  })
})
