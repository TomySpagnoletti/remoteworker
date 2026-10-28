export const APP_ENV = {
  ADMIN_PASSWORD_HASH: "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo",
  ADMIN_TAILSCALE_LOGIN: "admin@example.test",
  SESSION_SECRET: "s".repeat(64),
  INCUS_URL: "https://incus.test:8443",
  INCUS_SERVER_NAME: "worker",
  INCUS_CA: "/nonexistent/ca",
  INCUS_CERT: "/nonexistent/cert",
  INCUS_KEY: "/nonexistent/key",
  HISTORY_DIR: "/nonexistent/history",
  OTLP_LOGS_URL: "http://otlp.example.test:4318/v1/logs",
  TS_AUTHKEY: "tskey-auth-kUnit-unit",
  GITHUB_TOKEN: "ghp_unitUpdates",
  TS_OAUTH_CLIENT_ID: "kUnitCNTRL",
  TS_OAUTH_CLIENT_SECRET: "tskey-client-kUnitCNTRL-unit",
}

Object.assign(process.env, APP_ENV)
