import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"

const TONES = {
  Running: "bg-muted-foreground/60",
  Creating: "bg-muted-foreground/60 animate-pulse",
  Starting: "bg-muted-foreground/60 animate-pulse",
  Stopping: "bg-muted-foreground/60 animate-pulse",
  Freezing: "bg-muted-foreground/60 animate-pulse",
  Thawed: "bg-muted-foreground/60 animate-pulse",
  Aborting: "bg-muted-foreground/60 animate-pulse",
  Deleting: "bg-amber-500 animate-pulse",
  Deleted: "bg-muted-foreground/40",
  Stopped: "bg-amber-500",
  Frozen: "bg-amber-500",
  Error: "bg-destructive",
  Missing: "bg-destructive",
} as const

type KnownStatus = keyof typeof TONES

const known = (status: string): status is KnownStatus => Object.hasOwn(TONES, status)

export function StatusIndicator({ status }: { status: string }) {
  const t = useTranslations("status")
  const unknown = !known(status)
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm", (unknown || status === "Error" || status === "Missing") && "text-destructive", (status === "Stopped" || status === "Frozen") && "text-amber-700 dark:text-amber-400")} data-status={status}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", unknown ? "bg-destructive" : TONES[status])} />
      {unknown ? t("unknown", { status }) : t(status)}
    </span>
  )
}
