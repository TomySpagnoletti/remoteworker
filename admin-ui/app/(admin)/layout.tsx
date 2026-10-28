import Link from "next/link"
import { getTranslations } from "next-intl/server"
import { HeaderMenu } from "@/components/header-menu"
import { NavLink } from "@/components/nav-link"
import { ServiceLinks, SiteBanners, SiteStatusProvider } from "@/components/site-status"
import { SECTIONS } from "@/lib/navigation"
import { requireAdmin } from "@/lib/auth/guard"
import { siteStatus } from "@/lib/site-status"

export default async function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await requireAdmin()
  const [t, status] = await Promise.all([getTranslations(), siteStatus()])
  return (
    <SiteStatusProvider initial={status}>
      <div className="flex min-h-svh flex-col">
        <a href="#main" className="sr-only rounded-lg bg-background px-3 py-2 text-sm focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:ring-3 focus:ring-ring/50">
          {t("a11y.skip")}
        </a>
        <header className="border-b">
          <div className="mx-auto flex h-12 w-full max-w-5xl items-center gap-4 px-4">
            <Link href="/" className="text-sm font-semibold tracking-tight">
              {t("app.title")}
            </Link>
            <nav aria-label={t("nav.main")} className="hidden items-center gap-1 sm:flex">
              {SECTIONS.map(({ key, href, sections }) => (
                <NavLink key={key} href={href} sections={sections}>
                  {t(`nav.${key}`)}
                </NavLink>
              ))}
            </nav>
            <ServiceLinks />
            <div className="ml-auto md:ml-0">
              <HeaderMenu />
            </div>
          </div>
        </header>
        <SiteBanners />
        <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-6 focus:outline-none">
          {children}
        </main>
      </div>
    </SiteStatusProvider>
  )
}
