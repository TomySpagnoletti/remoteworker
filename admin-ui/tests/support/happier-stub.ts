import type { IncusClient } from "@/lib/incus/client"

export type StubMode = "wait" | "approve" | "expire"

export type StubOptions = { mode: StubMode; relay: string; linkServer: string }

const STUB = `#!/bin/bash
trap "" TERM
state=/tmp/happier-stub
export XDG_RUNTIME_DIR=/run/user/$(id -u)
unit=happier-daemon.default.service
key="$HOME/.happier/servers/$(jq -er '.activeServerId | strings' "$HOME/.happier/settings.json")/access.key"
case "$1 $2" in
  "auth login")
    echo "QR ▀▀▀ █▀█"
    echo "happier://terminal?key=stub$$&server=$(cat $state/link-server)&expiresAt=1"
    echo "https://relay.invalid/terminal/connect#key=stub"
    case "$(cat $state/mode)" in
      wait) while :; do sleep 1; done ;;
      approve) mkdir -p "$(dirname "$key")"; touch "$key"; exit 0 ;;
      expire) echo "Authentication request expired"; exit 1 ;;
    esac ;;
  "service install")
    mkdir -p ~/.config/systemd/user
    printf '[Service]\\nExecStart=/bin/sleep infinity\\n[Install]\\nWantedBy=default.target\\n' > ~/.config/systemd/user/$unit
    systemctl --user daemon-reload && systemctl --user enable --now $unit ;;
  "self update") [ "$3" = --to ] && [ -n "$4" ] || { echo "happier stub: self update needs --to <version>" >&2; exit 2; }; echo "$4" > $state/version; echo "happier stub updated to $4" ;;
  "--version ") cat $state/version 2>/dev/null || echo 0.0.0 ;;
  "auth status")
    if [ -e "$key" ]; then echo '{"v":1,"ok":true,"kind":"auth_status"}'; else echo '{"v":1,"ok":false,"kind":"auth_status","error":{"code":"not_authenticated"}}'; fi ;;
  "auth logout") rm -f "$key"; echo "Logged out" ;;
  "status --json")
    relay=$(cat $state/relay)
    credentials=false; [ -e "$key" ] && credentials=true
    running=false; systemctl --user --quiet is-active $unit && running=true
    startup=""; [ -e ~/.config/systemd/user/$unit ] && startup="{\\"relayUrl\\":\\"$relay\\"}"
    printf '{"ok":true,"report":{"automaticStartup":[%s],"authProfiles":[{"serverId":"remoteworker","serverUrl":"%s","hasCredentials":%s,"isExpired":false,"isActive":true}]},"daemonStatus":{"server":{"activeServerId":"remoteworker","serverUrl":"%s"},"daemon":{"running":%s,"serviceManaged":%s}}}\\n' "$startup" "$relay" "$credentials" "$relay" "$running" "$running" ;;
  *) echo "happier stub: unsupported $*" >&2; exit 2 ;;
esac
`

const INSTALL = `set -e
unit=/home/dev/.config/systemd/user/happier-daemon.default.service
if [ -e "$unit" ]; then
  systemctl --machine=dev@ --user disable --now happier-daemon.default.service
  rm "$unit"
  systemctl --machine=dev@ --user daemon-reload
fi
rm -rf /tmp/happier-stub /home/dev/.local/bin/happier
rm -f /home/dev/.happier/servers/*/access.key
install -d -o dev -g dev /tmp/happier-stub
cat > /home/dev/.local/bin/happier
chmod 755 /home/dev/.local/bin/happier
chown dev:dev /home/dev/.local/bin/happier
printf %s "$1" > /tmp/happier-stub/mode
printf %s "$2" > /tmp/happier-stub/relay
printf %s "$3" > /tmp/happier-stub/link-server`

export async function installHappierStub(client: IncusClient, name: string, { mode, relay, linkServer }: StubOptions): Promise<void> {
  const result = await client.run(name, { argv: ["sh", "-c", INSTALL, "sh", mode, relay, encodeURIComponent(linkServer)] }, { input: STUB })
  if (result.exitCode !== 0) throw new Error(`cannot install the happier stub: ${result.stderr}`)
}

export function stubPid(link: string): number {
  const pid = new URL(link).searchParams.get("key")?.match(/^stub(\d+)$/)?.[1]
  if (!pid) throw new Error(`no stub pid in ${link}`)
  return Number(pid)
}
