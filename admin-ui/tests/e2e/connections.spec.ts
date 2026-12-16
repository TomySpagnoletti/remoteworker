import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import fr from "../../messages/fr.json" with { type: "json" }
import { E2E_CLI_CONFIG, E2E_HISTORY_DIR, E2E_PASSWORD } from "../support/e2e"
import { approve, installCliStubs, STUB_STATE } from "../support/cli-stubs"
import { testIncus } from "../support/incus"
import { removeThrowaways, throwawayName, throwawayProject } from "../support/throwaway"
import { settle } from "../support/jobs"
import { happierRelay, TEMPLATE_IMAGE } from "@/lib/site"
import { JobRegistry } from "@/lib/jobs/registry"
import { GWS_CLIENT_FILE, PROJECT_PROFILES, waitTailscaled } from "@/lib/worker/commands"
import { fullUpdateSteps } from "@/lib/worker/pipelines"
import { workerReleases } from "@/lib/worker/releases"

const NAME = throwawayName()
const incus = testIncus()
const WORKER = join(import.meta.dirname, "../../worker-scripts/worker")
const SHOTS = join(import.meta.dirname, "../../test-results/screenshots")
const CLIS = ["gh", "vercel", "supabase", "m365", "gws", "twg"] as const
const GWS_PORT = 40000 + Math.floor(Math.random() * 20000)

test.describe.configure({ mode: "serial" })

test.afterAll(async () => {
  await removeThrowaways(incus)
})

async function login(page: Page) {
  await page.goto("/login")
  await page.getByLabel(fr.login.password).fill(E2E_PASSWORD)
  await page.getByRole("button", { name: fr.login.submit }).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
}

async function shoot(page: Page, name: string) {
  for (const [viewport, size] of [["desktop", { width: 1280, height: 800 }], ["mobile", { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(size)
    await page.screenshot({ path: join(SHOTS, `${viewport}-${name}.png`), fullPage: true, animations: "disabled" })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} scrolls sideways at ${viewport} width`).toBe(0)
  }
  await page.setViewportSize({ width: 1280, height: 720 })
}

const state = (page: Page, cli: (typeof CLIS)[number]) => page.getByTestId(`cli-${cli}`).locator("[data-state]").first()

test("connects Vercel, Supabase, Microsoft 365, Google Workspace and TWG from the Connections tab, secrets on standard input only", async ({ page }) => {
  test.setTimeout(60 * 60_000)
  await incus.createFromImage(NAME, TEMPLATE_IMAGE, PROJECT_PROFILES, throwawayProject(NAME, `octocat/${NAME}`))
  await incus.changeState(NAME, "start")
  expect((await incus.run(NAME, waitTailscaled)).exitCode).toBe(0)
  await incus.writeFile(NAME, "/usr/local/sbin/worker", await readFile(WORKER, "utf8"), { uid: 0, gid: 0, mode: "0755" })
  const relay = await happierRelay()
  if ("error" in relay) throw new Error(relay.error)
  const registry = new JobRegistry()
  const update = await settle(registry, registry.start("fullUpdate", NAME, fullUpdateSteps(incus, NAME, { releases: workerReleases(WORKER, ""), githubToken: "", relay: relay.relay })))
  expect(update.state, `${JSON.stringify(update.steps)}\n${update.output.slice(-3000)}`).toBe("done")

  await login(page)
  await page.goto(`/projects/${NAME}?tab=connections`)
  await expect(page.getByRole("heading", { name: fr.clis.title })).toBeVisible()
  for (const cli of CLIS) await expect(state(page, cli), `${cli} as reported by its real CLI`).toHaveAttribute("data-state", "out")
  await expect(page.getByTestId("cli-config-missing")).toHaveCount(0)
  await shoot(page, "connections-clis")

  const refusedGithub = `github_pat_${randomBytes(30).toString("hex")}`
  await page.getByTestId("cli-gh").getByRole("button", { name: `${fr.agents.login} ${fr.clis.gh}` }).click()
  await page.getByTestId("cli-gh").getByLabel(fr.token.label).fill(refusedGithub)
  await page.getByTestId("cli-gh").getByRole("button", { name: fr.token.test }).click()
  await expect(page.getByTestId("cli-gh").getByTestId("token-results").locator('[data-check="identity"]')).toHaveAttribute("data-state", "failed")
  await shoot(page, "connections-github-token")
  await page.getByTestId("cli-gh").getByRole("button", { name: fr.clis.send }).click()
  const githubRefused = page.getByTestId("job-githubLogin").first()
  await expect(githubRefused).toHaveAttribute("data-state", "failed", { timeout: 60_000 })
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
  await expect(githubRefused.locator('[data-step="login"]')).toBeVisible()
  await expect(githubRefused.locator('[data-step="login"]')).toContainText("HTTP 401")

  await installCliStubs(incus, NAME, GWS_PORT)

  const github = `github_pat_${randomBytes(30).toString("hex")}`
  await page.reload()
  await page.getByTestId("tab-connections").click()
  await page.getByTestId("cli-gh").getByRole("button", { name: `${fr.agents.login} ${fr.clis.gh}` }).click()
  await page.getByTestId("cli-gh").getByLabel(fr.token.label).fill(github)
  await page.getByTestId("cli-gh").getByRole("button", { name: fr.clis.send }).click()
  await expect(page.getByTestId("job-githubLogin").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 })
  await expect(page.getByTestId("tab-connections")).toHaveAttribute("data-state", "active")

  await page.getByTestId("tab-connections").click()
  await page.getByTestId("cli-vercel").getByRole("button", { name: new RegExp(`^${fr.agents.login}`) }).click()
  const vercel = page.getByTestId("job-vercelLogin")
  await expect(vercel.getByTestId("job-url")).toHaveText("https://vercel.com/oauth/device?user_code=STUB-CODE")
  await expect(vercel.getByTestId("job-code")).toHaveText("STUB-CODE")
  await approve(incus, NAME, "vercel")
  await expect(vercel).toHaveAttribute("data-state", "done", { timeout: 60_000 })

  await page.getByTestId("tab-connections").click()
  await page.getByTestId("cli-m365").getByRole("button", { name: new RegExp(`^${fr.agents.login}`) }).click()
  const m365 = page.getByTestId("job-m365Login")
  await expect(m365.getByTestId("job-url")).toHaveText("https://login.microsoft.com/device")
  await expect(m365.getByTestId("job-code")).toHaveText("STUBCODE9")
  await approve(incus, NAME, "m365")
  await expect(m365).toHaveAttribute("data-state", "done", { timeout: 60_000 })

  await page.getByTestId("tab-connections").click()
  await page.getByTestId("cli-twg").getByRole("button", { name: new RegExp(`^${fr.agents.login}`) }).click()
  const twg = page.getByTestId("job-twgLogin")
  await expect(twg.getByTestId("job-url")).toHaveText("https://auth.atlassian.com/oauth/activate?user_code=STUB-0001")
  await expect(twg.getByTestId("job-code")).toHaveText("STUB-0001")
  await approve(incus, NAME, "twg")
  await expect(twg).toHaveAttribute("data-state", "done", { timeout: 60_000 })

  const rejected = `bad${randomBytes(20).toString("hex")}`
  await page.getByTestId("tab-connections").click()
  await page.getByTestId("cli-supabase").getByRole("button", { name: new RegExp(`^${fr.agents.login}`) }).click()
  await page.getByLabel(fr.clis.supabaseToken).fill(rejected)
  await page.getByTestId("cli-supabase").getByRole("button", { name: fr.clis.send }).click()
  const refused = page.getByTestId("job-supabaseLogin").first()
  await expect(refused).toHaveAttribute("data-state", "failed", { timeout: 60_000 })
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
  await expect(refused.locator('[data-step="login"]')).toBeVisible()
  await expect(refused.locator('[data-step="login"]')).toContainText("access token is invalid or has expired")
  expect(await incus.readFile(NAME, `${STUB_STATE}/supabase-token`)).toBeNull()
  await page.reload()
  await page.getByTestId("tab-connections").click()
  await expect(state(page, "supabase")).toHaveAttribute("data-state", "out")

  const token = `sbp_${randomBytes(20).toString("hex")}`
  await page.getByTestId("tab-connections").click()
  await page.getByTestId("cli-supabase").getByRole("button", { name: new RegExp(`^${fr.agents.login}`) }).click()
  await page.getByLabel(fr.clis.supabaseToken).fill(token)
  await shoot(page, "connections-supabase-token")
  await page.getByTestId("cli-supabase").getByRole("button", { name: fr.clis.send }).click()
  await expect(page.getByTestId("job-supabaseLogin").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 })

  await page.getByTestId("tab-connections").click()
  await page.getByTestId("cli-gws").getByRole("button", { name: new RegExp(`^${fr.agents.login}`) }).click()
  const gws = page.getByTestId("job-gwsLogin")
  await expect(gws.getByTestId("job-url")).toContainText(`redirect_uri=http://localhost:${GWS_PORT}`)
  await expect(gws.getByTestId("job-url")).toContainText(`client_id=${E2E_CLI_CONFIG.GOOGLE_OAUTH_CLIENT_ID}`)
  await expect(gws.getByTestId("job-redirect-hint")).toHaveText(fr.jobs.redirectHint)
  await shoot(page, "connections-gws-redirect")
  const input = gws.getByLabel(fr.jobs.redirectInput)
  await input.fill(`http://localhost:${GWS_PORT + 1}/?code=wrong-port`)
  await gws.getByRole("button", { name: fr.jobs.send }).click()
  await expect(gws).toHaveAttribute("data-state", "failed", { timeout: 30_000 })
  await expect(gws.locator('[data-step="login"]')).toContainText(fr.jobs.error.redirectInvalid.split(" :")[0])
  await page.reload()
  await page.getByTestId("tab-connections").click()
  await page.getByTestId("cli-gws").getByRole("button", { name: new RegExp(`^${fr.agents.login}`) }).click()
  const retry = page.getByTestId("job-gwsLogin").first()
  await expect(retry.getByTestId("job-url")).toContainText(`redirect_uri=http://localhost:${GWS_PORT}`)
  const code = `4/0Ae2e${randomBytes(12).toString("hex")}`
  await retry.getByLabel(fr.jobs.redirectInput).fill(`http://localhost:${GWS_PORT}/?code=${code}&scope=openid`)
  await retry.getByRole("button", { name: fr.jobs.send }).click()
  await expect(retry).toHaveAttribute("data-state", "done", { timeout: 60_000 })

  await page.reload()
  await page.getByTestId("tab-connections").click()
  for (const cli of CLIS) await expect(state(page, cli), cli).toHaveAttribute("data-state", "in")
  await shoot(page, "connections-clis-connected")

  expect(await incus.readFile(NAME, `${STUB_STATE}/supabase-token`)).toBe(token)
  expect(await incus.readFile(NAME, `${STUB_STATE}/gws-callback`)).toBe(`/?code=${code}&scope=openid`)
  const argv = (await incus.readFile(NAME, `${STUB_STATE}/argv`))!
  expect(argv).toContain(`m365 login --authType deviceCode --appId ${E2E_CLI_CONFIG.M365_CLIENT_ID} --tenant ${E2E_CLI_CONFIG.M365_TENANT_ID}`)
  const client = JSON.parse((await incus.readFile(NAME, GWS_CLIENT_FILE))!) as { installed: Record<string, unknown> }
  expect(client.installed).toMatchObject({ client_id: E2E_CLI_CONFIG.GOOGLE_OAUTH_CLIENT_ID, project_id: E2E_CLI_CONFIG.GOOGLE_OAUTH_PROJECT_ID, client_secret: E2E_CLI_CONFIG.GOOGLE_OAUTH_CLIENT_SECRET })
  expect((await incus.run(NAME, { argv: ["stat", "-c", "%U:%G %a", GWS_CLIENT_FILE, "/home/dev/.config/gws"] })).stdout).toBe("dev:dev 600\ndev:dev 700\n")

  const history = await readFile(join(E2E_HISTORY_DIR, `${NAME}.jsonl`), "utf8")
  const html = await page.content()
  expect(await incus.readFile(NAME, `${STUB_STATE}/gh-token`)).toBe(github)
  for (const secret of [refusedGithub, github, rejected, token, code, E2E_CLI_CONFIG.GOOGLE_OAUTH_CLIENT_SECRET]) {
    expect(argv).not.toContain(secret)
    expect(history).not.toContain(secret)
    expect(html).not.toContain(secret)
  }
  expect(history).not.toContain("STUB-CODE")
  expect(history).not.toContain("STUBCODE9")
  expect(history).not.toContain("STUB-0001")
  expect(history).not.toContain(`localhost:${GWS_PORT}`)
  expect(history.trim().split("\n").map((line) => (JSON.parse(line) as { kind: string; state: string }).kind)).toEqual(["githubLogin", "githubLogin", "vercelLogin", "m365Login", "twgLogin", "supabaseLogin", "supabaseLogin", "gwsLogin", "gwsLogin"])
})
