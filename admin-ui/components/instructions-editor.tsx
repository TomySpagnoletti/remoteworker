"use client"

import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useCallback, useState, useSyncExternalStore, useTransition } from "react"
import { saveInstructions, type ActionResult, type SaveInstructionsResult } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { useLeaveGuard } from "@/components/leave-guard"
import { useStale } from "@/components/retained"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import type { InstructionAgent } from "@/lib/worker/commands"
import type { InstructionsVersion } from "@/lib/worker/projects"
import { readFollowsWrite, type Order } from "@/lib/write-order"

type Version = { text: string | null; hash: string }

export function InstructionsEditor({ project, agent, version, read, path }: { project: string; agent: InstructionAgent; version: InstructionsVersion; read: string; path: string }) {
  const t = useTranslations("instructions")
  const router = useRouter()
  const [reconciled, setReconciled] = useState(read)
  const [base, setBase] = useState<Version>({ text: version.content, hash: version.base })
  const [lastWrite, setLastWrite] = useState<Order | null>(null)
  const [content, setContent] = useState(version.content ?? "")
  const [changed, setChanged] = useState<Version | null>(null)
  const [result, setResult] = useState<ActionResult | SaveInstructionsResult | null>(null)
  const [pending, startTransition] = useTransition()
  const stale = useStale()
  const hydrated = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false
  )
  const dirty = content !== (base.text ?? "")
  if (read !== reconciled) {
    setReconciled(read)
    const file = { text: version.content, hash: version.base }
    const current = readFollowsWrite(version.order, lastWrite)
    if (current && file.hash === base.hash) setChanged(null)
    else if (current && dirty) setChanged(file)
    else if (current) {
      setBase(file)
      setContent(file.text ?? "")
      setChanged(null)
    }
  }
  const canSave = !pending && !stale && changed === null && dirty
  useLeaveGuard(dirty)
  const adopt = (file: Version, keepDraft: boolean) => {
    setBase(file)
    if (!keepDraft) setContent(file.text ?? "")
    setChanged(null)
    setResult(null)
  }
  const save = useCallback(() => {
    if (!canSave) return
    const snapshot = content
    startTransition(async () => {
      const next = await saveInstructions(project, agent, snapshot, base.hash)
      setResult(next)
      if (next.ok) {
        setBase({ text: snapshot, hash: next.base })
        setLastWrite(next.written)
      } else if (next.error === "instructionsChanged") router.refresh()
    })
  }, [agent, base.hash, canSave, content, project, router])
  return (
    <form
      data-testid={`instructions-${agent}`}
      data-hydrated={hydrated || undefined}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <p className="text-xs text-muted-foreground">{t(`${agent}Hint`)}</p>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <code className="font-mono">{path}</code>
        {base.text === null && <span>· {t("missing")}</span>}
      </div>
      {changed && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-amber-700 dark:text-amber-400" data-testid={`instructions-${agent}-changed`}>
          <span className="basis-full">{t("changed")}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => adopt(changed, false)}>
            {t("reload")}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => adopt(changed, true)}>
            {t("keepDraft")}
          </Button>
        </div>
      )}
      <Textarea
        name="content"
        aria-label={t(`${agent}Title`)}
        value={content}
        onChange={(event) => {
          setContent(event.target.value)
          setResult(null)
        }}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault()
            save()
          }
        }}
        className="min-h-56 font-mono text-xs"
        spellCheck={false}
      />
      <ActionErrorAlert result={result} />
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={!canSave} aria-keyshortcuts="Control+S Meta+S">
          {pending && <Spinner />}
          {pending ? t("saving") : t("save")}
        </Button>
        <span role="status" className="text-xs text-muted-foreground">
          {dirty ? t("unsaved") : result?.ok ? t("saved") : null}
        </span>
      </div>
    </form>
  )
}
