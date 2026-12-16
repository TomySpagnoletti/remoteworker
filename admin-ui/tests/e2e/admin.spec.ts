import { randomBytes } from "node:crypto"
import { hostname } from "node:os"
import { expect, test, type Page } from "@playwright/test"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { E2E_HISTORY_DIR, E2E_OTLP_FILE, E2E_PASSWORD, E2E_PORT, E2E_SERVER_LOG, E2E_TAILSCALE_FILE } from "../support/e2e"
import { readKeyRequests } from "../support/fake-tailscale"
import { TAILSCALE_AUTH_ERROR } from "../support/tailscale-auth-error"
import { AUTH_KEY_REQUEST } from "@/lib/tailscale"
import { installHappierStub } from "../support/happier-stub"
import { sessionCookie } from "../support/http"
import { expectHeaderChipsApart } from "../support/project-header"
import { WORKER_LOCK } from "../support/worker-lock"
import { createFormatter, createTranslator } from "next-intl"
import { mechanism, parseAutomation } from "@/lib/automation"
import { parseBackupSummary } from "@/lib/backups"
import { backupMessageText, knownMessage } from "@/components/backup-message"
import { describeSchedule } from "@/lib/schedule-text"
import { mechanismKey } from "@/components/automation"
import { parseInstallationZone } from "@/lib/installation-zone"
import { UNKNOWN_ZONE } from "@/lib/when"
import { adminServices, adminServiceUrl, AUTOMATION_FILE, happierRelay, BACKUP_SUMMARY_FILE, INTEGRITY_STATUS_FILE, REFRESH_STATUS_FILE, RETRY_STATUS_FILE, tailnetDomain } from "@/lib/site"
import { startRemoteControl, VNC_WS_PATH, writeRemoteControlUnit } from "@/lib/worker/commands"
import { isProject, projectLimit } from "@/lib/worker/projects"
import { testIncus } from "../support/incus"
import { removeCreatedProjects, removeThrowaways, THROWAWAY_CONFIG, throwawayName } from "../support/throwaway"

const NAME = throwawayName()
const REPO = `octocat/${NAME.toUpperCase().replace("-", "_")}`
const SECOND = `${NAME}-deux`
const incus = testIncus()

test.describe.configure({ mode: "serial" })

test.afterAll(async () => {
  await removeCreatedProjects(incus, { [NAME]: REPO, [SECOND]: `octocat/${NAME}` })
  await removeThrowaways(incus)
})

async function login(page: Page) {
  await page.goto("/login")
  await page.getByLabel(fr.login.password).fill(E2E_PASSWORD)
  await page.getByRole("button", { name: fr.login.submit }).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
}

const step = (job: ReturnType<Page["getByTestId"]>, id: string) => job.locator(`[data-step="${id}"]`)

function createdAndDeletedKeys(): string[] {
  const requests = readKeyRequests(E2E_TAILSCALE_FILE)
  expect(requests.map(({ method }) => method)).toEqual(requests.flatMap((_, index) => (index % 2 === 0 ? ["POST", "DELETE"] : [])))
  return requests.flatMap((request, index) => {
    if (index % 2 === 1) return []
    expect(request).toMatchObject({ path: "/api/v2/tailnet/-/keys" })
    expect(request.body).toEqual(AUTH_KEY_REQUEST)
    expect(requests[index + 1].path).toBe(`/api/v2/tailnet/-/keys/${request.issued!.id}`)
    return [request.issued!.key]
  })
}

async function expectNoKeyOutsideStdin(keys: string[], container: string) {
  const patterns = keys.flatMap((key) => ["-e", key]).join(" ")
  expect((await incus.run(container, { argv: ["sh", "-c", `grep -rsl ${patterns} /home/dev /root /etc /var/lib/tailscale /var/log; journalctl -q --no-pager -o cat | grep -cF ${patterns}; true`] })).stdout).toBe("0\n")
  expect(JSON.stringify(await incus.getInstance(container))).not.toMatch(new RegExp(keys.join("|")))
  const history = await Promise.all((await readdir(E2E_HISTORY_DIR, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => readFile(join(entry.parentPath, entry.name), "utf8")))
  for (const text of [...history, await readFile(E2E_SERVER_LOG, "utf8")]) for (const key of keys) expect(text.includes(key), "a single-use auth key in the history or the server log").toBe(false)
}

const displayZone = async () => {
  const zone = parseInstallationZone(await readFile(AUTOMATION_FILE, "utf8"))
  return "zone" in zone ? zone.zone : UNKNOWN_ZONE
}

const scheduleInFrench = (schedule: Parameters<typeof describeSchedule>[0], zone: string) => describeSchedule(schedule, createTranslator({ locale: "fr", messages: fr, namespace: "automation.schedule" }), createFormatter({ locale: "fr", timeZone: zone }), zone)

test("refuses any request without the Tailscale identity", async ({ browser }) => {
  const context = await browser.newContext({ extraHTTPHeaders: {} })
  const anonymous = await context.request.get(`http://127.0.0.1:${E2E_PORT}/login`)
  expect(anonymous.status()).toBe(403)
  expect((await context.request.get(`http://127.0.0.1:${E2E_PORT}/`, { headers: { "Tailscale-User-Login": "intruder@example.com" }, maxRedirects: 0 })).status()).toBe(403)
  await context.close()
})

test("links the admin services of the installation, shows the version and a not-found page", async ({ page }) => {
  await login(page)
  const names = await adminServices()
  if ("error" in names) throw new Error(names.error)
  const tailnet = await tailnetDomain()
  if ("error" in tailnet) throw new Error(tailnet.error)
  const { domain } = tailnet
  for (const [label, href] of [
    [fr.services.signoz, adminServiceUrl(domain, names.services, "signoz")],
    [fr.services.langfuse, adminServiceUrl(domain, names.services, "langfuse")],
  ]) {
    await expect(page.getByRole("link", { name: label, exact: true })).toHaveAttribute("href", href)
  }
  await expect(page.getByRole("link", { name: "Happier", exact: true })).toHaveCount(0)
  await expect(page.getByTestId("app-version")).toHaveText(`v${(await readFile(join(import.meta.dirname, "../../VERSION"), "utf8")).trim()}`)
  await page.goto("/projects/no-such-project")
  await expect(page.getByRole("heading", { level: 1, name: fr.notFound.title })).toBeVisible()
  await expect(page.getByRole("link", { name: fr.nav.projects, exact: true })).toBeVisible()
})

test("redirects to login and rejects a wrong password", async ({ page, request }) => {
  expect((await request.get("/api/jobs/00000000-0000-4000-8000-000000000000")).status()).toBe(401)
  await page.goto("/")
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole("heading", { level: 1, name: fr.app.title })).toBeVisible()
  await page.getByLabel(fr.login.password).fill("wrong password")
  await page.getByRole("button", { name: fr.login.submit }).click()
  await expect(page.getByTestId("login-error")).toHaveText(fr.errors.invalidPassword)
  await expect(page.getByLabel(fr.login.password)).toHaveAttribute("aria-invalid", "true")
})

test("speaks the browser language on a first visit, English for any language outside French and English", async ({ browser }) => {
  for (const [locale, catalog] of [
    ["fr-FR", fr],
    ["en-US", en],
    ["de-DE", en],
  ] as const) {
    const context = await browser.newContext({ locale })
    const page = await context.newPage()
    await page.goto("/login")
    await expect(page.getByRole("heading", { level: 1, name: "RemoteWorker" })).toBeVisible()
    await expect(page.getByLabel(catalog.login.password)).toBeVisible()
    await expect(page.locator("html")).toHaveAttribute("lang", catalog === fr ? "fr" : "en")
    await context.close()
  }
})

test("switches language and theme from the header menu, marks the current page", async ({ page }) => {
  await login(page)
  await expect(page.getByRole("link", { name: fr.nav.projects, exact: true })).toHaveAttribute("aria-current", "page")
  await page.getByRole("button", { name: fr.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: en.locales.en }).click()
  await expect(page.getByRole("heading", { level: 1, name: en.projects.title })).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await page.reload()
  await expect(page.getByRole("heading", { level: 1, name: en.projects.title })).toBeVisible()
  await page.getByRole("button", { name: en.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: en.theme.dark }).click()
  await expect(page.locator("html")).toHaveClass(/dark/)
  await page.getByRole("button", { name: en.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: en.theme.light }).click()
  await page.getByRole("button", { name: en.nav.menu }).click()
  await page.getByRole("menuitemradio", { name: fr.locales.fr }).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
})

test("shows the backups of the system and of every container, read-only, from the summary of worker-backup", async ({ page }) => {
  const summary = parseBackupSummary(await readFile(BACKUP_SUMMARY_FILE, "utf8"))
  const automation = parseAutomation(await readFile(AUTOMATION_FILE, "utf8"))
  const t = createTranslator({ locale: "fr", messages: fr, namespace: "backups" })
  const format = createFormatter({ locale: "fr" })
  await login(page)
  await page.getByRole("link", { name: fr.nav.backups, exact: true }).click()
  await expect(page).toHaveURL(/\/backups$/)
  await expect(page.getByRole("heading", { level: 1, name: fr.backups.title })).toBeVisible()
  for (const mode of ["weekly", "nightly"] as const) {
    const section = page.getByTestId(`backup-mode-${mode}`)
    await expect(section.getByRole("heading", { name: fr.backups.modes[mode] })).toBeVisible()
    const { latest, committed } = summary.modes[mode]
    if (latest !== null) await expect(section.getByTestId("backup-outcome")).toHaveText(fr.backups.outcome[latest.outcome])
    const expected = mechanism(automation, `backup-${mode}`)!
    const status = section.getByTestId(`backup-schedule-${mode}`).getByTestId(`mechanism-backup-${mode}`)
    await expect(status).toContainText(fr.automation.mechanism[`backup-${mode}`].title)
    if (!("error" in expected)) await expect(status.getByTestId("mechanism-schedule")).toHaveText(scheduleInFrench(expected.schedule, await displayZone()))
    await expect(status.getByTestId("verdict")).toHaveAttribute("data-tone", /^(ok|neutral|attention|danger)$/)
    for (const element of committed?.elements ?? []) {
      const row = section.getByTestId(`backup-element-${element.element}`)
      await expect(row.getByTestId("backup-state")).toHaveText(fr.backups.state[element.state])
      for (const reason of element.reasons) await expect(row.getByTestId("backup-reasons")).toContainText(backupMessageText(reason, t, format))
    }
    const uncommitted = latest === null || latest.run === committed?.run ? [] : latest.elements.flatMap((element) => element.reasons)
    for (const failure of [...(latest?.failures ?? []), ...uncommitted]) await expect(section.getByTestId("backup-failures")).toContainText(backupMessageText(failure, t, format))
  }
  const messages = [...Object.values(summary.modes).flatMap(({ latest, committed }) => [latest, committed]).flatMap((run) => (run === null ? [] : [...run.failures, ...run.elements.flatMap((element) => element.reasons)])), ...Object.values(summary.integrity).flatMap((check) => (check === null ? [] : [check]))]
  for (const message of messages) expect(knownMessage(message), `${message.code} ${JSON.stringify(message.args)} matches MESSAGES of worker-backup-helper`).toBe(true)
  const integrity = page.getByTestId("backup-integrity")
  for (const [key, check] of [["structure", summary.integrity.structure], ["restore", summary.integrity.restore], ["remoteHash", summary.integrity.remote_hash]] as const) await expect(integrity.getByTestId(`backup-integrity-${key}`)).toContainText(check === null ? fr.backups.neverChecked : backupMessageText(check, t, format))
  await expect(page.locator("main").getByRole("button")).toHaveCount(0)
})

test("creates a project, handles logins and CLAUDE.md, deletes it while an update runs", async ({ page }) => {
  const token = `ghp_e2e${randomBytes(16).toString("hex")}`
  await login(page)
  await expect(page.getByTestId("project-template")).toHaveCount(0)
  await expect(page.getByTestId("project-admin")).toHaveCount(0)

  await page.getByRole("link", { name: fr.nav.newProject }).first().click()
  await expect(page.getByRole("heading", { level: 1, name: fr.create.title })).toBeVisible()
  const repo = page.getByLabel(fr.create.repo)
  const computed = page.getByTestId("computed-name")
  await expect(repo).toBeFocused()
  await expect(page.getByLabel("Nom", { exact: true })).toHaveCount(0)
  await repo.fill("octocat/2FA_app")
  await expect(computed).toHaveAttribute("data-valid", "false")
  await expect(computed).toContainText("2fa-app")
  await page.getByLabel(fr.token.label).fill(token)
  await page.getByRole("button", { name: fr.create.submit }).click()
  await expect(page.locator("#repo-error")).toContainText("2fa-app")
  await expect(repo).toHaveAttribute("aria-invalid", "true")
  await repo.fill("octocat/Admin")
  await expect(computed).toHaveAttribute("data-valid", "false")
  await expect(computed).toHaveText(fr.errors.nameReserved.replace("{name}", "admin"))
  await repo.fill("octocat/langfuse-tools")
  await expect(computed).toHaveText(fr.errors.nameLangfuse.replace("{name}", "langfuse-tools"))

  await repo.fill(REPO)
  await expect(computed).toHaveText(fr.create.computedName.replace("<code>{name}</code>", NAME))
  await page.getByLabel(fr.token.label).fill("")
  await page.getByRole("button", { name: fr.create.submit }).click()
  await expect(page.locator("#githubToken-error")).toHaveText(fr.errors.tokenInvalid)
  await expect(page.getByLabel(fr.token.label)).toHaveAttribute("aria-invalid", "true")
  expect(await incus.getInstance(NAME)).toBeNull()

  const stale = await page.context().newPage()
  await stale.goto("/projects/new")
  await stale.getByLabel(fr.create.repo).fill(`https://github.com/octocat/${NAME}.git`)
  await expect(stale.getByTestId("computed-name")).toHaveAttribute("data-valid", "true")
  await page.getByLabel(fr.token.label).fill(token)
  const fineGrained = new URL((await page.getByTestId("token-fine-grained-link").getAttribute("href"))!)
  expect(`${fineGrained.origin}${fineGrained.pathname}`).toBe("https://github.com/settings/personal-access-tokens/new")
  expect(Object.fromEntries(fineGrained.searchParams)).toEqual({ name: `worker-${NAME}`, description: `Worker project ${NAME} (${REPO})`, target_name: "octocat", expires_in: "90", contents: "write", pull_requests: "write", workflows: "write" })
  const classic = new URL((await page.getByTestId("token-classic-link").getAttribute("href"))!)
  expect(Object.fromEntries(classic.searchParams)).toEqual({ scopes: "repo,read:org,workflow", description: `worker-${NAME}` })
  await page.getByRole("button", { name: fr.token.test }).click()
  const tokenResults = page.getByTestId("token-results")
  await expect(tokenResults.locator('[data-check="kind"]')).toHaveAttribute("data-state", "ok")
  await expect(tokenResults.locator('[data-check="identity"]')).toHaveText(fr.token.check.identity.failed.replace("{status}", "401"))
  await expect(tokenResults.locator("[data-check]")).toHaveCount(2)
  await page.getByRole("button", { name: fr.create.submit }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=operations$`))
  const setup = page.getByTestId("job-provision")
  await expect(step(setup, "create")).toHaveAttribute("data-state", "done", { timeout: 120000 })
  await incus.setConfig(NAME, THROWAWAY_CONFIG)
  await expect(setup).toHaveAttribute("data-state", "failed", { timeout: 240000 })
  for (const [id, state] of [
    ["create", "done"],
    ["start", "done"],
    ["waitTailscaled", "done"],
    ["tailscale", "failed"],
    ["hostKey", "skipped"],
    ["github", "failed"],
    ["clone", "skipped"],
  ]) {
    await expect(step(setup, id)).toHaveAttribute("data-state", state)
  }
  await expect(step(setup, "github")).toContainText(fr.jobs.error.commandFailed.replace("{code}", ""))
  await expect(step(setup, "tailscale")).toContainText(fr.jobs.error.commandFailed.replace("{code}", ""))
  const firstKeys = createdAndDeletedKeys()
  expect(firstKeys).toHaveLength(1)
  await expect(page.getByTestId("job-known-hosts")).toHaveCount(0)
  await incus.writeFile(NAME, "/usr/local/sbin/worker", await readFile(join(import.meta.dirname, "../../worker-scripts/worker"), "utf8"), { uid: 0, gid: 0, mode: "0755" })
  await expect(setup).not.toContainText("Failed to connect to bus")
  await setup.getByText(fr.jobs.output, { exact: true }).click()
  expect(await page.content()).not.toContain(token)
  await expect(setup.locator("pre")).toContainText(TAILSCALE_AUTH_ERROR)
  expect(await page.content()).not.toContain(firstKeys[0])
  await expectNoKeyOutsideStdin(firstKeys, NAME)
  const projectPage = await page.request.get(`/projects/${NAME}`, { headers: await sessionCookie(page.context()), maxRedirects: 0 })
  expect(projectPage.status()).toBe(200)
  expect(JSON.stringify(await projectPage.text())).not.toContain(token)
  expect(JSON.stringify(await incus.getInstance(NAME))).not.toContain(token)
  expect((await incus.run(NAME, { argv: ["sh", "-c", `grep -rsl ${token} /home/dev /root /etc; true`] })).stdout).toBe("")
  expect((await incus.getInstance(NAME))?.config["user.worker-refresh"]).toBe("skip")

  const staleSuffix = stale.getByTestId("suffix-field")
  await expect(staleSuffix).toHaveCount(0)
  await stale.getByLabel(fr.token.label).fill(token)
  await stale.getByRole("button", { name: fr.create.submit }).click()
  await expect(staleSuffix).toBeVisible()
  await expect(staleSuffix).toContainText(NAME)
  await expect(stale.locator("#suffix-error")).toHaveText(fr.errors.suffixRequired.replace("{name}", NAME))
  const suffix = stale.getByLabel(fr.create.suffix)
  await suffix.fill("Deux Mots")
  await expect(stale.getByTestId("computed-name")).toHaveAttribute("data-valid", "false")
  await expect(stale.getByTestId("computed-name")).toHaveText(fr.errors.suffixInvalid)
  await suffix.fill("deux")
  await expect(stale.getByTestId("computed-name")).toHaveAttribute("data-valid", "true")
  await expect(stale.getByTestId("computed-name")).toContainText(SECOND)
  await stale.getByLabel(fr.token.label).fill(token)
  await stale.getByRole("button", { name: fr.create.submit }).click()
  await expect(stale).toHaveURL(new RegExp(`/projects/${SECOND}\\?tab=operations$`))
  const secondSetup = stale.getByTestId("job-provision")
  await expect(step(secondSetup, "create")).toHaveAttribute("data-state", "done", { timeout: 120000 })
  await incus.setConfig(SECOND, THROWAWAY_CONFIG)
  await expect(secondSetup).toHaveAttribute("data-state", "failed", { timeout: 240000 })
  expect((await incus.getInstance(SECOND))?.config["user.repo"]).toBe(`octocat/${NAME}`)
  await stale.close()

  await page.goto("/projects/new")
  await page.getByLabel(fr.create.repo).fill(`octocat/${NAME}`)
  const suffixField = page.getByTestId("suffix-field")
  await expect(suffixField).toBeVisible()
  await page.getByLabel(fr.create.suffix).fill("deux")
  await expect(page.getByTestId("computed-name")).toHaveText(fr.errors.nameTaken.replace("{name}", SECOND))
  await page.getByLabel(fr.create.repo).fill("octocat/another-repo-name")
  await expect(suffixField).toHaveCount(0)
  await page.goto("/")
  await expect(page.getByRole("columnheader")).toHaveText([fr.projects.name, fr.projects.state, fr.projects.tailscale])
  await expect(page.getByTestId(`project-${NAME}`).getByRole("cell")).toHaveCount(3)
  await expect(page.getByTestId("project-count")).toHaveText(`${(await incus.listInstances()).filter(isProject).length} / ${await projectLimit(incus)}`)
  await page.goto(`/projects/${SECOND}`)
  await expect(page.getByTestId("project-header-repo")).toHaveText(`${fr.project.repo} octocat/${NAME}`)
  await page.goto(`/projects/${NAME}`)
  await expect(page.getByTestId("project-header-repo")).toHaveText(`${fr.project.repo} octocat/${NAME.toUpperCase().replace("-", "_")}`)
  await expectHeaderChipsApart(page)
  await expect(page.getByTestId("project-header-repo").locator("svg")).toHaveCount(1)
  await expect(page.getByTestId("project-header-tailscale").locator("svg")).toHaveCount(1)
  await expect(page.getByTestId("app-version")).toHaveCount(0)
  await expect(page.locator('main a[href="/backups"]')).toHaveCount(0)
  await expect(page.getByTestId("tab-overview")).toHaveAttribute("data-state", "active")
  await expect(page.getByTestId("job-list")).toBeHidden()

  await page.getByRole("button", { name: fr.project.more }).click()
  await page.getByRole("menuitem", { name: fr.project.setupRun }).click()
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
  await expect(page.getByRole("heading", { name: `${fr.jobs.title} · ${fr.jobs.order}` })).toBeVisible()
  await expect(page.getByTestId("job-provision")).toHaveCount(2)
  const rerun = page.getByTestId("job-provision").first()
  await expect(rerun).toHaveAttribute("data-state", "failed", { timeout: 120000 })
  await expect(step(rerun, "tailscale")).toContainText(fr.jobs.error.authKeyNotFresh)
  await expect(step(rerun, "github")).toContainText(fr.jobs.error.notFresh.replace("{name}", "GITHUB_TOKEN"))
  const keys = createdAndDeletedKeys()
  expect(keys).toHaveLength(2)
  expect(await page.content()).not.toMatch(new RegExp(keys.join("|")))
  await expectNoKeyOutsideStdin(keys, SECOND)
  await expect(page.getByTestId("job-provision").last().locator('[data-step="create"]')).toHaveCount(0)

  await page.getByTestId("tab-connections").click()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=connections$`))
  const claude = page.getByTestId("agent-claude")
  await expect(claude).toContainText(fr.agents.loggedOut)
  await expect(page.getByTestId("agent-codex")).toContainText(fr.agents.loggedOut)
  await claude.getByRole("button", { name: fr.agents.login }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}\\?tab=operations$`))
  const claudeJob = page.getByTestId("job-claudeLogin")
  await expect(claudeJob.getByTestId("job-url")).toHaveText(/^https:\/\/claude\.ai\/oauth\/authorize\?/)
  await expect(claudeJob.getByRole("link", { name: fr.jobs.openUrl })).toHaveAttribute("href", /^https:\/\/claude\.ai\/oauth\/authorize\?/)
  await claudeJob.getByLabel(fr.jobs.input).fill("not-a-real-code")
  await claudeJob.getByRole("button", { name: fr.jobs.send }).click()
  await claudeJob.getByText(fr.jobs.output, { exact: true }).click()
  await expect(claudeJob.locator("pre")).toContainText("That doesn't look like the full code")
  await claudeJob.getByRole("button", { name: fr.jobs.cancel }).click()
  await expect(claudeJob).toHaveAttribute("data-state", "cancelled")
  await expect(claudeJob.getByTestId("job-url")).toHaveCount(0)

  await page.getByTestId("tab-connections").click()
  await page.getByTestId("agent-codex").getByRole("button", { name: fr.agents.login }).click()
  const codexJob = page.getByTestId("job-codexLogin")
  await expect(codexJob.getByTestId("job-url")).toHaveText("https://auth.openai.com/codex/device")
  await expect(codexJob.getByTestId("job-code")).toHaveText(/^[A-Z0-9]{4,}-[A-Z0-9]{4,}$/)
  await codexJob.getByRole("button", { name: fr.jobs.cancel }).click()
  await expect(codexJob).toHaveAttribute("data-state", "cancelled")
  await expect(codexJob.getByTestId("job-code")).toHaveCount(0)
  await expect.poll(async () => (await incus.run(NAME, { argv: ["pgrep", "-f", "claude auth login|codex login"] })).exitCode, { timeout: 10000 }).toBe(1)

  const relayFile = await happierRelay()
  if ("error" in relayFile) throw new Error(relayFile.error)
  const relay = relayFile.relay
  await installHappierStub(incus, NAME, { mode: "wait", relay, linkServer: relay })
  await page.reload()
  await page.getByTestId("tab-connections").click()
  const happier = page.getByTestId("happier")
  await expect(happier).toContainText(fr.happier.notPaired)
  await happier.getByRole("button", { name: fr.happier.pair }).click()
  const pairing = page.getByTestId("job-happierPair")
  await expect(pairing.getByTestId("pair-link-text")).toHaveText(/^happier:\/\/terminal\?key=stub\d+&server=/)
  expect(new URL(await pairing.getByTestId("pair-link-text").innerText()).searchParams.get("server")).toBe(relay)
  await expect(pairing.getByTestId("pair-qr")).toBeVisible()
  expect(await pairing.getByTestId("pair-qr").getAttribute("src")).toMatch(/^data:image\/png;base64,/)
  await expect(pairing.getByTestId("pair-open-hint")).toHaveText(fr.jobs.openInHappierHint)
  await expect(pairing.getByTestId("pair-desktop")).toContainText("Enter URL manually")
  await pairing.getByRole("button", { name: fr.jobs.cancel }).click()
  await expect(pairing).toHaveAttribute("data-state", "cancelled", { timeout: 60000 })
  await expect(pairing.getByTestId("pair-link")).toHaveCount(0)
  await page.getByTestId("tab-connections").click()
  await expect(page.getByTestId("happier").getByRole("button", { name: fr.happier.newLink })).toBeVisible()
  expect((await incus.run(NAME, { argv: ["pgrep", "-f", "happier auth login --no-open"] })).exitCode).toBe(1)
  await installHappierStub(incus, NAME, { mode: "approve", relay, linkServer: relay })
  await page.getByTestId("happier").getByRole("button", { name: fr.happier.newLink }).click()
  const approved = page.getByTestId("job-happierPair").first()
  await expect(approved).toHaveAttribute("data-state", "done", { timeout: 90000 })
  await page.reload()
  await page.getByTestId("tab-connections").click()
  await expect(page.getByTestId("happier").locator('[data-state="ready"]')).toBeVisible()
  await expect(page.getByTestId("happier-session-dir")).toHaveCount(0)

  const remote = page.getByTestId("remote-control-claude")
  await expect(remote.locator("[data-state]").first()).toHaveAttribute("data-state", "off")
  await expect(page.getByTestId("remote-control-codex")).toContainText(fr.remoteControl.codexNote)
  await remote.getByRole("button", { name: fr.remoteControl.turnOn }).click()
  const activation = page.getByTestId("job-remoteControlStart")
  await expect(activation).toHaveAttribute("data-state", "failed", { timeout: 60000 })
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
  await expect(step(activation, "checkClaudeAi")).toBeVisible()
  await expect(step(activation, "checkClaudeAi")).toContainText(fr.jobs.error.remoteControlNeedsClaudeAi.split(" (")[0])
  expect((await incus.run(NAME, writeRemoteControlUnit("/home/dev"))).exitCode).toBe(0)
  expect((await incus.run(NAME, startRemoteControl)).exitCode).toBe(0)
  await expect.poll(async () => (await incus.run(NAME, { argv: ["systemctl", "--machine=dev@", "--user", "is-failed", "claude-remote-control.service"] })).stdout.trim(), { timeout: 150000, intervals: [2000] }).toBe("failed")
  await page.reload()
  await page.getByTestId("tab-connections").click()
  await expect(remote.locator("[data-state]").first()).toHaveAttribute("data-state", "failing")
  await expect(page.getByTestId("remote-control-reason")).toContainText(fr.remoteControl.failingNeedsClaudeAi.split(" (")[0])
  await expect(remote.getByRole("button", { name: fr.remoteControl.turnOnAgain })).toBeVisible()
  await remote.getByRole("button", { name: fr.remoteControl.turnOff }).click()
  await expect(page.getByTestId("job-remoteControlStop").first()).toHaveAttribute("data-state", "done", { timeout: 60000 })
  await expect(page.getByTestId("tab-connections")).toHaveAttribute("data-state", "active")
  await page.reload()
  await expect(remote.locator("[data-state]").first()).toHaveAttribute("data-state", "off")

  await page.getByTestId("tool-versions").click()
  const tools = page.getByTestId("tool-versions-content")
  await expect(tools).toContainText(fr.tools.title)
  const versions = await incus.readFile(NAME, "/var/lib/worker-tools/versions.json")
  if (versions === null) await expect(tools.locator('[data-state="missing"]')).toHaveText(fr.tools.missing)
  else for (const tool of (JSON.parse(versions) as { tools: { name: string; version: string }[] }).tools) await expect(tools).toContainText(tool.version)
  await page.keyboard.press("Escape")
  await expect(tools).toHaveCount(0)

  await page.getByTestId("tab-overview").click()
  const backup = page.getByTestId("project-backup")
  const backups = parseBackupSummary(await readFile(BACKUP_SUMMARY_FILE, "utf8"))
  await expect(backup).toContainText(backups.modes.weekly.committed === null ? fr.backups.project.none : fr.backups.project.absent.split(" (")[0])
  await expect(backup).toContainText(fr.backups.project.nightlyNa)

  const browser = page.getByTestId("agent-browser")
  await expect(browser.locator("[data-state]").first()).toHaveAttribute("data-state", "off")
  await expect(page.getByTestId("vnc-link")).toHaveCount(0)
  await browser.getByRole("button", { name: fr.browser.turnOn }).click()
  const browserOn = page.getByTestId("job-browserOn").first()
  await expect(browserOn).toHaveAttribute("data-state", "failed", { timeout: 120000 })
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
  await expect(step(browserOn, "startBrowser")).toContainText(`tailscale serve cannot publish ${VNC_WS_PATH}`)
  await page.reload()
  await page.getByTestId("tab-overview").click()
  await expect(browser.locator("[data-state]").first()).toHaveAttribute("data-state", "off")
  await expect(page.getByTestId("vnc-link")).toHaveCount(0)
  await expect(browser.getByRole("button", { name: fr.browser.showPassword })).toHaveCount(0)

  await page.getByTestId("tab-guidance").click()
  for (const [agent, path] of [["claude", "/home/dev/.claude/CLAUDE.md"], ["codex", "/home/dev/.codex/AGENTS.md"]] as const) {
    const form = page.getByTestId(`instructions-${agent}`)
    const editor = form.getByLabel(fr.instructions[`${agent}Title`])
    const save = form.getByRole("button", { name: fr.instructions.save })
    await expect(form).toContainText(fr.instructions[`${agent}Hint`])
    await expect(form.getByText(fr.instructions.missing)).toBeVisible()
    await expect(save).toBeDisabled()
    const content = `# ${NAME} ${agent}\n\nRègle écrite par le test end-to-end.\n`
    await editor.fill(content)
    await expect(form.getByText(fr.instructions.unsaved)).toBeVisible()
    await editor.press("ControlOrMeta+s")
    await expect(form.getByRole("status").filter({ hasText: fr.instructions.saved })).toBeVisible()
    await expect(save).toBeDisabled()
    await expect(form.getByText(fr.instructions.missing)).toHaveCount(0)
    await page.reload()
    await expect(page.getByTestId(`instructions-${agent}`).getByLabel(fr.instructions[`${agent}Title`])).toHaveValue(content)
    expect(await incus.readFile(NAME, path)).toBe(content)
    expect((await incus.run(NAME, { argv: ["stat", "-c", "%U:%G %a", path] })).stdout).toBe("dev:dev 644\n")
  }

  await page.goto("/")
  const row = page.getByTestId(`project-${NAME}`)
  await expect(row).toBeVisible()
  await expect(row.getByRole("cell")).toHaveCount(3)
  await expect(row).not.toContainText(fr.agents.loggedOut)
  const statusFiles = await Promise.all(
    [REFRESH_STATUS_FILE, RETRY_STATUS_FILE, INTEGRITY_STATUS_FILE].map((path) =>
      readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
        return null
      })
    )
  )
  await page.getByRole("link", { name: fr.nav.automations, exact: true }).click()
  await expect(page).toHaveURL(/\/automations$/)
  await expect(page.getByRole("heading", { level: 1, name: fr.automation.title })).toBeVisible()
  const automation = parseAutomation(await readFile(AUTOMATION_FILE, "utf8"))
  const labels: Record<string, { title: string }> = fr.automation.mechanism
  for (const entry of automation.mechanisms) {
    const card = page.getByTestId(`mechanism-${mechanismKey(entry)}`)
    if (entry.id !== null && entry.id in labels) await expect(card).toContainText(labels[entry.id].title)
    else if (entry.id !== null) await expect(card.getByTestId("mechanism-unlabelled")).toContainText(entry.id)
    if ("error" in entry) await expect(card.getByTestId("mechanism-error")).toContainText(entry.error)
    else await expect(card.getByTestId("mechanism-schedule")).toHaveText(scheduleInFrench(entry.schedule, await displayZone()))
  }
  for (const [index, [id, none]] of ([["worker-refresh", null], ["worker-refresh-retry", fr.refresh.retry.none], ["worker-refresh-integrity", fr.refresh.integrity.none]] as const).entries()) {
    const lines = page.getByTestId(`mechanism-${id}-lines`)
    await lines.getByText(fr.automation.statusLines).click()
    await expect(lines.locator("pre, p")).toHaveText(statusFiles[index]?.trimEnd() ?? none!)
  }
  await page.goto("/")
  await row.click({ position: { x: 400, y: 10 } })
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}$`))
  for (const scope of ["agents", "full"] as const) {
    await page.getByRole("button", { name: fr.updates[scope] }).hover()
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveAttribute("data-side", "bottom")
    await page.keyboard.press("Escape")
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.getByRole("tablist").evaluate((list) => list.scrollWidth > list.clientWidth)).toBe(true)
  await page.goto(`/projects/${NAME}?tab=files`)
  await expect(page.getByTestId("tab-files")).toHaveAttribute("data-state", "active")
  await expect(page.getByTestId("tab-files")).toBeInViewport({ ratio: 1 })
  await page.getByTestId("tab-overview").click()
  await expect(page.getByTestId("tab-overview")).toBeInViewport({ ratio: 1 })
  await page.getByTestId("tab-screen").click()
  await expect(page.getByTestId("tab-screen")).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto(`/projects/${NAME}`)

  await incus.run(NAME, { argv: ["sh", "-c", `nohup flock ${WORKER_LOCK} sleep 600 >/dev/null 2>&1 &`] })
  await expect.poll(async () => (await incus.run(NAME, { argv: ["pgrep", "-f", `flock ${WORKER_LOCK} sleep 600`] })).exitCode).toBe(0)
  await page.getByRole("button", { name: fr.updates.agents }).click()
  await expect(page.getByTestId("job-updateAgents")).toHaveAttribute("data-state", "running")
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
  await page.getByRole("button", { name: fr.project.more }).click()
  await page.getByRole("menuitem", { name: fr.project.delete }).click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText(fr.delete.description)
  const input = dialog.getByLabel(fr.delete.confirmLabel.replace("<code>{name}</code>", NAME))
  await expect(input).toBeFocused()
  const confirm = dialog.getByRole("button", { name: fr.delete.confirm })
  await input.fill(`${NAME}-typo`)
  await expect(confirm).toBeDisabled()
  await input.fill(NAME)
  await confirm.click()
  await expect(page.locator('h1 ~ [data-status="Deleting"]')).toBeVisible()
  const removal = page.getByTestId("job-delete")
  await expect(removal).toHaveAttribute("data-state", "done", { timeout: 120000 })
  for (const id of ["logoutClaude", "logoutCodex", "logoutGithub", "logoutVercel", "logoutSupabase", "logoutTwg", "deleteTailscaleDevice"]) await expect(step(removal, id)).toHaveAttribute("data-state", "skipped")
  for (const id of ["readTailscaleNode", "mark", "stopJobs", "delete", "purgeTelemetry", "recordDeletion"]) await expect(step(removal, id)).toHaveAttribute("data-state", "done")
  await expect(step(removal, "stopRemoteControl")).toHaveAttribute("data-state", "skipped")
  await expect(removal.getByTestId("job-delete-reminder")).toHaveText(fr.jobs.deleteReminder)
  await expect(page.getByText(fr.project.deleted.split("{date}")[0])).toBeVisible()
  await expect(page.locator('[data-status="Deleted"]')).toHaveText(fr.status.Deleted)
  const events = (await readFile(E2E_OTLP_FILE, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { path: string; body: { resourceLogs: { resource: { attributes: { key: string; value: { stringValue: string } }[] }; scopeLogs: { logRecords: { attributes: { key: string; value: { stringValue: string } }[] }[] }[] }[] } })
  expect(events).toHaveLength(1)
  expect(events[0].path).toBe("/v1/logs")
  const [logs] = events[0].body.resourceLogs
  expect(logs.resource.attributes).toEqual([{ key: "service.name", value: { stringValue: "admin-ui" } }, { key: "host.name", value: { stringValue: hostname() } }])
  const attributes = Object.fromEntries(logs.scopeLogs[0].logRecords[0].attributes.map((attribute) => [attribute.key, attribute.value.stringValue]))
  expect(attributes).toMatchObject({ "event.name": "project.deleted", "project.name": NAME, "project.repo": REPO })
  expect(Date.now() - Date.parse(attributes["project.deleted_at"])).toBeLessThan(600000)
  expect(await incus.getInstance(NAME)).toBeNull()

  await page.reload()
  const history = page.getByTestId("job-list")
  await expect(history.locator(":scope > li")).toHaveCount(11)
  await expect(history.locator(":scope > li").first()).toHaveAttribute("data-testid", "job-delete")
  await expect(page.getByRole("button", { name: fr.jobs.more })).toHaveCount(0)
  const stored = (await readFile(join(E2E_HISTORY_DIR, `${NAME}.jsonl`), "utf8")).trim().split("\n")
  expect(stored.map((line) => (JSON.parse(line) as { kind: string }).kind)).toEqual(["provision", "provision", "claudeLogin", "codexLogin", "happierPair", "happierPair", "remoteControlStart", "remoteControlStop", "browserOn", "updateAgents", "delete"])
  expect(stored.join("\n")).not.toContain(token)
  expect(stored.join("\n")).not.toContain("happier://")
  await page.goto("/")
  await expect(page.getByTestId(`project-${NAME}`)).toHaveCount(0)
  await page.getByRole("link", { name: fr.projects.showDeleted }).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.deletedTitle })).toBeVisible()
  const deletedRow = page.getByTestId(`deleted-${NAME}`)
  await expect(deletedRow).toContainText(REPO)
  await deletedRow.getByRole("link", { name: NAME }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${NAME}$`))
  await expect(page.getByTestId("job-list").locator(":scope > li").first()).toHaveAttribute("data-testid", "job-delete")
  await page.goto("/deleted")
  await page.getByRole("link", { name: fr.projects.showActive }).click()
  await expect(page.getByRole("heading", { level: 1, name: fr.projects.title })).toBeVisible()
})
