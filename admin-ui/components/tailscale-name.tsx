import { AlertTriangleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { TailscaleName } from "@/lib/worker/projects"

export function TailscaleNameView({ tailscale, compact = false }: { tailscale: TailscaleName; compact?: boolean }) {
  const t = useTranslations("projects")
  if ("tailnetDomainUnreadable" in tailscale) return <span className="font-sans text-muted-foreground">{t("none")}</span>
  if ("error" in tailscale) return compact ? <span className="font-sans text-muted-foreground">{t("none")}</span> : <span className="font-sans text-destructive">{t("tailscaleError", { message: tailscale.error })}</span>
  if (tailscale.name === null)
    return (
      <span className="inline-flex flex-wrap items-center gap-x-1.5" data-testid="tailscale-name" data-connected="false">
        <span className={compact ? "text-muted-foreground" : "break-all text-muted-foreground"}>{tailscale.expected}</span>
        {!compact && <span className="font-sans text-muted-foreground">· {t("notConnected")}</span>}
      </span>
    )
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5" data-testid="tailscale-name" data-connected="true">
      <span className={compact ? undefined : "break-all"}>{tailscale.name}</span>
      {!compact && tailscale.name !== tailscale.expected && (
        <span className="inline-flex items-center gap-1 font-sans text-amber-700 dark:text-amber-400" data-testid="tailscale-divergence">
          <AlertTriangleIcon aria-hidden className="size-3.5" />
          {t("tailscaleExpected", { expected: tailscale.expected })}
        </span>
      )}
    </span>
  )
}
