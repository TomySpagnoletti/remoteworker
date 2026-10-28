import { readFile } from "node:fs/promises"
import { z } from "zod"
import { built } from "@/lib/built"

const RUN_ID = /^run-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/

const timestamp = z.iso.datetime({ offset: true })
const runId = z.string().regex(RUN_ID)

export const BACKUP_MESSAGES: Record<string, string[]> = JSON.parse(built(process.env.WORKER_BACKUP_MESSAGES, "WORKER_BACKUP_MESSAGES", "worker-backup-helper"))
const NUMBERS = new Set(built(process.env.WORKER_BACKUP_NUMBERS, "WORKER_BACKUP_NUMBERS", "worker-backup-helper").split(" "))

export type BackupMessage = { code: string; args: Record<string, BackupArg>; diagnostic: string | null }
export type BackupArg = number | string | (string | null)[] | BackupMessage[]

const ARG_SCHEMA = (name: string): z.ZodType => (NUMBERS.has(name) ? z.number().int().nonnegative() : name === "causes" ? z.array(messageSchema) : name === "earlier" ? z.array(runId.nullable()) : name === "kept" ? z.array(runId) : z.union([z.string(), z.array(z.string())]))

function typedArgs(message: { code: string; args: Record<string, BackupArg> }, ctx: z.RefinementCtx) {
  if (!Object.hasOwn(BACKUP_MESSAGES, message.code)) return
  for (const [name, value] of Object.entries(message.args)) {
    const parsed = ARG_SCHEMA(name).safeParse(value)
    if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", message: issue.message, path: ["args", name, ...issue.path] })
  }
}

const baseMessage = z.strictObject({ code: z.string().regex(/^[a-z_]+$/), args: z.record(z.string(), z.custom<BackupArg>((value) => z.json().safeParse(value).success)), diagnostic: z.string().nullable() })
const messageSchema: z.ZodType<BackupMessage> = baseMessage.superRefine(typedArgs)
const checkSchema = baseMessage.extend({ at: timestamp, ok: z.boolean() }).superRefine(typedArgs).nullable()

const elementSchema = z.object({
  element: z.string().min(1),
  kind: z.enum(["instance", "volume", "files", "incus-db"]),
  group: z.enum(["system", "project"]),
  label: z.string().min(1),
  project: z.string().nullable(),
  state: z.enum(["committed", "substitute", "missing", "deleted", "exported", "failed"]),
  snapshot: z.string().nullable(),
  snapshot_run: runId.nullable(),
  read_bytes: z.number().int().nonnegative().nullable(),
  added_bytes: z.number().int().nonnegative().nullable(),
  reasons: z.array(messageSchema),
})

const runSchema = z.object({
  mode: z.enum(["nightly", "weekly"]),
  run: runId,
  started: timestamp,
  finished: timestamp,
  outcome: z.enum(["complete", "partial", "failed"]),
  committed: z.boolean(),
  manifest: z.string().nullable(),
  elements: z.array(elementSchema),
  failures: z.array(baseMessage.extend({ step: z.string() }).superRefine(typedArgs)),
})

const modeSchema = z.object({ latest: runSchema.nullable(), committed: runSchema.nullable() })

const summarySchema = z.object({
  generated: timestamp,
  modes: z.object({ nightly: modeSchema, weekly: modeSchema }),
  integrity: z.object({
    structure: checkSchema,
    restore: checkSchema,
    remote_hash: checkSchema,
  }),
})

export type BackupSummary = z.infer<typeof summarySchema>
export type BackupRun = z.infer<typeof runSchema>
export type BackupElement = z.infer<typeof elementSchema>
export type BackupMode = keyof BackupSummary["modes"]
export type BackupStatus = { summary: BackupSummary } | { error: "missing" | "unreadable"; detail?: string }

export function parseBackupSummary(json: string): BackupSummary {
  return summarySchema.parse(JSON.parse(json))
}

export async function readBackupSummary(path: string): Promise<BackupStatus> {
  let json: string
  try {
    json = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { error: "missing" }
    return { error: "unreadable", detail: error instanceof Error ? error.message : String(error) }
  }
  try {
    return { summary: parseBackupSummary(json) }
  } catch (error) {
    return { error: "unreadable", detail: error instanceof Error ? error.message : String(error) }
  }
}

export function runDate(run: string): Date {
  const [, year, month, day, hour, minute, second] = run.match(RUN_ID)!
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)))
}

export type ProjectBackup = { run: null } | { run: BackupRun; elements: BackupElement[] }

export function projectBackup(summary: BackupSummary, project: string): ProjectBackup {
  const run = summary.modes.weekly.committed
  if (run === null) return { run: null }
  return { run, elements: run.elements.filter((element) => element.group === "project" && element.project === project) }
}
