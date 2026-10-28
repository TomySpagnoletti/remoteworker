"use client"

import { ExternalLinkIcon } from "lucide-react"
import { NextIntlClientProvider, useLocale, useMessages, useTranslations } from "next-intl"
import { createContext, useContext, useEffect, useState } from "react"
import type { SiteStatus } from "@/lib/site-status"

const SiteStatusContext = createContext<{ status: SiteStatus; report: (status: SiteStatus) => void } | null>(null)

export function SiteStatusProvider({ initial, children }: { initial: SiteStatus; children: React.ReactNode }) {
  const [reported, report] = useState<SiteStatus | null>(null)
  const status = reported ?? initial
  return (
    <SiteStatusContext value={{ status, report }}>
      <NextIntlClientProvider locale={useLocale()} messages={useMessages()} timeZone={status.timeZone}>
        {children}
      </NextIntlClientProvider>
    </SiteStatusContext>
  )
}

function useSiteStatusContext() {
  const context = useContext(SiteStatusContext)
  if (!context) throw new Error("site status used outside SiteStatusProvider")
  return context
}

export function useSiteStatus(): SiteStatus {
  return useSiteStatusContext().status
}

export function ReportSiteStatus({ status }: { status: SiteStatus }) {
  const { report } = useSiteStatusContext()
  useEffect(() => report(status), [report, status])
  return null
}

export function ServiceLinks() {
  const t = useTranslations()
  const { links } = useSiteStatus()
  return (
    <nav aria-label={t("nav.services")} className="ml-auto hidden items-center gap-1 md:flex">
      {links.map((service) => (
        <a key={service.key} href={service.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          {t(`services.${service.key}`)}
          <ExternalLinkIcon aria-hidden className="size-3" />
        </a>
      ))}
    </nav>
  )
}

export function SiteBanners() {
  const t = useTranslations()
  const { servicesError, tailnetError, zoneProblem } = useSiteStatus()
  return (
    <>
      {servicesError !== null && (
        <p role="alert" className="border-b border-destructive/40 bg-destructive/5 px-4 py-2 text-center text-xs text-destructive" data-testid="services-unreadable">
          {t("site.servicesUnreadable", { detail: servicesError })}
        </p>
      )}
      {tailnetError !== null && (
        <p role="alert" className="border-b border-destructive/40 bg-destructive/5 px-4 py-2 text-center text-xs text-destructive wrap-anywhere" data-testid="tailnet-domain-unreadable">
          {t("site.tailnetDomainUnreadable", { detail: tailnetError })}
        </p>
      )}
      {zoneProblem !== null && (
        <p role="alert" className="border-b border-destructive/40 bg-destructive/5 px-4 py-2 text-center text-xs text-destructive" data-testid="zone-unknown">
          {t("zone.unknown", { detail: t(`zone.problem.${zoneProblem.error}`, { path: zoneProblem.path, detail: zoneProblem.detail }) })}
        </p>
      )}
    </>
  )
}
