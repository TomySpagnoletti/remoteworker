import "server-only"
import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"
import { env, sessionKey } from "@/lib/env"
import { isAllowedLogin, SESSION_COOKIE, TAILSCALE_LOGIN_HEADER, verifySessionToken } from "@/lib/auth/session"

export async function hasTailscaleIdentity(): Promise<boolean> {
  return isAllowedLogin(env().ADMIN_TAILSCALE_LOGIN, (await headers()).get(TAILSCALE_LOGIN_HEADER))
}

export async function isAdmin(): Promise<boolean> {
  if (!(await hasTailscaleIdentity())) return false
  return verifySessionToken(sessionKey(), (await cookies()).get(SESSION_COOKIE)?.value, Date.now())
}

export async function requireAdmin(): Promise<void> {
  if (!(await isAdmin())) redirect("/login")
}
