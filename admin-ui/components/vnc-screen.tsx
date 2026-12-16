"use client"

import type RFB from "@novnc/novnc"
import { CircleAlertIcon, RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { revealVncPassword, type ActionFailure } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { errorMessage } from "@/lib/settled"
import { vncSocketUrl } from "@/lib/worker/commands"

type Phase = "connecting" | "connected" | "closed" | "failed" | "denied" | "blocked"

type Area = { left: number; width: number; height: number }

const MIN_HEIGHT_PX = 240

function spaceBelow(element: HTMLElement): number {
  let total = 0
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    total += parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth)
  }
  return total
}

export function ScreenBlocked() {
  const t = useTranslations("screen")
  return (
    <Alert variant="destructive" data-testid="screen-state" data-state="blocked">
      <CircleAlertIcon />
      <AlertDescription className="flex flex-col items-start gap-2">
        {t("blocked")}
        <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>
          <RefreshCwIcon data-icon="inline-start" />
          {t("reload")}
        </Button>
      </AlertDescription>
    </Alert>
  )
}

export function VncScreen({ project, host }: { project: string; host: string }) {
  const t = useTranslations("screen")
  const screen = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [phase, setPhase] = useState<Phase>("connecting")
  const [failure, setFailure] = useState<ActionFailure | null>(null)
  const [reason, setReason] = useState<string | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(16 / 9)
  const [area, setArea] = useState<Area | null>(null)

  useEffect(() => {
    const element = frame.current!
    const measure = () => {
      const root = document.documentElement
      const top = element.getBoundingClientRect().top + window.scrollY
      setArea({ left: element.parentElement!.getBoundingClientRect().left + window.scrollX, width: root.clientWidth, height: Math.max(0, root.clientHeight - top - spaceBelow(element)) })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(document.documentElement)
    window.addEventListener("resize", measure)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [])

  useEffect(() => {
    const target = screen.current!
    let stopped = false
    let client: RFB | null = null
    let open = false
    let observer: MutationObserver | null = null
    const refused = (event: SecurityPolicyViolationEvent) => {
      if (!stopped && event.effectiveDirective === "connect-src" && event.blockedURI.startsWith(`wss://${host}:`)) setPhase("blocked")
    }
    document.addEventListener("securitypolicyviolation", refused)
    const fail = (result: ActionFailure) => {
      if (stopped) return
      setFailure(result)
      setPhase("failed")
    }
    Promise.all([import("@novnc/novnc"), revealVncPassword(project)]).then(
      ([{ default: Client }, password]) => {
        if (stopped) return
        if (!password.ok) return fail(password)
        const rfb = new Client(target, vncSocketUrl(host), { credentials: { password: password.password } })
        client = rfb
        open = true
        rfb.scaleViewport = true
        rfb.addEventListener("connect", () => {
          if (stopped) return
          setPhase("connected")
          const canvas = target.querySelector("canvas")!
          const measure = () => {
            if (canvas.width > 0 && canvas.height > 0) setRatio(canvas.width / canvas.height)
          }
          measure()
          observer = new MutationObserver(measure)
          observer.observe(canvas, { attributes: true, attributeFilter: ["width", "height"] })
        })
        rfb.addEventListener("securityfailure", (event) => {
          if (stopped) return
          setReason((event as CustomEvent<{ reason?: string }>).detail.reason ?? null)
          setPhase("denied")
        })
        rfb.addEventListener("credentialsrequired", () => {
          if (stopped) return
          setPhase("denied")
          rfb.disconnect()
        })
        rfb.addEventListener("disconnect", (event) => {
          open = false
          observer?.disconnect()
          if (stopped) return
          setPhase((current) => (current === "denied" || current === "blocked" ? current : (event as CustomEvent<{ clean: boolean }>).detail.clean ? "closed" : "failed"))
        })
      },
      (error: unknown) => fail({ ok: false, error: "requestFailed", detail: errorMessage(error) })
    )
    return () => {
      stopped = true
      document.removeEventListener("securitypolicyviolation", refused)
      observer?.disconnect()
      if (open) client?.disconnect()
    }
  }, [project, host, attempt])

  const reconnect = () => {
    setFailure(null)
    setReason(null)
    setPhase("connecting")
    setAttempt((count) => count + 1)
  }

  return (
    <div className="flex flex-col gap-2">
      {phase === "blocked" ? (
        <ScreenBlocked />
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="screen-state" data-state={phase}>
          <span className="text-xs text-muted-foreground">{t(phase)}</span>
          {reason && <span className="font-mono text-xs wrap-anywhere text-muted-foreground">{reason}</span>}
          {(phase === "closed" || phase === "failed" || phase === "denied") && (
            <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={reconnect}>
              <RefreshCwIcon data-icon="inline-start" />
              {t("reconnect")}
            </Button>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t("client")}</p>
      <ActionErrorAlert result={failure} />
      <div ref={frame} hidden={phase === "blocked"} className="bg-[rgb(40,40,40)]" data-testid="vnc-frame" style={area ? { width: area.width, marginLeft: -area.left, height: Math.min(area.width / ratio, Math.max(area.height, MIN_HEIGHT_PX)) } : { height: 0 }}>
        <div ref={screen} role="application" aria-label={t("label")} data-testid="vnc-screen" className="size-full" />
      </div>
    </div>
  )
}
