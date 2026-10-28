import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { checkGithubToken, expiryIso, githubChannel, tokenKind, type GitHubEndpoints } from "@/lib/github"
import { classicTokenUrl, fineGrainedTokenUrl } from "@/lib/github-links"

type Seen = { url: string; authorization: string | undefined; userAgent: string | undefined }

const servers: ReturnType<typeof createServer>[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

const FINE = `github_pat_${"A".repeat(82)}`
const CLASSIC = `ghp_${"b".repeat(36)}`

async function github(answer: (url: string, response: ServerResponse) => void): Promise<{ endpoints: GitHubEndpoints; seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer((request: IncomingMessage, response) => {
    seen.push({ url: request.url!, authorization: request.headers.authorization, userAgent: request.headers["user-agent"] })
    answer(request.url!, response)
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { endpoints: { api: `${base}/api`, web: `${base}/web`, channel: githubChannel() }, seen }
}

const answers =
  (statuses: { user?: number; repo?: number; push?: number }, headers: Record<string, string> = {}) =>
  (url: string, response: ServerResponse) => {
    if (url === "/api/user") return response.writeHead(statuses.user ?? 200, { "content-type": "application/json", ...headers }).end(JSON.stringify({ login: "octocat" }))
    if (url === "/api/repos/octo-org/app") return response.writeHead(statuses.repo ?? 200).end("{}")
    if (url === "/web/octo-org/app.git/info/refs?service=git-receive-pack") return response.writeHead(statuses.push ?? 200).end()
    response.writeHead(500).end(`unexpected ${url}`)
  }

const states = (checks: { id: string; state: string }[]) => Object.fromEntries(checks.map(({ id, state }) => [id, state]))

describe("GitHub token check", () => {
  it("tells the token kinds apart by their prefix, and nothing else", () => {
    expect(tokenKind(FINE)).toBe("fineGrained")
    expect(tokenKind(CLASSIC)).toBe("classic")
    expect(tokenKind("gho_oauthapptoken")).toBeNull()
    expect(tokenKind("secret")).toBeNull()
  })

  it("passes a fine-grained token that reads the account, reaches the repository and may push, and gives its expiry", async () => {
    const { endpoints, seen } = await github(answers({}, { "github-authentication-token-expiration": "2027-01-04 10:00:00 UTC" }))
    const report = await checkGithubToken(endpoints, "octo-org/app", FINE)
    expect(report).toEqual({
      kind: "fineGrained",
      expiresAt: "2027-01-04T10:00:00Z",
      checks: [
        { id: "kind", state: "ok" },
        { id: "identity", state: "ok", values: { login: "octocat" } },
        { id: "scopes", state: "skipped" },
        { id: "repository", state: "ok", values: { repo: "octo-org/app", status: "200" } },
        { id: "push", state: "ok", values: { repo: "octo-org/app", status: "200" } },
      ],
    })
    expect(seen.map(({ authorization }) => authorization)).toEqual([`Bearer ${FINE}`, `Bearer ${FINE}`, `Basic ${Buffer.from(`x-access-token:${FINE}`).toString("base64")}`])
    expect(seen.every(({ userAgent }) => userAgent === "worker-admin-ui")).toBe(true)
  })

  it("requires repo and read:org on a classic token, as gh does", async () => {
    const { endpoints } = await github(answers({}, { "x-oauth-scopes": "repo, workflow" }))
    const report = await checkGithubToken(endpoints, "octo-org/app", CLASSIC)
    expect(report.checks.find((check) => check.id === "scopes")).toEqual({ id: "scopes", state: "failed", values: { missing: "read:org" } })
    for (const scopes of ["read:org, repo, workflow", "repo, write:org", "admin:org, repo"]) {
      const { endpoints: complete } = await github(answers({}, { "x-oauth-scopes": scopes }))
      expect(states((await checkGithubToken(complete, "octo-org/app", CLASSIC)).checks)).toEqual({ kind: "ok", identity: "ok", scopes: "ok", repository: "ok", push: "ok" })
    }
  })

  it("reports a repository it cannot reach and a push it may not make", async () => {
    const { endpoints } = await github(answers({ repo: 404, push: 403 }))
    const report = await checkGithubToken(endpoints, "octo-org/app", FINE)
    expect(report.checks.slice(3)).toEqual([
      { id: "repository", state: "failed", values: { repo: "octo-org/app", status: "404" } },
      { id: "push", state: "failed", values: { repo: "octo-org/app", status: "403" } },
    ])
  })

  it("stops at a token GitHub refuses, and never sends one of an unknown kind", async () => {
    const { endpoints, seen } = await github(answers({ user: 401 }))
    expect(states((await checkGithubToken(endpoints, "octo-org/app", FINE)).checks)).toEqual({ kind: "ok", identity: "failed", scopes: "skipped", repository: "skipped", push: "skipped" })
    expect(seen).toHaveLength(1)
    expect(states((await checkGithubToken(endpoints, "octo-org/app", "gho_other")).checks)).toEqual({ kind: "failed", identity: "skipped", scopes: "skipped", repository: "skipped", push: "skipped" })
    expect(seen).toHaveLength(1)
  })
})

describe("GitHub token expiry", () => {
  it("reads the expiration header as an instant, and refuses one it does not understand", () => {
    expect(expiryIso("2027-01-04 10:00:00 UTC")).toBe("2027-01-04T10:00:00Z")
    expect(() => expiryIso("2027-01-04 10:00:00 +0100")).toThrow("not understood")
  })
})

describe("GitHub token links", () => {
  it("prefill a fine-grained token for this project and owner, 90 days, with the permissions the worker needs", () => {
    const url = new URL(fineGrainedTokenUrl("a-very-long-project-name-that-goes-on-and-on", "octo-org/app"))
    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/settings/personal-access-tokens/new")
    expect(Object.fromEntries(url.searchParams)).toEqual({ name: "worker-a-very-long-project-name-that-goe", description: "Worker project a-very-long-project-name-that-goes-on-and-on (octo-org/app)", target_name: "octo-org", expires_in: "90", contents: "write", pull_requests: "write", workflows: "write" })
    expect(url.searchParams.get("name")).toHaveLength(40)
  })

  it("prefill a classic token with the scopes gh requires", () => {
    const url = new URL(classicTokenUrl("app"))
    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/settings/tokens/new")
    expect(Object.fromEntries(url.searchParams)).toEqual({ scopes: "repo,read:org,workflow", description: "worker-app" })
  })
})
