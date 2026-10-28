"use client"

import { useTranslations } from "next-intl"
import { useState, useTransition } from "react"
import { loadJobs, type ActionFailure } from "@/app/actions"
import { ActionErrorAlert } from "@/components/action-error"
import { JobView } from "@/components/job-view"
import { Spinner } from "@/components/spinner"
import { Button } from "@/components/ui/button"
import { firstSignature, loaded, nextCursor, shownJobs, withPage, type JobsPage } from "@/lib/jobs/paging"
import { useStale } from "@/components/retained"

export function JobList({ project, first }: { project: string; first: JobsPage }) {
  const t = useTranslations("jobs")
  const [state, setState] = useState(() => loaded(first))
  const [failure, setFailure] = useState<ActionFailure | null>(null)
  const [loading, startLoading] = useTransition()
  const stale = useStale()
  const current = state.first === firstSignature(first) ? state : loaded(first)
  if (current !== state) setState(current)
  return (
    <div className="flex flex-col gap-2">
      <ul className="divide-y rounded-xl border" data-testid="job-list">
        {shownJobs(first, current).map((job, index) => (
          <JobView key={job.id} initial={job} expanded={index === 0} />
        ))}
      </ul>
      <ActionErrorAlert result={failure} />
      {current.more && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={loading || stale}
          onClick={() =>
            startLoading(async () => {
              const page = await loadJobs(project, nextCursor(first, current))
              if (!page.ok) {
                setFailure(page)
                return
              }
              setFailure(null)
              setState((latest) => withPage(latest, current.first, page))
            })
          }
        >
          {loading && <Spinner />}
          {t("more")}
        </Button>
      )}
    </div>
  )
}
