import { getTranslations } from "next-intl/server"
import { LocaleSwitcher } from "@/components/locale-switcher"
import { LoginForm } from "@/components/login-form"

export default async function LoginPage() {
  const t = await getTranslations("app")
  return (
    <main id="main" className="flex min-h-svh flex-col items-center justify-center gap-6 p-6">
      <div className="flex w-full max-w-xs flex-col gap-6">
        <h1 className="text-center text-xl font-semibold tracking-tight">{t("title")}</h1>
        <LoginForm />
      </div>
      <LocaleSwitcher />
    </main>
  )
}
