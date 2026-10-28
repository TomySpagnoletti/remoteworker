import type { JobSnapshot } from "@/lib/jobs/registry"

export const JOB_PAGE = 15

export type JobCursor = { createdAt: number; id: string }

export type JobsPage = { jobs: JobSnapshot[]; more: boolean }

export type LoadedJobs = { first: string; older: JobSnapshot[]; more: boolean }

export function compareJobs(a: JobSnapshot, b: JobSnapshot): number {
  return Number(b.state === "running") - Number(a.state === "running") || b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
}

const before = (job: JobSnapshot, cursor: JobCursor) => job.createdAt < cursor.createdAt || (job.createdAt === cursor.createdAt && job.id < cursor.id)

export function jobPage(ordered: JobSnapshot[], after: JobCursor | null): JobsPage {
  const rest = after ? ordered.filter((job) => job.state !== "running" && before(job, after)) : ordered
  return { jobs: rest.slice(0, JOB_PAGE), more: rest.length > JOB_PAGE }
}

export function firstSignature(first: JobsPage): string {
  return first.jobs.map((job) => job.id).join(" ")
}

export function loaded(first: JobsPage): LoadedJobs {
  return { first: firstSignature(first), older: [], more: first.more }
}

export function shownJobs(first: JobsPage, state: LoadedJobs): JobSnapshot[] {
  return [...first.jobs, ...state.older]
}

export function nextCursor(first: JobsPage, state: LoadedJobs): JobCursor {
  const last = shownJobs(first, state).at(-1)!
  return { createdAt: last.createdAt, id: last.id }
}

export function withPage(state: LoadedJobs, requestedFor: string, page: JobsPage): LoadedJobs {
  return state.first === requestedFor ? { ...state, older: [...state.older, ...page.jobs], more: page.more } : state
}
