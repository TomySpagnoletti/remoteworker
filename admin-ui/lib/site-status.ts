import { cache } from "react"
import { installationZone, type ZoneProblem } from "@/lib/installation-zone"
import { adminServices, adminServiceUrl, AUTOMATION_FILE, tailnetDomain } from "@/lib/site"
import { UNKNOWN_ZONE } from "@/lib/when"

export type ServiceLink = { key: "signoz" | "langfuse"; href: string }

export type SiteStatus = {
  links: ServiceLink[]
  servicesError: string | null
  tailnetError: string | null
  timeZone: string
  zoneProblem: { error: ZoneProblem; detail: string; path: string } | null
}

export const siteStatus = cache(async (): Promise<SiteStatus> => {
  const [tailnet, names, zone] = await Promise.all([tailnetDomain(), adminServices(), installationZone()])
  return {
    links: "error" in names || "error" in tailnet ? [] : (["signoz", "langfuse"] as const).map((key) => ({ key, href: adminServiceUrl(tailnet.domain, names.services, key) })),
    servicesError: "error" in names ? names.error : null,
    tailnetError: "error" in tailnet ? tailnet.error : null,
    timeZone: "zone" in zone ? zone.zone : UNKNOWN_ZONE,
    zoneProblem: "error" in zone ? { error: zone.error, detail: zone.detail ?? "", path: AUTOMATION_FILE } : null,
  }
})
