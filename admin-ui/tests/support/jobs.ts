import type { JobRegistry, JobSnapshot } from "@/lib/jobs/registry"

export async function settle(registry: JobRegistry, job: JobSnapshot | null): Promise<JobSnapshot> {
  if (!job) throw new Error("the job did not start: the project already runs a job")
  while (registry.get(job.id)!.state === "running") await new Promise((resolve) => setTimeout(resolve, 200))
  return registry.get(job.id)!
}
