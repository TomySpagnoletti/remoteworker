import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, type Page } from "@playwright/test"
import fr from "../../messages/fr.json" with { type: "json" }
import { E2E_HISTORY_DIR } from "../support/e2e"
import { STALE_DEVICE } from "../support/fixture/fake-apis"
import { hostFile } from "../support/fixture/paths"
import { login, shoot, type Viewport } from "../support/fixture/shoot"
import { expectHeaderChipsApart, expectHeaderChipsOnOneLine, expectReasonUnderActions } from "../support/project-header"
import { PROJECTS_FILE, RELAY_FILE, SERVICES_FILE } from "@/lib/site"
import { LONG_NAME, writeHost } from "../support/fixture/world"
import { PROJECT_TABS } from "@/lib/project-tabs"

const NAME = "alpha"
const STALE = fr.automation.stale.split(" {path}")[0]
const ZONE_UNKNOWN = fr.zone.unknown.split(" ({detail})")[0]

const RECORDED_UPDATES = 18

function recordUpdates(project: string, count: number) {
  const now = Date.now()
  const lines = Array.from({ length: count }, (_, index) => {
    const createdAt = now - (count - index) * 26_280_000
    const failed = index % 5 === 2
    return JSON.stringify({ id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, kind: "updateAgents", project, state: failed ? "failed" : "done", createdAt, finishedAt: createdAt + 95_000, steps: [{ id: "checkIdle", state: "done" }, failed ? { id: "updateAgents", state: "failed", error: { code: "commandFailed", values: { code: 1, detail: "npm error network request to https://registry.npmjs.org failed" } } } : { id: "updateAgents", state: "done" }], info: {}, awaitingInput: false, cancelRequested: false, output: "" })
  })
  mkdirSync(E2E_HISTORY_DIR, { recursive: true })
  writeFileSync(join(E2E_HISTORY_DIR, `${project}.jsonl`), `${lines.join("\n")}\n`)
}

const KEY_CHAIN = { code: "commandFailed", values: { code: 1, detail: "backend error: invalid key" }, cleanup: { code: "tailscaleKeyNotDeleted", values: { key: "kFixtureKeyCNTRL", message: "Tailscale refused to delete auth key kFixtureKeyCNTRL (500)" }, cleanup: { code: "sliceNotStopped", values: { code: 1 } } } }

function recordFailedJoin(project: string) {
  const createdAt = Date.now() - 60_000
  const steps = [{ id: "create", state: "done" }, { id: "start", state: "done" }, { id: "waitTailscaled", state: "done" }, { id: "tailscale", state: "failed", error: KEY_CHAIN }, { id: "hostKey", state: "skipped" }, { id: "github", state: "done" }, { id: "clone", state: "done" }, { id: "recordRepoPath", state: "done" }, { id: "startBrowser", state: "skipped" }, { id: "trustRepository", state: "done" }]
  appendFileSync(join(E2E_HISTORY_DIR, `${project}.jsonl`), `${JSON.stringify({ id: "00000000-0000-4000-8000-999999999999", kind: "provision", project, state: "failed", createdAt, finishedAt: createdAt + 140_000, steps, info: {}, awaitingInput: false, cancelRequested: false, output: "" })}\n`)
}

const heading = async (page: Page) => expect(page.getByRole("heading", { level: 1 })).toBeVisible()
const visit = (path: string, ready: (page: Page, viewport: Viewport) => Promise<void> = heading) => async (page: Page, viewport: Viewport) => {
  await page.goto(path)
  await ready(page, viewport)
}

test("captures every page at desktop and mobile width, each width from its first render", async ({ page, context }) => {
  await shoot(context, "login", visit("/login"))
  await login(page)
  await shoot(
    context,
    "projects",
    visit("/", async (shot, viewport) => {
      await expect(shot.getByTestId(`project-${NAME}`).getByTestId("tailscale-name")).toBeAttached()
      await expect(shot.getByRole("columnheader")).toHaveCount(3)
      const table = shot.locator('[data-slot="table-container"]')
      expect(await table.evaluate((container) => container.scrollWidth > container.clientWidth)).toBe(viewport === "mobile")
      expect(await table.evaluate((container) => getComputedStyle(container).backgroundAttachment)).toBe("local, local, scroll, scroll")
      if (viewport === "mobile") await shoot(context, "projects-scrolled", async (scrolled) => {
        await scrolled.goto("/")
        const tailscale = scrolled.getByTestId(`project-${NAME}`).getByTestId("tailscale-name")
        await expect(tailscale).not.toBeInViewport({ ratio: 1 })
        await tailscale.scrollIntoViewIfNeeded()
        await expect(tailscale).toBeInViewport({ ratio: 1 })
        expect(await scrolled.evaluate(() => window.scrollX)).toBe(0)
      }, { only: "mobile" })
    })
  )

  await page.goto(`/projects/${NAME}`)
  await page.getByRole("button", { name: fr.project.more }).click()
  await page.getByRole("menuitem", { name: fr.project.setupRun }).click()
  await expect(page.getByTestId("tab-operations")).toHaveAttribute("data-state", "active")
  await expect(page.getByTestId("job-provision").first()).toHaveAttribute("data-state", "failed")
  recordUpdates(LONG_NAME, RECORDED_UPDATES)
  recordFailedJoin(LONG_NAME)
  for (const [project, label] of [[NAME, "project"], [LONG_NAME, "project-long"]]) {
    for (const tab of ["overview", "guidance", "connections", "operations"]) {
      await shoot(context, `${label}-${tab}`, async (shot, viewport) => {
        await shot.goto(`/projects/${project}?tab=${tab}`)
        await expect(shot.getByTestId(`panel-${tab}`)).toBeVisible()
        const title = (await shot.getByTestId("project-title").boundingBox())!
        const actions = (await shot.getByRole("button", { name: fr.project.more }).boundingBox())!
        expect(actions.y, "the actions stay beside the title block, never between its lines").toBeLessThan(title.y + 40)
        await expectHeaderChipsApart(shot)
        if (viewport === "desktop" && project === NAME) await expectHeaderChipsOnOneLine(shot)
        if (tab === "connections") {
          await expect(shot.locator('[data-testid^="cli-"] [data-state="loading"]')).toHaveCount(0)
          for (const row of await shot.locator('[data-testid^="cli-"]:has([data-state="in"]):has([data-slot="button"])').all()) await expect(row.locator('[data-slot="button"]')).toHaveAttribute("data-variant", "outline")
          const unconfigured = shot.locator('[data-testid^="cli-"]:has([data-testid="cli-config-missing"])')
          await expect(unconfigured).not.toHaveCount(0)
          for (const row of await unconfigured.all()) await expect(row.locator('[data-state="in"], [data-state="out"], [data-state="error"], [data-slot="button"]')).toHaveCount(0)
        }
        if (tab !== "operations") await expect(shot.getByTestId("job-list")).toBeHidden()
        if (tab === "operations") await expect(shot.getByTestId("job-started").first()).toBeVisible()
        if (tab === "operations" && project === LONG_NAME) {
          await expect(shot.getByTestId("job-list").locator(":scope > li")).toHaveCount(15)
          const tailscale = shot.getByTestId("job-provision").locator('[data-step="tailscale"]')
          await expect(tailscale.locator('[data-testid^="step-error"]')).toHaveText([fr.jobs.error.commandFailed.replace("{code}", "1"), "backend error: invalid key", fr.jobs.error.tailscaleKeyNotDeleted.replace("{key}", "kFixtureKeyCNTRL").replace("{message}", "Tailscale refused to delete auth key kFixtureKeyCNTRL (500)"), fr.jobs.error.sliceNotStopped.replace("{code}", "1")])
          await expect(shot.getByRole("button", { name: fr.jobs.more })).toBeVisible()
        }
      })
    }
  }
  await shoot(context, "project-long-operations-more", async (shot) => {
    await shot.goto(`/projects/${LONG_NAME}?tab=operations`)
    await shot.getByRole("button", { name: fr.jobs.more }).click()
    await expect(shot.getByTestId("job-list").locator(":scope > li")).toHaveCount(RECORDED_UPDATES + 1)
    await expect(shot.getByRole("button", { name: fr.jobs.more })).toHaveCount(0)
  })
  await shoot(context, "project-stopped", visit("/projects/beta", async (shot, viewport) => {
    await expectHeaderChipsApart(shot)
    await expectReasonUnderActions(shot)
    if (viewport === "desktop") await expectHeaderChipsOnOneLine(shot)
  }))
  await shoot(
    context,
    "project-stopped-update-hint",
    visit("/projects/beta", async (shot) => {
      await shot.getByRole("button", { name: fr.updates.agents }).locator("..").hover()
      const hint = shot.getByRole("tooltip")
      await expect(hint).toContainText(fr.updates.blocked)
      const reason = (await shot.getByTestId("disabled-reason").boundingBox())!
      await expect.poll(async () => (await hint.boundingBox())!.y, { message: "the hint opens below the reason line, never over it" }).toBeGreaterThanOrEqual(reason.y + reason.height)
    }),
    { only: "desktop" }
  )
  for (const tab of ["screen", "files"]) {
    await shoot(
      context,
      `tabbar-${tab}`,
      async (shot, viewport) => {
        await shot.goto(`/projects/${NAME}?tab=${tab}`)
        await expect(shot.getByTestId(`tab-${tab}`)).toHaveAttribute("data-state", "active")
        await expect(shot.getByTestId(`tab-${tab}`)).toBeInViewport({ ratio: 1 })
        const tabList = shot.locator('[data-slot="tabs-list"]')
        if (viewport === "desktop") await expect(tabList).not.toHaveAttribute("data-overflow")
        else if (tab === "files") await expect(tabList).toHaveAttribute("data-overflow", "start")
      },
      { fullPage: false }
    )
  }
  for (const [index, tab] of PROJECT_TABS.entries()) {
    await shoot(
      context,
      `tabbar-active-${tab}`,
      async (shot) => {
        await shot.goto(`/projects/${NAME}?tab=${tab}`)
        await expect(shot.getByTestId(`tab-${tab}`)).toBeInViewport({ ratio: 1 })
        const list = (await shot.locator('[data-slot="tabs-list"]').boundingBox())!
        const fade = await shot.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.5)
        const hidden = await shot.locator('[data-slot="tabs-list"]').evaluate((list) => ({ start: list.scrollLeft > 0, end: list.scrollLeft + list.clientWidth < list.scrollWidth - 1 }))
        await expect(shot.getByTestId("tabs-more-start")).toBeVisible({ visible: hidden.start })
        await expect(shot.getByTestId("tabs-more-end")).toBeVisible({ visible: hidden.end })
        if (index === 0) expect(hidden).toEqual({ start: false, end: true })
        if (index === PROJECT_TABS.length - 1) expect(hidden).toEqual({ start: true, end: false })
        const next = PROJECT_TABS[index + 1]
        const previous = PROJECT_TABS[index - 1]
        if (next) expect((await shot.getByTestId(`tab-${next}`).boundingBox())!.x, `${next} shows past the right fade`).toBeLessThan(list.x + list.width - fade)
        if (previous) {
          const box = (await shot.getByTestId(`tab-${previous}`).boundingBox())!
          expect(box.x + box.width, `${previous} shows past the left fade`).toBeGreaterThan(list.x + fade)
        }
      },
      { fullPage: false, only: "mobile" }
    )
  }
  await shoot(
    context,
    "tabbar-back-to-overview",
    async (shot) => {
      await shot.goto(`/projects/${NAME}?tab=files`)
      await expect(shot.locator('[data-slot="tabs-list"]')).toHaveAttribute("data-overflow", "start")
      await shot.getByTestId("tab-overview").click()
      await expect(shot.getByTestId("tab-overview")).toBeInViewport({ ratio: 1 })
      await expect(shot.locator('[data-slot="tabs-list"]')).toHaveAttribute("data-overflow", "end")
    },
    { fullPage: false, only: "mobile" }
  )
  await shoot(
    context,
    "project-tooltip",
    async (shot) => {
      await shot.goto(`/projects/${NAME}`)
      await shot.getByRole("button", { name: fr.updates.full }).hover()
      await expect(shot.locator('[data-slot="tooltip-content"]')).toHaveAttribute("data-side", "bottom")
    },
    { fullPage: false, only: "desktop" }
  )
  await shoot(
    context,
    "menu",
    async (shot) => {
      await shot.goto(`/projects/${NAME}`)
      await shot.getByRole("button", { name: fr.nav.menu, exact: true }).click()
      await expect(shot.getByRole("menuitem", { name: fr.nav.automations })).toBeVisible()
    },
    { fullPage: false, only: "mobile" }
  )

  await shoot(context, "new-project", visit("/projects/new"))
  await shoot(context, "new-project-token", async (shot) => {
    await shot.goto("/projects/new")
    await shot.getByLabel(fr.create.repo).fill("https://github.com/octocat/screenshots-fixture.git")
    await shot.getByLabel(fr.token.label).fill(`ghp_${"0".repeat(36)}`)
    await shot.getByRole("button", { name: fr.token.test }).click()
    await expect(shot.getByTestId("token-results")).toBeVisible()
  })
  await shoot(context, "new-project-suffix", async (shot) => {
    await shot.goto("/projects/new")
    await shot.getByLabel(fr.create.repo).fill(`https://github.com/octocat/${NAME}.git`)
    await shot.getByLabel(fr.create.suffix).fill("deux")
  })
  await shoot(context, "new-project-refused", async (shot) => {
    const token = `ghp_${"0".repeat(36)}`
    await shot.goto("/projects/new")
    await shot.getByLabel(fr.create.repo).fill("octocat/2FA_app")
    await expect(shot.getByTestId("computed-name")).toContainText("2fa-app")
    await shot.getByLabel(fr.token.label).fill(token)
    await shot.getByRole("button", { name: fr.create.submit }).click()
    await expect(shot.locator("#repo-error")).toContainText("2fa-app")
    await expect(shot.getByTestId("computed-name")).toBeEmpty()
    await expect(shot.getByLabel(fr.token.label)).toHaveValue(token)
  })

  await shoot(
    context,
    "deleted",
    visit("/deleted", async (shot, viewport) => {
      await heading(shot)
      if (viewport === "desktop") await expect(shot.getByRole("navigation", { name: fr.nav.main }).getByRole("link", { name: fr.nav.projects })).toHaveAttribute("aria-current", "true")
    })
  )
  await shoot(context, "backups", visit("/backups", async (shot) => expect(shot.getByTestId("backup-schedule-weekly")).toBeVisible()))
  await shoot(context, "automations", async (shot) => {
    await shot.goto("/automations")
    await shot.getByTestId("mechanism-worker-refresh-lines").getByText(fr.automation.statusLines).click()
    const lines = shot.getByTestId("mechanism-worker-refresh-lines").locator("pre")
    await expect(lines).toBeVisible()
    expect(await lines.evaluate((pre) => pre.scrollHeight - pre.clientHeight)).toBe(0)
  })
})

test("shows a stale or missing automation report as an error on the automations and backups pages", async ({ page, context }) => {
  await login(page)
  try {
    for (const state of ["stale", "missing"] as const) {
      writeHost(state)
      await shoot(context, `automations-${state}`, async (shot) => {
        await shot.goto("/automations")
        await expect(shot.getByTestId("automation-error")).toBeVisible()
        if (state === "stale") await expect(shot.getByTestId("automation-error")).toContainText(STALE)
        await expect(shot.locator("[data-testid^=mechanism-]")).toHaveCount(0)
      })
      await shoot(context, `backups-${state}`, async (shot) => {
        await shot.goto("/backups")
        for (const mode of ["weekly", "nightly"]) {
          await expect(shot.getByTestId(`backup-schedule-${mode}`).getByTestId("automation-error")).toBeVisible()
          if (state === "stale") await expect(shot.getByTestId(`backup-schedule-${mode}`).getByTestId("automation-error")).toContainText(STALE)
        }
      })
    }
  } finally {
    writeHost("fresh")
  }
})

test("shows the time zone banner without an installation time zone, and an unlabelled mechanism as an error on its row only", async ({ page, context }) => {
  await login(page)
  try {
    writeHost("noTimezone")
    for (const path of ["/", "/automations", "/backups", `/projects/${NAME}`]) {
      await shoot(
        context,
        `no-timezone${path.replaceAll("/", "-").replace(/-$/, "") || "-projects"}`,
        visit(path, async (shot) => {
          await expect(shot.getByText(ZONE_UNKNOWN)).toBeVisible()
          await heading(shot)
        })
      )
    }
    writeHost("unlabelled")
    await shoot(context, "automations-unlabelled", async (shot) => {
      await shot.goto("/automations")
      await expect(shot.getByText(fr.automation.unlabelled.replace("{id}", "fixture-unlabelled-timer"))).toHaveCount(1)
      await expect(shot.getByTestId("mechanism-worker-refresh")).toBeVisible()
      await expect(shot.getByTestId("automation-error")).toHaveCount(0)
    })
  } finally {
    writeHost("fresh")
  }
})

test("shows a package lists failure under the security updates of admin and of the projects", async ({ page, context }) => {
  await login(page)
  try {
    writeHost("packageListsFailed")
    await shoot(context, "automations-package-lists", async (shot) => {
      await shot.goto("/automations")
      for (const id of ["admin-security-updates", "project-security-updates"]) {
        const row = shot.getByTestId(`mechanism-${id}`)
        await expect(row).toHaveAttribute("data-verdict", "failed")
        await expect(row.getByText(/^La mise à jour des listes de paquets a échoué ou n'a pas eu lieu : voir apt-daily /)).toHaveCount(id === "admin-security-updates" ? 1 : 2)
        await expect(row.getByTestId("mechanism-error")).toHaveCount(0)
      }
      await expect(shot.getByTestId("mechanism-admin-security-updates").getByTestId("apt-daily").getByTestId("verdict")).toHaveText(fr.automation.verdict.failed)
      const alpha = shot.getByTestId("mechanism-project-security-updates").getByTestId("mechanism-instances").locator("li").filter({ hasText: "projects/alpha" })
      await expect(alpha.getByTestId("apt-daily").getByTestId("verdict")).toHaveText(fr.automation.verdict.failed)
      await expect(shot.getByTestId("mechanism-project-security-updates").getByTestId("apt-daily")).toHaveCount(2)
      await expect(shot.getByTestId("mechanism-signoz-meter-purge").getByTestId("mechanism-schedule")).toContainText("Toutes les 5 minutes")
      await shot.getByTestId("mechanism-project-security-updates").scrollIntoViewIfNeeded()
    })
  } finally {
    writeHost("fresh")
  }
})

test("shows an unreadable project container on its own row, and the failed run of worker-metrics that reports it", async ({ page, context }) => {
  await login(page)
  try {
    writeHost("unreadableContainer")
    await shoot(context, "automations-unreadable-container", async (shot) => {
      await shot.goto("/automations")
      const bravo = shot.getByTestId("mechanism-project-security-updates").getByTestId("mechanism-instances").locator("li").filter({ hasText: `projects/${LONG_NAME}` })
      await expect(bravo).toContainText(fr.automation.verdict.unreadable)
      await expect(shot.getByTestId("mechanism-metrics")).toHaveAttribute("data-verdict", "failed")
      await bravo.scrollIntoViewIfNeeded()
    })
  } finally {
    writeHost("fresh")
  }
})

test("shows unreadable admin service names as a banner, without service links, the rest still usable", async ({ page, context }) => {
  await login(page)
  const services = readFileSync(hostFile(SERVICES_FILE), "utf8")
  try {
    writeFileSync(hostFile(SERVICES_FILE), services.replace(/^SERVICE_SIGNOZ=.*\n/m, ""))
    await shoot(context, "services-unreadable", async (shot) => {
      await shot.goto("/")
      await expect(shot.getByTestId("services-unreadable")).toContainText("SERVICE_SIGNOZ")
      await expect(shot.getByRole("link", { name: fr.services.signoz, exact: true })).toHaveCount(0)
      await expect(shot.getByTestId(`project-${NAME}`)).toBeVisible()
    })
  } finally {
    writeFileSync(hostFile(SERVICES_FILE), services)
  }
})

test("shows an unreadable Happier relay on the Happier row of a project only", async ({ page, context }) => {
  await login(page)
  const relay = readFileSync(hostFile(RELAY_FILE), "utf8")
  try {
    writeFileSync(hostFile(RELAY_FILE), relay.replace(/^HAPPIER_PUBLIC_SERVER_URL=.*\n/m, ""))
    await shoot(context, "relay-unreadable", async (shot) => {
      await shot.goto(`/projects/${NAME}?tab=connections`)
      await expect(shot.getByTestId("happier").locator('[data-state="error"]')).toContainText("HAPPIER_PUBLIC_SERVER_URL")
      await expect(shot.locator('[data-testid^="cli-"] [data-state="loading"]')).toHaveCount(0)
      await expect(shot.getByTestId("agent-claude")).toBeVisible()
    })
  } finally {
    writeFileSync(hostFile(RELAY_FILE), relay)
  }
})

test("shows a refused differentiating text once, under its field", async ({ page }) => {
  await login(page)
  await page.goto("/projects/new")
  await page.getByLabel(fr.create.repo).fill(`octocat/${NAME}`)
  await page.getByLabel(fr.create.suffix).fill("Deux Mots")
  await expect(page.getByTestId("computed-name")).toHaveText(fr.errors.suffixInvalid)
  await page.getByLabel(fr.token.label).fill(`ghp_${"0".repeat(36)}`)
  await page.getByRole("button", { name: fr.create.submit }).click()
  await expect(page.locator("#suffix-error")).toHaveText(fr.errors.suffixInvalid)
  await expect(page.getByTestId("computed-name")).toBeEmpty()
  await page.getByLabel(fr.create.suffix).fill("Trois Mots")
  await expect(page.locator("#suffix-error")).toHaveCount(0)
  await expect(page.getByTestId("computed-name")).toHaveText(fr.errors.suffixInvalid)
  await expect(page.getByLabel(fr.create.suffix)).not.toHaveAttribute("aria-describedby", /suffix-error/)
})

test("drops the refusal of a field once its value differs from the one submitted, and shows it again on that value", async ({ page }) => {
  const repo = page.getByLabel(fr.create.repo)
  const token = page.getByLabel(fr.token.label)
  await login(page)
  await page.goto("/projects/new")
  await repo.fill("octocat/2FA_app")
  await token.fill(`ghp_${"0".repeat(36)}`)
  await page.getByRole("button", { name: fr.create.submit }).click()
  await expect(page.locator("#repo-error")).toContainText("2fa-app")
  await repo.fill("octocat/3FA_app")
  await expect(page.locator("#repo-error")).toHaveCount(0)
  await expect(repo).not.toHaveAttribute("aria-invalid", "true")
  await expect(page.getByTestId("computed-name")).toContainText("3fa-app")
  await repo.fill("octocat/2FA_app")
  await expect(page.locator("#repo-error")).toContainText("2fa-app")
  await expect(page.getByTestId("computed-name")).toBeEmpty()

  await repo.fill(`octocat/${NAME}-refused`)
  await token.fill("")
  await page.getByRole("button", { name: fr.create.submit }).click()
  await expect(page.locator("#githubToken-error")).toHaveText(fr.errors.tokenInvalid)
  await token.fill(`ghp_${"1".repeat(36)}`)
  await expect(page.locator("#githubToken-error")).toHaveCount(0)
  await expect(page.locator("form").getByRole("alert")).toHaveCount(0)
})

test("refuses project creation while the prefix of the Tailscale names is unreadable, and sizes the name rule on the prefix otherwise", async ({ page, context }) => {
  await login(page)
  await page.goto("/projects/new")
  await expect(page.getByTestId("computed-name")).toHaveText(fr.create.nameRule.replace("{max}", "58"))
  await page.getByLabel(fr.create.repo).fill("octocat/gamma")
  await expect(page.locator("form")).toContainText(fr.create.suffixHelpTailscale.replace("<code>{hostname}</code>", STALE_DEVICE).split(".")[0])
  const prefix = readFileSync(hostFile(PROJECTS_FILE), "utf8")
  try {
    writeFileSync(hostFile(PROJECTS_FILE), "")
    await shoot(context, "new-project-prefix-unreadable", async (shot) => {
      await shot.goto("/projects/new")
      await expect(shot.getByTestId("prefix-unreadable")).toContainText("PROJECT_HOSTNAME_PREFIX")
      await expect(shot.getByLabel(fr.create.repo)).toHaveCount(0)
    })
  } finally {
    writeFileSync(hostFile(PROJECTS_FILE), prefix)
  }
})
