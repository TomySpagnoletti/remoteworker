import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"
import { workerBuildEnv } from "./lib/worker/script-constants"

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
      "server-only": fileURLToPath(new URL("node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    env: workerBuildEnv(fileURLToPath(new URL("worker-scripts", import.meta.url))),
    projects: [
      { extends: true, test: { name: "unit", include: ["tests/unit/**/*.test.{ts,tsx}"] } },
      { extends: true, test: { name: "integration", include: ["tests/integration/**/*.test.ts"], testTimeout: 300000, hookTimeout: 300000, fileParallelism: false } },
    ],
  },
})
