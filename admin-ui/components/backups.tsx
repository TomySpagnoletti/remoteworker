import { useFormatter, useTranslations } from "next-intl"
import { useWhen } from "@/lib/when"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { runDate, type BackupElement, type BackupMode, type BackupRun, type BackupSummary, type ProjectBackup } from "@/lib/backups"
import { BackupMessageText } from "@/components/backup-message"
import { formatBytes } from "@/lib/format"
import { cn } from "@/lib/utils"

type Tone = "neutral" | "warning" | "danger" | "muted"

const TONE_DOT: Record<Tone, string> = { neutral: "bg-muted-foreground/60", warning: "bg-amber-500", danger: "bg-destructive", muted: "bg-muted-foreground/30" }
const TONE_TEXT: Record<Tone, string> = { neutral: "", warning: "text-amber-700 dark:text-amber-400", danger: "text-destructive", muted: "text-muted-foreground" }

const STATE_TONE: Record<BackupElement["state"], Tone> = { committed: "neutral", substitute: "warning", missing: "danger", deleted: "muted", exported: "neutral", failed: "danger" }
const OUTCOME_TONE: Record<BackupRun["outcome"], Tone> = { complete: "neutral", partial: "warning", failed: "danger" }

export function Tag({ tone, children, testId }: { tone: Tone; children: React.ReactNode; testId?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm", TONE_TEXT[tone])} data-tone={tone} data-testid={testId}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone])} />
      {children}
    </span>
  )
}

export function ElementState({ element }: { element: BackupElement }) {
  const t = useTranslations("backups")
  return (
    <Tag tone={STATE_TONE[element.state]} testId="backup-state">
      {t(`state.${element.state}`)}
    </Tag>
  )
}

export function ElementCopy({ element }: { element: BackupElement }) {
  const t = useTranslations("backups")
  const when = useWhen()
  if (element.snapshot_run === null) return <span className="text-muted-foreground">{t("noCopy")}</span>
  const date = when(runDate(element.snapshot_run), "medium")
  return element.state === "substitute" ? <span className="text-amber-700 dark:text-amber-400">{t("lastGoodCopy", { date })}</span> : <span>{t("copyOf", { date })}</span>
}

function ElementName({ element }: { element: BackupElement }) {
  const t = useTranslations("backups")
  if (element.kind === "files" || element.kind === "incus-db") return <span>{t(`systemElement.${element.kind}`)}</span>
  return (
    <>
      <span className="font-mono">{element.label}</span> <span className="text-xs text-muted-foreground">{t(`kind.${element.kind}`)}</span>
    </>
  )
}

export function StepLabel({ mode, step }: { mode: BackupMode; step: string }) {
  const t = useTranslations("backups")
  if (step === mode) return null
  const phase = step.startsWith(`${mode}:`) ? step.slice(mode.length + 1) : step
  const key = `step.${phase}` as "step.summary"
  return <>{t.has(key) ? t(key) : <span className="font-mono">{phase}</span>} — </>
}

function Elements({ elements }: { elements: BackupElement[] }) {
  const t = useTranslations("backups")
  const format = useFormatter()
  if (elements.length === 0) return <p className="text-sm text-muted-foreground">{t("noElements")}</p>
  return (
    <Table className="table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead>{t("element")}</TableHead>
          <TableHead className="w-28 sm:w-36">{t("stateColumn")}</TableHead>
          <TableHead className="hidden w-48 sm:table-cell">{t("copy")}</TableHead>
          <TableHead className="hidden w-56 text-right md:table-cell">{t("transfer")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {(["system", "project"] as const).flatMap((group) => {
          const members = elements.filter((element) => element.group === group)
          if (members.length === 0) return []
          return [
            <TableRow key={group} className="hover:bg-transparent">
              <TableCell className="pt-4 text-xs font-medium tracking-wide text-muted-foreground uppercase">{t(`group.${group}`)}</TableCell>
              <TableCell />
              <TableCell className="hidden sm:table-cell" />
              <TableCell className="hidden md:table-cell" />
            </TableRow>,
            ...members.map((element) => (
              <TableRow key={element.element} data-testid={`backup-element-${element.element}`}>
                <TableCell className="wrap-anywhere whitespace-normal">
                  <ElementName element={element} />
                  {element.reasons.length > 0 && (
                    <ul className="mt-0.5 flex flex-col gap-0.5 text-xs whitespace-normal text-muted-foreground" data-testid="backup-reasons">
                      {element.reasons.map((reason, index) => (
                        <li key={index}>
                          <BackupMessageText message={reason} />
                        </li>
                      ))}
                    </ul>
                  )}
                </TableCell>
                <TableCell className="whitespace-normal">
                  <ElementState element={element} />
                </TableCell>
                <TableCell className="hidden text-sm whitespace-normal sm:table-cell">
                  <ElementCopy element={element} />
                </TableCell>
                <TableCell className="hidden text-right text-xs whitespace-normal text-muted-foreground tabular-nums md:table-cell">{element.read_bytes === null || element.added_bytes === null ? "—" : t("bytes", { read: formatBytes(format, element.read_bytes), added: formatBytes(format, element.added_bytes) })}</TableCell>
              </TableRow>
            )),
          ]
        })}
      </TableBody>
    </Table>
  )
}

export function ModeSection({ mode, summary, schedule }: { mode: BackupMode; summary: BackupSummary; schedule: React.ReactNode }) {
  const t = useTranslations("backups")
  const at = useWhen()
  const { latest, committed } = summary.modes[mode]
  const uncommitted = latest === null || latest.run === committed?.run ? [] : latest.elements.filter((element) => element.reasons.length > 0)
  const when = (iso: string) => at(iso, "medium")
  return (
    <section className="flex flex-col gap-3" aria-labelledby={`backup-${mode}`} data-testid={`backup-mode-${mode}`}>
      <h2 id={`backup-${mode}`} className="text-sm font-medium">
        {t(`modes.${mode}`)}
      </h2>
      <div className="rounded-xl border has-[[role=alert]]:border-destructive/40" data-testid={`backup-schedule-${mode}`}>
        {schedule}
      </div>
      <div className="flex flex-col gap-1.5 rounded-xl border px-3 py-2.5">
        {latest === null ? (
          <p className="text-sm text-muted-foreground">{t("noRun")}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="text-muted-foreground">{t("latest")}</span>
              <Tag tone={OUTCOME_TONE[latest.outcome]} testId="backup-outcome">
                {t(`outcome.${latest.outcome}`)}
              </Tag>
              <span className="text-muted-foreground tabular-nums">
                {when(latest.started)} → {when(latest.finished)}
              </span>
              {!latest.committed && <span className="text-xs text-amber-700 dark:text-amber-400">{t("notCommitted")}</span>}
            </div>
            {(latest.failures.length > 0 || uncommitted.length > 0) && (
              <ul className="flex flex-col gap-0.5 text-xs text-destructive" aria-label={t("failures")} data-testid="backup-failures">
                {latest.failures.map((failure, index) => (
                  <li key={`step-${index}`}>
                    <StepLabel mode={mode} step={failure.step} />
                    <BackupMessageText message={failure} />
                  </li>
                ))}
                {uncommitted.flatMap((element) =>
                  element.reasons.map((reason, index) => (
                    <li key={`${element.element}-${index}`} data-testid={`backup-failure-${element.element}`}>
                      <ElementName element={element} /> — <BackupMessageText message={reason} />
                    </li>
                  ))
                )}
              </ul>
            )}
            {committed !== null && committed.run !== latest.run && <p className="text-xs text-muted-foreground">{t("committedRun", { date: when(committed.finished) })}</p>}
          </>
        )}
      </div>
      {committed !== null && <Elements elements={committed.elements} />}
    </section>
  )
}

export function IntegritySection({ integrity }: { integrity: BackupSummary["integrity"] }) {
  const t = useTranslations("backups")
  const at = useWhen()
  const when = (iso: string) => at(iso, "medium")
  const rows = [
    { key: "structure", label: t("structure"), check: integrity.structure },
    { key: "restore", label: t("restore"), check: integrity.restore },
    { key: "remoteHash", label: t("remoteHash"), check: integrity.remote_hash },
  ]
  return (
    <section className="flex flex-col gap-3" aria-labelledby="backup-integrity" data-testid="backup-integrity">
      <h2 id="backup-integrity" className="text-sm font-medium">
        {t("integrity")}
      </h2>
      <ul className="divide-y rounded-xl border">
        {rows.map(({ key, label, check }) => (
          <li key={key} className="flex flex-col gap-0.5 px-3 py-2" data-testid={`backup-integrity-${key}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-sm">{label}</span>
              {check === null ? (
                <Tag tone="muted">{t("neverChecked")}</Tag>
              ) : (
                <>
                  <Tag tone={check.ok ? "neutral" : "danger"}>{check.ok ? t("ok") : t("checkFailed")}</Tag>
                  <span className="text-xs text-muted-foreground tabular-nums">{when(check.at)}</span>
                </>
              )}
            </div>
            {check !== null && (
              <p className="text-xs text-muted-foreground">
                <BackupMessageText message={check} />
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function ProjectBackupLine({ backup }: { backup: ProjectBackup }) {
  const t = useTranslations("backups")
  const when = useWhen()
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border px-3 py-2" data-testid="project-backup">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{t("project.weekly")}</span>
        {backup.run === null ? (
          <Tag tone="warning">{t("project.none")}</Tag>
        ) : backup.elements.length === 0 ? (
          <Tag tone="warning">{t("project.absent", { date: when(backup.run.finished, "day") })}</Tag>
        ) : (
          backup.elements.map((element) => (
            <span key={element.element} className="inline-flex flex-wrap items-center gap-x-2">
              <span className="text-xs text-muted-foreground">{t(`kind.${element.kind}`)}</span>
              <ElementState element={element} />
              <span className="text-xs text-muted-foreground">
                <ElementCopy element={element} />
              </span>
            </span>
          ))
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 text-sm">
        <span className="font-medium">{t("project.nightly")}</span>
        <span className="text-xs text-muted-foreground">{t("project.nightlyNa")}</span>
      </div>
    </div>
  )
}
