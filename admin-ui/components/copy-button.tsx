"use client"

import { CheckIcon, CircleAlertIcon, CopyIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { Button } from "@/components/ui/button"

const ICONS = { idle: CopyIcon, copied: CheckIcon, failed: CircleAlertIcon } as const

export function CopyButton({ value, item }: { value: string; item: string }) {
  const t = useTranslations("jobs")
  const [state, setState] = useState<keyof typeof ICONS>("idle")
  const Icon = ICONS[state]
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      data-state={state}
      aria-label={state === "copied" ? t("copied") : state === "failed" ? t("copyFailed", { item }) : t("copy", { item })}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setState("copied")
        } catch {
          setState("failed")
        }
        setTimeout(() => setState("idle"), 1500)
      }}
    >
      <Icon className={state === "failed" ? "text-destructive" : undefined} />
    </Button>
  )
}
