"use client"

import { useTranslations } from "next-intl"
import { useState, useTransition } from "react"
import { revealVncPassword, type VncPasswordResult } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { CopyButton } from "@/components/copy-button"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"

export function VncPassword({ project }: { project: string }) {
  const t = useTranslations("browser")
  const [result, setResult] = useState<VncPasswordResult | null>(null)
  const [pending, startTransition] = useTransition()
  if (result?.ok)
    return (
      <span className="inline-flex items-center gap-1.5 text-xs">
        <span className="text-muted-foreground">{t("password")}</span>
        <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono tracking-wider" data-testid="vnc-password">
          {result.password}
        </code>
        <CopyButton value={result.password} item={t("passwordItem")} />
        <Button type="button" variant="ghost" size="sm" onClick={() => setResult(null)}>
          {t("hidePassword")}
        </Button>
      </span>
    )
  return (
    <span className="flex flex-col gap-1.5">
      <Button type="button" variant="outline" size="sm" className="w-fit" disabled={pending} onClick={() => startTransition(async () => setResult(await revealVncPassword(project)))}>
        {pending && <Spinner />}
        {t("showPassword")}
      </Button>
      <ActionErrorAlert result={result} />
    </span>
  )
}
