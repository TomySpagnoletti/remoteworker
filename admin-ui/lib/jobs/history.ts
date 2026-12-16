import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { REDACTED, SECRET_INFO_KEYS, type JobError, type JobInfoKey, type JobKind, type JobSnapshot } from "@/lib/jobs/registry"
import { compareJobs } from "@/lib/jobs/paging"
import { isLoginUrl } from "@/lib/worker/parse"

export const HISTORY_LIMIT = 50

const LOGIN_KINDS: ReadonlySet<JobKind> = new Set(["claudeLogin", "codexLogin", "happierPair", "vercelLogin", "supabaseLogin", "m365Login", "gwsLogin", "twgLogin"])

export function redactOutput(kind: JobKind, output: string): string {
  const redacted = output.replace(/happier:\/\/\S+/g, REDACTED)
  if (!LOGIN_KINDS.has(kind)) return redacted
  return redacted
    .replace(/https?:\/\/\S+/g, (url) => (isLoginUrl(url) || /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url) ? REDACTED : url))
    .replace(/\b[A-Z0-9]{4,}-[A-Z0-9]{4,}\b/g, REDACTED)
    .replace(/(enter the code )[A-Z0-9]{6,16}\b/g, `$1${REDACTED}`)
}

function errorForHistory(kind: JobKind, error: JobError): JobError {
  return {
    ...error,
    ...(error.values ? { values: Object.fromEntries(Object.entries(error.values).map(([key, value]) => [key, typeof value === "string" ? redactOutput(kind, value) : value])) } : {}),
    ...(error.cleanup ? { cleanup: errorForHistory(kind, error.cleanup) } : {}),
  }
}

export function forHistory(snapshot: JobSnapshot): JobSnapshot {
  return {
    ...snapshot,
    info: Object.fromEntries(Object.entries(snapshot.info).filter(([key]) => !SECRET_INFO_KEYS.has(key as JobInfoKey))),
    awaitingInput: false,
    steps: snapshot.steps.map((step) => (step.error ? { ...step, error: errorForHistory(snapshot.kind, step.error) } : step)),
    output: redactOutput(snapshot.kind, snapshot.output),
  }
}

export class JobHistory {
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(private readonly directory: string) {}

  private file(project: string): string {
    return join(this.directory, `${project}.jsonl`)
  }

  private async lines(project: string): Promise<string[]> {
    let text: string
    try {
      text = await readFile(this.file(project), "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    }
    return text.split("\n").filter((line) => line !== "")
  }

  append(snapshot: JobSnapshot): Promise<void> {
    const previous = this.queues.get(snapshot.project) ?? Promise.resolve()
    const next = previous.then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const kept = [...(await this.lines(snapshot.project)), JSON.stringify(forHistory(snapshot))].slice(-HISTORY_LIMIT)
      const temporary = `${this.file(snapshot.project)}.${randomUUID()}.tmp`
      await writeFile(temporary, `${kept.join("\n")}\n`, { mode: 0o600 })
      await rename(temporary, this.file(snapshot.project))
    })
    this.queues.set(
      snapshot.project,
      next.catch(() => undefined)
    )
    return next
  }

  async projects(): Promise<string[]> {
    let entries: string[]
    try {
      entries = await readdir(this.directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    }
    return entries.filter((entry) => entry.endsWith(".jsonl")).map((entry) => entry.slice(0, -".jsonl".length))
  }

  async read(project: string): Promise<JobSnapshot[]> {
    return (await this.lines(project)).map((line) => JSON.parse(line) as JobSnapshot).reverse()
  }
}

export function orderJobs(live: JobSnapshot[], stored: JobSnapshot[]): JobSnapshot[] {
  const byId = new Map<string, JobSnapshot>()
  for (const job of [...live, ...stored]) if (!byId.has(job.id)) byId.set(job.id, job)
  return [...byId.values()].sort(compareJobs)
}

export type DeletedProject = { name: string; repo: string; deletedAt: number }

const createdInstance = (job: JobSnapshot) => job.kind === "provision" && job.steps.some((step) => step.id === "create" && step.state === "done")

export function deletionOf(name: string, jobs: JobSnapshot[]): DeletedProject | null {
  const decisive = jobs.find((job) => createdInstance(job) || (job.kind === "delete" && job.info.deletedAt !== undefined))
  if (decisive?.kind !== "delete" || decisive.info.deletedAt === undefined) return null
  if (decisive.info.repo === undefined) throw new Error(`deletion of ${name} recorded without its repository`)
  return { name, repo: decisive.info.repo, deletedAt: Date.parse(decisive.info.deletedAt) }
}
