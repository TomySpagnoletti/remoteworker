import { AlertTriangleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { setRemoteControl } from "@/app/actions"
import { ActionButton } from "@/components/action-button"
import { REMOTE_CONTROL_START_LIMIT } from "@/lib/worker/commands"
import type { RemoteControlStatus } from "@/lib/worker/projects"

export function RemoteControlSection({ project, status, directory, busy }: { project: string; status: RemoteControlStatus; directory: string | null; busy: boolean }) {
  const t = useTranslations("remoteControl")
  const on = !("error" in status) && status.installed
  const failing = !("error" in status) && status.state === "failing"
  return (
    <ul className="divide-y rounded-xl border">
      <li className="flex flex-col gap-1.5 px-3 py-2" data-testid="remote-control-claude">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-sm font-medium">{t("claude")}</span>
          {"error" in status ? (
            <span className="text-xs text-destructive" data-state="error">
              {t("error", { message: status.error })}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-state={status.state}>
              {status.state === "failing" && <AlertTriangleIcon aria-hidden className="size-3.5 text-amber-600 dark:text-amber-400" />}
              {t(status.state)}
            </span>
          )}
          <span className="ml-auto flex gap-2">
            {failing && (
              <ActionButton action={setRemoteControl.bind(null, project, true)} disabled={busy}>
                {t("turnOnAgain")}
              </ActionButton>
            )}
            <ActionButton action={setRemoteControl.bind(null, project, !on)} disabled={busy || "error" in status} variant={on ? "outline" : "default"}>
              {on ? t("turnOff") : t("turnOn")}
            </ActionButton>
          </span>
        </div>
        {directory !== null && <p className="text-xs text-muted-foreground">{t("detail", { path: directory })}</p>}
        {!("error" in status) && status.state === "failing" && (
          <p className="text-xs text-amber-700 dark:text-amber-400" data-testid="remote-control-reason">
            {status.authMethod !== undefined && status.authMethod !== "claude.ai" ? t("failingNeedsClaudeAi", { method: status.authMethod }) : t("failingHint", { burst: REMOTE_CONTROL_START_LIMIT.burst, minutes: REMOTE_CONTROL_START_LIMIT.intervalSec / 60 })}
          </p>
        )}
        {!("error" in status) && status.state === "failing" && status.log !== "" && (
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">{t("log")}</summary>
            <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{status.log}</pre>
          </details>
        )}
      </li>
      <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid="remote-control-codex">
        <span className="text-sm font-medium">{t("codex")}</span>
        <span className="text-xs text-muted-foreground">{t("codexNote")}</span>
      </li>
    </ul>
  )
}
