import { readdirSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { APP_ENV } from "../support/app-env"
import { RELAY } from "../support/happier-status"
import { CLI_SETTINGS } from "@/lib/cli-config"
import { LOGIN_BLOCK_MINUTES } from "@/lib/auth/rate-limit"
import { RELAY_FILE } from "@/lib/site"

const state = vi.hoisted(() => ({
  login: "" as string | null,
  cookies: new Map<string, string>(),
  incusCalls: [] as string[],
  incusOpen: false,
  instances: [] as { name: string; config: Record<string, string> }[],
  prefix: { prefix: "proj-" } as { prefix: string } | { error: string },
  relay: {} as { relay: string } | { error: string },
  tailnet: [] as string[] | Error,
  tailnetDomains: [] as string[],
  tailnetDomain: { domain: "example.ts.net" } as { domain: string } | { error: string },
}))

vi.mock("next/headers", () => ({
  headers: async () => new Headers(state.login === null ? {} : { "tailscale-user-login": state.login }),
  cookies: async () => ({
    get: (name: string) => (state.cookies.has(name) ? { name, value: state.cookies.get(name) } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => void (options?.maxAge === 0 ? state.cookies.delete(name) : state.cookies.set(name, value)),
  }),
}))

vi.mock("@/lib/auth/password", () => ({ verifyPassword: vi.fn() }))

vi.mock("@/lib/site", async (original) => ({ ...(await original<typeof import("@/lib/site")>()), tailnetDomain: async () => state.tailnetDomain, projectPrefix: async () => state.prefix, happierRelay: async () => state.relay }))

vi.mock("@/lib/worker/pipelines", async (original) => ({ ...(await original<typeof import("@/lib/worker/pipelines")>()), provisionSteps: vi.fn(() => []) }))

vi.mock("@/lib/tailscale", async (original) => ({
  ...(await original<typeof import("@/lib/tailscale")>()),
  tailnetHostnames: async (_api: unknown, domain: string) => {
    state.tailnetDomains.push(domain)
    if (state.tailnet instanceof Error) throw state.tailnet
    return state.tailnet
  },
}))

vi.mock("@/lib/server", async (original) => ({
  ...(await original<typeof import("@/lib/server")>()),
  incus: () =>
    new Proxy(
      {},
      {
        get: (_target, method) => {
          state.incusCalls.push(String(method))
          if (state.incusOpen && method === "getInstance") return async (name: string) => state.instances.find((instance) => instance.name === name && instance.config["user.repo"]) ?? null
          if (state.incusOpen && method === "listInstances") return async () => state.instances
          throw new Error(`Incus reached through ${String(method)}`)
        },
      }
    ),
  reservedProjects: () => ["admin", "template", "remoteworker", "default"],
}))

const actions = await import("@/app/actions")
const { verifyPassword } = await import("@/lib/auth/password")
const { provisionSteps } = await import("@/lib/worker/pipelines")
const { workerAuthKeys } = await import("@/lib/server")
const { loginLimiter } = await import("@/lib/auth/rate-limit")
const { createSessionToken, deriveSessionKey, SESSION_COOKIE } = await import("@/lib/auth/session")

const PUBLIC_ACTIONS = ["login", "logout", "setLocale"]
const verify = vi.mocked(verifyPassword)

function passwordForm(value = "some password") {
  const form = new FormData()
  form.set("password", value)
  return form
}

async function redirectTarget(promise: Promise<unknown>): Promise<string> {
  const error = (await promise.then(
    () => undefined,
    (reason: unknown) => reason
  )) as { digest?: string } | undefined
  expect(error?.digest, "expected a Next redirect").toMatch(/^NEXT_REDIRECT;/)
  return error!.digest!.split(";")[2]
}

beforeEach(() => {
  state.login = APP_ENV.ADMIN_TAILSCALE_LOGIN
  state.cookies.clear()
  state.incusCalls.length = 0
  state.incusOpen = false
  state.instances = []
  state.prefix = { prefix: "proj-" }
  state.relay = { relay: RELAY }
  state.tailnet = []
  state.tailnetDomains.length = 0
  state.tailnetDomain = { domain: "example.ts.net" }
  vi.mocked(provisionSteps).mockClear()
  loginLimiter.reset()
  verify.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("server actions without a session", () => {
  const guarded = Object.entries(actions).filter(([name, value]) => typeof value === "function" && !PUBLIC_ACTIONS.includes(name))

  it("covers every exported action", () => {
    expect(guarded.map(([name]) => name).sort()).toEqual(["cancelJob", "createProject", "deleteProject", "listProjectFiles", "loadCliStatuses", "loadJobs", "loadToolVersions", "resetAgentBrowser", "resumeProvision", "revealVncPassword", "saveInstructions", "setBrowser", "setRemoteControl", "startAgentLogin", "startCliLogin", "startGithubLogin", "startHappierPair", "startSupabaseLogin", "startUpdate", "submitJobInput", "testGithubToken"])
  })

  it.each(guarded)("%s redirects to /login and never reaches Incus", async (_name, action) => {
    const form = new FormData()
    form.set("name", "alpha")
    form.set("repo", "o/r")
    expect(await redirectTarget((action as (...args: unknown[]) => Promise<unknown>)(null, form))).toBe("/login")
    expect(await redirectTarget((action as (...args: unknown[]) => Promise<unknown>)("alpha", "agents"))).toBe("/login")
    expect(state.incusCalls).toEqual([])
  })

  it.each(guarded)("%s refuses a valid session without the Tailscale identity", async (_name, action) => {
    state.cookies.set(SESSION_COOKIE, createSessionToken(deriveSessionKey(APP_ENV.SESSION_SECRET, APP_ENV.ADMIN_PASSWORD_HASH), Date.now()))
    state.login = null
    expect(await redirectTarget((action as (...args: unknown[]) => Promise<unknown>)("alpha", "agents"))).toBe("/login")
    expect(state.incusCalls).toEqual([])
  })
})

describe("pages without a session", () => {
  const pages: [string, () => Promise<{ default: (props: never) => Promise<unknown> }>][] = [
    ["/", () => import("@/app/(admin)/page")],
    ["/projects/new", () => import("@/app/(admin)/projects/new/page")],
    ["/deleted", () => import("@/app/(admin)/deleted/page")],
    ["/projects/[name]", () => import("@/app/(admin)/projects/[name]/page")],
    ["/automations", () => import("@/app/(admin)/automations/page")],
    ["/backups", () => import("@/app/(admin)/backups/page")],
  ]

  it("covers every page behind the session", () => {
    const routes = readdirSync(join(import.meta.dirname, "../../app/(admin)"), { recursive: true, encoding: "utf8" }).filter((path) => basename(path) === "page.tsx").map((path) => `/${dirname(path)}`.replace(/\/\.$/, "/"))
    expect(routes.sort()).toEqual(pages.map(([route]) => route).sort())
  })

  it.each(pages)("%s redirects to /login before any work", async (_route, load) => {
    const page = (await load()).default
    expect(await redirectTarget(page({ params: Promise.resolve({ name: "alpha" }) } as never))).toBe("/login")
    expect(state.incusCalls).toEqual([])
  })
})

describe("command-line tool logins", () => {
  const signIn = () => state.cookies.set(SESSION_COOKIE, createSessionToken(deriveSessionKey(APP_ENV.SESSION_SECRET, APP_ENV.ADMIN_PASSWORD_HASH), Date.now()))

  it.each([
    ["m365", "M365_CLIENT_ID, M365_TENANT_ID", "microsoft-365-app"],
    ["gws", "GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_PROJECT_ID, GOOGLE_OAUTH_CLIENT_SECRET", "google-oauth"],
  ] as const)("refuses the %s login while the installation values are missing, naming them and their worker-secret command, before reaching Incus", async (cli, keys, command) => {
    signIn()
    for (const key of Object.keys(CLI_SETTINGS[cli].keys)) vi.stubEnv(key, "")
    expect(await actions.startCliLogin("alpha", cli)).toEqual({ ok: false, error: "connectionConfigMissing", values: { keys, command } })
    expect(state.incusCalls).toEqual([])
  })

  it("refuses an unknown tool and a Supabase token with spaces, before reaching Incus", async () => {
    signIn()
    expect(await actions.startCliLogin("alpha", "jira" as "vercel")).toEqual({ ok: false, error: "invalidInput" })
    expect(await actions.startSupabaseLogin("alpha", "sbp with spaces")).toEqual({ ok: false, error: "tokenInvalid" })
    const form = new FormData()
    form.set("githubToken", "github_pat_ with spaces")
    expect(await actions.startGithubLogin("alpha", form)).toEqual({ ok: false, error: "tokenInvalid" })
    expect(state.incusCalls).toEqual([])
  })

  it("starts nothing for a project that does not exist", async () => {
    signIn()
    state.incusOpen = true
    expect(await actions.startCliLogin("alpha", "vercel")).toEqual({ ok: false, error: "notFound" })
    expect(await actions.startSupabaseLogin("alpha", "sbp_0123")).toEqual({ ok: false, error: "notFound" })
  })
})

describe("project creation", () => {
  const signIn = () => state.cookies.set(SESSION_COOKIE, createSessionToken(deriveSessionKey(APP_ENV.SESSION_SECRET, APP_ENV.ADMIN_PASSWORD_HASH), Date.now()))
  const form = (token?: string, suffix?: string) => {
    const data = new FormData()
    data.set("repo", "o/Alpha")
    if (token !== undefined) data.set("githubToken", token)
    if (suffix !== undefined) data.set("suffix", suffix)
    return data
  }

  it.each([undefined, ""])("requires a GitHub token in the form (%j) and creates nothing without it", async (token) => {
    signIn()
    expect(await actions.createProject(null, form(token))).toEqual({ ok: false, error: "tokenInvalid" })
    expect(state.incusCalls).toEqual([])
    expect(provisionSteps).not.toHaveBeenCalled()
  })

  it("sends the form token and the auth key factory of the OAuth client to the new container and never returns the token", async () => {
    signIn()
    state.incusOpen = true
    expect(await redirectTarget(actions.createProject(null, form("ghp_from_the_form")))).toBe("/projects/alpha?tab=operations")
    expect(vi.mocked(provisionSteps).mock.calls[0][3]).toEqual({ image: "template", tailnetDomain: "example.ts.net", hostname: "proj-alpha", secrets: { githubToken: "ghp_from_the_form", authKeys: workerAuthKeys } })
  })

  it("refuses to create a project under a Tailscale name another container already has", async () => {
    signIn()
    state.incusOpen = true
    state.instances = [{ name: "beta", config: { "user.tailscale-hostname": "proj-gamma" } }]
    const data = form("ghp_x")
    data.set("repo", "octocat/gamma")
    expect(await actions.createProject(null, data)).toEqual({ ok: false, error: "tailscaleNameTaken", detail: "gamma", values: { other: "proj-gamma" } })
    expect(provisionSteps).not.toHaveBeenCalled()
    data.set("suffix", "two")
    expect(await redirectTarget(actions.createProject(null, data))).toBe("/projects/gamma-two?tab=operations")
    expect(vi.mocked(provisionSteps).mock.calls[0][3]).toMatchObject({ hostname: "proj-gamma-two" })
  })

  it("refuses a Tailscale name a device of the tailnet already holds without any container, read in the tailnet of admin", async () => {
    signIn()
    state.incusOpen = true
    const delta = (suffix?: string) => {
      const data = form("ghp_x", suffix)
      data.set("repo", "octocat/delta")
      return data
    }
    state.tailnet = ["proj-delta"]
    expect(await actions.createProject(null, delta())).toEqual({ ok: false, error: "tailscaleNameTaken", detail: "delta", values: { other: "proj-delta" } })
    expect(state.tailnetDomains).toEqual(["example.ts.net"])
    state.tailnet = ["proj-delta", "proj-delta-1"]
    expect(await actions.createProject(null, delta("1"))).toEqual({ ok: false, error: "tailscaleNameTaken", detail: "delta-1", values: { other: "proj-delta-1" } })
    expect(provisionSteps).not.toHaveBeenCalled()
    expect(await redirectTarget(actions.createProject(null, delta("2")))).toBe("/projects/delta-2?tab=operations")
  })

  it("creates nothing while the tailnet cannot be read", async () => {
    signIn()
    state.incusOpen = true
    state.tailnet = new Error("Tailscale OAuth token refused (401)")
    expect(await actions.createProject(null, form("ghp_x"))).toEqual({ ok: false, error: "tailnetUnreadable", detail: "Tailscale OAuth token refused (401)" })
    expect(provisionSteps).not.toHaveBeenCalled()
  })

  it("creates nothing, reruns no setup and names the cause while the tailnet domain of admin cannot be read", async () => {
    signIn()
    state.incusOpen = true
    state.tailnetDomain = { error: "tailscale status: tailscaled is not running" }
    expect(await actions.createProject(null, form("ghp_x"))).toEqual({ ok: false, error: "tailnetDomainUnreadable", detail: "tailscale status: tailscaled is not running" })
    expect(state.tailnetDomains).toEqual([])
    expect(state.incusCalls).toEqual([])
    expect(provisionSteps).not.toHaveBeenCalled()
    state.instances = [{ name: "alpha", config: { "user.repo": "octocat/alpha" } }]
    expect(await actions.resumeProvision("alpha")).toEqual({ ok: false, error: "tailnetDomainUnreadable", detail: "tailscale status: tailscaled is not running" })
    expect(provisionSteps).not.toHaveBeenCalled()
  })

  it("keeps the prefix and the name within 63 characters, the limit following the prefix of the installation", async () => {
    signIn()
    state.incusOpen = true
    state.prefix = { prefix: "a-thirty-two-character-prefix-x-" }
    const data = form("ghp_x")
    data.set("repo", `octocat/${"a".repeat(32)}`)
    expect(await actions.createProject(null, data)).toEqual({ ok: false, error: "nameInvalid", detail: "a".repeat(32), values: { max: "31" } })
    data.set("repo", `octocat/${"a".repeat(31)}`)
    expect(await redirectTarget(actions.createProject(null, data))).toBe(`/projects/${"a".repeat(31)}?tab=operations`)
    expect(vi.mocked(provisionSteps).mock.calls[0][3]).toMatchObject({ hostname: `a-thirty-two-character-prefix-x-${"a".repeat(31)}` })
  })

  it("refuses to create a project while the prefix of the Tailscale names is unreadable, before reaching Incus", async () => {
    signIn()
    state.incusOpen = true
    state.prefix = { error: "/etc/worker/site/projects.env: missing PROJECT_HOSTNAME_PREFIX" }
    expect(await actions.createProject(null, form("ghp_x"))).toEqual({ ok: false, error: "prefixUnreadable", detail: "/etc/worker/site/projects.env: missing PROJECT_HOSTNAME_PREFIX" })
    expect(state.incusCalls).toEqual([])
    expect(provisionSteps).not.toHaveBeenCalled()
  })

  it("names the project after the repository", async () => {
    signIn()
    state.incusOpen = true
    const data = form("ghp_x")
    data.set("repo", "my-org/My_App.web")
    expect(await redirectTarget(actions.createProject(null, data))).toBe("/projects/my-app-web?tab=operations")
  })

  it.each([["https://github.com/my-org/Code_Url.git", "code-url"], ["https://github.com/my-org/Browser_Url", "browser-url"]])("reads the repository from its GitHub URL %s", async (url, name) => {
    signIn()
    state.incusOpen = true
    const data = form("ghp_x")
    data.set("repo", url)
    expect(await redirectTarget(actions.createProject(null, data))).toBe(`/projects/${name}?tab=operations`)
    expect(vi.mocked(provisionSteps).mock.calls[0][2]).toBe(url.replace("https://github.com/", "").replace(/\.git$/, ""))
  })

  it("refuses a computed name that is not valid, showing it, without renaming", async () => {
    signIn()
    const data = form("ghp_x")
    data.set("repo", "my-org/2fa")
    expect(await actions.createProject(null, data)).toEqual({ ok: false, error: "nameInvalid", detail: "2fa", values: { max: "58" } })
    expect(state.incusCalls).toEqual([])
  })

  it.each([
    ["my-org/Admin", "nameReserved", "admin"],
    ["my-org/langfuse-tools", "nameLangfuse", "langfuse-tools"],
  ])("refuses %s before touching Incus", async (repo, error, name) => {
    signIn()
    const data = form("ghp_x")
    data.set("repo", repo)
    expect(await actions.createProject(null, data)).toEqual({ ok: false, error, detail: name })
    expect(state.incusCalls).toEqual([])
  })

  it("refuses a name whose Langfuse environment another project already uses", async () => {
    signIn()
    state.incusOpen = true
    state.instances = [{ name: `${"a".repeat(40)}-one`, config: {} }]
    const data = form("ghp_x")
    data.set("repo", `o/${"a".repeat(40)}-two`)
    expect(await actions.createProject(null, data)).toEqual({ ok: false, error: "nameLangfuseCollision", detail: `${"a".repeat(40)}-two`, values: { other: `${"a".repeat(40)}-one` } })
    expect(provisionSteps).not.toHaveBeenCalled()
  })

  it("asks for a differentiating text only when an active project already has the computed name, whatever its case", async () => {
    signIn()
    state.incusOpen = true
    state.instances = [{ name: "ALPHA", config: {} }, { name: "alpha-test", config: {} }]
    expect(await actions.createProject(null, form("ghp_x"))).toEqual({ ok: false, error: "suffixRequired", detail: "alpha" })
    expect(await actions.createProject(null, form("ghp_x", "Test"))).toEqual({ ok: false, error: "suffixInvalid", detail: "alpha-Test" })
    expect(await actions.createProject(null, form("ghp_x", "test"))).toEqual({ ok: false, error: "nameTaken", detail: "alpha-test" })
    expect(provisionSteps).not.toHaveBeenCalled()
    expect(await redirectTarget(actions.createProject(null, form("ghp_x", "pour-s-amuser")))).toBe("/projects/alpha-pour-s-amuser?tab=operations")
    expect(vi.mocked(provisionSteps).mock.calls[0][1]).toBe("alpha-pour-s-amuser")
  })

  it("refuses a differentiating text no active project calls for", async () => {
    signIn()
    state.incusOpen = true
    state.instances = []
    expect(await actions.createProject(null, form("ghp_x", "test"))).toEqual({ ok: false, error: "suffixUnexpected", detail: "alpha" })
    expect(provisionSteps).not.toHaveBeenCalled()
  })

  it("rejects a token with whitespace without echoing it", async () => {
    signIn()
    const result = await actions.createProject(null, form("ghp bad"))
    expect(result).toEqual({ ok: false, error: "tokenInvalid" })
    expect(JSON.stringify(result)).not.toContain("ghp")
  })
})

describe("server actions with a session", () => {
  it("turn an Incus failure into a translated error", async () => {
    state.cookies.set(SESSION_COOKIE, createSessionToken(deriveSessionKey(APP_ENV.SESSION_SECRET, APP_ENV.ADMIN_PASSWORD_HASH), Date.now()))
    expect(await actions.deleteProject("alpha", "alpha")).toEqual({ ok: false, error: "incusFailed", detail: "Incus reached through getInstance" })
    expect(state.incusCalls).toEqual(["getInstance"])
  })
})

describe("login", () => {
  it("refuses without the Tailscale identity and never verifies", async () => {
    state.login = null
    expect(await actions.login(null, passwordForm())).toEqual({ ok: false, error: "forbidden" })
    expect(verify).not.toHaveBeenCalled()
  })

  it("counts an attempt before verifying, so parallel attempts cannot exceed the limit", async () => {
    const pending: ((ok: boolean) => void)[] = []
    verify.mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
    const attempts = Array.from({ length: 12 }, () => actions.login(null, passwordForm()))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(verify).toHaveBeenCalledTimes(5)
    pending.forEach((resolve) => resolve(false))
    const errors = (await Promise.all(attempts)).map((result) => (result.ok ? "ok" : result.error))
    expect(errors.filter((error) => error === "invalidPassword")).toHaveLength(5)
    expect(errors.filter((error) => error === "rateLimited")).toHaveLength(7)
  })

  it("does not verify at all once blocked", async () => {
    verify.mockResolvedValue(false)
    for (let i = 0; i < 5; i++) expect(await actions.login(null, passwordForm())).toEqual({ ok: false, error: "invalidPassword" })
    verify.mockClear()
    expect(await actions.login(null, passwordForm())).toEqual({ ok: false, error: "rateLimited", values: { minutes: String(LOGIN_BLOCK_MINUTES) } })
    expect(verify).not.toHaveBeenCalled()
  })

  it("opens a session on the right password", async () => {
    verify.mockResolvedValue(true)
    expect(await redirectTarget(actions.login(null, passwordForm()))).toBe("/")
    expect(verify).toHaveBeenCalledWith(APP_ENV.ADMIN_PASSWORD_HASH, "some password")
    expect(state.cookies.get(SESSION_COOKIE)).toMatch(/^\d+\.[\w-]+\.[\w-]+$/)
  })

  it("ends the session on logout", async () => {
    state.cookies.set(SESSION_COOKIE, createSessionToken(deriveSessionKey(APP_ENV.SESSION_SECRET, APP_ENV.ADMIN_PASSWORD_HASH), Date.now()))
    expect(await redirectTarget(actions.logout())).toBe("/login")
    expect(state.cookies.has(SESSION_COOKIE)).toBe(false)
  })
})

describe("Happier relay of admin", () => {
  const signIn = () => state.cookies.set(SESSION_COOKIE, createSessionToken(deriveSessionKey(APP_ENV.SESSION_SECRET, APP_ENV.ADMIN_PASSWORD_HASH), Date.now()))

  it("refuses an update or a pairing explicitly while the relay of admin is unreadable, before starting anything", async () => {
    signIn()
    state.incusOpen = true
    state.instances = [{ name: "alpha", config: { "user.repo": "o/alpha" } }]
    state.relay = { error: `${RELAY_FILE}: missing the relay URL` }
    for (const result of [await actions.startUpdate("alpha", "agents"), await actions.startUpdate("alpha", "full"), await actions.startHappierPair("alpha")]) {
      expect(result).toEqual({ ok: false, error: "relayUnreadable", detail: state.relay.error })
    }
    expect(new Set(state.incusCalls)).toEqual(new Set(["getInstance"]))
  })
})
