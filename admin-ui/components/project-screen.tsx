import { useTranslations } from "next-intl"
import { setBrowser } from "@/app/actions"
import { ActionButton } from "@/components/action-button"
import { VncScreen } from "@/components/vnc-screen"
import type { BrowserStatus, VncHost } from "@/lib/worker/projects"

export function ProjectScreen({ project, status, vnc, busy }: { project: string; status: BrowserStatus; vnc: VncHost; busy: boolean }) {
  const t = useTranslations()
  if ("error" in status)
    return (
      <p className="text-sm text-destructive" data-testid="screen-unavailable" data-state="error">
        {t("browser.error", { message: status.error })}
      </p>
    )
  if (status.state !== "on")
    return (
      <div className="flex flex-col gap-1.5 rounded-xl border px-3 py-2" data-testid="screen-unavailable" data-state={status.state}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs text-muted-foreground">{t(`browser.${status.state}`)}</span>
          {status.state !== "starting" && status.state !== "stopping" && (
            <span className="ml-auto">
              <ActionButton action={setBrowser.bind(null, project, true)} disabled={busy} variant="default">
                {t("browser.turnOn")}
              </ActionButton>
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{status.state === "off" ? t("screen.off") : t("screen.notOn")}</p>
      </div>
    )
  if ("unavailable" in vnc)
    return vnc.unavailable === "nameUnreadable" ? (
      <p className="text-sm text-destructive wrap-anywhere" data-testid="screen-unavailable" data-state="name-unreadable">
        {t("screen.nameUnreadable", { message: vnc.message })}
      </p>
    ) : (
      <p className="text-sm text-muted-foreground" data-testid="screen-unavailable" data-state={{ noHost: "no-host", nameDrift: "name-drift", tailnetDomainUnreadable: "tailnet-domain-unreadable" }[vnc.unavailable]}>
        {t(`screen.${vnc.unavailable}`)}
      </p>
    )
  return <VncScreen project={project} host={vnc.host} />
}
