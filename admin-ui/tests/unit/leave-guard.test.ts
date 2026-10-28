import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

type Guard = typeof import("@/components/leave-guard")
type Entry = { key: string; url: string; state: unknown }
type Traversal = { key: string; resolve: () => void; reject: () => void }

const ORIGIN = "http://app.test"
const MESSAGE = "Leave with unsaved changes?"

function routerState(path: string) {
  return { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: { tree: path } }
}

function fakeBrowser(paths: string[]) {
  let serial = 0
  const entry = (url: string, state: unknown): Entry => ({ key: `key-${serial++}`, url, state })
  const entries = paths.map((path) => entry(`${ORIGIN}${path}`, routerState(path)))
  let index = entries.length - 1
  const queue: (() => void)[] = []
  const win = new EventTarget() as EventTarget & Record<string, unknown>
  const navigation = new EventTarget() as EventTarget & Record<string, unknown>
  const view = (at: number) => ({ key: entries[at].key, url: entries[at].url, index: at })
  const change = (navigationType: string) => navigation.dispatchEvent(Object.assign(new Event("currententrychange"), { navigationType }))
  const land = (target: () => number) => () => {
    const at = target()
    if (at < 0 || at >= entries.length || at === index) return
    index = at
    change("traverse")
    win.dispatchEvent(Object.assign(new Event("popstate"), { state: entries[index].state }))
  }
  const by = (delta: number) => queue.push(land(() => index + delta))
  Object.defineProperties(navigation, {
    currentEntry: { get: () => view(index) },
    canGoBack: { get: () => index > 0 },
  })
  navigation.entries = () => entries.map((_, at) => view(at))
  const traversals: Traversal[] = []
  navigation.traverseTo = (key: string) => {
    const committed = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<void>()
    const traversal = {
      key,
      resolve() {
        committed.resolve()
        finished.resolve()
      },
      reject() {
        committed.reject(new DOMException("aborted", "AbortError"))
        finished.reject(new DOMException("aborted", "AbortError"))
      },
    }
    traversals.push(traversal)
    if (entries.some((candidate) => candidate.key === key)) queue.push(land(() => entries.findIndex((candidate) => candidate.key === key)))
    else traversal.reject()
    return { committed: committed.promise, finished: finished.promise }
  }
  const resolve = (url: string | URL | null | undefined) => (url == null ? entries[index].url : new URL(url, entries[index].url).href)
  const history = {
    get state() {
      return entries[index].state
    },
    pushState(state: unknown, _unused: string, url?: string | URL | null) {
      entries.splice(index + 1, Infinity, entry(resolve(url), state))
      index += 1
      change("push")
    },
    replaceState(state: unknown, _unused: string, url?: string | URL | null) {
      entries[index] = { ...entries[index], state, url: resolve(url) }
      change("replace")
    },
    back: () => by(-1),
    forward: () => by(1),
    go: (delta: number) => by(delta),
  }
  const location = {
    get href() {
      return entries[index].url
    },
    get pathname() {
      return new URL(entries[index].url).pathname
    },
  }
  Object.assign(win, { navigation, history, location, confirm: vi.fn(() => false) })
  const routerSaw: string[] = []
  const registered: string[] = []
  for (const target of [win, navigation]) {
    const add = target.addEventListener.bind(target)
    target.addEventListener = (type: string, ...rest: [EventListenerOrEventListenerObject | null, (AddEventListenerOptions | boolean)?]) => {
      registered.push(type)
      add(type, ...rest)
    }
  }
  vi.stubGlobal("window", win)
  vi.stubGlobal("document", new EventTarget())
  vi.stubGlobal("location", location)
  return {
    entries,
    history,
    confirm: win.confirm as ReturnType<typeof vi.fn<(message: string) => boolean>>,
    routerSaw,
    registered,
    traversals,
    attachRouter: () => win.addEventListener("popstate", () => routerSaw.push(entries[index].key)),
    get current() {
      return entries[index]
    },
    get index() {
      return index
    },
    pending: () => queue.length,
    step: () => queue.shift()?.(),
    take: () => queue.splice(0),
    settle() {
      while (queue.length > 0) queue.shift()!()
    },
    unload() {
      const event = new Event("beforeunload", { cancelable: true })
      win.dispatchEvent(event)
      return event.defaultPrevented
    },
  }
}

type Browser = ReturnType<typeof fakeBrowser>

async function flushPromises() {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

async function open(paths: string[]): Promise<{ browser: Browser; guard: Guard }> {
  const browser = fakeBrowser(paths)
  vi.resetModules()
  const guard = await import("@/components/leave-guard")
  browser.attachRouter()
  return { browser, guard }
}

async function armed(paths = ["/", "/projects/alpha?tab=guidance"]) {
  const opened = await open(paths)
  const untrack = opened.guard.trackLeaving()
  const release = opened.guard.holdLeave(MESSAGE)
  return { ...opened, untrack, release, base: opened.browser.entries[paths.length - 1], top: opened.browser.entries[paths.length] }
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "Date"] }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("leave guard", () => {
  it("adds one entry on top of the page, a copy of its router state, only when something is unsaved, the page tracks leaving and an earlier entry exists", async () => {
    const { browser, base, top } = await armed()
    expect(browser.entries).toHaveLength(3)
    expect(browser.current).toBe(top)
    expect(top.url).toBe(base.url)
    expect(top.state).toEqual(base.state)
    expect(top.state).not.toBe(base.state)

    const untracked = await open(["/", "/projects/alpha"])
    untracked.guard.holdLeave(MESSAGE)
    expect(untracked.browser.entries).toHaveLength(2)

    const first = await open(["/projects/alpha"])
    first.guard.trackLeaving()
    first.guard.holdLeave(MESSAGE)
    expect(first.browser.entries).toHaveLength(1)

    const foreign = await open(["/", "/projects/alpha"])
    foreign.browser.history.replaceState({ custom: true }, "")
    foreign.guard.trackLeaving()
    foreign.guard.holdLeave(MESSAGE)
    expect(foreign.browser.entries).toHaveLength(2)
  })

  it("answers the back that lands on the page's own entry before the router, and cancel returns to the extra entry with the router write made meanwhile", async () => {
    const { browser, guard, base, top } = await armed()
    browser.history.back()
    browser.step()
    expect(browser.current).toBe(base)
    expect(browser.confirm).toHaveBeenCalledWith(MESSAGE)
    expect(browser.routerSaw).toEqual([])
    expect(guard.isLeaving()).toBe(false)

    const render = routerState("/projects/alpha?tab=files")
    browser.history.replaceState(render, "", "/projects/alpha?tab=files")
    browser.settle()
    expect(browser.current.key).toBe(top.key)
    expect(browser.current.state).toBe(render)
    expect(browser.current.url).toBe(`${ORIGIN}/projects/alpha?tab=files`)
    expect(browser.routerSaw).toEqual([])

    browser.history.back()
    browser.settle()
    expect(browser.confirm).toHaveBeenCalledTimes(2)
    expect(browser.current.key).toBe(top.key)
    expect(browser.current.state).toBe(render)
    expect(browser.routerSaw).toEqual([])
  })

  it("copies nothing onto the extra entry when no router write happened during the return", async () => {
    const { browser, top } = await armed()
    const state = top.state
    browser.history.back()
    browser.settle()
    expect(browser.current).toBe(top)
    expect(browser.current.state).toBe(state)
  })

  it("on accept steps once more back to the previous page, the router seeing only that landing, and lets the next unload through once", async () => {
    const { browser, guard, base } = await armed()
    browser.confirm.mockReturnValue(true)
    browser.history.back()
    browser.settle()
    expect(browser.index).toBe(0)
    expect(browser.routerSaw).toEqual([browser.entries[0].key])
    expect(base.key).not.toBe(browser.entries[0].key)
    expect(guard.isLeaving()).toBe(true)
    expect(browser.unload()).toBe(false)
    expect(browser.unload()).toBe(true)

    browser.history.forward()
    browser.history.forward()
    browser.settle()
    expect(browser.confirm).toHaveBeenCalledTimes(1)
  })

  it("lets the next unload through only within the pass window", async () => {
    const { browser } = await armed()
    browser.confirm.mockReturnValue(true)
    browser.history.back()
    browser.settle()
    vi.advanceTimersByTime(1001)
    expect(browser.unload()).toBe(true)
  })

  it("skips the extra entry without asking once nothing is unsaved", async () => {
    const { browser, release } = await armed()
    release()
    browser.history.back()
    browser.settle()
    expect(browser.confirm).not.toHaveBeenCalled()
    expect(browser.index).toBe(0)
    expect(browser.routerSaw).toEqual([browser.entries[0].key])
  })

  it("asks again without adding an entry when something becomes unsaved again on the extra entry", async () => {
    const { browser, guard, release } = await armed()
    release()
    guard.holdLeave(MESSAGE)
    expect(browser.entries).toHaveLength(3)
    browser.history.back()
    browser.settle()
    expect(browser.confirm).toHaveBeenCalledTimes(1)
    expect(browser.index).toBe(2)
  })

  it("adds the entry again when a traversal lands on another entry of the same page", async () => {
    const { browser, top } = await armed()
    browser.history.pushState(routerState("/projects/alpha?tab=files"), "", "/projects/alpha?tab=files")
    browser.history.pushState(routerState("/projects/alpha?tab=overview"), "", "/projects/alpha?tab=overview")
    browser.history.back()
    browser.settle()
    const landed = browser.current
    expect(landed.url).toBe(`${ORIGIN}/projects/alpha?tab=files`)
    expect(browser.routerSaw).toEqual([landed.key])
    vi.runAllTimers()
    expect(browser.entries.map((entry) => entry.url)).toEqual([`${ORIGIN}/`, `${ORIGIN}/projects/alpha?tab=guidance`, top.url, landed.url, landed.url])
    expect(browser.current.state).toEqual(landed.state)
    browser.history.back()
    browser.settle()
    expect(browser.confirm).toHaveBeenCalledTimes(1)
    expect(browser.current).toBe(browser.entries[4])
  })

  it("asks before a jump of several entries back, cancel returning to the extra entry and accept leaving the landing to the router", async () => {
    const paths = ["/", "/backups", "/projects/alpha?tab=guidance"]
    const cancelled = await armed(paths)
    cancelled.browser.history.go(-2)
    cancelled.browser.settle()
    expect(cancelled.browser.confirm).toHaveBeenCalledTimes(1)
    expect(cancelled.browser.current).toBe(cancelled.top)
    expect(cancelled.browser.routerSaw).toEqual([])

    const accepted = await armed(paths)
    accepted.browser.confirm.mockReturnValue(true)
    accepted.browser.history.go(-2)
    accepted.browser.settle()
    expect(accepted.browser.index).toBe(1)
    expect(accepted.browser.routerSaw).toEqual([accepted.browser.entries[1].key])
    accepted.browser.history.forward()
    accepted.browser.settle()
    expect(accepted.browser.confirm).toHaveBeenCalledTimes(1)
    expect(accepted.browser.routerSaw).toEqual([accepted.browser.entries[1].key, accepted.base.key])
  })

  it("asks again at a second back made while the return to the extra entry is still pending, keeping the router write of the first", async () => {
    const { browser, base, top } = await armed()
    browser.history.back()
    browser.step()
    expect(browser.current).toBe(base)
    const render = routerState("/projects/alpha?tab=files")
    browser.history.replaceState(render, "", "/projects/alpha?tab=files")
    const firstReturn = browser.take()
    browser.history.back()
    browser.step()
    expect(browser.index).toBe(0)
    expect(browser.confirm).toHaveBeenCalledTimes(2)
    firstReturn.forEach((traverse) => traverse())
    browser.settle()
    expect(browser.current.key).toBe(top.key)
    expect(browser.current.state).toBe(render)
    expect(browser.routerSaw).toEqual([])
  })

  it("on accept of that second back stays on the page it landed on, the stale return to the extra entry undone without reaching the router", async () => {
    const { browser, guard } = await armed()
    browser.history.back()
    browser.step()
    const firstReturn = browser.take()
    browser.confirm.mockReturnValue(true)
    browser.history.back()
    browser.step()
    expect(browser.index).toBe(0)
    expect(guard.isLeaving()).toBe(true)
    firstReturn.forEach((traverse) => traverse())
    browser.settle()
    expect(browser.index).toBe(0)
    expect(browser.routerSaw).toEqual([browser.entries[0].key])
  })

  it("adds a new extra entry when the return finds the old one gone", async () => {
    const { browser, top } = await armed()
    browser.history.back()
    browser.entries.splice(browser.entries.indexOf(top), 1)
    browser.step()
    const render = routerState("/projects/alpha?tab=files")
    browser.history.replaceState(render, "", "/projects/alpha?tab=files")
    await vi.waitFor(() => expect(browser.entries).toHaveLength(3))
    const added = browser.current
    expect(added.key).not.toBe(top.key)
    expect(added.state).toEqual(render)
    browser.history.back()
    browser.settle()
    expect(browser.confirm).toHaveBeenCalledTimes(2)
    expect(browser.current).toBe(added)
    expect(browser.routerSaw).toEqual([])
  })

  it("ignores the rejection of an earlier return once a second cancelled back has started its own", async () => {
    const { browser, base, top } = await armed(["/", "/backups", "/projects/alpha?tab=guidance"])
    browser.history.back()
    browser.step()
    expect(browser.current).toBe(base)
    const firstReturn = browser.take()
    browser.history.back()
    browser.step()
    expect(browser.index).toBe(1)
    expect(browser.traversals).toHaveLength(2)
    browser.traversals[0].reject()
    await flushPromises()
    expect(browser.entries.map((entry) => entry.url)).toEqual([`${ORIGIN}/`, `${ORIGIN}/backups`, base.url, top.url])
    firstReturn.forEach((traverse) => traverse())
    browser.settle()
    expect(browser.current).toBe(top)
    expect(browser.routerSaw).toEqual([])
    browser.history.back()
    browser.settle()
    expect(browser.confirm).toHaveBeenCalledTimes(3)
    expect(browser.current).toBe(top)
  })

  it("changes nothing when an earlier return resolves or rejects late, after the page went back to its extra entry", async () => {
    for (const settle of ["resolve", "reject"] as const) {
      const { browser, top } = await armed()
      browser.history.back()
      browser.settle()
      expect(browser.current).toBe(top)
      const before = browser.entries.map((entry) => entry.key)
      browser.traversals[0][settle]()
      await flushPromises()
      expect(browser.entries.map((entry) => entry.key)).toEqual(before)
      expect(browser.current).toBe(top)
      browser.history.back()
      browser.settle()
      expect(browser.confirm).toHaveBeenCalledTimes(2)
      expect(browser.current).toBe(top)
    }
  })

  it("leaves without asking again when leaving was already accepted, and a cancel leaves nothing accepted", async () => {
    const accepted = await armed()
    accepted.browser.confirm.mockReturnValue(true)
    expect(accepted.guard.confirmLeave()).toBe(true)
    accepted.browser.history.back()
    accepted.browser.settle()
    expect(accepted.browser.confirm).toHaveBeenCalledTimes(1)
    expect(accepted.browser.index).toBe(0)

    const cancelled = await armed()
    cancelled.browser.history.back()
    cancelled.browser.settle()
    expect(cancelled.guard.isLeaving()).toBe(false)
  })

  it("forgets the extra entry when the page stops tracking leaving", async () => {
    const { browser, untrack } = await armed()
    untrack()
    browser.history.back()
    browser.settle()
    expect(browser.confirm).not.toHaveBeenCalled()
    expect(browser.index).toBe(1)
    expect(browser.routerSaw).toEqual([browser.entries[1].key])
  })

  it("keeps its listeners ahead of the router when the module is evaluated again, the new evaluation answering", async () => {
    const { browser } = await open(["/", "/projects/alpha?tab=guidance"])
    vi.resetModules()
    const again = await import("@/components/leave-guard")
    expect(browser.registered).toEqual(["popstate", "currententrychange", "popstate"])
    again.trackLeaving()
    again.holdLeave(MESSAGE)
    browser.history.back()
    browser.settle()
    expect(browser.confirm).toHaveBeenCalledTimes(1)
    expect(browser.current).toBe(browser.entries[2])
    expect(browser.routerSaw).toEqual([])
  })

  it("restores the earlier page's entry that a router write hit while a cancelled jump returns, moving that write onto the extra entry", async () => {
    const { browser, top } = await armed(["/", "/backups", "/projects/alpha?tab=guidance"])
    const earlier = { ...browser.entries[1] }
    browser.history.go(-2)
    browser.step()
    expect(browser.index).toBe(1)
    const render = routerState("/projects/alpha?tab=files")
    browser.history.replaceState(render, "", "/projects/alpha?tab=files")
    expect(browser.current.url).toBe(earlier.url)
    expect(browser.current.state).toEqual(earlier.state)
    browser.settle()
    expect(browser.current.key).toBe(top.key)
    expect(browser.current.state).toBe(render)
    expect(browser.current.url).toBe(`${ORIGIN}/projects/alpha?tab=files`)
    expect(browser.entries.map((entry) => entry.url)).toEqual([`${ORIGIN}/`, `${ORIGIN}/backups`, `${ORIGIN}/projects/alpha?tab=guidance`, `${ORIGIN}/projects/alpha?tab=files`])
    expect(browser.routerSaw).toEqual([])
  })

  it("leaves the router write of a page reached by a link while a cancelled jump is still returning", async () => {
    const { browser, untrack } = await armed(["/", "/backups", "/projects/alpha?tab=guidance"])
    const earlier = { ...browser.entries[1] }
    browser.history.go(-2)
    browser.step()
    expect(browser.index).toBe(1)
    browser.history.pushState(routerState("/automation"), "", "/automation")
    untrack()
    const render = routerState("/automation?run=1")
    browser.history.replaceState(render, "", "/automation?run=1")
    browser.settle()
    expect(browser.current.state).toBe(render)
    expect(browser.current.url).toBe(`${ORIGIN}/automation?run=1`)
    expect(browser.entries.map((entry) => entry.url)).toEqual([`${ORIGIN}/`, earlier.url, `${ORIGIN}/automation?run=1`])
    expect(browser.entries[1].state).toEqual(earlier.state)
    expect(browser.routerSaw).toEqual([])
  })

  it("leaves the page's own entry with the router write when the cancelled step back returns", async () => {
    const { browser, base } = await armed()
    browser.history.back()
    browser.step()
    const render = routerState("/projects/alpha?tab=files")
    browser.history.replaceState(render, "", "/projects/alpha?tab=files")
    browser.settle()
    const own = browser.entries.find((entry) => entry.key === base.key)!
    expect(own.state).toBe(render)
  })
})
