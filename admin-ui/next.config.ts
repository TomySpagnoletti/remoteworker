import { join } from "node:path"
import type { NextConfig } from "next"
import createNextIntlPlugin from "next-intl/plugin"
import { SECURITY_HEADERS } from "./lib/security-headers"
import { readProductVersion } from "./lib/version"
import { workerBuildEnv } from "./lib/worker/script-constants"

const nextConfig: NextConfig = {
  env: {
    APP_VERSION: readProductVersion(join(process.cwd(), "VERSION")),
    ...workerBuildEnv(join(process.cwd(), "worker-scripts")),
  },
  serverExternalPackages: ["@node-rs/argon2"],
  images: { unoptimized: true },
  poweredByHeader: false,
  headers: async () => [{ source: "/:path*", headers: SECURITY_HEADERS }],
}

export default createNextIntlPlugin()(nextConfig)
