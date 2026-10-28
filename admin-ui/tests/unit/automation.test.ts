import { createFormatter, createTranslator } from "next-intl"
import { describe, expect, it } from "vitest"
import en from "../../messages/en.json" with { type: "json" }
import fr from "../../messages/fr.json" with { type: "json" }
import { automationStatus, groups, parseAutomation, verdictTone, type Schedule } from "@/lib/automation"
import { describeSchedule } from "@/lib/schedule-text"

const calendar = (expression: string, weekdays: string[], days: string, times: string[], every: "hour" | "minutes" | null = null, randomized_delay_s = 0, timezone = "Europe/Paris") => {
  const [minute, step] = expression.split(" ").at(-1)!.split(":")[1].split("/")
  return { kind: "calendar", timezone, expression, weekdays, days, times, every, minute: every === null ? null : minute, step_min: every === "minutes" ? Number(step) : null, randomized_delay_s }
}

const GROUPS: Record<string, string[]> = {
  refresh: ["worker-refresh", "worker-refresh-retry", "worker-refresh-integrity"],
  backups: ["backup-nightly", "backup-weekly", "incus-snapshots"],
  storage: ["pool-scrub", "ssd-trim"],
  monitoring: ["metrics", "alert-mail-retries", "network-watchdog"],
  system: ["package-lists", "security-updates"],
}
const IDS = Object.values(GROUPS).flat()
const groupOf = (id: string) => Object.entries(GROUPS).find(([, ids]) => ids.includes(id))?.[0] ?? "system"

const readable = (id: string, schedule: object | null, extra: object = {}) => ({
  id,
  group: groupOf(id),
  notes: [],
  grace_s: 3600,
  units: { timer: `${id}.timer`, service: `${id}.service` },
  schedule,
  expected: { last: "2026-10-06T12:00:00+02:00", next: "2026-10-07T12:00:00+02:00" },
  last_run: { start: "2026-10-06T12:00:06+02:00", end: "2026-10-06T12:00:06+02:00", outcome: "ok", detail: { code: "systemd_result", args: { result: "success" } }, diagnostic: null },
  verdict: "ok",
  reason: null,
  ...extra,
})

function report(mechanisms: unknown[] = IDS.map((id) => readable(id, calendar("*-*-* 12:00:00", [], "*", ["12:00"])))) {
  return JSON.stringify({ generated: "2026-10-06T20:43:00+02:00", mechanisms })
}

describe("automation report", () => {
  it("reads every mechanism of the contract, an unreadable one included", () => {
    const ids = IDS
    const mechanisms = ids.map((id) => (id === "metrics" ? { id, group: "monitoring", notes: [], verdict: "n/a", reason: "state_unreadable", error: "year 586524 is out of range" } : readable(id, calendar("*-*-* 12:00:00", [], "*", ["12:00"]))))
    mechanisms[1] = readable("worker-refresh-retry", calendar("*-*-* *:00:00", [], "*", [], "hour"), { notes: ["acts_only_when_projects_deferred"], details: { last_retry_report: { outcome: "complete", at: "2026-10-06T20:00:15+02:00" } } })
    const parsed = parseAutomation(report(mechanisms))
    expect(parsed.mechanisms).toHaveLength(13)
    expect(parsed.mechanisms.find((mechanism) => mechanism.id === "metrics")).toEqual({ id: "metrics", group: "monitoring", notes: [], verdict: "n/a", reason: "state_unreadable", error: "year 586524 is out of range" })
  })

  it("takes the mechanisms and their groups from the report alone, in its order, a new one included", () => {
    const extra = readable("new-timer", { kind: "interval", every_s: 60 }, { group: "storage" })
    const parsed = parseAutomation(report([...IDS.map((id) => readable(id, { kind: "interval", every_s: 60 })), extra]))
    expect(groups(parsed).map(({ group, mechanisms }) => [group, mechanisms.map((entry) => entry.id)])).toEqual([
      ["refresh", ["worker-refresh", "worker-refresh-retry", "worker-refresh-integrity"]],
      ["backups", ["backup-nightly", "backup-weekly", "incus-snapshots"]],
      ["storage", ["pool-scrub", "ssd-trim", "new-timer"]],
      ["monitoring", ["metrics", "alert-mail-retries", "network-watchdog"]],
      ["system", ["package-lists", "security-updates"]],
    ])
    expect(groups(parseAutomation(report([readable("metrics", { kind: "interval", every_s: 60 })])))).toHaveLength(1)
  })

  it("reads the alert rules, the security updates of admin and of every project container, and a mechanism without schedule", () => {
    const rules = readable("alert-rules", { kind: "interval", every_s: 300 }, { group: "monitoring", units: undefined, expected: { last: null, next: null }, last_run: { start: "2026-10-06T20:43:00+02:00", end: "2026-10-06T20:43:00+02:00", outcome: "attention", detail: { code: "alerts_firing", args: {} }, diagnostic: null }, verdict: "attention", details: { rules: [{ name: "Disk almost full", state: "firing", disabled: false }], missing: [], disabled: [], unhealthy: [], firing: ["Disk almost full"] } })
    const admin = readable("admin-security-updates", calendar("*-*-* 06:00:00", [], "*", ["06:00"], null, 3600, "Etc/UTC"), { group: "system", place: "default/admin" })
    const projects = readable("project-security-updates", null, { group: "system", place: "projects", expected: { last: null, next: null }, last_run: { start: null, end: null, outcome: null, detail: null, diagnostic: null }, verdict: "n/a", reason: "no_project_container", details: { instances: [] } })
    const withRows = readable("project-security-updates", calendar("*-*-* 06:00:00", [], "*", ["06:00"], null, 3600, "Etc/UTC"), { group: "system", place: "projects", details: { instances: [{ instance: "projects/alpha", verdict: "ok", reason: null, last_run: { start: null, end: null, outcome: null, detail: null, diagnostic: null }, expected: { last: null, next: null }, package_lists: { verdict: "ok", reason: null, last_run: { start: null, end: null, outcome: null, detail: null, diagnostic: null }, expected: { last: null, next: null } } }] } })
    expect(parseAutomation(report([rules, admin, projects])).mechanisms.map((entry) => entry.id)).toEqual(["alert-rules", "admin-security-updates", "project-security-updates"])
    expect(parseAutomation(report([withRows])).mechanisms[0]).toMatchObject({ place: "projects", details: { instances: [{ instance: "projects/alpha", verdict: "ok" }] } })
    const unreadableRow = { instance: "projects/beta", verdict: "n/a", reason: "state_unreadable", last_run: null, expected: null, error: "incus exec timed out" }
    const allUnreadable = readable("project-security-updates", null, { group: "system", place: "projects", verdict: "n/a", reason: "state_unreadable", details: { instances: [unreadableRow] } })
    expect(parseAutomation(report([allUnreadable])).mechanisms[0]).toMatchObject({ verdict: "n/a", details: { instances: [{ instance: "projects/beta", last_run: null, expected: null, error: "incus exec timed out" }] } })
    const mixed = readable("project-security-updates", calendar("*-*-* 06:00:00", [], "*", ["06:00"], null, 3600, "Etc/UTC"), { group: "system", place: "projects", verdict: "n/a", reason: "state_unreadable", details: { instances: [{ instance: "projects/alpha", verdict: "ok", reason: null, last_run: { start: null, end: null, outcome: null, detail: null, diagnostic: null }, expected: { last: null, next: null }, package_lists: { verdict: "ok", reason: null, last_run: { start: null, end: null, outcome: null, detail: null, diagnostic: null }, expected: { last: null, next: null } } }, unreadableRow] } })
    expect(parseAutomation(report([mixed])).mechanisms[0]).not.toHaveProperty("outOfContract")
    const meterPurge = readable("signoz-meter-purge", calendar("*-*-* *:45:00", [], "*", [], "hour", 0, "Europe/Paris"), { group: "monitoring", place: "default/admin", last_run: { start: "2026-10-06T20:00:00+02:00", end: "2026-10-06T20:00:01+02:00", outcome: "ok", detail: { code: "journal_job", args: { result: "done" } }, diagnostic: null } })
    expect(parseAutomation(report([meterPurge])).mechanisms[0]).toMatchObject({ id: "signoz-meter-purge", place: "default/admin" })
  })

  it("reads the package lists folded into the security updates, as worker-metrics writes them", () => {
    const upgrade = { start: "2026-10-07T08:50:00+02:00", end: "2026-10-07T08:51:00+02:00", outcome: "ok", detail: { code: "systemd_result", args: { result: "success" } }, diagnostic: null }
    const lists = { verdict: "failed", reason: null, last_run: { start: "2026-10-07T08:45:00+02:00", end: "2026-10-07T08:46:00+02:00", outcome: "failed", detail: { code: "systemd_result", args: { result: "exit-code" } }, diagnostic: null }, expected: { last: "2026-10-07T08:00:00+02:00", next: "2026-10-07T20:00:00+02:00" } }
    const schedule = { kind: "calendar", expression: "*-*-* 06:00:00", weekdays: [], days: "*", times: ["06:00"], every: null, minute: null, step_min: null, randomized_delay_s: 3600, timezone: "Etc/UTC" }
    const expected = { last: "2026-10-07T08:00:00+02:00", next: "2026-10-08T08:00:00+02:00" }
    const admin = { schedule, expected, last_run: upgrade, details: { package_lists: lists }, id: "admin-security-updates", group: "system", notes: [], grace_s: 3600, verdict: "failed", reason: "package_lists", units: { timer: "apt-daily-upgrade.timer", service: "apt-daily-upgrade.service" }, place: "default/admin" }
    const passed = { ...lists, verdict: "ok", last_run: upgrade }
    const unreadable = { instance: "projects/charlie", verdict: "n/a", reason: "state_unreadable", last_run: null, expected: null, error: "incus exec timed out" }
    const projects = { ...admin, id: "project-security-updates", place: "projects", verdict: "n/a", reason: "state_unreadable", details: { instances: [{ instance: "projects/alpha", verdict: "failed", reason: "package_lists", last_run: upgrade, expected, package_lists: lists }, { instance: "projects/bravo", verdict: "ok", reason: null, last_run: upgrade, expected, package_lists: passed }, unreadable] } }
    const parsed = parseAutomation(report([admin, projects]))
    expect(parsed.mechanisms.every((entry) => !("outOfContract" in entry))).toBe(true)
    expect(parsed.mechanisms[0]).toMatchObject({ verdict: "failed", reason: "package_lists", last_run: { outcome: "ok" }, details: { package_lists: lists } })
    expect(parsed.mechanisms[1]).toMatchObject({ details: { instances: [{ instance: "projects/alpha", reason: "package_lists", package_lists: lists }, { instance: "projects/bravo", reason: null, package_lists: passed }, unreadable] } })
    const withoutLists = { ...projects, details: { instances: [{ instance: "projects/alpha", verdict: "ok", reason: null, last_run: upgrade, expected }] } }
    const listsOnUnreadable = { ...projects, details: { instances: [{ ...unreadable, package_lists: lists }] } }
    expect(parseAutomation(report([withoutLists])).mechanisms[0]).toMatchObject({ outOfContract: true, error: expect.stringMatching(/^details\.instances: /) })
    expect(parseAutomation(report([listsOnUnreadable])).mechanisms[0]).toMatchObject({ outOfContract: true })
  })

  it("needs the minute exactly on a repeated calendar schedule, the step exactly on a repeat every few minutes, and fixed times otherwise", () => {
    const hourly = calendar("*-*-* *:45:00", [], "*", [], "hour")
    const steps = calendar("*-*-* *:00/5:00", [], "*", [], "minutes")
    const daily = calendar("*-*-* 06:00:00", [], "*", ["06:00"])
    const entries = [hourly, steps, { ...hourly, minute: null }, { ...daily, minute: "00" }, { ...hourly, minute: "75" }, { ...steps, step_min: null }, { ...hourly, step_min: 5 }, { ...steps, step_min: 0 }, { ...steps, times: ["06:00"] }, { ...daily, times: [] }].map((schedule, index) => readable(`entry-${index}`, schedule))
    expect(parseAutomation(report(entries)).mechanisms.map((entry) => ("outOfContract" in entry ? entry.error.split(":")[0] : "ok"))).toEqual(["ok", "ok", "schedule.minute", "schedule.minute", "schedule.minute", "schedule.step_min", "schedule.step_min", "schedule.step_min", "schedule.times", "schedule.times"])
  })

  it("makes a key outside the contract an error on its entry, never dropping it silently", () => {
    const base = readable("backup-weekly", { kind: "interval", every_s: 60 })
    const parsed = parseAutomation(report([{ ...base, details: { checks: { restore: { ok: false } } } }, { ...base, id: "backup-nightly", owner: "root" }, { ...base, id: "pool-scrub", details: { package_lists: { verdict: "ok", reason: null, last_run: base.last_run, expected: base.expected, schedule: null } } }]))
    expect(parsed.mechanisms.map((entry) => ("outOfContract" in entry ? entry.error : null))).toEqual([expect.stringMatching(/^details: Unrecognized key: "checks"/), expect.stringMatching(/Unrecognized key: "owner"/), expect.stringMatching(/^details\.package_lists: Unrecognized key: "schedule"/)])
    expect(() => parseAutomation(JSON.stringify({ generated: "2026-10-06T20:43:00+02:00", timezone: "Europe/Paris", mechanisms: [], version: 2 }))).toThrow(/Unrecognized key: "version"/)
    expect(parseAutomation(JSON.stringify({ generated: "2026-10-06T20:43:00+02:00", timezone: null, mechanisms: [] })).mechanisms).toEqual([])
  })

  it("keeps every other entry when one is outside the contract, that one becoming an error on its own row", () => {
    const all = IDS.map((id) => readable(id, { kind: "interval", every_s: 60 }))
    const parsed = parseAutomation(report(all.map((mechanism, index) => (index === 0 ? { ...mechanism, verdict: "great" } : index === 1 ? { ...mechanism, last_run: { ...mechanism.last_run, outcome: "unfinished" } } : mechanism))))
    expect(parsed.mechanisms).toHaveLength(IDS.length)
    expect(parsed.mechanisms[0]).toEqual({ id: "worker-refresh", group: "refresh", position: 0, notes: [], verdict: "n/a", reason: "state_unreadable", error: expect.stringMatching(/^verdict: /), outOfContract: true })
    expect(parsed.mechanisms[1]).toMatchObject({ id: "worker-refresh-retry", outOfContract: true, error: expect.stringMatching(/^last_run\.outcome: /) })
    expect(parsed.mechanisms.slice(2).every((mechanism) => !("outOfContract" in mechanism))).toBe(true)
  })

  it("keeps an entry whose id and group are unreadable, at its position, and names the first faults briefly", () => {
    const parsed = parseAutomation(report([readable("metrics", { kind: "interval", every_s: 60 }), { group: 3, verdict: "great", schedule: "x" }, "not an object"]))
    expect(parsed.mechanisms[1]).toMatchObject({ id: null, group: null, position: 1, outOfContract: true, error: expect.stringMatching(/\(\+\d+\)$/) })
    expect(parsed.mechanisms[2]).toMatchObject({ id: null, group: null, position: 2, outOfContract: true })
    expect(groups(parsed).map(({ group }) => group)).toEqual(["monitoring", null])
  })

  it("refuses only a report whose generation time or list itself is unreadable, or that lists a mechanism twice", () => {
    const all = IDS.map((id) => readable(id, { kind: "interval", every_s: 60 }))
    expect(() => parseAutomation(report([...all, all[0]]))).toThrow("mechanisms listed twice: worker-refresh")
    expect(() => parseAutomation(JSON.stringify({ generated: "yesterday", mechanisms: all }))).toThrow(/^generated: /)
    expect(() => parseAutomation(JSON.stringify({ generated: "2026-10-06T20:43:00+02:00", mechanisms: {} }))).toThrow(/^mechanisms: /)
  })

  it.each([
    ["ok", null, "ok"],
    ["running", null, "neutral"],
    ["pending", "expected_run_within_grace", "neutral"],
    ["n/a", "no_run_yet", "neutral"],
    ["n/a", "no_running_instance_to_snapshot", "neutral"],
    ["attention", null, "attention"],
    ["missed", "no_run_within_grace_of_due_expected_time", "danger"],
    ["failed", "due_expected_run_failed", "danger"],
    ["n/a", "no_project_container", "neutral"],
    ["failed", null, "danger"],
    ["skipped", null, "danger"],
    ["disabled", "timer_inactive", "danger"],
    ["n/a", "state_unreadable", "danger"],
    ["failed", "package_lists", "danger"],
    ["missed", "package_lists", "danger"],
  ] as const)("shows %s (%s) as %s", (verdict, reason, tone) => {
    expect(verdictTone({ verdict, reason })).toBe(tone)
  })
})

describe("automation report freshness", () => {
  const GENERATED = Date.parse("2026-10-06T20:43:00+02:00")
  const withMetrics = (metrics: object) => report(IDS.map((id) => (id === "metrics" ? metrics : readable(id, calendar("*-*-* 12:00:00", [], "*", ["12:00"])))))
  const fresh = withMetrics(readable("metrics", { kind: "interval", every_s: 60 }, { grace_s: 300 }))

  it("is current up to the interval plus the grace of the metrics mechanism, which writes it", () => {
    expect(automationStatus(fresh, GENERATED + 360_000)).toMatchObject({ report: { generated: "2026-10-06T20:43:00+02:00" } })
    expect(automationStatus(fresh, GENERATED - 5_000)).toHaveProperty("report")
  })

  it("is an explicit error once older than that bound, never its old verdicts", () => {
    expect(automationStatus(fresh, GENERATED + 361_000)).toEqual({ error: "stale", generated: "2026-10-06T20:43:00+02:00", ageS: 361, boundS: 360 })
    const slower = withMetrics(readable("metrics", { kind: "interval", every_s: 120 }, { grace_s: 600 }))
    expect(automationStatus(slower, GENERATED + 700_000)).toHaveProperty("report")
    expect(automationStatus(slower, GENERATED + 721_000)).toEqual({ error: "stale", generated: "2026-10-06T20:43:00+02:00", ageS: 721, boundS: 720 })
  })

  it("cannot be judged when the metrics mechanism is unreadable or not on an interval", () => {
    expect(automationStatus(withMetrics({ id: "metrics", group: "monitoring", notes: [], verdict: "n/a", reason: "state_unreadable", error: "year 586524 is out of range" }), GENERATED)).toEqual({ error: "freshnessUnknown", detail: "the metrics mechanism, whose cadence bounds the age of this report, is unreadable: year 586524 is out of range" })
    expect(automationStatus(withMetrics(readable("metrics", { kind: "cron", timezone: "Europe/Paris", expression: "* * * * *", times: [] })), GENERATED)).toEqual({ error: "freshnessUnknown", detail: "the metrics mechanism has no interval schedule" })
    expect(automationStatus(withMetrics(readable("metrics", { kind: "interval", every_s: null })), GENERATED)).toEqual({ error: "freshnessUnknown", detail: "the metrics mechanism has no interval schedule" })
  })

  it("cannot be judged without a metrics mechanism", () => {
    expect(automationStatus(report([readable("worker-refresh", { kind: "interval", every_s: 60 })]), GENERATED)).toEqual({ error: "freshnessUnknown", detail: "the report has no metrics mechanism, whose cadence bounds its age" })
  })

  it("reports an unreadable file before its age", () => {
    expect(automationStatus("{", GENERATED)).toMatchObject({ error: "unreadable" })
  })
})

describe("schedule in words", () => {
  const describeIn = (locale: "fr" | "en", schedule: Schedule | null) => describeSchedule(schedule, createTranslator({ locale, messages: locale === "fr" ? fr : en, namespace: "automation.schedule" }), createFormatter({ locale, timeZone: "Europe/Paris" }), "Europe/Paris")

  it.each([
    [calendar("*-*-01,15 04:00:00", [], "01,15", ["04:00"]), "Chaque mois, le 1 et le 15 à 04:00", "Every month, day 1 and day 15 at 04:00"],
    [calendar("*-*-* *:00:00", [], "*", [], "hour"), "Toutes les heures, à la minute 00", "Every hour, at minute 00"],
    [calendar("*-*-* *:45:00", [], "*", [], "hour", 0, "Etc/UTC"), "Toutes les heures, à la minute 45 (Etc/UTC)", "Every hour, at minute 45 (Etc/UTC)"],
    [calendar("*-*-* *:00/5:00", [], "*", [], "minutes", 0, "Etc/UTC"), "Toutes les 5 minutes (Etc/UTC)", "Every 5 minutes (Etc/UTC)"],
    [calendar("*-*-* *:02/10:00", [], "*", [], "minutes"), "Toutes les 10 minutes, à partir de la minute 02", "Every 10 minutes, from minute 02"],
    [calendar("Sat *-*-* *:00/1:00", ["Sat"], "*", [], "minutes"), "Chaque samedi, chaque minute", "Every Saturday, every minute"],
    [calendar("Sat *-*-* *:15:00", ["Sat"], "*", [], "hour"), "Chaque samedi, toutes les heures, à la minute 15", "Every Saturday, every hour, at minute 15"],
    [calendar("*-*-* 12:00:00", [], "*", ["12:00"]), "Tous les jours à 12:00", "Every day at 12:00"],
    [calendar("Sun *-*-* 01:00:00", ["Sun"], "*", ["01:00"]), "Chaque dimanche à 01:00", "Every Sunday at 01:00"],
    [calendar("Sat *-*-02..08 03:30:00", ["Sat"], "02..08", ["03:30"]), "Chaque mois, le samedi du 2 au 8 à 03:30", "Every month, on Saturday between day 2 and day 8 at 03:30"],
    [calendar("*-*-* 06,18:00:00", [], "*", ["06:00", "18:00"], null, 43200), "Tous les jours à 06:00 et 18:00, décalage aléatoire jusqu'à 12\u202fh", "Every day at 06:00 and 18:00, random delay up to 12 hr"],
    [calendar("Mon *-*-* 00:00:00", ["Mon"], "*", ["00:00"], null, 6000), "Chaque lundi à 00:00, décalage aléatoire jusqu'à 1\u202fh 40\u00a0min", "Every Monday at 00:00, random delay up to 1 hr 40 min"],
    [{ kind: "cron", timezone: "Europe/Paris", expression: "0 3 * * *", times: ["03:00"] }, "Tous les jours à 03:00", "Every day at 03:00"],
    [{ kind: "cron", timezone: "Europe/Paris", expression: "0 3 * * 1", times: ["03:00"] }, "Expression cron 0 3 * * 1", "Cron expression 0 3 * * 1"],
    [{ kind: "interval", every_s: 120 }, "Toutes les 2 minutes", "Every 2 minutes"],
    [{ kind: "interval", every_s: 60 }, "Chaque minute", "Every minute"],
    [{ kind: "interval", every_s: 7200 }, "Toutes les 2 heures", "Every 2 hours"],
    [calendar("*-*-* 06:00:00", [], "*", ["06:00"], null, 20), "Tous les jours à 06:00, décalage aléatoire jusqu'à 20\u202fs", "Every day at 06:00, random delay up to 20 sec"],
    [calendar("*-*-* 06:00:00", [], "*", ["06:00"], null, 3599), "Tous les jours à 06:00, décalage aléatoire jusqu'à 1\u202fh", "Every day at 06:00, random delay up to 1 hr"],
    [calendar("*-*-* 06:00:00", [], "*", ["06:00"], null, 0, "Etc/UTC"), "Tous les jours à 06:00 (Etc/UTC)", "Every day at 06:00 (Etc/UTC)"],
    [{ kind: "interval", every_s: null }, "Intervalle inconnu", "Unknown interval"],
    [null, "Aucun calendrier : rien à faire pour l'instant", "No schedule: nothing to do for now"],
  ] as [Schedule | null, string, string][])("says %j in French and English", (schedule, french, english) => {
    expect(describeIn("fr", schedule)).toBe(french)
    expect(describeIn("en", schedule)).toBe(english)
  })
})
