"use client"

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { usePathname, useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import type { ActionResult } from "@/app/actions"
import { isLeaving, stayOnPage, useLeaveTracking } from "@/components/leave-guard"
import { Spinner } from "@/components/spinner"
import { cn } from "@/lib/utils"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { opensOperations } from "@/lib/jobs/kinds"
import { KEPT_MOUNTED, PROJECT_TABS, projectTab, type ProjectTab } from "@/lib/project-tabs"

type Overflow = "start" | "end" | "both" | undefined

const EDGE = "pointer-events-none absolute inset-y-0 flex w-10 items-center text-muted-foreground"

function overflowOf(list: HTMLElement): Overflow {
  const start = list.scrollLeft > 0
  const end = list.scrollLeft + list.clientWidth < list.scrollWidth - 1
  return start && end ? "both" : start ? "start" : end ? "end" : undefined
}

type ActiveTab = { active: ProjectTab; select: (tab: ProjectTab) => void; choose: (tab: ProjectTab) => void }

const ActiveTabContext = createContext<ActiveTab | null>(null)

// the tab reaches the address only through the Next router: a native history.replaceState becomes a router restore that discards a refresh in flight
export function ProjectTabsProvider({ initial, children }: { initial: ProjectTab; children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const [active, setActive] = useState(initial)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useLeaveTracking()
  const show = (tab: ProjectTab) => {
    setActive(tab)
    router.replace(`${pathname}?${new URLSearchParams({ tab })}`, { scroll: false })
  }
  const select = (tab: ProjectTab) => {
    if (mounted.current && !isLeaving()) show(tab)
  }
  const choose = (tab: ProjectTab) => {
    stayOnPage()
    show(tab)
  }
  return <ActiveTabContext value={{ active, select, choose }}>{children}</ActiveTabContext>
}

function useActiveTab(): ActiveTab {
  const tabs = useContext(ActiveTabContext)
  if (!tabs) throw new Error("project tab state used outside ProjectTabsProvider")
  return tabs
}

export function useOperationsTab(): () => void {
  const { select } = useActiveTab()
  return () => select("operations")
}

export function useJobStarted(): (result: ActionResult) => void {
  const router = useRouter()
  const { select } = useActiveTab()
  return (result) => {
    if (!result.ok) return
    if (result.job && opensOperations(result.job.kind)) select("operations")
    else router.refresh()
  }
}

export function ProjectTabs({ panels, busy }: { panels: Record<ProjectTab, React.ReactNode>; busy: boolean }) {
  const t = useTranslations("project.tabs")
  const { active, choose } = useActiveTab()
  const list = useRef<HTMLDivElement>(null)
  const requested = useRef(active)
  const [overflow, setOverflow] = useState<Overflow>(undefined)
  useEffect(() => {
    requested.current = active
  }, [active])
  // Radix Tabs activates a clicked tab twice (its focus, then its mousedown) before the new value renders
  const activate = (value: string) => {
    const tab = projectTab(value)
    if (tab === requested.current) return
    requested.current = tab
    choose(tab)
  }
  useEffect(() => {
    const container = list.current!
    const update = () => setOverflow(overflowOf(container))
    const resize = new ResizeObserver(update)
    resize.observe(container)
    container.addEventListener("scroll", update, { passive: true })
    return () => {
      resize.disconnect()
      container.removeEventListener("scroll", update)
    }
  }, [])
  useLayoutEffect(() => {
    const container = list.current!
    const bounds = container.getBoundingClientRect()
    const target = container.querySelector(`[data-testid="tab-${active}"]`)!.getBoundingClientRect()
    container.scrollLeft += Math.round(target.left + target.width / 2 - (bounds.left + bounds.width / 2))
    setOverflow(overflowOf(container))
  }, [active])
  return (
    <Tabs value={active} onValueChange={activate} className="gap-4" data-active-tab={active}>
      <div className="relative w-fit max-w-full">
        <TabsList ref={list} className="max-w-full justify-start overflow-x-auto" data-overflow={overflow}>
          {PROJECT_TABS.map((tab) => (
            <TabsTrigger key={tab} value={tab} className="flex-none" data-testid={`tab-${tab}`} data-busy={tab === "operations" && busy ? "" : undefined}>
              {tab === "operations" && busy && <Spinner />}
              {t(tab)}
              {tab === "operations" && busy && <span className="sr-only"> ({t("running")})</span>}
            </TabsTrigger>
          ))}
        </TabsList>
        {(overflow === "start" || overflow === "both") && (
          <span aria-hidden className={cn(EDGE, "left-0 justify-start rounded-l-full bg-linear-to-r from-muted from-40% to-transparent pl-1")} data-testid="tabs-more-start">
            <ChevronLeftIcon className="size-4" />
          </span>
        )}
        {(overflow === "end" || overflow === "both") && (
          <span aria-hidden className={cn(EDGE, "right-0 justify-end rounded-r-full bg-linear-to-l from-muted from-40% to-transparent pr-1")} data-testid="tabs-more-end">
            <ChevronRightIcon className="size-4" />
          </span>
        )}
      </div>
      {PROJECT_TABS.map((tab) => (
        <TabsContent key={tab} value={tab} forceMount={KEPT_MOUNTED.has(tab) || undefined} className="flex flex-col gap-6 data-[state=inactive]:hidden" data-testid={`panel-${tab}`}>
          {panels[tab]}
        </TabsContent>
      ))}
    </Tabs>
  )
}
