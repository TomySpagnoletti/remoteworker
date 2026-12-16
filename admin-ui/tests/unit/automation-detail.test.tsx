import { NextIntlClientProvider } from "next-intl"
import { renderToStaticMarkup } from "react-dom/server"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { MechanismStatus, RunDetailText } from "@/components/automation"
import { mechanism, type Mechanism, type RunDetail } from "@/lib/automation"
import { generateHost } from "../support/fixture/generate"

const text = (detail: RunDetail, locale: "fr" | "en" = "fr") =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "fr" ? fr : en} timeZone="Europe/Paris">
      <RunDetailText detail={detail} />
    </NextIntlClientProvider>
  ).replace(/<[^>]+>/g, "")

describe("run details", () => {
  it("are fixed messages translated from their code", () => {
    expect(text({ code: "systemd_result", args: { result: "success" } })).toBe("Résultat systemd : réussi")
    expect(text({ code: "systemd_result", args: { result: "success" } }, "en")).toBe("systemd result: succeeded")
    expect(text({ code: "backup_run", args: { run: "run-20261006T003006Z", outcome: "complete" } })).toBe("Passage run-20261006T003006Z : complet")
    expect(text({ code: "scrub", args: { exit: 0, errors: 0, uncorrectable: 0, corrected: 0 } })).toBe("Scrub terminé (code 0) : 0 erreur détectée, 0 irrécupérable, 0 corrigée")
    expect(text({ code: "scrub", args: { exit: 0, errors: 1, uncorrectable: 1, corrected: 0 } }, "en")).toBe("Scrub finished (code 0): 1 error detected, 1 uncorrectable, 0 corrected")
    expect(text({ code: "scrub", args: { exit: 0, errors: 3, uncorrectable: 2, corrected: 1 } }, "en")).toBe("Scrub finished (code 0): 3 errors detected, 2 uncorrectable, 1 corrected")
    expect(text({ code: "scrub", args: { exit: 0, errors: 3, uncorrectable: 2, corrected: 1 } })).toBe("Scrub terminé (code 0) : 3 erreurs détectées, 2 irrécupérables, 1 corrigée")
    expect(text({ code: "metrics_delivered", args: {} }, "en")).toBe("Metrics collected, delivered and stored in SigNoz")
  })

  it("translate the result of a systemd job read from the journal", () => {
    expect(text({ code: "journal_job", args: { result: "skipped" } })).toBe("Tâche systemd du journal : ignorée, condition non remplie")
    expect(text({ code: "journal_job", args: { result: "done" } }, "en")).toBe("systemd job from the journal: done")
    expect(text({ code: "journal_job", args: { result: "unknown" } })).toBe("Tâche systemd du journal : résultat absent du journal")
  })

  it("keep a systemd result token the catalog does not know as it is", () => {
    expect(text({ code: "systemd_result", args: { result: "future-token" } })).toBe("Résultat systemd : future-token")
  })

  it("are an explicit error for a code or arguments the interface does not know, never raw text", () => {
    expect(text({ code: "something_new", args: {} })).toBe("Détail de code inconnu de l&#x27;interface : something_new")
    expect(text({ code: "backup_run", args: { run: "run-1" } })).toBe("Détail de code inconnu de l&#x27;interface : backup_run")
  })
})

describe("mechanism rows", () => {
  const html = (mechanism: Mechanism) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="fr" messages={fr} timeZone="Europe/Paris">
        <MechanismStatus mechanism={mechanism} />
      </NextIntlClientProvider>
    )
  const base = { group: "system", notes: [], grace_s: 3600, schedule: { kind: "calendar", timezone: "Etc/UTC", expression: "*-*-* 06:00:00", weekdays: [], days: "*", times: ["06:00"], every: null, minute: null, step_min: null, randomized_delay_s: 0 }, expected: { last: null, next: null }, last_run: { start: null, end: null, outcome: null, detail: null, diagnostic: null }, verdict: "ok", reason: null } as const

  it("shows an id the catalog does not label as an error on that row only", () => {
    const row = html({ ...base, id: "brand-new-timer" } as unknown as Mechanism)
    expect(row).toContain("brand-new-timer")
    expect(row).toContain("Mécanisme sans libellé dans l&#x27;interface : ajouter brand-new-timer au catalogue des messages")
  })

  it("shows what the package lists refresh did under the security updates, and points to where it is shown", () => {
    const lists = { verdict: "failed", reason: null, last_run: { start: "2026-10-07T08:45:00+02:00", end: "2026-10-07T08:46:00+02:00", outcome: "failed", detail: { code: "systemd_result", args: { result: "exit-code" } }, diagnostic: null }, expected: { last: "2026-10-07T08:00:00+02:00", next: "2026-10-07T20:00:00+02:00" } }
    const plain = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
    const section = (markup: string) => plain(markup.slice(markup.lastIndexOf("<", markup.indexOf('data-testid="apt-daily"'))))
    const admin = html({ ...base, id: "admin-security-updates", place: "default/admin", verdict: "failed", reason: "package_lists", details: { package_lists: lists } } as unknown as Mechanism)
    expect(plain(admin)).toContain("La mise à jour des listes de paquets a échoué ou n&#x27;a pas eu lieu : voir apt-daily ci-dessous.")
    expect(plain(admin)).toContain("apt-daily (listes de paquets)")
    expect(section(admin)).toMatch(/^ Échec Échéances dernière 7 oct\. 2026, 08:00 · prochaine 7 oct\. 2026, 20:00 Dernier passage 7 oct\. 2026, 08:45 → 7 oct\. 2026, 08:46 · échec Résultat systemd : code de sortie non nul /)
    const passed = { ...lists, verdict: "ok", last_run: { ...lists.last_run, outcome: "ok", detail: { code: "systemd_result", args: { result: "success" } } } }
    const projects = html({ ...base, id: "project-security-updates", place: "projects", verdict: "failed", reason: "package_lists", details: { instances: [{ instance: "projects/alpha", verdict: "failed", reason: "package_lists", last_run: base.last_run, expected: base.expected, package_lists: lists }, { instance: "projects/bravo", verdict: "ok", reason: null, last_run: base.last_run, expected: base.expected, package_lists: passed }] } } as unknown as Mechanism)
    const rows = projects.match(/<li .*?<\/li>/g)!.filter((li) => li.includes("projects/"))
    expect(rows).toHaveLength(2)
    expect(plain(projects.slice(0, projects.indexOf("<li")))).toContain("La mise à jour des listes de paquets a échoué ou n&#x27;a pas eu lieu : voir apt-daily sous chaque conteneur concerné.")
    expect(plain(rows[0])).toContain("La mise à jour des listes de paquets a échoué ou n&#x27;a pas eu lieu : voir apt-daily ci-dessous.")
    expect(plain(rows[1])).not.toContain("voir apt-daily")
    expect(section(rows[0])).toMatch(/^ Échec .* · échec Résultat systemd : code de sortie non nul /)
    expect(section(rows[1])).toMatch(/^ OK .* · réussi Résultat systemd : réussi /)
    expect(projects.match(/data-testid="apt-daily"/g)).toHaveLength(2)
  })

  it("lists every project container with its own verdict, and the zone of times that are not the installation's", () => {
    const row = html({ ...base, id: "project-security-updates", place: "projects", details: { instances: [{ instance: "projects/alpha", verdict: "failed", reason: "due_expected_run_failed", last_run: base.last_run, expected: base.expected }] } } as unknown as Mechanism)
    expect(row).toContain("Mises à jour de sécurité des projets")
    expect(row).toContain("Chaque conteneur de projet en marche")
    expect(row).toContain("projects/alpha")
    expect(row).toContain("Échec")
    expect(row).toContain("Tous les jours à 06:00 (Etc/UTC)")
  })

  it("shows an entry outside the contract as an error on its row, with its id when readable, its position otherwise", () => {
    const named = html({ id: "pool-scrub", group: "storage", position: 3, notes: [], verdict: "n/a", reason: "state_unreadable", error: "verdict: Invalid option", outOfContract: true })
    expect(named).toContain("Scrub du pool")
    expect(named).toContain("Entrée hors contrat, ignorée : verdict: Invalid option")
    const anonymous = html({ id: null, group: null, position: 6, notes: [], verdict: "n/a", reason: "state_unreadable", error: "id: Invalid input", outOfContract: true })
    expect(anonymous).toContain("Entrée n° 7")
    expect(anonymous).toContain('data-testid="mechanism-entry-7"')
  })

  it("shows a container whose state is unreadable with its raw diagnostic, and no schedule claim when none could be read", () => {
    const row = html({ ...base, id: "project-security-updates", place: "projects", schedule: null, verdict: "n/a", reason: "state_unreadable", details: { instances: [{ instance: "projects/beta", verdict: "n/a", reason: "state_unreadable", last_run: null, expected: null, error: "incus exec timed out after 10 s" }] } } as unknown as Mechanism)
    expect(row).toContain("projects/beta")
    expect(row).toContain("incus exec timed out after 10 s")
    expect(row).not.toContain('data-testid="mechanism-schedule"')
    expect(html({ ...base, id: "project-security-updates", place: "projects", schedule: null, verdict: "n/a", reason: "no_project_container", details: { instances: [] } } as unknown as Mechanism)).toContain("Aucun calendrier : rien à faire pour l&#x27;instant")
  })

  it("gives each mechanism card the only element carrying its test id, whatever its rows contain", () => {
    const root = mkdtempSync(join(tmpdir(), "automation-ids-"))
    try {
      const report = generateHost(root, "packageListsFailed", [{ name: "alpha", status: "Running" }, { name: "bravo", status: "Running" }]).automation!
      const page = report.mechanisms.map((entry) => html(entry)).join("")
      for (const entry of report.mechanisms) expect(page.split(`data-testid="mechanism-${entry.id}"`).length - 1, entry.id!).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("renders the package lists failure worker-metrics reports for admin and the projects", () => {
    const root = mkdtempSync(join(tmpdir(), "automation-detail-"))
    try {
      const report = generateHost(root, "packageListsFailed", [{ name: "alpha", status: "Running" }, { name: "bravo", status: "Running" }]).automation!
      for (const id of ["admin-security-updates", "project-security-updates"]) {
        const row = html(mechanism(report, id)!)
        const visible = (from: string) => row.slice(row.lastIndexOf("<", row.indexOf(from))).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
        expect(row, id).not.toContain('data-testid="mechanism-error"')
        expect(visible('data-testid="mechanism-')).toContain(id === "admin-security-updates" ? "La mise à jour des listes de paquets a échoué ou n&#x27;a pas eu lieu : voir apt-daily ci-dessous." : "La mise à jour des listes de paquets a échoué ou n&#x27;a pas eu lieu : voir apt-daily sous chaque conteneur concerné.")
        expect(visible('data-testid="apt-daily"'), id).toMatch(/^ Échec Échéances dernière .+ Dernier passage .+ · échec /)
      }
      const alpha = html(mechanism(report, "project-security-updates")!).match(/<li .*?projects\/alpha.*?<\/li>/)![0]
      expect(alpha.replace(/<[^>]+>/g, " ")).toContain("La mise à jour des listes de paquets a échoué ou n&#x27;a pas eu lieu : voir apt-daily ci-dessous.")
      expect(alpha).toContain('data-testid="apt-daily"')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
