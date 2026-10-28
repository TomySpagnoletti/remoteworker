import type { IncusClient } from "@/lib/incus/client"

export const STUB_STATE = "/tmp/cli-stubs"

const RECORD = `s=${STUB_STATE}; printf '%s\\n' "$0 $*" >> $s/argv`

const GH = `#!/bin/bash
${RECORD}
case "$1 $2" in
  "auth login") IFS= read -r token; printf '%s' "$token" > $s/gh-token; touch $s/gh-in ;;
  "auth setup-git") ;;
  "auth status") if [ -e $s/gh-in ]; then echo "github.com"; echo "  ✓ Logged in to github.com account stub-user"; else echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2; exit 1; fi ;;
  *) echo "gh stub: unsupported $*" >&2; exit 2 ;;
esac
`

const VERCEL = `#!/bin/bash
${RECORD}
case "$1" in
  login)
    echo "Vercel CLI 62.5.0 (Node.js 24)"
    echo "> "
    echo "  Visit https://vercel.com/oauth/device?user_code=STUB-CODE"
    echo
    echo "Waiting for authentication..."
    until [ -e $s/vercel-approved ]; do sleep 1; done
    touch $s/vercel-in
    echo "> Success! Logged in" ;;
  whoami) if [ -e $s/vercel-in ]; then echo stub-user; else echo "> Logged out." >&2; exit 1; fi ;;
  *) echo "vercel stub: unsupported $*" >&2; exit 2 ;;
esac
`

const SUPABASE = `#!/bin/bash
${RECORD}
case "$1" in
  login) IFS= read -r token; printf '%s' "$token" > $s/supabase-token; touch $s/supabase-in; echo "You are now logged in. Happy coding!" ;;
  whoami)
    if [ -n "$SUPABASE_ACCESS_TOKEN" ]; then
      case $SUPABASE_ACCESS_TOKEN in sbp_*) echo stub-user ;; *) echo "Authentication failed: your access token is invalid or has expired." >&2; exit 1 ;; esac
    elif [ -e $s/supabase-in ]; then echo stub-user
    else echo "Access token not provided. Supply an access token by running supabase login." >&2; exit 1; fi ;;
  *) echo "supabase stub: unsupported $*" >&2; exit 2 ;;
esac
`

const M365 = `#!/bin/bash
${RECORD}
case "$1" in
  login)
    echo "To sign in, use a web browser to open the page https://login.microsoft.com/device and enter the code STUBCODE9 to authenticate." >&2
    until [ -e $s/m365-approved ]; do sleep 1; done
    touch $s/m365-in ;;
  status) if [ -e $s/m365-in ]; then echo '{"connectedAs":"admin@contoso.onmicrosoft.com","authType":"deviceCode"}'; else echo '"Logged out"'; fi ;;
  *) echo "m365 stub: unsupported $*" >&2; exit 2 ;;
esac
`

const GWS = `#!/bin/bash
${RECORD}
case "$1 $2" in
  "auth login")
    port=$(cat $s/gws-port)
    client=$(jq -er .installed.client_id ~/.config/gws/client_secret.json) || exit 2
    echo "Open this URL in your browser to authenticate:"
    echo
    echo "  https://accounts.google.com/o/oauth2/auth?scope=openid&access_type=offline&redirect_uri=http://localhost:$port&response_type=code&client_id=$client&prompt=select_account+consent"
    echo
    node -e 'require("http").createServer((request, response) => { require("fs").writeFileSync(process.argv[1], request.url); response.end("ok", () => process.exit(0)) }).listen(Number(process.argv[2]), "localhost")' $s/gws-callback "$port"
    touch $s/gws-in
    echo '{"status":"success"}' ;;
  "auth status") if [ -e $s/gws-in ]; then echo '{"auth_method":"oauth2","storage":"encrypted","token_valid":true}'; else echo '{"auth_method":"none","storage":"none"}'; fi ;;
  *) echo "gws stub: unsupported $*" >&2; exit 2 ;;
esac
`

const TWG = `#!/bin/bash
${RECORD}
case "$1" in
  login)
    [ -t 1 ] || { echo "twg login requires an interactive terminal" >&2; exit 1; }
    [ "$TWG_PLAIN_TUI" = 1 ] || { echo "twg stub: TWG_PLAIN_TUI is not set" >&2; exit 2; }
    printf '  TWG Login (OAuth)\\n  Visit: https://auth.atlassian.com/oauth/activate?user_code=STUB-0001\\n  Code:  STUB-0001\\n●   Waiting for authentication in browser...\\n'
    until [ -e $s/twg-approved ]; do sleep 1; done
    touch $s/twg-in ;;
  whoami) if [ -e $s/twg-in ]; then echo '{"ok": true}'; else echo '{"ok": false, "error": {"code": "AUTH_REQUIRED", "statusCode": 401}}'; exit 77; fi ;;
  *) echo "twg stub: unsupported $*" >&2; exit 2 ;;
esac
`

const INSTALL = `set -e
rm -rf ${STUB_STATE}
install -d -o dev -g dev -m 700 ${STUB_STATE}
printf %s "$1" > ${STUB_STATE}/gws-port
put() { printf %s "$2" > "$1"; chmod 755 "$1"; }
put /usr/bin/supabase "$SUPABASE"
put /usr/bin/gh "$GH"
for tool in vercel m365 gws; do rm -f /home/dev/.npm-global/bin/$tool; done
put /home/dev/.npm-global/bin/vercel "$VERCEL"
put /home/dev/.npm-global/bin/m365 "$M365"
put /home/dev/.npm-global/bin/gws "$GWS"
chown dev:dev /home/dev/.npm-global/bin/vercel /home/dev/.npm-global/bin/m365 /home/dev/.npm-global/bin/gws
rm -f /home/dev/.local/bin/twg
put /home/dev/.local/bin/twg "$TWG"
chown dev:dev /home/dev/.local/bin/twg`

export async function installCliStubs(client: IncusClient, name: string, gwsPort: number): Promise<void> {
  const result = await client.run(name, { argv: ["env", `GH=${GH}`, `VERCEL=${VERCEL}`, `SUPABASE=${SUPABASE}`, `M365=${M365}`, `GWS=${GWS}`, `TWG=${TWG}`, "sh", "-c", INSTALL, "sh", String(gwsPort)] })
  if (result.exitCode !== 0) throw new Error(`cannot install the command-line tool stubs: ${result.stderr}`)
}

export async function approve(client: IncusClient, name: string, tool: "vercel" | "m365" | "twg"): Promise<void> {
  await client.run(name, { argv: ["touch", `${STUB_STATE}/${tool}-approved`] })
}
