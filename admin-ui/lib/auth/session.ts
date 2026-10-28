import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

export const SESSION_COOKIE = "__Host-admin_session"
export const SESSION_TTL_SECONDS = 12 * 60 * 60
export const TAILSCALE_LOGIN_HEADER = "tailscale-user-login"

export type SessionKey = Buffer

export function deriveSessionKey(secret: string, passwordHash: string): SessionKey {
  return createHmac("sha256", secret).update("admin-session\0").update(passwordHash).digest()
}

function sign(key: SessionKey, payload: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url")
}

export function createSessionToken(key: SessionKey, nowMs: number): string {
  const payload = `${Math.floor(nowMs / 1000) + SESSION_TTL_SECONDS}.${randomBytes(16).toString("base64url")}`
  return `${payload}.${sign(key, payload)}`
}

export function verifySessionToken(key: SessionKey, token: string | undefined, nowMs: number): boolean {
  if (!token) return false
  const parts = token.split(".")
  if (parts.length !== 3) return false
  const [expiry, nonce, signature] = parts
  const expected = Buffer.from(sign(key, `${expiry}.${nonce}`))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false
  return Number(expiry) * 1000 > nowMs
}

export function isAllowedLogin(expected: string, given: string | null): boolean {
  if (!given) return false
  const a = Buffer.from(expected)
  const b = Buffer.from(given)
  return a.length === b.length && timingSafeEqual(a, b)
}

export const sessionCookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "strict",
  path: "/",
  maxAge: SESSION_TTL_SECONDS,
} as const

export const endedSessionCookieOptions = { ...sessionCookieOptions, maxAge: 0 } as const
