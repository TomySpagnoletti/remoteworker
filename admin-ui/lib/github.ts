import { Agent } from "undici"
import { z } from "zod"
import { Admission, boundedRequest, type HttpChannel } from "@/lib/bounded-request"
import { CLASSIC_REQUIRED_SCOPES } from "@/lib/github-links"

export type GitHubEndpoints = { api: string; web: string; channel: HttpChannel }

export const GITHUB_API = "https://api.github.com"

const TIMEOUT_MS = 10_000
const CONNECTIONS = 4

export type GitHubTokenKind = "fineGrained" | "classic"

export type TokenCheckId = "kind" | "identity" | "scopes" | "repository" | "push"

export type TokenCheck = { id: TokenCheckId; state: "ok" | "failed" | "skipped"; values?: Record<string, string> }

export type TokenReport = { kind: GitHubTokenKind | null; expiresAt: string | null; checks: TokenCheck[] }

export function githubChannel(): HttpChannel {
  return { dispatcher: new Agent({ connect: { timeout: TIMEOUT_MS }, headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS, connections: CONNECTIONS }), admission: new Admission(CONNECTIONS) }
}

export function tokenKind(token: string): GitHubTokenKind | null {
  if (token.startsWith("github_pat_")) return "fineGrained"
  if (token.startsWith("ghp_")) return "classic"
  return null
}

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function get(endpoints: GitHubEndpoints, url: string, authorization: string, accept: string): Promise<Answer> {
  return boundedRequest({
    channel: endpoints.channel,
    url,
    options: { method: "GET", headers: { authorization, accept, "user-agent": "worker-admin-ui", "x-github-api-version": "2022-11-28" } },
    read: async (response) => ({ status: response.statusCode, headers: response.headers, body: await response.body.text() }),
    deadlineMs: TIMEOUT_MS,
    timedOut: () => new Error(`GitHub ${new URL(url).pathname}: no complete answer within ${TIMEOUT_MS} ms`),
  })
}

const header = (answer: Answer, name: string): string | null => {
  const value = answer.headers[name]
  return typeof value === "string" ? value : null
}

const userSchema = z.object({ login: z.string().min(1) })

const SCOPES_GRANTING: Record<(typeof CLASSIC_REQUIRED_SCOPES)[number], string[]> = { repo: ["repo"], "read:org": ["read:org", "write:org", "admin:org"] }

const EXPIRATION = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/

export function expiryIso(header: string): string {
  const match = EXPIRATION.exec(header)
  if (!match) throw new Error(`GitHub token expiration header not understood: ${header}`)
  return `${match[1]}T${match[2]}Z`
}

export async function checkGithubToken(endpoints: GitHubEndpoints, repo: string, token: string): Promise<TokenReport> {
  const kind = tokenKind(token)
  const checks: TokenCheck[] = [{ id: "kind", state: kind ? "ok" : "failed" }]
  const skip = (...ids: TokenCheckId[]) => checks.push(...ids.map((id) => ({ id, state: "skipped" as const })))
  if (!kind) {
    skip("identity", "scopes", "repository", "push")
    return { kind, expiresAt: null, checks }
  }
  const bearer = `Bearer ${token}`
  const user = await get(endpoints, `${endpoints.api}/user`, bearer, "application/vnd.github+json")
  if (user.status !== 200) {
    checks.push({ id: "identity", state: "failed", values: { status: String(user.status) } })
    skip("scopes", "repository", "push")
    return { kind, expiresAt: null, checks }
  }
  checks.push({ id: "identity", state: "ok", values: { login: userSchema.parse(JSON.parse(user.body)).login } })
  const expiration = header(user, "github-authentication-token-expiration")
  const expiresAt = expiration === null ? null : expiryIso(expiration)
  if (kind === "classic") {
    const granted = (header(user, "x-oauth-scopes") ?? "").split(",").map((scope) => scope.trim())
    const missing = CLASSIC_REQUIRED_SCOPES.filter((scope) => !SCOPES_GRANTING[scope].some((candidate) => granted.includes(candidate)))
    checks.push(missing.length === 0 ? { id: "scopes", state: "ok" } : { id: "scopes", state: "failed", values: { missing: missing.join(", ") } })
  } else skip("scopes")
  const repository = await get(endpoints, `${endpoints.api}/repos/${repo}`, bearer, "application/vnd.github+json")
  checks.push({ id: "repository", state: repository.status === 200 ? "ok" : "failed", values: { repo, status: String(repository.status) } })
  const push = await get(endpoints, `${endpoints.web}/${repo}.git/info/refs?service=git-receive-pack`, `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`, "*/*")
  checks.push({ id: "push", state: push.status === 200 ? "ok" : "failed", values: { repo, status: String(push.status) } })
  return { kind, expiresAt, checks }
}
