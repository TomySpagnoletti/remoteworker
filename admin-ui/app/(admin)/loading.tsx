import { getTranslations } from "next-intl/server"
import { Skeleton } from "@/components/ui/skeleton"

export default async function Loading() {
  const t = await getTranslations("a11y")
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <span role="status" className="sr-only">
        {t("loading")}
      </span>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-2/3" />
    </div>
  )
}
