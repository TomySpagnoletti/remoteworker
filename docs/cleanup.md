# Cleanup

What a production installation accumulates that must disappear: after any test series and once a month. Remove only what a test or a one-off operation created: never a real project, its data or its nodes. Commands as root on the host (`ssh remoteworker`) unless stated otherwise, `</dev/null` on any `incus` command run without a terminal ([host.md](host.md) section 10). No test in progress: `systemctl is-active worker-refresh.service` neither `active` nor `activating`, no test script running.

## 1. Throwaway containers
Host tests: `<prefix>-<8 hex>` containers (prefix starting with `t-`) of the Incus project `projects`, mark `user.worker-throwaway`, state in `/var/lib/worker-throwaway/<name>`, removed and purged by `sweep` ([host.md](host.md) section 10b):
```bash
worker-throwaway sweep </dev/null
```
UI tests: `uitest-<hex>` containers marked `user.admin-ui-test-run`, deleted by the tests themselves ([admin.md](admin.md) section 11); the end-to-end test also has the creation form make `uitest-<hex>` and `uitest-<hex>-deux`, which carry no marker, and deletes each by its exact name only when its `user.repo` is the one the run gave it (`octocat/UITEST_<HEX>`, the name in capitals with `_` for its hyphen, and `octocat/uitest-<hex>`). A leftover is deleted by hand only if it carries this marker, or is one of these two names with that `user.repo` (`incus --project projects list -c n,config:user.repo -f csv </dev/null`), then its SigNoz data: `incus --project projects delete -f <name> </dev/null && incus --project default exec admin -- signoz-purge project <name> </dev/null`.

Check, empty output expected from each command: no instance with a test mark nor a `uitest-…` instance whose `user.repo` is under `octocat/` (a line ending in `unreadable: stop` means the read itself failed), no state left once the retry has passed (more than an hour after the deletion), no retry timer pending.
```bash
if l=$(incus --project projects list -f csv -c 'n,config:user.worker-throwaway,config:user.admin-ui-test-run,config:user.repo' </dev/null); then printf '%s\n' "$l" | awk -F, '$2 != "" || $3 != "" || ($1 ~ /^uitest-/ && $4 ~ /^octocat\//)'; else echo 'instance list unreadable: stop'; fi
ls -A /var/lib/worker-throwaway
systemctl list-units --plain --no-legend 'worker-throwaway-recheck-*'
```

## 2. SigNoz
Data of vanished hosts (containers deleted outside the UI, test leftovers): `signoz-purge stale`, list first, keeping the host and all existing instances, test containers included ([admin.md](admin.md) section 11):
```bash
kept=; l=$(incus list --all-projects -c n -f csv </dev/null) && kept="$(hostname) $(printf '%s\n' "$l" | tr '\n' ' ')"
incus --project default exec admin -- signoz-purge stale --list ${kept:?instance list unreadable: stop} </dev/null
```
Read the list: it gives the host and service pairs to be purged, then, table by table, the exact number of rows each deletion would remove. Run the purge only if the pairs name only vanished hosts and services and the numbers match their leftovers; a new instance that appeared between the list and the purge would be erased too.
```bash
incus --project default exec admin -- signoz-purge stale --purge ${kept:?instance list unreadable: stop} </dev/null
```
Test rules and channels: `signoz-alerts-test` creates the rules `<throwaway> silent` and `<throwaway> failed` and the channel `<throwaway>`, and removes them. Check: only the production rules of [scripts/signoz-alerts.sh](../scripts/signoz-alerts.sh) and the `email` channel remain; any rule or channel named `t-…` is deleted in the SigNoz UI (Alerts, Channels).
```bash
incus --project default exec admin --cwd /opt/worker/signoz -- python3 -c 'import signoz_api; c = signoz_api.Client(); print([r["alert"] for r in c.rules()]); print([x["name"] for x in c.call("/api/v1/channels")["data"]])' </dev/null
```
Dashboards: only those of [scripts/signoz-import-dashboards.sh](../scripts/signoz-import-dashboards.sh) (`DASHBOARDS`); a dashboard created for a trial is deleted in the SigNoz UI (Dashboards).

## 3. Langfuse
Traces of the throwaway containers: Langfuse environment = container name, erased by `worker-throwaway` (section 1). Check for a deleted `<throwaway>` name, answer `0`:
```bash
incus --project default exec admin -- sh -c 'langfuse-api GET "/api/public/v2/observations?environment=$1&limit=1" | jq ".data | length"' _ <throwaway> </dev/null
```
Isolated trace sent by hand for a trial: `incus --project default exec admin -- langfuse-api DELETE /api/public/traces '{"traceIds": ["<id>"]}' </dev/null`.

## 4. UI history
`/home/adminui/history/<project>.jsonl` in `admin`, kept after the deletion of a project. A project created for a trial: remove its file.
```bash
incus --project default exec admin -- ls -A /home/adminui/history </dev/null
incus --project default exec admin -- rm -f /home/adminui/history/<project>.jsonl </dev/null
```
Check: one file per existing or deliberately kept project, plus `generation`, the UI's order state ([admin.md](admin.md) section 11), never removed.

UI tests: `npm run test:integration`, `npm run test:e2e` and `npm run screenshots` go through `bin/isolated-tmp.mjs`, which gives each run its own `TMPDIR` (`admin-ui-test-*`) and removes it at the end, even when interrupted by a signal: Playwright's transform caches, Chromium's temporary files and the end-to-end directory stay in it; the compile cache of Node and npm is turned off (`NODE_DISABLE_COMPILE_CACHE=1`, also to set on `npm` commands run by hand, [admin.md](admin.md) section 11). A run killed by `SIGKILL` leaves its directory behind. Leftovers, only when no run is in progress in `admin` (first two commands with empty output, otherwise wait); the third lists them, empty output expected; a line ending in `unreadable: stop` means the read itself failed:
```bash
if p=$(incus --project default exec admin -- ps -eo pid=,args= </dev/null); then printf '%s\n' "$p" | grep -E 'vitest|playwright' || [ $? -le 1 ] || echo 'process list unreadable: stop'; else echo 'process list unreadable: stop'; fi
if l=$(incus --project default exec admin -- ss -ltnH 'sport >= :3101 and sport <= :3104' </dev/null); then [ -z "$l" ] || printf '%s\n' "$l"; else echo 'listener list unreadable: stop'; fi
if left=$(incus --project default exec admin -- sh -c 'for f in /tmp/admin-ui-test-* /tmp/admin-ui-e2e-* /tmp/playwright-transform-cache-* /tmp/node-compile-cache /tmp/.org.chromium.Chromium.* /home/adminui/admin-ui/test-results; do if [ -e "$f" ]; then echo "$f"; fi; done' </dev/null); then [ -z "$left" ] || printf '%s\n' "$left"; else echo 'leftover list unreadable: stop'; fi
```
Removal of each listed leftover, by its exact name, never by pattern: `incus --project default exec admin -- rm -rf -- <leftover> </dev/null` (`test-results` is the Playwright output of the end-to-end run in the UI tree).

## 5. Incus images
Only the image with the alias `template` must remain. `worker-refresh` removes the previous image after publication; an image `worker.image=template` without an alias left by an interrupted run is deleted this way:
```bash
for fp in $(incus --project default image list worker.image=template -f csv -c lF </dev/null | awk -F, '$1 == "" {print $2}'); do incus --project default image delete "$fp" </dev/null; done
```
Check: a single line, alias `template`.
```bash
incus image list --all-projects -f csv -c lfsu </dev/null
```

## 6. Docker in `admin`
Untagged images left by the updates of the SigNoz, Langfuse and Happier stacks: `incus --project default exec admin -- docker image prune -f </dev/null`. Volumes: never `prune`; list the orphan volumes, remove by its name only a volume created by a trial (a line ending in `unreadable: stop` means the read itself failed).
```bash
if l=$(incus --project default exec admin -- docker volume ls -qf dangling=true </dev/null); then [ -z "$l" ] || printf '%s\n' "$l"; else echo 'volume list unreadable: stop'; fi
incus --project default exec admin -- docker volume rm <volume> </dev/null
```
Check, empty output expected:
```bash
if l=$(incus --project default exec admin -- docker image ls -f dangling=true -q </dev/null); then [ -z "$l" ] || printf '%s\n' "$l"; else echo 'image list unreadable: stop'; fi
```

## 7. Files of the host and of `admin`
Deployment copies in `/root` (each deployment command removes its own), test directories (`mktemp` in `/tmp`, `/root/defer-test.*` on the host, `/root/defer-test-status-*` in `admin`), local mailbox. Check: `/root` contains only its startup files (`.bashrc`, `.profile`, `.bash_history`, `.cache`, `.config`, `.ssh`, `.sigstore`, `.cloud-locale-test.skip` on the host, `.npm` in `admin`), `/tmp` only the system directories (`.X11-unix`, `systemd-private-*`…), `/var/mail` empty.
```bash
ls -A /root /tmp /var/mail
incus --project default exec admin -- ls -A /root /tmp /var/mail </dev/null
```
Runs of `worker-refresh` (`/var/lib/worker-refresh/runs`): pruned by the script (last 30).

## 8. Tailscale nodes
Auth keys: nothing to remove. The UI, the tests and [project.md](project.md) “Create” delete each single-use key they create as soon as `tailscale up` returns, or at once when Tailscale's answer carries a key id without a valid secret, and a key left by an interrupted run expires after the `expirySeconds` of [scripts/tailscale-auth-key.json](../scripts/tailscale-auth-key.json) ([tailnet.md](tailnet.md) “Setup”).
A project deleted through the UI removes its node. Check, Tailscale console (Machines, filter `tag:worker`): each node with the tag `tag:worker` that is not a test node is, by its identifier (machine ID in the console), the recorded node of an instance of `projects` (`incus --project projects list -c n,config:user.tailscale-node-id -f csv`, never matched by its name: a node renamed by Tailscale keeps its identifier); a node that no instance records is deleted in the console, after recording the node of the projects that do not have one yet ([project.md](project.md) “Create”). The throwaways of a test that join the tailnet are named `t-<12 hex digits>`, a form that no project can have (no prefix starts with `t`): a node named `t-` followed by 12 hexadecimal digits, with the tag `tag:worker` (interrupted test, or deletion failure named by the test), is deleted without any other check.

## 9. Client machine
From the repo root: `git status --short --ignored` lists as ignored only the dependencies and the generated files of the UI (`admin-ui/node_modules`, `admin-ui/.next`, `admin-ui/next-env.d.ts`, `admin-ui/tsconfig.tsbuildinfo`); any other ignored file (test results, `.DS_Store`, `__pycache__`, retrieved `.env` files) is removed. Outside the repo: copies of the LUKS header or of secrets in `~/Downloads` erased after being stored in the team's 1Password vault ([host.md](host.md) section 4), SSH keys of the deleted nodes removed (`ssh-keygen -R <Tailscale name>`).
