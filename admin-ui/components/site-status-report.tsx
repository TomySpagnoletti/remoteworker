import { ReportSiteStatus } from "@/components/site-status"
import { siteStatus } from "@/lib/site-status"

export async function SiteStatusReport() {
  return <ReportSiteStatus status={await siteStatus()} />
}
