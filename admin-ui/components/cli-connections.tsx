"use client"

import { AlertTriangleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { Fragment, useEffect, useRef, useState, useTransition } from "react"
import { loadCliStatuses, startCliLogin, startGithubLogin, startSupabaseLogin, type ActionResult, type CliStatusesResult } from "@/app/actions"
import { useJobStarted } from "@/components/project-tabs"
import { GithubTokenField } from "@/components/github-token-field"
import { ActionButton } from "@/components/action-button"
import { ActionErrorAlert } from "@/components/action-error"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Cli } from "@/lib/worker/commands"
import type { CliState } from "@/lib/worker/parse"
import { errorMessage } from "@/lib/settled"

export type CliRow = { cli: Cli; missing: { keys: string; command: string } | null }

function CommandText({ text }: { text: string }) {
  return (
    <code className="mt-0.5 block font-mono">
      {text.split(" ").map((word, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span className="whitespace-nowrap">{word}</span>
        </Fragment>
      ))}
    </code>
  )
}

function GithubLogin({ project, repo, busy, loggedIn, loggedOut }: { project: string; repo: string; busy: boolean; loggedIn: boolean; loggedOut: boolean }) {
  const t = useTranslations()
  const started = useJobStarted()
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<ActionResult | null>(null)
  const [pending, startTransition] = useTransition()
  const opener = useRef<HTMLButtonElement>(null)
  const close = () => {
    setResult(null)
    setOpen(false)
    requestAnimationFrame(() => opener.current?.focus())
  }
  if (!open)
    return (
      <span className="ml-auto">
        <Button ref={opener} variant={loggedOut ? "default" : "outline"} size="sm" disabled={busy} onClick={() => setOpen(true)}>
          {loggedIn ? t("clis.replaceToken") : t("agents.login")}
          <span className="sr-only"> {t("clis.gh")}</span>
        </Button>
      </span>
    )
  const invalid = result && !result.ok && result.error === "tokenInvalid"
  return (
    <form
      className="flex basis-full flex-col gap-2 pt-1"
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        startTransition(async () => {
          const next = await startGithubLogin(project, form)
          setResult(next)
          if (!next.ok) return
          close()
          started(next)
        })
      }}
    >
      <GithubTokenField
        repo={repo}
        project={project}
        error={
          invalid ? (
            <p id="githubToken-error" className="text-xs text-destructive">
              {t("errors.tokenInvalid")}
            </p>
          ) : null
        }
      />
      {result && !result.ok && !invalid && <ActionErrorAlert result={result} />}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || busy}>
          {pending && <Spinner />}
          {t("clis.send")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={close}>
          {t("clis.cancel")}
        </Button>
      </div>
    </form>
  )
}

function SupabaseLogin({ project, busy, loggedIn, loggedOut }: { project: string; busy: boolean; loggedIn: boolean; loggedOut: boolean }) {
  const t = useTranslations()
  const started = useJobStarted()
  const [open, setOpen] = useState(false)
  const [returning, setReturning] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open && returning) opener.current?.focus()
  }, [open, returning])
  const close = () => {
    setToken("")
    setResult(null)
    setReturning(true)
    setOpen(false)
  }
  const [token, setToken] = useState("")
  const [result, setResult] = useState<ActionResult | null>(null)
  const [pending, startTransition] = useTransition()
  if (!open)
    return (
      <span className="ml-auto">
        <Button ref={opener} variant={loggedOut ? "default" : "outline"} size="sm" disabled={busy} onClick={() => setOpen(true)}>
          {loggedIn ? t("agents.reconnect") : t("agents.login")}
          <span className="sr-only"> {t("clis.supabase")}</span>
        </Button>
      </span>
    )
  return (
    <form
      className="flex basis-full flex-col gap-1.5 pt-1"
      onSubmit={(event) => {
        event.preventDefault()
        startTransition(async () => {
          const next = await startSupabaseLogin(project, token)
          setResult(next)
          if (!next.ok) return
          close()
          started(next)
        })
      }}
    >
      <label htmlFor="supabase-token" className="text-xs font-medium">
        {t("clis.supabaseToken")}
      </label>
      <div className="flex gap-2">
        <Input id="supabase-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" spellCheck={false} className="min-w-0 flex-1 font-mono" aria-describedby="supabase-token-help" required autoFocus />
        <Button type="submit" size="sm" disabled={pending || busy || token === ""}>
          {pending && <Spinner />}
          {t("clis.send")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={close}>
          {t("clis.cancel")}
        </Button>
      </div>
      <p id="supabase-token-help" className="text-xs text-muted-foreground">
        {t("clis.supabaseHelp")}
      </p>
      <ActionErrorAlert result={result} />
    </form>
  )
}

function StatusText({ state }: { state: CliState | "loading" }) {
  const t = useTranslations()
  if (state === "loading")
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-state="loading">
        <Spinner />
        {t("clis.checking")}
      </span>
    )
  if ("error" in state)
    return (
      <span className="min-w-0 text-xs break-words text-destructive" data-state="error">
        {t("clis.error", { message: state.error })}
      </span>
    )
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-state={state.loggedIn ? "in" : "out"}>
      {!state.loggedIn && <AlertTriangleIcon aria-hidden className="size-3.5 text-amber-600 dark:text-amber-400" />}
      {state.loggedIn ? t("agents.loggedIn") : t("agents.loggedOut")}
    </span>
  )
}

export function CliConnections({ project, repo, rows, busy, refreshKey }: { project: string; repo: string; rows: CliRow[]; busy: boolean; refreshKey: string }) {
  const t = useTranslations()
  const [loaded, setLoaded] = useState<{ key: string; result: CliStatusesResult } | null>(null)
  useEffect(() => {
    let current = true
    loadCliStatuses(project).then(
      (result) => current && setLoaded({ key: refreshKey, result }),
      (error: unknown) => current && setLoaded({ key: refreshKey, result: { ok: false, error: "requestFailed", detail: errorMessage(error) } })
    )
    return () => {
      current = false
    }
  }, [project, refreshKey])
  const result = loaded?.key === refreshKey ? loaded.result : null
  if (result && !result.ok) return <ActionErrorAlert result={result} />
  return (
    <ul className="divide-y rounded-xl border">
      {rows.map(({ cli, missing }) => {
        const state = result ? result.statuses[cli] : "loading"
        const loggedIn = state !== "loading" && "loggedIn" in state && state.loggedIn
        const loggedOut = state !== "loading" && "loggedIn" in state && !state.loggedIn
        return (
          <li key={cli} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid={`cli-${cli}`}>
            <span className="text-sm font-medium">{t(`clis.${cli}`)}</span>
            {missing ? (
              <p className="min-w-0 basis-full text-xs text-destructive sm:flex-1 sm:basis-0" data-testid="cli-config-missing" data-state="config">
                {t.rich("clis.configMissing", { ...missing, code: (chunks) => <CommandText text={String(chunks)} /> })}
              </p>
            ) : (
              <StatusText state={state} />
            )}
            {missing ? null : cli === "gh" ? (
              <GithubLogin project={project} repo={repo} busy={busy} loggedIn={loggedIn} loggedOut={loggedOut} />
            ) : cli === "supabase" ? (
              <SupabaseLogin project={project} busy={busy} loggedIn={loggedIn} loggedOut={loggedOut} />
            ) : (
              <span className="ml-auto flex items-center gap-2">
                <ActionButton action={startCliLogin.bind(null, project, cli)} disabled={busy} variant={loggedOut ? "default" : "outline"}>
                  {loggedIn ? t("agents.reconnect") : t("agents.login")}
                  <span className="sr-only"> {t(`clis.${cli}`)}</span>
                </ActionButton>
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}
