import { PlusIcon } from "lucide-react"
import Link from "next/link"
import { getTranslations } from "next-intl/server"
import { AutoRefresh } from "@/components/auto-refresh"
import { StatusIndicator } from "@/components/status-indicator"
import { TailscaleNameView } from "@/components/tailscale-name"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { requireAdmin } from "@/lib/auth/guard"
import { appVersion, incus } from "@/lib/server"
import { tailnetDomain } from "@/lib/site"
import { listProjects, projectLimit } from "@/lib/worker/projects"
import { SiteStatusReport } from "@/components/site-status-report"

export default async function ProjectsPage() {
  await requireAdmin()
  const [t, projects, limit] = await Promise.all([
    getTranslations(),
    tailnetDomain().then((tailnet) => listProjects(incus(), tailnet)),
    projectLimit(incus()).then(
      (value) => ({ value }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })
    ),
  ])
  const newProject = (
    <Button asChild size="sm">
      <Link href="/projects/new">
        <PlusIcon data-icon="inline-start" />
        {t("nav.newProject")}
      </Link>
    </Button>
  )
  return (
    <>
      <SiteStatusReport />
      <AutoRefresh intervalMs={10000} />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="flex flex-wrap items-baseline gap-x-2 text-lg font-semibold tracking-tight">
          {t("projects.title")}
          {"value" in limit ? (
            <span className="text-sm font-normal text-muted-foreground tabular-nums" data-testid="project-count">
              {t("projects.count", { count: projects.length, limit: limit.value })}
            </span>
          ) : (
            <span className="text-xs font-normal text-destructive" data-testid="project-count">
              {t("projects.limitError", { message: limit.error })}
            </span>
          )}
        </h1>
        <div className="flex items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href="/deleted">{t("projects.showDeleted")}</Link>
          </Button>
          {projects.length > 0 && newProject}
        </div>
      </div>
      {projects.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-4 py-12 text-center">
          <p className="text-sm text-muted-foreground">{t("projects.empty")}</p>
          {newProject}
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("projects.name")}</TableHead>
              <TableHead>{t("projects.state")}</TableHead>
              <TableHead>{t("projects.tailscale")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {projects.map((project) => (
                <TableRow key={project.name} className="relative" data-testid={`project-${project.name}`}>
                  <TableCell className="min-w-44 font-mono font-medium wrap-anywhere whitespace-normal">
                    <Link href={`/projects/${project.name}`} className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50">
                      {project.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <StatusIndicator status={project.status} />
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    <TailscaleNameView tailscale={project.tailscale} compact />
                  </TableCell>
                </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="text-center text-xs text-muted-foreground" data-testid="app-version">
        {t("app.version", { version: appVersion() })}
      </p>
    </>
  )
}
