import { describe, expect, it } from "vitest"
import { orderJobs } from "@/lib/jobs/history"
import { JOB_PAGE, jobPage, loaded, nextCursor, shownJobs, withPage, firstSignature, type LoadedJobs, type JobsPage } from "@/lib/jobs/paging"
import type { JobSnapshot } from "@/lib/jobs/registry"

const job = (index: number, state: JobSnapshot["state"] = "done"): JobSnapshot => ({ id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, kind: "updateAgents", project: "alpha", state, createdAt: 1_000_000 + index * 1000, finishedAt: 1_000_000 + index * 1000 + 500, steps: [], info: {}, awaitingInput: false, cancelRequested: false, output: "" })

const history = (count: number, extra: JobSnapshot[] = []) => orderJobs(extra, Array.from({ length: count }, (_, index) => job(index + 1)))

function render(first: JobsPage, state: LoadedJobs): LoadedJobs {
  return state.first === firstSignature(first) ? state : loaded(first)
}

function loadMore(all: JobSnapshot[], first: JobsPage, state: LoadedJobs): LoadedJobs {
  return withPage(state, state.first, jobPage(all, nextCursor(first, state)))
}

const ids = (jobs: JobSnapshot[]) => jobs.map((one) => Number(one.id.slice(-12)))

describe("operations paging", () => {
  it("shows 15 operations, then 15 older ones each time, most recent first, until none is left", () => {
    const all = history(40)
    const first = jobPage(all, null)
    expect(JOB_PAGE).toBe(15)
    expect(ids(first.jobs)).toEqual(Array.from({ length: 15 }, (_, index) => 40 - index))
    let state = loaded(first)
    state = loadMore(all, first, state)
    state = loadMore(all, first, state)
    expect(ids(shownJobs(first, state))).toEqual(Array.from({ length: 40 }, (_, index) => 40 - index))
    expect(state.more).toBe(false)
  })

  it("offers more as soon as a new operation pushes the list past one page, though nothing was loaded before", () => {
    const before = jobPage(history(15), null)
    let state = loaded(before)
    expect(state.more).toBe(false)
    const all = history(15, [job(16, "running")])
    const after = jobPage(all, null)
    state = render(after, state)
    expect(state.more).toBe(true)
    state = loadMore(all, after, state)
    expect(ids(shownJobs(after, state))).toEqual(Array.from({ length: 16 }, (_, index) => 16 - index))
    expect(state.more).toBe(false)
  })

  it("never drops nor repeats an operation when a new one starts after more were loaded", () => {
    const before = history(40)
    let first = jobPage(before, null)
    let state = loadMore(before, first, loaded(first))
    expect(ids(shownJobs(first, state))).toHaveLength(30)
    const all = history(40, [job(41, "running")])
    first = jobPage(all, null)
    state = render(first, state)
    state = loadMore(all, first, state)
    state = loadMore(all, first, state)
    const shown = ids(shownJobs(first, state))
    expect(shown).toEqual(Array.from({ length: 41 }, (_, index) => 41 - index))
    expect(new Set(shown).size).toBe(shown.length)
  })

  it("ignores a page that arrives after the first page changed under it", () => {
    const all = history(40)
    const first = jobPage(all, null)
    const state = loaded(first)
    const page = jobPage(all, nextCursor(first, state))
    expect(withPage({ ...state, first: "another first page" }, state.first, page)).toEqual({ ...state, first: "another first page" })
  })

  it("keeps a running operation on the first page only, and orders operations started in the same millisecond by id", () => {
    const tie = { ...job(3), createdAt: job(2).createdAt }
    const all = orderJobs([job(1, "running")], [job(2), tie])
    expect(ids(all)).toEqual([1, 3, 2])
    expect(ids(jobPage(all, { createdAt: tie.createdAt, id: tie.id }).jobs)).toEqual([2])
  })
})
