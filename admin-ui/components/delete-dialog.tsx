"use client"

import { useTranslations } from "next-intl"
import { useRef, useState, useTransition } from "react"
import { deleteProject, type ActionResult } from "@/app/actions"
import { useJobStarted } from "@/components/project-tabs"
import { ActionErrorAlert } from "@/components/action-error"
import { Spinner } from "@/components/spinner"
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export function DeleteDialog({ project, open, onOpenChange, returnFocus }: { project: string; open: boolean; onOpenChange: (open: boolean) => void; returnFocus?: React.RefObject<HTMLElement | null> }) {
  const t = useTranslations("delete")
  const started = useJobStarted()
  const [confirmation, setConfirmation] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const [result, setResult] = useState<ActionResult | null>(null)
  const [pending, startTransition] = useTransition()
  const armed = confirmation === project
  const setOpen = (next: boolean) => {
    onOpenChange(next)
    setConfirmation("")
    setResult(null)
  }
  const rich = { name: project, code: (chunks: React.ReactNode) => <span className="font-mono">{chunks}</span> }
  return (
    <AlertDialog
      open={open}
      onOpenChange={setOpen}
    >
      <AlertDialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          input.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          if (!returnFocus?.current) return
          event.preventDefault()
          returnFocus.current.focus()
        }}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!armed) return
            startTransition(async () => {
              const next = await deleteProject(project, confirmation)
              setResult(next)
              if (next.ok) setOpen(false)
              started(next)
            })
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t.rich("title", rich)}</AlertDialogTitle>
            <AlertDialogDescription>{t("description")}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="delete-confirmation">{t.rich("confirmLabel", rich)}</Label>
            <Input ref={input} id="delete-confirmation" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} className="font-mono" />
          </div>
          <ActionErrorAlert result={result} />
          <AlertDialogFooter>
            <AlertDialogCancel type="button">{t("cancel")}</AlertDialogCancel>
            <Button type="submit" variant={armed ? "destructive-solid" : "destructive"} disabled={!armed || pending}>
              {pending && <Spinner />}
              {t("confirm")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
