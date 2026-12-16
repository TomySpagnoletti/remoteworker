"use client"

import { EllipsisIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRef, useState, useTransition } from "react"
import { resumeProvision, startUpdate, type ActionResult } from "@/app/actions"
import { useJobStarted } from "@/components/project-tabs"
import { ActionErrorAlert } from "@/components/action-error"
import { DeleteDialog } from "@/components/delete-dialog"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"
import { FULL_UPDATE_TIMEOUT_SECONDS } from "@/lib/worker/commands"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const HEADER_SECOND_LINE_PX = 28
const TOOLTIP_GAP_PX = 6

export function ProjectActions({ project, running, busy, deletable }: { project: string; running: boolean; busy: boolean; deletable: boolean }) {
  const t = useTranslations()
  const started = useJobStarted()
  const [deleting, setDeleting] = useState(false)
  const [result, setResult] = useState<ActionResult | null>(null)
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const pending = isPending ? pendingKey : null
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const buttons = useRef<HTMLDivElement>(null)
  const reasonLine = useRef<HTMLSpanElement>(null)
  const [tooltipOffset, setTooltipOffset] = useState(HEADER_SECOND_LINE_PX)
  const placeTooltip = (open: boolean) => {
    if (!open || !buttons.current || !reasonLine.current) return
    setTooltipOffset(Math.max(HEADER_SECOND_LINE_PX, Math.ceil(reasonLine.current.getBoundingClientRect().bottom - buttons.current.getBoundingClientRect().bottom) + TOOLTIP_GAP_PX))
  }
  const reason = busy ? t("project.busy") : !running ? t("project.stopped") : null
  const run = (key: string, action: () => Promise<ActionResult>) => {
    setPendingKey(key)
    startTransition(async () => {
      const next = await action()
      setResult(next)
      started(next)
    })
  }
  const update = (scope: "agents" | "full") => (
    <Tooltip onOpenChange={placeTooltip}>
      <TooltipTrigger asChild>
        <span tabIndex={reason ? 0 : undefined} className="hidden sm:inline-flex">
          <Button variant="outline" size="sm" disabled={reason !== null || pending !== null} onClick={() => run(scope, () => startUpdate(project, scope))}>
            {pending === scope && <Spinner />}
            {t(scope === "agents" ? "updates.agents" : "updates.full")}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" sideOffset={tooltipOffset}>
        {scope === "agents" ? t("updates.agentsHint") : t("updates.fullHint", { minutes: FULL_UPDATE_TIMEOUT_SECONDS / 60 })} {t("updates.blocked")}
      </TooltipContent>
    </Tooltip>
  )
  return (
    <>
      <div ref={buttons} className="flex items-center justify-end gap-2" data-testid="project-actions">
        {update("agents")}
        {update("full")}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button ref={menuTrigger} variant="ghost" size="icon-sm" aria-label={t("project.more")}>
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={(event) => deleting && event.preventDefault()}>
            <DropdownMenuGroup className="sm:hidden">
              {(["agents", "full"] as const).map((scope) => (
                <DropdownMenuItem key={scope} disabled={reason !== null || pending !== null} onSelect={() => run(scope, () => startUpdate(project, scope))}>
                  {t(scope === "agents" ? "updates.agents" : "updates.full")}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
            </DropdownMenuGroup>
            <DropdownMenuItem disabled={busy || pending !== null} onSelect={() => run("setup", () => resumeProvision(project))}>
              {t("project.setupRun")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={!deletable} onSelect={() => setDeleting(true)}>
              {t("project.delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {reason && (
        <span ref={reasonLine} className="basis-full text-right text-xs text-muted-foreground" data-testid="disabled-reason">
          {reason}
        </span>
      )}
      {result && !result.ok && (
        <div className="basis-full">
          <ActionErrorAlert result={result} />
        </div>
      )}
      <DeleteDialog project={project} open={deleting} onOpenChange={setDeleting} returnFocus={menuTrigger} />
    </>
  )
}
