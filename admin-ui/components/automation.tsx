import { useFormatter, useTimeZone, useTranslations } from "next-intl"
import { Fragment } from "react"
import { useWhen } from "@/lib/when"
import { mechanism, verdictTone, type AutomationReport, type AutomationStatus, type Mechanism, type ReadableMechanism, type RunDetail, type VerdictTone } from "@/lib/automation"
import { describeSchedule } from "@/lib/schedule-text"
import { cn } from "@/lib/utils"

const TONE_DOT: Record<VerdictTone, string> = { ok: "bg-emerald-500", neutral: "bg-muted-foreground/60", attention: "bg-amber-500", danger: "bg-destructive" }
const TONE_TEXT: Record<VerdictTone, string> = { ok: "text-emerald-700 dark:text-emerald-400", neutral: "text-muted-foreground", attention: "text-amber-700 dark:text-amber-400", danger: "text-destructive" }

export function StatusLines({ text }: { text: string }) {
  return <pre className="max-h-[40vh] overflow-y-auto rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap">{text}</pre>
}

export function VerdictTag({ mechanism }: { mechanism: Pick<Mechanism, "verdict" | "reason"> }) {
  const t = useTranslations("automation")
  const tone = verdictTone(mechanism)
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 text-sm font-medium", TONE_TEXT[tone])} data-tone={tone} data-testid="verdict">
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", TONE_DOT[tone])} />
      {t(`verdict.${mechanism.reason === "state_unreadable" ? "unreadable" : mechanism.verdict === "n/a" ? "na" : mechanism.verdict}`)}
    </span>
  )
}

function ReasonText({ run }: { run: Pick<Mechanism, "verdict" | "reason"> & { place?: string } }) {
  const t = useTranslations("automation")
  return run.reason && run.reason !== "state_unreadable" ? <span className={cn("text-xs", TONE_TEXT[verdictTone(run)])}>{t(`reason.${run.reason}`, { place: run.place ?? "other" })}</span> : null
}

function RunRows({ run }: { run: Pick<ReadableMechanism, "expected" | "last_run"> }) {
  const t = useTranslations("automation")
  const at = useWhen()
  const when = (iso: string) => at(iso, "medium")
  return (
    <>
      {(run.expected.last || run.expected.next) && (
        <>
          <dt className="text-muted-foreground">{t("due")}</dt>
          <dd className="tabular-nums">{[run.expected.last && t("dueLast", { date: when(run.expected.last) }), run.expected.next && t("dueNext", { date: when(run.expected.next) })].filter(Boolean).join(" · ")}</dd>
        </>
      )}
      <dt className="text-muted-foreground">{t("happened")}</dt>
      <dd data-testid="mechanism-last-run">
        {run.last_run.start === null ? (
          t("noRun")
        ) : (
          <span className="tabular-nums">
            {when(run.last_run.start)}
            {run.last_run.end && run.last_run.end !== run.last_run.start && ` → ${when(run.last_run.end)}`}
            {run.last_run.outcome && ` · ${t(`outcome.${run.last_run.outcome}`)}`}
          </span>
        )}
        {run.last_run.detail && <RunDetailText detail={run.last_run.detail} />}
        {run.last_run.diagnostic && (
          <span className="block text-muted-foreground" data-testid="mechanism-diagnostic">
            {t("diagnostic")} <span className="font-mono wrap-anywhere">{run.last_run.diagnostic}</span>
          </span>
        )}
      </dd>
    </>
  )
}

function PackageListsRows({ lists }: { lists: Pick<ReadableMechanism, "verdict" | "reason" | "expected" | "last_run"> }) {
  const t = useTranslations("automation")
  return (
    <>
      <dt className="text-muted-foreground">{t("packageLists")}</dt>
      <dd className="flex flex-col gap-0.5" data-testid="apt-daily">
        <span className="flex flex-wrap items-center gap-x-2">
          <VerdictTag mechanism={lists} />
          <ReasonText run={lists} />
        </span>
        <dl className={cn(RUN_GRID, "border-l pl-2 sm:border-l-0 sm:pl-0")}>
          <RunRows run={lists} />
        </dl>
      </dd>
    </>
  )
}

const RUN_GRID = "grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-[6.5rem_1fr]"

export function mechanismKey(mechanism: Mechanism): string {
  return mechanism.id ?? `entry-${"outOfContract" in mechanism ? mechanism.position + 1 : 0}`
}

export function MechanismStatus({ mechanism, statusLines }: { mechanism: Mechanism; statusLines?: React.ReactNode }) {
  const t = useTranslations("automation")
  const format = useFormatter()
  const at = useWhen()
  const scheduleT = useTranslations("automation.schedule")
  const zone = useTimeZone()!
  const when = (iso: string) => at(iso, "medium")
  const key = mechanismKey(mechanism)
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2.5" data-testid={`mechanism-${key}`} data-verdict={mechanism.verdict}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          {mechanism.id === null && "outOfContract" in mechanism ? (
            <span className="text-sm font-medium">{t("entryPosition", { position: mechanism.position + 1 })}</span>
          ) : t.has(`mechanism.${mechanism.id}.title` as "mechanism.metrics.title") && t.has(`mechanism.${mechanism.id}.description` as "mechanism.metrics.description") ? (
            <>
              <span className="text-sm font-medium">{t(`mechanism.${mechanism.id}.title` as "mechanism.metrics.title")}</span>
              <span className="text-xs text-muted-foreground">{t(`mechanism.${mechanism.id}.description` as "mechanism.metrics.description")}</span>
            </>
          ) : (
            <>
              <span className="font-mono text-sm font-medium">{mechanism.id}</span>
              <span className="text-xs text-destructive" data-testid="mechanism-unlabelled">
                {t("unlabelled", { id: mechanism.id ?? "" })}
              </span>
            </>
          )}
        </div>
        <VerdictTag mechanism={mechanism} />
      </div>
      <ReasonText run={mechanism} />
      {"error" in mechanism ? (
        <p className="text-xs break-words text-destructive" data-testid="mechanism-error">
          {"outOfContract" in mechanism ? t("outOfContract", { message: mechanism.error }) : t("unreadable", { message: mechanism.error })}
        </p>
      ) : (
        <dl className={RUN_GRID}>
          {(mechanism.schedule !== null || mechanism.reason !== "state_unreadable") && (
            <>
              <dt className="text-muted-foreground">{t("expected")}</dt>
              <dd data-testid="mechanism-schedule">{describeSchedule(mechanism.schedule, scheduleT, format, zone)}</dd>
            </>
          )}
          {mechanism.place && (
            <>
              <dt className="text-muted-foreground">{t("place")}</dt>
              <dd className={mechanism.place === "projects" ? undefined : "font-mono"}>{mechanism.place === "projects" ? t("placeProjects") : mechanism.place}</dd>
            </>
          )}
          <RunRows run={mechanism} />
          {mechanism.details?.package_lists && <PackageListsRows lists={mechanism.details.package_lists} />}
          {mechanism.details?.last_retry_report && (
            <>
              <dt className="text-muted-foreground">{t("lastRetryReport")}</dt>
              <dd>{t("retryReport", { outcome: t(`retryOutcome.${mechanism.details.last_retry_report.outcome}`), date: when(mechanism.details.last_retry_report.at) })}</dd>
            </>
          )}
          {mechanism.details?.instances && (
            <>
              <dt className="text-muted-foreground">{t("instances")}</dt>
              <dd>
                {mechanism.details.instances.length === 0 ? (
                  t("noInstance")
                ) : (
                  <ul className="flex flex-col gap-0.5" data-testid="mechanism-instances">
                    {mechanism.details.instances.map((instance) =>
                      typeof instance === "string" ? (
                        <li key={instance} className="font-mono wrap-anywhere">
                          {instance}
                        </li>
                      ) : (
                        <li key={instance.instance} className="flex flex-wrap items-center gap-x-2">
                          <span className="font-mono wrap-anywhere">{instance.instance}</span>
                          <VerdictTag mechanism={instance} />
                          <ReasonText run={instance} />
                          {"package_lists" in instance && (
                            <dl className={cn(RUN_GRID, "basis-full border-l pl-2")} data-testid="instance-apt-daily">
                              <PackageListsRows lists={instance.package_lists} />
                            </dl>
                          )}
                          {"error" in instance && (
                            <span className="basis-full text-destructive" data-testid="mechanism-instance-error">
                              {t("diagnostic")} <span className="font-mono wrap-anywhere">{instance.error}</span>
                            </span>
                          )}
                        </li>
                      )
                    )}
                  </ul>
                )}
              </dd>
            </>
          )}
          {mechanism.details?.volumes && mechanism.details.volumes.length > 0 && (
            <>
              <dt className="text-muted-foreground">{t("volumes")}</dt>
              <dd className="font-mono wrap-anywhere">{mechanism.details.volumes.join(", ")}</dd>
            </>
          )}
          {(["missing", "disabled", "unhealthy", "firing"] as const).map((key) => {
            const names = mechanism.details?.[key]
            return names && names.length > 0 ? (
              <Fragment key={key}>
                <dt className={key === "firing" ? "text-amber-700 dark:text-amber-400" : "text-destructive"}>{t(`list.${key}`)}</dt>
                <dd className={cn("font-mono wrap-anywhere", key === "firing" ? "text-amber-700 dark:text-amber-400" : "text-destructive")} data-testid={`mechanism-${key}`}>
                  {names.join(", ")}
                </dd>
              </Fragment>
            ) : null
          })}
        </dl>
      )}
      {mechanism.notes.map((note) => (
        <p key={note} className="text-xs text-muted-foreground">
          {t(`note.${note}`)}
        </p>
      ))}
      {statusLines && (
        <details className="text-xs" data-testid={`mechanism-${mechanism.id}-lines`}>
          <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{t("statusLines")}</summary>
          <div className="mt-1">{statusLines}</div>
        </details>
      )}
    </div>
  )
}

export function AutomationErrorText({ status, path }: { status: Exclude<AutomationStatus, { report: unknown }>; path: string }) {
  const t = useTranslations("automation")
  const format = useFormatter()
  const when = useWhen()
  if (status.error !== "stale") return status.error === "missing" ? t("missing", { path }) : t(status.error === "unreadable" ? "unreadableFile" : "freshnessUnknown", { path, detail: status.detail ?? "" })
  const duration = (seconds: number) => {
    const minutes = Math.floor(seconds / 60)
    if (minutes < 1) return format.number(seconds, { style: "unit", unit: "second", unitDisplay: "long" })
    if (minutes < 120) return format.number(minutes, { style: "unit", unit: "minute", unitDisplay: "long" })
    const hours = Math.floor(minutes / 60)
    return hours < 48 ? format.number(hours, { style: "unit", unit: "hour", unitDisplay: "long" }) : format.number(Math.floor(hours / 24), { style: "unit", unit: "day", unitDisplay: "long" })
  }
  return t("stale", { path, date: when(status.generated, "medium"), age: duration(status.ageS), bound: duration(status.boundS) })
}

export function MechanismOf({ report, id }: { report: AutomationReport; id: string }) {
  const t = useTranslations("automation")
  const entry = mechanism(report, id)
  if (!entry)
    return (
      <p className="px-3 py-2.5 text-xs text-destructive" data-testid="automation-error">
        {t("absent", { id })}
      </p>
    )
  return <MechanismStatus mechanism={entry} />
}

const DETAIL_ARGS = {
  status_file: ["file"],
  backup_run: ["run", "outcome"],
  scrub: ["exit", "errors", "uncorrectable", "corrected"],
  condition_not_met: [],
  systemd_result: ["result"],
  journal_job: ["result"],
  run_unfinished: [],
  metrics_delivered: [],
  metrics_failed: [],
  snapshots_missing: [],
  rules_evaluating: [],
  alerts_firing: [],
  rules_unhealthy: [],
} as const satisfies Record<string, readonly string[]>

type DetailCode = keyof typeof DETAIL_ARGS

function knownDetail(detail: RunDetail): detail is { code: DetailCode; args: Record<string, string | number> } {
  return detail.code in DETAIL_ARGS && DETAIL_ARGS[detail.code as DetailCode].every((name) => name in detail.args)
}

export function RunDetailText({ detail }: { detail: RunDetail }) {
  const t = useTranslations("automation")
  if (!knownDetail(detail))
    return (
      <span className="block text-destructive" data-testid="mechanism-detail-unknown">
        {t("detailUnknown", { code: detail.code })}
      </span>
    )
  const args = { ...detail.args }
  if (detail.code === "journal_job" && t.has(`journalResult.${args.result}` as "journalResult.done")) args.result = t(`journalResult.${args.result}` as "journalResult.done")
  if (detail.code === "systemd_result" && t.has(`systemdResult.${args.result}` as "systemdResult.success")) args.result = t(`systemdResult.${args.result}` as "systemdResult.success")
  if (detail.code === "backup_run" && t.has(`backupOutcome.${args.outcome}` as "backupOutcome.complete")) args.outcome = t(`backupOutcome.${args.outcome}` as "backupOutcome.complete")
  return (
    <span className="block text-muted-foreground" data-testid="mechanism-detail">
      {t(`detail.${detail.code}`, args as Record<string, string>)}
    </span>
  )
}
