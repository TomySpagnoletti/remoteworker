"use client"

import { AlertTriangleIcon, BanIcon, CheckIcon, ChevronRightIcon, CircleDashedIcon, ExternalLinkIcon, LoaderCircleIcon, MinusIcon, XIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useWhen } from "@/lib/when"
import { useEffect, useRef, useState, useTransition } from "react"
import { cancelJob, submitJobInput, type ActionResult } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { CopyButton } from "@/components/copy-button"
import { PairLink } from "@/components/pair-link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useOperationsTab } from "@/components/project-tabs"
import { opensOperations, UNCANCELLABLE_JOBS } from "@/lib/jobs/kinds"
import type { JobError, JobErrorCode, JobSnapshot, JobState, StepState } from "@/lib/jobs/registry"
import { HAPPIER_PAIRING_SECONDS, LOGIN_TIMEOUT_SECONDS, WORKER_LOCK_WAIT_SECONDS } from "@/lib/worker/commands"
import { cn } from "@/lib/utils"

const STEP_ICONS: Record<StepState, React.ReactNode> = {
  pending: <CircleDashedIcon aria-hidden className="size-3.5 text-muted-foreground" />,
  running: <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />,
  done: <CheckIcon aria-hidden className="size-3.5 text-muted-foreground" />,
  failed: <XIcon aria-hidden className="size-3.5 text-destructive" />,
  skipped: <MinusIcon aria-hidden className="size-3.5 text-muted-foreground" />,
}

const JOB_ICONS: Record<JobState, React.ReactNode> = {
  running: <LoaderCircleIcon aria-hidden className="size-4 animate-spin" />,
  done: <CheckIcon aria-hidden className="size-4 text-muted-foreground" />,
  failed: <XIcon aria-hidden className="size-4 text-destructive" />,
  cancelled: <BanIcon aria-hidden className="size-4 text-muted-foreground" />,
}

const LIMIT_SECONDS: Partial<Record<JobErrorCode, number>> = { inputTimeout: LOGIN_TIMEOUT_SECONDS, redirectTimeout: LOGIN_TIMEOUT_SECONDS, pairingExpired: HAPPIER_PAIRING_SECONDS, updateLocked: WORKER_LOCK_WAIT_SECONDS }

function cleanups(error: JobError): JobError[] {
  return error.cleanup ? [error.cleanup, ...cleanups(error.cleanup)] : []
}

export function StepError({ error }: { error: JobError }) {
  const t = useTranslations("jobs")
  const tProject = useTranslations("project")
  const text = (failure: JobError) => {
    const limit = LIMIT_SECONDS[failure.code]
    return t(`error.${failure.code}`, { ...(failure.values as Record<string, string>), setupRun: tProject("setupRun"), ...(limit !== undefined && { minutes: limit / 60 }) })
  }
  return (
    <>
      <span className="basis-full pl-5.5 text-xs text-destructive sm:basis-auto sm:pl-0" data-testid="step-error">
        {text(error)}
      </span>
      {typeof error.values?.detail === "string" && (
        <code className="basis-full pl-5.5 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-destructive" data-testid="step-error-detail">
          {error.values.detail}
        </code>
      )}
      {cleanups(error).map((cleanup, index) => (
        <span key={index} className="basis-full pl-5.5 text-xs text-destructive" data-testid="step-error-cleanup">
          {text(cleanup)}
        </span>
      ))}
    </>
  )
}

function useDuration(job: JobSnapshot, now: number) {
  const format = useFormatter()
  const seconds = Math.max(0, Math.round(((job.finishedAt ?? now) - job.createdAt) / 1000))
  const unit = (value: number, name: "minute" | "second") => format.number(value, { style: "unit", unit: name, unitDisplay: "narrow" })
  return seconds < 60 ? unit(seconds, "second") : `${unit(Math.floor(seconds / 60), "minute")} ${unit(seconds % 60, "second")}`
}

export function JobView({ initial, expanded }: { initial: JobSnapshot; expanded: boolean }) {
  const t = useTranslations("jobs")
  const when = useWhen()
  const router = useRouter()
  const showOperations = useOperationsTab()
  const [job, setJob] = useState(initial)
  const [open, setOpen] = useState<boolean | null>(null)
  const [now, setNow] = useState(initial.createdAt)
  const [input, setInput] = useState("")
  const [result, setResult] = useState<ActionResult | null>(null)
  const [sending, startSending] = useTransition()
  const [pollError, setPollError] = useState<string | null>(null)
  const [lost, setLost] = useState(false)
  const wasRunning = useRef(initial.state === "running")
  const running = job.state === "running" && !lost

  useEffect(() => {
    if (lost) return
    if (!running) {
      if (wasRunning.current) {
        wasRunning.current = false
        if (job.state === "failed" && !opensOperations(job.kind)) showOperations()
        else router.refresh()
      }
      return
    }
    const timer = setTimeout(async () => {
      setNow(Date.now())
      try {
        const response = await fetch(`/api/jobs/${job.id}`, { cache: "no-store" })
        if (response.ok) {
          setPollError(null)
          return setJob((await response.json()) as JobSnapshot)
        }
        if (response.status === 404) return setLost(true)
        if (response.status === 401) return router.refresh()
        setPollError(`HTTP ${response.status}`)
      } catch (error) {
        setPollError(error instanceof Error ? error.message : String(error))
      }
      setJob({ ...job })
    }, 1000)
    return () => clearTimeout(timer)
  }, [job, running, lost, router, showOperations])

  const duration = useDuration(job, now)
  const showDetails = running || (open ?? expanded)
  const output = job.output.trim()

  return (
    <li className="flex flex-col gap-2 px-3 py-2.5" data-testid={`job-${job.kind}`} data-state={job.state}>
      <div className="flex min-h-7 items-center gap-2 text-sm">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-expanded={showDetails} onClick={() => !running && setOpen(!showDetails)}>
          <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", showDetails && "rotate-90", running && "invisible")} />
          {JOB_ICONS[job.state]}
          <span className="sr-only">{t(`state.${job.state}`)}</span>
          <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2">
            <span className="truncate font-medium">{t(`kind.${job.kind}`)}</span>
            <span suppressHydrationWarning className="shrink-0 text-xs text-muted-foreground tabular-nums" data-testid="job-started">
              {t("started", { date: when(job.createdAt, "medium") })} · {duration}
            </span>
          </span>
        </button>
        {running && !UNCANCELLABLE_JOBS.has(job.kind) && (
          <Button
            variant="ghost"
            size="xs"
            disabled={sending || job.cancelRequested}
            onClick={() =>
              startSending(async () => {
                const next = await cancelJob(job.id)
                setResult(next)
                if (next.ok) setJob({ ...job, cancelRequested: true, awaitingInput: false })
              })
            }
          >
            {job.cancelRequested ? t("cancelling") : t("cancel")}
          </Button>
        )}
      </div>
      {lost && <p className="pl-5.5 text-xs text-destructive">{t("lost")}</p>}
      {pollError && !lost && <p className="pl-5.5 text-xs text-destructive">{t("pollError", { message: pollError })}</p>}
      {job.historyError !== undefined && (
        <p className="pl-5.5 text-xs text-destructive" data-testid="job-history-error">
          {t("historyError", { message: job.historyError })}
        </p>
      )}
      {showDetails && (
        <div className="flex flex-col gap-2 pl-5.5">
          <ol className="flex flex-col gap-1">
            {job.steps.map((step) => (
              <li key={step.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm" data-step={step.id} data-state={step.state}>
                <span className="flex min-w-0 items-start gap-2" data-testid="step-label">
                  <span className="mt-[3px] flex shrink-0">{STEP_ICONS[step.state]}</span>
                  <span className={cn("min-w-0", step.state === "skipped" || step.state === "pending" ? "text-muted-foreground" : undefined)}>{t(`step.${step.id}`)}</span>
                </span>
                <span className="sr-only">{t(`stepState.${step.state}`)}</span>
                {step.error && <StepError error={step.error} />}
              </li>
            ))}
          </ol>
          {running && job.info.url && (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Button asChild size="sm">
                  <a href={job.info.url} target="_blank" rel="noreferrer">
                    {t("openUrl")}
                    <ExternalLinkIcon data-icon="inline-end" />
                  </a>
                </Button>
                <CopyButton value={job.info.url} item={t("urlItem")} />
              </div>
              <code className="font-mono text-xs wrap-anywhere text-muted-foreground" data-testid="job-url">
                {job.info.url}
              </code>
            </div>
          )}
          {running && job.info.pairLink && <PairLink link={job.info.pairLink} />}
          {running && job.info.code && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t("code")}</span>
              <code className="rounded-md bg-muted px-2 py-0.5 font-mono text-base tracking-wider" data-testid="job-code">
                {job.info.code}
              </code>
              <CopyButton value={job.info.code} item={t("codeItem")} />
            </div>
          )}
          {job.info.notices && (
            <p className="text-xs text-muted-foreground whitespace-pre-line" data-testid="job-notices">
              {t("notices", { lines: job.info.notices })}
            </p>
          )}
          {job.kind === "delete" && !running && (
            <p className="inline-flex items-start gap-1 text-xs text-amber-700 dark:text-amber-400" data-testid="job-delete-reminder">
              <AlertTriangleIcon aria-hidden className="mt-px size-3.5 shrink-0" />
              {t("deleteReminder")}
            </p>
          )}
          {job.info.knownHosts && (
            <div className="flex flex-col gap-1 text-xs">
              <div className="flex items-center gap-1 text-muted-foreground">
                {t("knownHosts")}
                <CopyButton value={job.info.knownHosts} item={t("knownHostsItem")} />
              </div>
              <code className="rounded-md bg-muted px-2 py-1 font-mono wrap-anywhere" data-testid="job-known-hosts">
                {job.info.knownHosts}
              </code>
            </div>
          )}
          {job.awaitingInput && job.kind === "gwsLogin" && (
            <p id={`redirect-hint-${job.id}`} className="text-xs text-muted-foreground" data-testid="job-redirect-hint">
              {t("redirectHint")}
            </p>
          )}
          {job.awaitingInput && (
            <form
              className="flex max-w-lg gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                startSending(async () => {
                  const next = await submitJobInput(job.id, input)
                  setResult(next)
                  if (next.ok) setInput("")
                })
              }}
            >
              <Input aria-label={job.kind === "gwsLogin" ? t("redirectInput") : t("input")} aria-describedby={job.kind === "gwsLogin" ? `redirect-hint-${job.id}` : undefined} placeholder={job.kind === "gwsLogin" ? t("redirectPlaceholder") : t("code")} value={input} onChange={(event) => setInput(event.target.value)} autoComplete="off" spellCheck={false} className="font-mono" required />
              <Button type="submit" size="default" disabled={sending || !input}>
                {t("send")}
              </Button>
            </form>
          )}
          <ActionErrorAlert result={result} />
          {output && (
            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">{t("output")}</summary>
              <pre className="mt-1.5 max-h-72 overflow-auto rounded-lg bg-muted p-2.5 font-mono text-xs whitespace-pre-wrap">{output}</pre>
            </details>
          )}
        </div>
      )}
    </li>
  )
}
