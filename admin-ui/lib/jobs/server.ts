import "server-only"
import { env } from "@/lib/env"
import { deletionOf, JobHistory, orderJobs, type DeletedProject } from "@/lib/jobs/history"
import { JobRegistry, type JobSnapshot } from "@/lib/jobs/registry"

const store = globalThis as typeof globalThis & { jobRegistry?: JobRegistry; jobHistory?: JobHistory }

function jobHistory(): JobHistory {
  store.jobHistory ??= new JobHistory(env().HISTORY_DIR)
  return store.jobHistory
}

export const jobs = (store.jobRegistry ??= new JobRegistry((snapshot) => jobHistory().append(snapshot)))

export async function projectJobs(project: string): Promise<JobSnapshot[]> {
  return orderJobs(jobs.forProject(project), await jobHistory().read(project))
}

export async function deletedProjects(active: ReadonlySet<string>): Promise<DeletedProject[]> {
  const names = (await knownProjects()).filter((name) => !active.has(name))
  const deleted = await Promise.all(names.map(async (name) => deletionOf(name, await projectJobs(name))))
  return deleted.filter((project) => project !== null).sort((a, b) => b.deletedAt - a.deletedAt)
}

export async function knownProjects(): Promise<string[]> {
  return [...new Set([...(await jobHistory().projects()), ...jobs.projects()])]
}

export async function nameContext(instances: readonly string[]): Promise<{ active: string[]; known: string[] }> {
  const lowered = instances.map((name) => name.toLowerCase())
  const busy = jobs.projects().filter((project) => jobs.isBusy(project))
  return { active: [...new Set([...lowered, ...busy])], known: [...new Set([...lowered, ...(await knownProjects())])] }
}
