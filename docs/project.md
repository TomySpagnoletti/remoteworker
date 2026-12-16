# Project

## Create
On the host, same steps as the creation through the admin UI ([admin.md](admin.md)), which is the normal path. Projects live in the restricted Incus project `projects` ([host.md](host.md) section 5). `<project>` is the repo name in lowercase (any character other than `a-z`, `0-9` and `-` replaced by `-`, repeated dashes merged and removed at both ends, at most 63 characters minus the length of `<project-prefix>`); if an active project already has this name (`incus --project projects list -c n -f csv`), add a differentiating text to it, `<project>` = `<name>-<text>` (lowercase letters, digits and single dashes, for example `test`), whose first 40 characters differ from those of any other known project (Langfuse environment); this name is then used everywhere, `user.repo` keeping the repo. The single-use auth key, created through the UI's OAuth client with the request of the UI (`worker-scripts/tailscale-auth-key.json` of its deployed copy, [tailnet.md](tailnet.md) “Setup”) and deleted as soon as `tailscale up` returns, and the project's GitHub token go through standard input, never as an argument:
```bash
p=$(sed -n 's/^PROJECT_HOSTNAME_PREFIX=//p' /etc/worker/site.env); r=$(sed -n "s/^PROJECT_PREFIX_PATTERN='\(.*\)'\$/\1/p" /usr/local/sbin/worker-secret); [ -n "$r" ] && [ -n "$p" ] && [[ $p =~ $r ]] && h=${p}<project> && [ ${#h} -le 63 ] || { h=; echo "PROJECT_HOSTNAME_PREFIX missing or invalid in /etc/worker/site.env, or <project> too long for it" >&2; }
token=$(incus exec admin -- sed -n 's/^TS_OAUTH_CLIENT_ID=/client_id=/p; s/^TS_OAUTH_CLIENT_SECRET=/client_secret=/p' /home/adminui/admin-ui/.env.local | paste -sd'&' | sed 's/$/\&grant_type=client_credentials/' | curl -fsS --data @- https://api.tailscale.com/api/v2/oauth/token | jq -er .access_token)
d=$(tailscale status --json | jq -er .MagicDNSSuffix)
if [ -n "$h" ]; then n=$(printf 'Authorization: Bearer %s\n' "$token" | curl -fsS -H @- https://api.tailscale.com/api/v2/tailnet/-/devices | jq -er --arg n "$h.$d" '[.devices[] | select(.isExternal == false and .name == $n)] | length') && [ "$n" = 0 ] || { echo "$h already taken in the tailnet, or the tailnet unreadable" >&2; h=; }; fi
if [ -z "$h" ]; then :; elif incus --project projects list -c config:user.tailscale-hostname -f csv </dev/null | grep -qx "$h"; then echo "$h already taken by another instance" >&2; else incus --project projects launch template <project> -p default -p project -c user.repo=<org>/<repo> -c user.tailscale-hostname=$h; fi
incus exec <project> --project projects -- timeout 60 sh -c 'until systemctl is-active --quiet tailscaled; do sleep 1; done'
id= k=; r=$(incus exec admin -- cat /home/adminui/admin-ui/worker-scripts/tailscale-auth-key.json | curl -fsS -K <(printf 'header = "Authorization: Bearer %s"\n' "$token") -H 'Content-Type: application/json' --data @- https://api.tailscale.com/api/v2/tailnet/-/keys) && id=$(jq -er '.id | select(type == "string" and test("^[A-Za-z0-9]+$"))' <<<"$r") && k=$(jq -er '.key | select(type == "string" and test("^tskey-auth-[A-Za-z0-9]+-[A-Za-z0-9]+$"))' <<<"$r") && printf '%s\n' "$k" | incus exec <project> --project projects --mode=non-interactive -- sh -c 'cat | timeout 120 tailscale up --hostname "$1" --advertise-tags=tag:worker --operator=dev --auth-key=file:/dev/stdin' sh "${h:?}"
[ -z "$id" ] || printf 'Authorization: Bearer %s\n' "$token" | curl -fsS -H @- -X DELETE "https://api.tailscale.com/api/v2/tailnet/-/keys/$id" || echo "auth key $id not deleted: delete it in the Tailscale console (Settings, Keys)" >&2
unset r id k token
s=$(incus exec <project> --project projects -- tailscale status --json --peers=false) && id=$(jq -er '.Self.ID | select(. != "")' <<<"$s") && incus --project projects config set <project> user.tailscale-node-id="$id" && [ "$(jq -r .Self.DNSName <<<"$s")" = "$h.$d." ] || echo "node not recorded, or Tailscale named it otherwise than $h.$d: delete the project (section Delete), free the name, then start again" >&2
incus exec <project> --project projects -- sh -c 'ssh-keygen -A >/dev/null; cat /etc/ssh/ssh_host_ed25519_key.pub'
read -r -s -p 'GitHub token of the project: ' GH_TOKEN; echo
printf '%s\n' "$GH_TOKEN" | incus exec <project> --project projects -- sudo -H -u dev timeout 60 gh auth login --with-token
unset GH_TOKEN
incus exec <project> --project projects -- sudo -H -u dev gh auth setup-git
incus exec <project> --project projects -- sudo -H -u dev sh -c 'mkdir -p ~/src && timeout 1800 gh repo clone <org>/<repo> ~/src/<repo>'
incus exec <project> --project projects -- sh -c 'install -d -m 755 /etc/worker && printf "%s\n" /home/dev/src/<repo> >/etc/worker/repo.new && chmod 644 /etc/worker/repo.new && mv /etc/worker/repo.new /etc/worker/repo'
incus exec <project> --project projects -- sudo -H -u dev bash -c 'set -e; c=~/.claude.json; jq --arg d /home/dev/src/<repo> ".remoteDialogSeen = true | .projects[\$d].hasTrustDialogAccepted = true" "$c" >"$c.new"; chmod 600 "$c.new"; mv "$c.new" "$c"'
incus exec <project> --project projects -- worker browser on
incus exec <project> --project projects -- cat /home/dev/.config/tigervnc/password
```
`user.repo` marks the instance as a project of the UI (list, project page). `<Tailscale name>` must be free in the tailnet, whatever the tag of the device that holds it (otherwise Tailscale would rename the node); `user.tailscale-node-id` keeps the stable identifier of the joined node, only source for its removal at deletion, and the assigned name must be exactly `<Tailscale name>.<tailnet>.ts.net`. A project joined without `user.tailscale-node-id` gets it through the last Tailscale command above, or through “Run setup again” in the UI. `/etc/worker/repo` is the only source of the repo directory for the SSH connection ([template.md](template.md) section 3); only one repo per container. The repo trust and `remoteDialogSeen` in `~/.claude.json` avoid the first-launch dialogs of Claude Code (Remote Control included, [admin.md](admin.md) section 11).
Screen of the agents' Chrome ([template.md](template.md) section 3b): VNC password specific to the container, randomly generated at creation, only copy in `~/.config/tigervnc/password` (`dev`, 600; `VncAuth` reads only 8 characters of it), shown by the last command or by the UI. From the client machine or the mobile device (grant `group:admins` to `tag:worker` of [tailnet.md](tailnet.md), ports 6080 and 5901): “Screen” tab of the admin UI (noVNC through `wss://<Tailscale name>:6080/vnc-ws`, websockify bridge published by the container's `tailscale serve`, [template.md](template.md) section 3b), or a VNC client to `<Tailscale name>:5901` (Screen Sharing on the client machine: `vnc://<Tailscale name>:5901`). `worker browser on` requires the container to be in the tailnet (`tailscale up` above). The logins the administrator makes there stay in the `~/.config/agent-chrome` profile, available to the agents. Any code running as `dev` reaches that logged-in profile through DevTools on `127.0.0.1:9222`; “Reset” empties it. VNC has no TLS of its own: the tailnet encrypts.
Source = `template` image, published from `template/current` by `worker-refresh` after testing, never the `template` container. Profiles `default` and `project` mandatory in `projects` ([host.md](host.md) section 5). `--operator=dev`: `tailscale serve` and Portless `--tailscale` without sudo. `cat |` mandatory: `tailscale` reopens `/dev/stdin`, and the pipe passed by `incus exec` belongs to a uid not mapped in the container (`Permission denied`). Requested Tailscale name: `<project-prefix><project>`, installation-specific prefix (`PROJECT_HOSTNAME_PREFIX` of `/etc/worker/site.env`, [host.md](host.md) section 9b, copied into `admin` by `worker-secret sync-site` for the UI); the whole requested name is kept in the instance's `user.tailscale-hostname` at creation, only source afterwards, which the UI reads: a prefix change renames no existing project. The assigned name, `Self.DNSName` minus the trailing dot, must be exactly the requested name: a node that Tailscale suffixed (`-1`…) because the name was taken is refused (delete the project, free the name, recreate), so `<Tailscale name>` below is always the requested name. The displayed host key, read through an already authenticated channel, goes into the client machine's `~/.ssh/known_hosts` prefixed with `<Tailscale name>,<full name> `.

On the client machine, `~/.ssh/config`:
```
Host <Tailscale name>
  User dev
  IdentityFile ~/.ssh/<ssh-key>
  IdentitiesOnly yes
  StrictHostKeyChecking yes
```
Claude Code desktop: new SSH environment `dev@<Tailscale name>`.

In the container, first session:
```bash
cd ~/src/<repo>
npm ci
npx --no-install playwright install --with-deps
claude
codex login --device-auth
```
`codex login --device-auth`: device code login first enabled in ChatGPT (Security settings, or the workspace's permissions). `npm ci` = project with a `package-lock.json`; otherwise the frozen install command of the lockfile's manager. Playwright `--with-deps`: the system dependencies follow the project's locked version, not that of `template`.

Code in `~/src/<repo>`, like the clone made by the admin UI ([admin.md](admin.md) section 11). From the client machine: `scp .env <Tailscale name>:src/<repo>/.env`.

## Happier
Pairing of the container with the relay of `admin`, after the `tailscale up` of “Create” (relay reachable only through the tailnet, grant `tag:worker` to `svc:<service-happier>` of [tailnet.md](tailnet.md)), with an account already created on this relay in the Happier app of the mobile device. As `dev` in the container:
```bash
happier auth login --no-open --method mobile --wait-timeout 900 && happier service install --yes
```
The daemon's `PATH` comes from the systemd drop-in `10-path.conf` placed in `template` and maintained by the `worker` CLI: the sessions use Node 24, the `default` version of fnm ([template.md](template.md) section 3). After pairing (`~/.happier/servers/<activeServerId>/access.key` present), `happier-daemon.default.service` must stay loaded and enabled; without pairing, no unit: any other combination makes `worker update` fail ([host.md](host.md) section 10).
Before pairing, `happier status --json` as `dev` must show the relay of `admin` as the active profile (`report.authProfiles`, `isActive`) and as the resolved server (`daemonStatus.server.serverUrl`); the `happier://terminal?…` link carries this same relay in its `server` parameter, to check before approving it. After approval, the same status shows the credentials (`hasCredentials`), the daemon started by the service (`daemonStatus.daemon.running`, `serviceManaged`) and this relay for the service (`report.automaticStartup[].relayUrl`). From the admin UI: “Pair Happier” on the project page ([admin.md](admin.md) section 11) runs the same sequence with these three checks and shows the link as a QR code. From the host, without SSH: `incus exec <project> --project projects -- sudo -H -u dev bash -c '. "$HOME/.bashrc"; happier auth login --no-open --method mobile --wait-timeout 900 && happier service install --yes'`.
`auth login` shows a QR code, then, each alone on its line, the `happier://terminal?key=…` link (the one for the UI to extract) and a web link `https://…/terminal/connect#key=…` (unusable: the relay does not serve the web app), and waits for approval: the request expires after 15 minutes on the relay side (“Authentication request expired”, whatever `--wait-timeout` or the one-hour `expiresAt` carried by the link). Approve in the mobile app: scan the QR code or open the link on the mobile device. From the client machine, paste the link into the Happier desktop app by hand (Settings, Features, Web Features: “Command Palette” enabled; ⌥K, “Scan QR to connect terminal” then “Enter URL manually”). The client machine runs no Happier daemon (`happier service uninstall --all --yes` if one was installed): its desktop app is a client only, whose “Connect background service” banner is to be ignored. Timeout elapsed: non-zero exit code, rerun the sequence. `service install` writes, enables and starts `happier-daemon.default.service` (user systemd, restarted at boot by the lingering of `dev`); it fails as long as the machine is not authenticated. Replayable sequence: machine already paired, `auth login` answers “Already authenticated” and `service install` reinstalls the service. Check: `happier status` (account, relay, service; “service definition drifted” expected, [template.md](template.md) section 3), machine online in the app.
Session directory: chosen in the app when each session is created, never by the daemon (the unit's `WorkingDirectory` has no effect); the app proposes the last directory used on the machine, failing that the home directory `/home/dev`, outside the repo (neither the project's CLAUDE.md nor git). After pairing, create the first session in `/home/dev/src/<repo>` (typed or browsed, can be made a favorite): the app then proposes it by default for this machine. The machine's file browser starts from `/`, a session's from its directory.
One Happier account pairs every project: an accepted break of project isolation (README Security model).
Agent accounts: connected services of the Happier account (encrypted, decrypted by the daemon when a session starts), valid for all paired projects: `happier connect claude --setup-token` (token produced by `claude setup-token`), `happier connect codex --device`, or in the app (Settings, Connected services), where the account pools are also created. App-side prerequisite: [admin.md](admin.md) section 8.

## Use
- App: `http://<Tailscale name>:3000` from the client machine's browser. HTTPS if needed: `tailscale serve --bg --https=3443 3000` in the container, `https://<Tailscale name>:3443` (port 443 stays with Portless).
- Portless: `portless <app> --tailscale next dev` serves the app over HTTPS on the container's Tailscale name. Any served port must appear in the worker grant of [tailnet.md](tailnet.md).
- Memory limit per project: `incus --project projects config set <project> limits.memory=16GiB` (default of the `project` profile: 26 GiB, hard cap; every project at once: [host.md](host.md) section 5, “Capacity”).
- Claude Code Remote Control: button on the project page ([admin.md](admin.md) section 11), one git worktree per session opened from claude.ai/code or the Claude app. Codex: no Remote Control pairing on Linux, Codex Desktop connects over SSH.
- Resuming a session from one client to another: no live sharing (Happier drives Claude in SDK mode, Remote Control cannot attach to it; Codex accepts only one writer per thread). Resuming is possible once the session is stopped, same directory and same config directory (`claude --resume`, `codex resume`, Happier's “Direct sessions”, experimental, which resumes a Claude session started elsewhere); never with a Happier “connected services” account (separate config directory). One credentials file per agent and container (`~/.claude/.credentials.json`, `~/.codex/auth.json`): several clients on one project share it, and concurrent token refreshes can force a new login (Happier connected accounts excepted, one directory per account); never copy these files between containers (Codex refresh tokens are single-use).

## Expo project
- Dev: `npx expo start` in the container. On the client machine, dev client in the simulator, URL `exp://<Tailscale name>:8081`.
- Simulator build: `eas.json` profile with `ios.simulator: true`, `eas build -p ios --profile simulator` in the container, then `eas build:run -p ios` on the client machine.
- Device and TestFlight: EAS Build, signing managed by EAS.

## Export (on demand)
The pool is a raid0: unpushed work and local Docker databases exist elsewhere only in the weekly export on the Storage Box ([backup.md](backup.md)). On-demand export, encrypted to the client machine (`brew install age`, passphrase typed at the prompt, stored in the team's 1Password vault), container root only: a project that uses a custom volume is refused (restore through [backup.md](backup.md) section 4). On the host, under the lock of `worker-refresh` and `worker-backup` (waiting for the end of a run in progress), the project is stopped during the export then restarted if it was running, even on failure. The final file appears only if the whole chain succeeded.
```bash
(
  set -euo pipefail
  P=<project>
  ssh remoteworker bash -s -- "$P" <<'EOF' | age -p > "$P.tar.zst.age.partial"
set -euo pipefail
P=$1
exec 9>/run/lock/worker-refresh.lock
flock 9
incus query "/1.0/instances/$P?project=projects" | python3 -c 'import json, sys; d = json.load(sys.stdin)["expanded_devices"]; sys.exit("custom volume attached, use docs/backup.md section 4" if any(v.get("type") == "disk" and v.get("source") for v in d.values()) else 0)'
if [ "$(incus --project projects list "^$P\$" -f csv -c s)" = RUNNING ]; then
  trap 'incus --project projects start "$P"' EXIT
  incus --project projects stop "$P"
fi
incus --project projects export "$P" - --instance-only --compression=zstd -q
EOF
  mv "$P.tar.zst.age.partial" "$P.tar.zst.age"
)
```
Subshell: `set -e` and the final rename stay within the block, even when pasted into an interactive terminal.
Restore under another name (the original name stays taken, even when stopped), original stopped: the export contains its Tailscale identity and its secrets, the two never run together. Switch over after verification. Direct import into `projects`, restriction lifted for the duration of the import under the shared lock and restored even on interruption ([backup.md](backup.md) section 4), MAC address cleared.
```bash
(
  set -euo pipefail
  age -d <project>.tar.zst.age | ssh remoteworker 'flock /run/lock/worker-refresh.lock sh -c "set -o pipefail; trap \"incus project set projects restricted.containers.lowlevel=block\" EXIT INT TERM; incus project set projects restricted.containers.lowlevel=allow && incus --project projects import - <project>-restored" && incus --project projects config unset <project>-restored volatile.eth0.hwaddr && incus project get projects restricted.containers.lowlevel'
)
```
The last command must print `block`.

## Revert to a snapshot
No in-place restore in `projects` ([host.md](host.md) section 5): copy of the snapshot (nightly `nightly-<date>` or manual) into a new instance, then swap of the names. The original stays stopped: the copy carries the same Tailscale identity and the same `user.tailscale-hostname`; deleting `<project>-old` afterwards removes no node (the UI skips the step: the node belongs to the restored project). `<project>-restored` and `<project>-old` fit within the 63 characters of an Incus name for a project name of at most 54 characters; beyond that, take a shorter temporary name.
```bash
incus --project projects snapshot list <project>
incus --project projects stop <project>
incus --project projects copy <project>/<snapshot> <project>-restored
incus --project projects rename <project> <project>-old
incus --project projects rename <project>-restored <project>
incus --project projects start <project>
```
After verification: `incus --project projects delete <project>-old`.

## Delete
`user.worker-state=deleting` first: `worker-refresh` no longer touches the instance.
```bash
incus --project projects config set <project> user.worker-state=deleting
incus exec <project> --project projects -- sudo -H -u dev bash -c '. "$HOME/.bashrc"; claude auth logout; codex logout; happier auth logout; gh auth logout --hostname github.com; vercel logout; supabase logout --yes'
incus exec <project> --project projects -- sudo -H -u dev bash -c '. "$HOME/.bashrc"; twg logout -o json' | jq -e '.success == true and ([.warnings[] | select(startswith("Could not revoke"))] | length) == 0'
node=$(incus --project projects config get <project> user.tailscale-node-id)
incus exec <project> --project projects -- tailscale status --json --peers=false | jq -r '.Self.ID // ""'
incus --project projects list -c n,config:user.tailscale-node-id -f csv | awk -F, -v n="$node" 'n != "" && $2 == n'
incus --project projects delete -f <project>
token=$(incus exec admin -- sed -n 's/^TS_OAUTH_CLIENT_ID=/client_id=/p; s/^TS_OAUTH_CLIENT_SECRET=/client_secret=/p' /home/adminui/admin-ui/.env.local | paste -sd'&' | sed 's/$/\&grant_type=client_credentials/' | curl -fsS --data @- https://api.tailscale.com/api/v2/oauth/token | jq -er .access_token)
printf 'Authorization: Bearer %s\n' "$token" | curl -fsS -H @- "https://api.tailscale.com/api/v2/device/$node" | jq -e --arg n "$node" '.nodeId == $n and .isExternal == false and any(.tags[]?; . == "tag:worker")' >/dev/null && printf 'Authorization: Bearer %s\n' "$token" | curl -fsS -X DELETE -H @- "https://api.tailscale.com/api/v2/device/$node"
unset token
```
Each logout removes the credentials from the container only (skip those of accounts not connected), except TWG: `twg logout` first revokes its OAuth refresh and access tokens at Atlassian, then clears them; a failed revocation is only a warning in its JSON output, which the `jq` filter turns into a failure (exit code other than 0: retry, or revoke the access in the Atlassian account). The GitHub token stays valid: revoke it on GitHub if it was specific to the project. Remove the machine from the Happier account in the app: the CLI has no removal command. Microsoft 365 and Google Workspace have no logout step (`m365 logout` and `gws auth logout` erase only local files, deleted with the container): the access granted stays valid, in the weekly backups too until retention; remove it from the Google account (Security, Third-party apps) and from Microsoft (My Account, App permissions). The Tailscale node is the one recorded at setup (`user.tailscale-node-id`, never looked up by its name). Empty `node`: no node recorded, delete nothing; start the container, record its node with the last Tailscale command of “Create”, then resume; only exception, a container that never joined the tailnet: delete without the Tailscale commands; if it is running, the second command shows nothing; if it is stopped, `incus --project projects file pull <project>/var/lib/tailscale/tailscaled.state - | jq -r '._profiles // empty' | base64 -d | jq length` shows nothing or `0` (only the list of profiles is decoded, never the node's keys). Running container: the second command must show `node`; another node: delete nothing, check both nodes in the Tailscale console. The third must list only `<project>`: another instance of the same node (copy of a snapshot or of an export) keeps it, in that case skip the Tailscale commands. The device is removed from the tailnet through the Tailscale API once the container is deleted, only if it is indeed this node, belongs to this tailnet and carries the tag `tag:worker`, with the OAuth client of `admin` (scope `devices:core`, tag `tag:worker`, set by `worker-secret set tailscale-oauth`, [host.md](host.md) section 13; secret read in `admin` and passed through standard input, never as an argument). Deletion from the UI: [admin.md](admin.md) section 11.
