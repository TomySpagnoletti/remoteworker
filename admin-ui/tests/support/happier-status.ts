import { adminServiceUrl } from "@/lib/site"
import { FIXTURE_SERVICES } from "./services"

export const RELAY = adminServiceUrl("example.ts.net", FIXTURE_SERVICES, "happier")

export type StatusFixture = { relay?: string; resolved?: string; credentials?: boolean; expired?: boolean; running?: boolean; serviceManaged?: boolean | null; startupRelays?: (string | null)[] }

export function happierStatusJson(fixture: StatusFixture = {}): string {
  const relay = fixture.relay ?? RELAY
  return JSON.stringify({
    ok: true,
    report: {
      automaticStartup: (fixture.startupRelays ?? []).map((relayUrl) => ({ serverId: "remoteworker", targetMode: "default-following", relayUrl })),
      authProfiles: [
        { serverId: "cloud", serverUrl: "https://api.happier.dev", hasCredentials: false, isExpired: false, isActive: false },
        { serverId: "remoteworker", serverUrl: relay, hasCredentials: fixture.credentials ?? false, isExpired: fixture.expired ?? false, isActive: true },
      ],
    },
    daemonStatus: {
      server: { activeServerId: "remoteworker", serverUrl: fixture.resolved ?? relay },
      daemon: { running: fixture.running ?? false, serviceManaged: fixture.serviceManaged ?? false },
    },
  })
}

export const PAIRED = { credentials: true, running: true, serviceManaged: true, startupRelays: [RELAY] }
