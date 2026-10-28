"use client"

import { useState, useTransition } from "react"
import type { ActionResult } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { useJobStarted } from "@/components/project-tabs"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"

export function ActionButton({ action, disabled, children, variant = "outline" }: { action: () => Promise<ActionResult>; disabled?: boolean; children: React.ReactNode; variant?: "outline" | "default" }) {
  const started = useJobStarted()
  const [result, setResult] = useState<ActionResult | null>(null)
  const [pending, startTransition] = useTransition()
  return (
    <>
      <Button
        variant={variant}
        size="sm"
        disabled={disabled || pending}
        onClick={() =>
          startTransition(async () => {
            const next = await action()
            setResult(next)
            started(next)
          })
        }
      >
        {pending && <Spinner />}
        {children}
      </Button>
      {result && !result.ok && (
        <div className="basis-full">
          <ActionErrorAlert result={result} />
        </div>
      )}
    </>
  )
}
