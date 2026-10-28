import type { NextRequest } from "next/server"
import { isAdmin } from "@/lib/auth/guard"
import { checkDownload, downloadFile, FilesProblem, filesFailure, receiveUpload, requireOrigin } from "@/lib/container-files"
import type { IncusClient } from "@/lib/incus/client"
import { incus } from "@/lib/server"
import { adminServices, adminServiceUrl, tailnetDomain } from "@/lib/site"
import { isProjectName } from "@/lib/validation"
import { isProject } from "@/lib/worker/projects"

type Context = RouteContext<"/api/files/[name]">

async function forProject(request: NextRequest, context: Context, changesState: boolean, work: (client: IncusClient, project: string) => Promise<Response>): Promise<Response> {
  if (!(await isAdmin())) return new Response(null, { status: 401 })
  try {
    if (changesState) {
      const names = await adminServices()
      if ("error" in names) throw new FilesProblem("servicesUnreadable")
      const tailnet = await tailnetDomain()
      if ("error" in tailnet) throw new FilesProblem("tailnetDomainUnreadable")
      requireOrigin(request.headers.get("origin"), adminServiceUrl(tailnet.domain, names.services, "admin"))
    }
    const { name } = await context.params
    const instance = isProjectName(name) ? await incus().getInstance(name) : null
    if (!instance || !isProject(instance)) throw new FilesProblem("notFound")
    return await work(incus(), name)
  } catch (error) {
    return filesFailure(error)
  }
}

export function HEAD(request: NextRequest, context: Context) {
  return forProject(request, context, false, (client, project) => checkDownload(client, project, request.nextUrl.searchParams.get("path")))
}

export function GET(request: NextRequest, context: Context) {
  return forProject(request, context, false, (client, project) => downloadFile(client, project, request.nextUrl.searchParams.get("path")))
}

export function POST(request: NextRequest, context: Context) {
  return forProject(request, context, true, async (client, project) => {
    const { searchParams } = request.nextUrl
    const path = await receiveUpload(client, project, { directory: searchParams.get("directory"), name: searchParams.get("name"), length: request.headers.get("content-length"), body: request.body })
    return Response.json({ ok: true, path }, { headers: { "cache-control": "no-store" } })
  })
}
