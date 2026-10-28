import { getTranslations } from "next-intl/server"
import { getWhen } from "@/lib/when-server"
import { AutoRefresh } from "@/components/auto-refresh"
import { AutomationErrorText, mechanismKey, MechanismStatus, StatusLines } from "@/components/automation"
import { requireAdmin } from "@/lib/auth/guard"
import { groups, readAutomation } from "@/lib/automation"
import { AUTOMATION_FILE, INTEGRITY_STATUS_FILE, REFRESH_STATUS_FILE, RETRY_STATUS_FILE } from "@/lib/site"
import { readRefreshStatus, type RefreshStatus } from "@/lib/worker/projects"
import { SiteStatusReport } from "@/components/site-status-report"

const STATUS_FILES = [
  { id: "worker-refresh", path: REFRESH_STATUS_FILE, none: null },
  { id: "worker-refresh-retry", path: RETRY_STATUS_FILE, none: "refresh.retry.none" },
  { id: "worker-refresh-integrity", path: INTEGRITY_STATUS_FILE, none: "refresh.integrity.none" },
] as const satisfies { id: string; path: string; none: string | null }[]

export default async function AutomationsPage() {
  await requireAdmin()
  const [t, when, status, ...statusFiles] = await Promise.all([getTranslations(), getWhen(), readAutomation(AUTOMATION_FILE), ...STATUS_FILES.map(({ path }) => readRefreshStatus(path))])
  const lines = (file: RefreshStatus, index: number) => {
    const { path, none } = STATUS_FILES[index]
    if ("text" in file) return <StatusLines text={file.text} />
    if (file.error === "missing" && none) return <p className="text-muted-foreground">{t(none)}</p>
    return <p className="text-destructive">{t(`refresh.${file.error}`, { path })}</p>
  }
  return (
    <>
      <SiteStatusReport />
      <AutoRefresh intervalMs={60000} />
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="text-lg font-semibold tracking-tight">{t("automation.title")}</h1>
        {"report" in status && <p className="text-xs text-muted-foreground">{t("automation.generated", { date: when(status.report.generated, "medium") })}</p>}
      </div>
      {"error" in status ? (
        <p className="rounded-xl border border-destructive/40 px-4 py-6 text-sm text-destructive" role="alert" data-testid="automation-error">
          <AutomationErrorText status={status} path={AUTOMATION_FILE} />
        </p>
      ) : (
        groups(status.report).map(({ group, mechanisms }) => (
          <section key={group ?? ""} className="flex flex-col gap-2" aria-labelledby={`automation-${group ?? "ungrouped"}`} data-testid={`automation-group-${group ?? "ungrouped"}`}>
            <h2 id={`automation-${group ?? "ungrouped"}`} className="text-sm font-medium text-muted-foreground">
              {group === null ? (
                <span className="text-destructive" data-testid="automation-group-unlabelled">
                  {t("automation.ungrouped")}
                </span>
              ) : t.has(`automation.group.${group}` as "automation.group.refresh") ? (
                t(`automation.group.${group}` as "automation.group.refresh")
              ) : (
                <span className="text-destructive" data-testid="automation-group-unlabelled">
                  {t("automation.unlabelledGroup", { group })}
                </span>
              )}
            </h2>
            <ul className="divide-y rounded-xl border">
              {mechanisms.map((entry) => {
                const file = STATUS_FILES.findIndex((candidate) => candidate.id === entry.id)
                return (
                  <li key={mechanismKey(entry)}>
                    <MechanismStatus mechanism={entry} statusLines={file >= 0 ? lines(statusFiles[file], file) : undefined} />
                  </li>
                )
              })}
            </ul>
          </section>
        ))
      )}
    </>
  )
}
