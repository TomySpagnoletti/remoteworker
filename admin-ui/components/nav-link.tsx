"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { cn } from "@/lib/utils"

export function NavLink({ href, sections, children }: { href: string; sections: readonly string[]; children: React.ReactNode }) {
  const pathname = usePathname()
  const current = pathname === href ? "page" : sections.some((section) => pathname === section || pathname.startsWith(`${section}/`)) ? "true" : undefined
  return (
    <Link href={href} aria-current={current} className={cn("rounded-lg px-2 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none", current && "text-foreground font-medium")}>
      {children}
    </Link>
  )
}
