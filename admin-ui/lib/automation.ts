import { readFile } from "node:fs/promises"
import { z } from "zod"

const timestamp = z.iso.datetime({ offset: true })

const scheduleSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("calendar"), timezone: z.string().min(1), expression: z.string(), weekdays: z.array(z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])), days: z.string().regex(/^(\*|\d{1,2}(\.\.\d{1,2})?(,\d{1,2}(\.\.\d{1,2})?)*)$/), times: z.array(z.string().regex(/^\d{2}:\d{2}$/)), every: z.enum(["hour", "minutes"]).nullable(), minute: z.string().regex(/^[0-5]\d$/).nullable(), step_min: z.number().int().min(1).max(59).nullable(), randomized_delay_s: z.number().int().nonnegative() })
    .refine((schedule) => (schedule.every !== null) === (schedule.minute !== null), { message: "minute is set exactly when every is set", path: ["minute"] })
    .refine((schedule) => (schedule.every === "minutes") === (schedule.step_min !== null), { message: "step_min is set exactly when every is minutes", path: ["step_min"] })
    .refine((schedule) => (schedule.every === null) === (schedule.times.length > 0), { message: "times are set exactly when every is not", path: ["times"] }),
  z.strictObject({ kind: z.literal("interval"), every_s: z.number().int().positive().nullable() }),
  z.strictObject({ kind: z.literal("cron"), timezone: z.string().min(1), expression: z.string(), times: z.array(z.string().regex(/^\d{2}:\d{2}$/)) }),
])

const detailSchema = z.strictObject({ code: z.string().min(1), args: z.record(z.string(), z.union([z.string(), z.number()])) })

export type RunDetail = z.infer<typeof detailSchema>

const verdictSchema = z.enum(["ok", "attention", "running", "pending", "missed", "failed", "skipped", "disabled", "n/a"])

const lastRunSchema = z.strictObject({ start: timestamp.nullable(), end: timestamp.nullable(), outcome: z.enum(["ok", "attention", "failed", "skipped", "running"]).nullable(), detail: detailSchema.nullable(), diagnostic: z.string().nullable() })

const expectedSchema = z.strictObject({ last: timestamp.nullable(), next: timestamp.nullable() })

const reasonSchema = z.enum(["package_lists", "timer_inactive", "expected_run_within_grace", "no_run_within_grace_of_due_expected_time", "due_expected_run_failed", "no_run_within_interval", "no_run_yet", "no_snapshot_for_due_expected_time", "no_running_instance_to_snapshot", "no_project_container", "state_unreadable"])

const unitRunSchema = { verdict: verdictSchema, reason: reasonSchema.nullable(), last_run: lastRunSchema, expected: expectedSchema }

const packageListsSchema = z.strictObject(unitRunSchema)

const instanceSchema = z.union([
  z.strictObject({ instance: z.string(), ...unitRunSchema, package_lists: packageListsSchema }),
  z.strictObject({ instance: z.string(), verdict: z.literal("n/a"), reason: z.literal("state_unreadable"), error: z.string(), last_run: z.null(), expected: z.null() }),
])

const detailsSchema = z.strictObject({
  last_retry_report: z.strictObject({ outcome: z.enum(["complete", "action-needed", "failed", "running"]), at: timestamp }).optional(),
  instances: z.union([z.array(z.string()), z.array(instanceSchema)]).optional(),
  volumes: z.array(z.string()).optional(),
  rules: z.array(z.strictObject({ name: z.string(), state: z.string().nullable(), disabled: z.boolean().nullable() })).optional(),
  disabled: z.array(z.string()).optional(),
  unhealthy: z.array(z.string()).optional(),
  firing: z.array(z.string()).optional(),
  missing: z.array(z.string()).optional(),
  package_lists: packageListsSchema.optional(),
})

const noteSchema = z.enum(["acts_only_when_projects_deferred"])

const identity = { id: z.string().min(1), group: z.string().min(1) }

const readableSchema = z.strictObject({
  ...identity,
  notes: z.array(noteSchema),
  grace_s: z.number().int().nonnegative(),
  units: z.strictObject({ timer: z.string(), service: z.string() }).optional(),
  place: z.string().min(1).optional(),
  schedule: scheduleSchema.nullable(),
  expected: expectedSchema,
  last_run: lastRunSchema,
  verdict: verdictSchema,
  reason: reasonSchema.nullable(),
  details: detailsSchema.optional(),
})

const unreadableSchema = z.strictObject({ ...identity, notes: z.array(noteSchema), verdict: z.literal("n/a"), reason: z.literal("state_unreadable"), error: z.string() })

const reportSchema = z.strictObject({ generated: timestamp, timezone: z.unknown().optional(), mechanisms: z.array(z.unknown()) })

export type ReadableMechanism = z.infer<typeof readableSchema>
export type UnreadableMechanism = z.infer<typeof unreadableSchema>
export type OutOfContract = { id: string | null; group: string | null; position: number; notes: []; verdict: "n/a"; reason: "state_unreadable"; error: string; outOfContract: true }
export type Mechanism = ReadableMechanism | UnreadableMechanism | OutOfContract
export type AutomationReport = { generated: string; mechanisms: Mechanism[] }
export type Schedule = z.infer<typeof scheduleSchema>
export type Verdict = Mechanism["verdict"]
export type AutomationStatus = { report: AutomationReport } | { error: "missing" | "unreadable" | "freshnessUnknown"; detail?: string } | { error: "stale"; generated: string; ageS: number; boundS: number }

export type Freshness = { fresh: true } | { fresh: false; ageS: number; boundS: number } | { unknown: string }

export const METRICS = "metrics"

export function freshness(report: AutomationReport, now: number): Freshness {
  const metrics = mechanism(report, METRICS)
  if (!metrics) return { unknown: `the report has no ${METRICS} mechanism, whose cadence bounds its age` }
  if ("error" in metrics) return { unknown: `the metrics mechanism, whose cadence bounds the age of this report, is unreadable: ${metrics.error}` }
  if (metrics.schedule?.kind !== "interval" || metrics.schedule.every_s === null) return { unknown: `the metrics mechanism has no interval schedule` }
  const boundS = metrics.schedule.every_s + metrics.grace_s
  const ageS = Math.floor((now - Date.parse(report.generated)) / 1000)
  return ageS <= boundS ? { fresh: true } : { fresh: false, ageS, boundS }
}

export type VerdictTone = "ok" | "neutral" | "attention" | "danger"

export function verdictTone(mechanism: Pick<Mechanism, "verdict" | "reason">): VerdictTone {
  if (mechanism.verdict === "ok") return "ok"
  if (mechanism.verdict === "running" || mechanism.verdict === "pending" || (mechanism.verdict === "n/a" && (mechanism.reason === "no_run_yet" || mechanism.reason === "no_running_instance_to_snapshot" || mechanism.reason === "no_project_container"))) return "neutral"
  if (mechanism.verdict === "attention") return "attention"
  return "danger"
}

function summary(error: z.ZodError): string {
  const shown = error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "report"}: ${issue.message}`)
  return error.issues.length > shown.length ? `${shown.join("; ")} (+${error.issues.length - shown.length})` : shown.join("; ")
}

function entry(raw: unknown, position: number): Mechanism {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null
  const parsed = (record !== null && "error" in record ? unreadableSchema : readableSchema).safeParse(raw)
  if (parsed.success) return parsed.data
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null)
  return { id: text(record?.id), group: text(record?.group), position, notes: [], verdict: "n/a", reason: "state_unreadable", error: summary(parsed.error), outOfContract: true }
}

export function parseAutomation(json: string): AutomationReport {
  const parsed = reportSchema.safeParse(JSON.parse(json))
  if (!parsed.success) throw new Error(summary(parsed.error))
  const mechanisms = parsed.data.mechanisms.map(entry)
  const ids = mechanisms.flatMap((mechanism) => (mechanism.id === null ? [] : [mechanism.id]))
  const twice = ids.filter((id, index) => ids.indexOf(id) !== index)
  if (twice.length > 0) throw new Error(`mechanisms listed twice: ${[...new Set(twice)].join(", ")}`)
  return { generated: parsed.data.generated, mechanisms }
}

export function mechanism(report: AutomationReport, id: string): Mechanism | undefined {
  return report.mechanisms.find((candidate) => candidate.id === id)
}

export function groups(report: AutomationReport): { group: string | null; mechanisms: Mechanism[] }[] {
  const order = [...new Set(report.mechanisms.map((entry) => entry.group))]
  return order.map((group) => ({ group, mechanisms: report.mechanisms.filter((entry) => entry.group === group) }))
}

export function automationStatus(json: string, now: number): AutomationStatus {
  let report: AutomationReport
  try {
    report = parseAutomation(json)
  } catch (error) {
    return { error: "unreadable", detail: error instanceof Error ? error.message : String(error) }
  }
  const age = freshness(report, now)
  if ("unknown" in age) return { error: "freshnessUnknown", detail: age.unknown }
  return age.fresh ? { report } : { error: "stale", generated: report.generated, ageS: age.ageS, boundS: age.boundS }
}

export async function readAutomation(path: string): Promise<AutomationStatus> {
  let json: string
  try {
    json = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { error: "missing" }
    return { error: "unreadable", detail: error instanceof Error ? error.message : String(error) }
  }
  return automationStatus(json, Date.now())
}

export type DaySpec = { from: number; to: number }

export function parseDays(days: string): DaySpec[] | null {
  if (days === "*") return null
  return days.split(",").map((item) => {
    const [from, to] = item.split("..").map(Number)
    return { from, to: to ?? from }
  })
}

export function dailyCron(expression: string): boolean {
  return /^\S+ \S+ \* \* \*$/.test(expression)
}
