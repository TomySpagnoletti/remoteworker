import { getTranslations } from "next-intl/server"
import { CreateProjectForm } from "@/components/create-project-form"
import { requireAdmin } from "@/lib/auth/guard"
import { nameContext } from "@/lib/jobs/server"
import { projectNameMax } from "@/lib/project-name"
import { incus, reservedProjects, takenHostnames } from "@/lib/server"
import { projectPrefix, tailnetDomain } from "@/lib/site"
import { SiteStatusReport } from "@/components/site-status-report"

export default async function NewProjectPage() {
  await requireAdmin()
  const [t, prefix, instances, tailnet] = await Promise.all([getTranslations(), projectPrefix(), incus().listInstances(), tailnetDomain()])
  const [context, taken] = await Promise.all([nameContext(instances.map((instance) => instance.name)), "error" in tailnet ? tailnet : takenHostnames(instances, tailnet.domain)])
  return (
    <>
      <SiteStatusReport />
      <h1 className="text-lg font-semibold tracking-tight">{t("create.title")}</h1>
      {"error" in prefix ? (
        <p className="text-sm text-destructive" data-testid="prefix-unreadable">
          {t("errors.prefixUnreadable")} <span className="font-mono wrap-anywhere">{prefix.error}</span>
        </p>
      ) : "error" in tailnet ? (
        <p className="text-sm text-destructive" data-testid="tailnet-domain-unreadable-create">
          {t("errors.tailnetDomainUnreadable")} <span className="font-mono wrap-anywhere">{tailnet.error}</span>
        </p>
      ) : "error" in taken ? (
        <p className="text-sm text-destructive" data-testid="tailnet-unreadable">
          {t("errors.tailnetUnreadable")} <span className="font-mono wrap-anywhere">{taken.error}</span>
        </p>
      ) : (
        <CreateProjectForm context={{ reserved: reservedProjects(), ...context, max: projectNameMax(prefix.prefix), prefix: prefix.prefix, hostnames: taken.hostnames }} />
      )}
    </>
  )
}
