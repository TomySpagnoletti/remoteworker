import Link from "next/link"
import { getTranslations } from "next-intl/server"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export async function NotFoundView({ className }: { className?: string }) {
  const t = await getTranslations("notFound")
  return (
    <div className={cn("flex flex-col items-center justify-center gap-3 text-center", className)}>
      <h1 className="text-lg font-semibold tracking-tight">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("description")}</p>
      <Button asChild variant="outline" size="sm">
        <Link href="/">{t("back")}</Link>
      </Button>
    </div>
  )
}
