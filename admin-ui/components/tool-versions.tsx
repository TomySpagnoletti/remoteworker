"use client"

import { InfoIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useWhen } from "@/lib/when"
import { useState, useTransition } from "react"
import { loadToolVersions, type ToolVersionsResult } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"

export function ToolVersionsButton({ project }: { project: string }) {
  const t = useTranslations("tools")
  const when = useWhen()
  const [result, setResult] = useState<ToolVersionsResult | null>(null)
  const [pending, startTransition] = useTransition()
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) startTransition(async () => setResult(await loadToolVersions(project)))
        else setResult(null)
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t("open")} data-testid="tool-versions">
          <InfoIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80" data-testid="tool-versions-content">
        <PopoverHeader>
          <PopoverTitle>{t("title")}</PopoverTitle>
        </PopoverHeader>
        {pending || result === null ? (
          <Spinner />
        ) : !result.ok ? (
          <ActionErrorAlert result={result} />
        ) : result.versions === null ? (
          <p className="text-xs text-muted-foreground" data-state="missing">
            {t("missing")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <dl className="grid max-h-72 grid-cols-[1fr_auto] gap-x-4 gap-y-1 overflow-auto text-xs">
              {result.versions.tools.map((tool) => (
                <div key={tool.name} className="contents">
                  <dt className="text-muted-foreground">{tool.name}</dt>
                  <dd className="text-right font-mono">{tool.version}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted-foreground">{t("generated", { date: when(result.versions.generated, "short") })}</p>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
