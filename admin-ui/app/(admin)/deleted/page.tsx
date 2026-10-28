import Link from "next/link"
import { getTranslations } from "next-intl/server"
import { getWhen } from "@/lib/when-server"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { requireAdmin } from "@/lib/auth/guard"
import { deletedProjects } from "@/lib/jobs/server"
import { incus } from "@/lib/server"
import { SiteStatusReport } from "@/components/site-status-report"

export default async function DeletedProjectsPage() {
  await requireAdmin()
  const [t, when, instances] = await Promise.all([getTranslations(), getWhen(), incus().listInstances()])
  const deleted = await deletedProjects(new Set(instances.map((instance) => instance.name)))
  return (
    <>
      <SiteStatusReport />
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold tracking-tight">{t("projects.deletedTitle")}</h1>
        <Button asChild size="sm" variant="outline">
          <Link href="/">{t("projects.showActive")}</Link>
        </Button>
      </div>
      {deleted.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-12 text-center text-sm text-muted-foreground">{t("projects.deletedEmpty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("projects.name")}</TableHead>
              <TableHead>{t("projects.repo")}</TableHead>
              <TableHead>{t("projects.deletedAt")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {deleted.map((project) => (
              <TableRow key={project.name} className="relative" data-testid={`deleted-${project.name}`}>
                <TableCell className="font-mono font-medium wrap-anywhere whitespace-normal">
                  <Link href={`/projects/${project.name}`} className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50">
                    {project.name}
                  </Link>
                </TableCell>
                <TableCell className="font-mono text-xs wrap-anywhere whitespace-normal">{project.repo}</TableCell>
                <TableCell className="tabular-nums">{when(project.deletedAt, "short")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  )
}
