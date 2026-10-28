import { AlertTriangleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { setBrowser } from "@/app/actions"
import { ActionButton } from "@/components/action-button"
import { BrowserReset } from "@/components/browser-reset"
import { VncPassword } from "@/components/vnc-password"
import { VNC_DISPLAY_PORT } from "@/lib/worker/commands"
import type { BrowserStatus } from "@/lib/worker/projects"

export function AgentBrowserSection({ project, status, host, busy }: { project: string; status: BrowserStatus; host: string | null; busy: boolean }) {
  const t = useTranslations("browser")
  const state = "error" in status ? null : status.state
  const on = state !== null && state !== "off"
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border px-3 py-2" data-testid="agent-browser">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {state === null ? (
          <span className="text-xs text-destructive" data-state="error">
            {"error" in status && t("error", { message: status.error })}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-state={state}>
            {(state === "failing" || state === "mismatch") && <AlertTriangleIcon aria-hidden className="size-3.5 text-amber-600 dark:text-amber-400" />}
            {t(state)}
          </span>
        )}
        <span className="ml-auto flex gap-2">
          <BrowserReset project={project} disabled={busy || state === null} />
          {(state === "failing" || state === "mismatch") && (
            <ActionButton action={setBrowser.bind(null, project, true)} disabled={busy}>
              {t("turnOn")}
            </ActionButton>
          )}
          <ActionButton action={setBrowser.bind(null, project, !on)} disabled={busy || state === null} variant={on ? "outline" : "default"}>
            {on ? t("turnOff") : t("turnOn")}
          </ActionButton>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{t("detail")}</p>
      {on && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {host !== null && (
            <a href={`vnc://${host}:${VNC_DISPLAY_PORT}`} className="font-mono text-xs underline underline-offset-2" data-testid="vnc-link">
              {`vnc://${host}:${VNC_DISPLAY_PORT}`}
            </a>
          )}
          <VncPassword project={project} />
        </div>
      )}
    </div>
  )
}
