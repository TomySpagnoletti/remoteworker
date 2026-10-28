import { isAdmin } from "@/lib/auth/guard"
import { jobs } from "@/lib/jobs/server"

export async function GET(_request: Request, { params }: RouteContext<"/api/jobs/[id]">) {
  if (!(await isAdmin())) return new Response(null, { status: 401 })
  const job = jobs.get((await params).id)
  if (!job) return new Response(null, { status: 404 })
  return Response.json(job, { headers: { "cache-control": "no-store" } })
}
