"use client"

import { useTranslations } from "next-intl"
import { useState, useTransition } from "react"
import { resetAgentBrowser, type ActionResult } from "@/app/actions"
import { useJobStarted } from "@/components/project-tabs"
import { ActionErrorAlert } from "@/components/action-error"
import { Spinner } from "@/components/spinner"
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"

export function BrowserReset({ project, disabled }: { project: string; disabled: boolean }) {
  const t = useTranslations("browser")
  const started = useJobStarted()
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<ActionResult | null>(null)
  const [pending, startTransition] = useTransition()
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setResult(null)
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}>
          {t("reset")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("resetTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("resetDescription")}</AlertDialogDescription>
        </AlertDialogHeader>
        <ActionErrorAlert result={result} />
        <AlertDialogFooter>
          <AlertDialogCancel type="button">{t("cancel")}</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive-solid"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const next = await resetAgentBrowser(project)
                setResult(next)
                if (next.ok) setOpen(false)
                started(next)
              })
            }
          >
            {pending && <Spinner />}
            {t("resetConfirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
