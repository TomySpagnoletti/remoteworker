"use client"

import { CircleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ActionResult } from "@/app/actions"
import { Alert, AlertDescription } from "@/components/ui/alert"

export function ActionErrorAlert({ result }: { result: ActionResult | null }) {
  const t = useTranslations("errors")
  if (!result || result.ok) return null
  return (
    <Alert variant="destructive" role="alert">
      <CircleAlertIcon />
      <AlertDescription>
        {t(result.error, result.values)}
        {result.detail && <span className="block font-mono text-xs wrap-anywhere">{result.detail}</span>}
      </AlertDescription>
    </Alert>
  )
}
