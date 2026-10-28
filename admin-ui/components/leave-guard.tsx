"use client"

import { useTranslations } from "next-intl"
import { useEffect } from "react"

// browsers fire beforeunload for an external-scheme navigation (vnc://, happier://) asynchronously, after the click: the pass outlives the click by PASS_WINDOW_MS and is spent by that one event
const PASS_WINDOW_MS = 1000

// popstate listeners run in registration order: this module must register before the router's, hence HistoryListeners in the root layout
const holders = new Map<symbol, string>()
let trackers = 0
let leaving = false
let passUntil = 0
let guard: { pathname: string; baseKey: string; baseIndex: number; topKey: string; active: boolean } | null = null
type Snapshot = { key: string | null; state: unknown; url: string }
let returning: { key: string; written?: Snapshot; origin?: Snapshot; then?: string } | null = null
let restoring = false

const HANDLERS = Symbol.for("leave-guard.handlers")
type Handlers = { popstate: (event: PopStateEvent) => void; entry: (event: NavigationCurrentEntryChangeEvent) => void }

function currentKey(): string | null {
  return window.navigation?.currentEntry?.key ?? null
}

function snapshot(): Snapshot {
  return { key: currentKey(), state: window.history.state, url: window.location.href }
}

function traverseOwn(key: string, carried: { written?: Snapshot; origin?: Snapshot } = {}) {
  const own = (returning = { key, ...carried })
  const { committed, finished } = window.navigation.traverseTo(key)
  committed?.catch(() => undefined)
  finished?.catch(() => {
    if (returning !== own) return
    returning = null
    if (guard?.topKey !== key) return
    guard = null
    armHistoryGuard()
  })
}

function armHistoryGuard() {
  if (holders.size === 0 || trackers === 0) return
  const base = window.navigation?.currentEntry
  if (guard && base?.key === guard.topKey) {
    guard.active = true
    return
  }
  const state: unknown = window.history.state
  if (!base || !window.navigation.canGoBack || typeof state !== "object" || state === null || !("__NA" in state)) return
  window.history.pushState({ ...state }, "")
  const topKey = currentKey()
  guard = topKey ? { pathname: window.location.pathname, baseKey: base.key, baseIndex: base.index, topKey, active: true } : null
}

function letThrough(key: string) {
  if (returning) returning.then = key
}

function onPopState(event: PopStateEvent) {
  const entry = window.navigation?.currentEntry
  if (!entry) return
  if (returning && entry.key === returning.key) {
    event.stopImmediatePropagation()
    const { written, then } = returning
    returning = null
    if (written) window.history.replaceState(written.state, "", written.url)
    if (then) traverseOwn(then)
    return
  }
  if (!guard) return letThrough(entry.key)
  if (guard.active && entry.index <= guard.baseIndex && !isLeaving() && !confirmLeave()) {
    event.stopImmediatePropagation()
    traverseOwn(guard.topKey, { written: returning?.written, origin: entry.key === guard.baseKey ? undefined : snapshot() })
    return
  }
  if (entry.key === guard.baseKey) {
    event.stopImmediatePropagation()
    guard = null
    passUntil = Date.now() + PASS_WINDOW_MS
    window.history.back()
    return
  }
  if (entry.key === guard.topKey) return
  const { pathname } = guard
  guard = null
  letThrough(entry.key)
  if (pathname === window.location.pathname) setTimeout(armHistoryGuard)
}

function onEntryChange(event: NavigationCurrentEntryChangeEvent) {
  if (restoring || event.navigationType !== "replace" || !returning || returning.then || currentKey() === returning.key) return
  returning.written = snapshot()
  if (returning.origin?.key !== currentKey()) return
  restoring = true
  try {
    window.history.replaceState(returning.origin.state, "", returning.origin.url)
  } finally {
    restoring = false
  }
}

function listen() {
  const scope = window as Window & { [HANDLERS]?: Handlers }
  const registered = scope[HANDLERS] !== undefined
  scope[HANDLERS] = { popstate: onPopState, entry: onEntryChange }
  if (registered) return
  window.addEventListener("popstate", (event) => scope[HANDLERS]?.popstate(event))
  window.navigation?.addEventListener("currententrychange", (event) => scope[HANDLERS]?.entry(event))
}

if (typeof window !== "undefined") listen()

export function HistoryListeners() {
  return null
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  const passing = Date.now() < passUntil
  passUntil = 0
  if (passing) return
  event.preventDefault()
}

export function confirmLeave(): boolean {
  const confirmed = holders.size === 0 || window.confirm(holders.values().next().value)
  if (confirmed) leaving = true
  return confirmed
}

export function stayOnPage() {
  leaving = false
}

export function isLeaving(): boolean {
  return leaving
}

function onClick(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null
  if (!anchor || (anchor.target !== "" && anchor.target !== "_self")) return
  const url = new URL(anchor.href)
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    passUntil = Date.now() + PASS_WINDOW_MS
    return
  }
  if (url.origin !== location.origin || url.pathname === location.pathname) return
  if (confirmLeave()) return
  event.preventDefault()
  event.stopPropagation()
}

export function trackLeaving(): () => void {
  if (trackers++ === 0) {
    leaving = false
    document.addEventListener("click", onClick, true)
  }
  return () => {
    if (--trackers > 0) return
    document.removeEventListener("click", onClick, true)
    leaving = false
    guard = null
  }
}

export function holdLeave(message: string): () => void {
  const holder = Symbol()
  if (holders.size === 0) window.addEventListener("beforeunload", onBeforeUnload)
  holders.set(holder, message)
  armHistoryGuard()
  return () => {
    holders.delete(holder)
    if (holders.size > 0) return
    window.removeEventListener("beforeunload", onBeforeUnload)
    if (guard) guard.active = false
  }
}

export function useLeaveTracking() {
  useEffect(trackLeaving, [])
}

export function useLeaveGuard(active: boolean) {
  const message = useTranslations("leave")("confirm")
  useEffect(() => (active ? holdLeave(message) : undefined), [active, message])
}
