"use client"

import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function ErrorView({ reset, className }: { reset: () => void; className?: string }) {
  const t = useTranslations("errorPage")
  return (
    <div className={cn("flex flex-col items-center justify-center gap-3 text-center", className)}>
      <h1 className="text-lg font-semibold tracking-tight">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("description")}</p>
      <Button variant="outline" size="sm" onClick={reset}>
        {t("retry")}
      </Button>
    </div>
  )
}
