import { getTranslations } from "next-intl/server"
import { getWhen } from "@/lib/when-server"
import { AutomationErrorText, MechanismOf } from "@/components/automation"
import { IntegritySection, ModeSection } from "@/components/backups"
import { requireAdmin } from "@/lib/auth/guard"
import { readAutomation } from "@/lib/automation"
import { readBackupSummary } from "@/lib/backups"
import { AUTOMATION_FILE, BACKUP_SUMMARY_FILE } from "@/lib/site"
import { SiteStatusReport } from "@/components/site-status-report"

export default async function BackupsPage() {
  await requireAdmin()
  const [t, when, status, automation] = await Promise.all([getTranslations(), getWhen(), readBackupSummary(BACKUP_SUMMARY_FILE), readAutomation(AUTOMATION_FILE)])
  const schedule = (mode: "weekly" | "nightly") =>
    "report" in automation ? (
      <MechanismOf report={automation.report} id={`backup-${mode}`} />
    ) : (
      <p className="px-3 py-2.5 text-xs text-destructive" role="alert" data-testid="automation-error">
        <AutomationErrorText status={automation} path={AUTOMATION_FILE} />
      </p>
    )
  return (
    <>
      <SiteStatusReport />
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="text-lg font-semibold tracking-tight">{t("backups.title")}</h1>
        {"summary" in status && <p className="text-xs text-muted-foreground">{t("backups.generated", { date: when(status.summary.generated, "medium") })}</p>}
      </div>
      {"error" in status ? (
        <p className="rounded-xl border border-destructive/40 px-4 py-6 text-sm text-destructive" role="alert" data-testid="backups-error">
          {status.error === "missing" ? t("backups.missing", { path: BACKUP_SUMMARY_FILE }) : t("backups.unreadable", { path: BACKUP_SUMMARY_FILE, detail: status.detail ?? "" })}
        </p>
      ) : (
        <>
          {(["weekly", "nightly"] as const).map((mode) => (
            <ModeSection key={mode} mode={mode} summary={status.summary} schedule={schedule(mode)} />
          ))}
          <IntegritySection integrity={status.summary.integrity} />
        </>
      )}
    </>
  )
}
