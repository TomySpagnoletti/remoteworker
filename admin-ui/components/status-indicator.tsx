import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"

const TONES: Record<string, string> = {
  Running: "bg-muted-foreground/60",
  Creating: "bg-muted-foreground/60 animate-pulse",
  Deleting: "bg-amber-500 animate-pulse",
  Deleted: "bg-muted-foreground/40",
  Stopped: "bg-amber-500",
  Frozen: "bg-amber-500",
  Error: "bg-destructive",
  Missing: "bg-destructive",
}

export function StatusIndicator({ status }: { status: string }) {
  const t = useTranslations("status")
  const label = t.has(status as "Running") ? t(status as "Running") : status
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm", (status === "Error" || status === "Missing") && "text-destructive", (status === "Stopped" || status === "Frozen") && "text-amber-700 dark:text-amber-400")} data-status={status}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TONES[status] ?? "bg-muted-foreground/60")} />
      {label}
    </span>
  )
}
