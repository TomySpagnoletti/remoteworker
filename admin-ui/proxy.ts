import { randomBytes } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { isAllowedLogin, SESSION_COOKIE, TAILSCALE_LOGIN_HEADER, verifySessionToken } from "@/lib/auth/session"
import { env, sessionKey } from "@/lib/env"
import { contentSecurityPolicy, CSP_HEADER, NONCE_HEADER } from "@/lib/security-headers"
import { recentTailnetDomain } from "@/lib/site"
import { vncSocketSource } from "@/lib/worker/commands"

async function vncSource(): Promise<string | null> {
  const tailnet = await recentTailnetDomain()
  return "domain" in tailnet ? vncSocketSource(tailnet.domain) : null
}

export async function proxy(request: NextRequest) {
  if (!isAllowedLogin(env().ADMIN_TAILSCALE_LOGIN, request.headers.get(TAILSCALE_LOGIN_HEADER))) return new NextResponse(null, { status: 403 })
  const authenticated = verifySessionToken(sessionKey(), request.cookies.get(SESSION_COOKIE)?.value, Date.now())
  const onLogin = request.nextUrl.pathname === "/login"
  if (!authenticated && !onLogin) {
    if (request.nextUrl.pathname.startsWith("/api/")) return new NextResponse(null, { status: 401 })
    return NextResponse.redirect(new URL("/login", request.url))
  }
  if (authenticated && onLogin) return NextResponse.redirect(new URL("/", request.url))
  const nonce = randomBytes(16).toString("base64")
  const policy = contentSecurityPolicy({ nonce, vncSource: await vncSource(), development: process.env.NODE_ENV === "development" })
  const headers = new Headers(request.headers)
  headers.set(CSP_HEADER, policy)
  headers.set(NONCE_HEADER, nonce)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set(CSP_HEADER, policy)
  return response
}

// /api/files/<project> authenticates itself with isAdmin: behind the proxy Next would buffer upload bodies in memory and cut them at 10 MB
export const config = {
  matcher: ["/((?!_next/static|icon\\.svg$|apple-icon\\.png$|api/files/[^/]+$).*)"],
}
