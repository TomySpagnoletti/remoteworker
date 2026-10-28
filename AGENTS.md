# AGENTS

Working rules for any agent (Claude, Codex, subagents) on this repo and on the server. The runbooks describe the current state, [ROADMAP.md](ROADMAP.md) the planned work; `TODO.md`, the maintainer's local working file (git-ignored, never published), holds what remains to be done, decided or arbitrated.

## Roles
- The main agent acts as server administrator and manager: it runs the runbooks, drives the subagents, checks their work. It does not develop.
- Development (UI, scripts, hooks, collectors): one Opus subagent implements, another Opus subagent does the adversarial review. Unit, integration and end-to-end tests mandatory on everything developed, even minimal.
- After any substantial work: Codex review (`--model gpt-6-astra --effort xhigh`, read-only; the rescue subagent hands back control before the end, fetch the result with the `status` and `result` commands of the Codex companion from this directory), then a Sonnet sweep of the docs and of the conversation. The display name “GPT-6 Astra” is refused as a model identifier.

## Conduct of the main agent
- Arbitration: ask the administrator the question as soon as it arises, through the questions tool (notification on the mobile device), recommendation first; move forward on the rest meanwhile, never stay blocked.
- Production: only the main agent deploys (host, `admin`, UI, Tailscale policy); the subagents test on throwaway containers and modify production only with the main agent's explicit go-ahead.
- Delivery: only from the tag (`git archive`), never the working tree; the rsync dry run is read before the copy; before each commit, the diff and the untracked files are searched for any installation-specific or personal value (placeholders of the [README](README.md), identifiers of the tailnet and of the Storage Box, addresses, IPs).
- Review: rounds of the Opus reviewer and of Codex until both give GO, scope check against the administrator's request (nothing forgotten, nothing added), Sonnet sweep, and only then the tag.
- Subagents: only one end-to-end run at a time in `admin` (ports 3101 to 3104), assigned by the main agent; after them, check that no process, local server, wait loop or temporary file remains.
- Checking a past request: reread the message in the JSONL transcript on disk, never from memory.
- Processes: on the host and in `admin`, never `pkill`, `killall` or stopping by pattern; only PIDs recorded at launch, or `systemctl stop` of a named unit. A cleanup (trap) never depends on a variable local to a function that has already returned.
- Deletions: only the exact names a run created, never a glob in a shared directory (the session scratchpad on the client machine included); each subagent works in its own subdirectory.

## Session start
1. Read `TODO.md` when the clone has one.
2. `ssh remoteworker cat /var/lib/worker-refresh/status /var/lib/worker-refresh/retry-status /var/lib/worker-refresh/integrity-status /var/lib/worker-backup/status`: report any `FAILED`, `REBOOT NEEDED` or `ACTION NEEDED` line.

## Invariants
- Deliverable = documentation executed command by command, one runbook per topic. Scripts only for the mechanisms that live in the worker. Never a script that builds the whole system.
- No task, pending decision or arbitration outside the local `TODO.md`, and no planned work outside [ROADMAP.md](ROADMAP.md): not in the runbooks, not in the agent's memory, not in the conversation. A choice made by default goes in the arbitration section of `TODO.md`. A fact needed to rebuild the server or useful to a user (administrator task, accepted limit, design reason, vendor quirk) goes in the documentation, never only in `TODO.md`.
- A fresh installation from the current runbooks is the only starting state: code handles only what that installation or a recurring event (an update, a new vendor major, a key renewal, a normal failure) can reach; no migration, compatibility, cleanup-of-past-state or reassurance code, and no test that rebuilds a past state.
- No fallback and no reassurance mechanism: a single source of truth per value, no default value that masks a missing configuration, no alternative path. Missing data is an explicit error.
- Recent versions only (Node 24 LTS, latest releases), never old binaries.
- Never overwrite the entire Tailscale policy: modify the blocks. The `autogroup:member` to `autogroup:self` grant is for connections from the client machine to another device of the same member.
- Firewall: never `nft flush ruleset`; the only flush is `flush table inet filter` inside the atomic file of [docs/host.md](docs/host.md) section 6, under the safety fuse. Any change under an `nft delete table` safety fuse disarmed by its `.timer` after validation of a new session.
- New projects created in the Incus project `projects` from the `template` image, never from the `template` container. That container lives in `default`, stays stopped outside maintenance. In `projects`, no in-place snapshot restore: rollback by copying the snapshot.
- Secrets (keys, passphrases, LUKS header): the team's 1Password vault, never in the repo or as a command argument.
- Ubuntu 24.04 containers (Playwright `install-deps` broken on Debian 13). The host needs the `apparmor` package for Docker in the containers.
- Production server: every test cleans up after itself what it created, everywhere (Langfuse, SigNoz, UI history, logs and files of the host and of `admin`, containers, images, Tailscale nodes, files of the client machine), and only what it created. Reference for the commands and checks: [docs/cleanup.md](docs/cleanup.md).
- Agent parity: any request, setting or tool for Claude Code also applies to Codex, unless an impossibility is reported.
- Mobile projects: Expo, EAS builds in the cloud, simulator on the client machine, Metro in the container (grant `tcp:8081`).
- Admin UI: Next.js, Tailwind, shadcn, mandatory scaffold `npx shadcn@latest init --preset b1tgXowAi --base radix --template next --pointer`. Bilingual French and English: next-intl or an equivalent in-house message catalog, no hard-coded UI text, browser language unless a choice is made in the UI.
- Language: English for everything in the repository: code, identifiers, code comments, tests and their names, script output (logs, status lines), subject and body of emails, names of SigNoz dashboards and alerts, agent definitions (`.claude/agents`), commit messages, branches, PRs and all the documentation (README, runbooks of `docs/`, AGENTS.md, CLAUDE.md), and the local `TODO.md`. French only in the UI's French catalog (`admin-ui/messages/fr.json`) and in the tests that check French output.
- Version: SemVer 2.0.0, a single product version in [VERSION](VERSION) at the root (`x.y.z`, only source: the UI reads it at build time, `worker --version` reads the copy that `worker-refresh` places in `/usr/local/lib/worker/VERSION` of each container). Public interface: the admin UI, the commands and runbook steps the administrator runs, the files the administrator edits (`site.env`, `.env.local`) and the contracts with tools outside the product; formats exchanged between components delivered together (manifest and standard input of `worker update`, `summary.json`, `automation.json`) are internal. MAJOR = incompatible change of the public interface, a new required configuration key included; MINOR = backward-compatible feature, a new optional key included; PATCH = backward-compatible fix. Every delivery increments `VERSION`, receives the git tag `vX.Y.Z` and its [CHANGELOG.md](CHANGELOG.md) entry, which states any key to add.
- No personal data or installation-specific value in the repo, except the copyright holder of [LICENSE](LICENSE): roles (“the administrator”, “the client machine”, “the mobile device”) and placeholders between angle brackets, gathered in the “Installation-specific values” section of the [README](README.md).
