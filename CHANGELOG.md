# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) as [AGENTS.md](AGENTS.md) defines it.

## 1.0.0 - Unreleased

### Added
- Runbooks for a rebuild from scratch, executed command by command: tailnet, host, `template`, projects, `admin`, backups, cleanup and vendor data collection ([docs/](docs)).
- Host: Debian 13, Incus on a LUKS-encrypted btrfs pool, nftables firewall exposing only Tailscale's WireGuard port, ICMP echo requests and ICMPv6 neighbor discovery, hardened sshd, safety fuses for firewall and sshd changes, network watchdog, disk health metrics and monthly scrub.
- Tailnet: deny-by-default grants for the administrator's group, one Tailscale node per project, four Tailscale services for `admin`, policy template checked by `tailscale-health`.
- Project containers: Ubuntu 24.04 from a neutralized `template` image in a restricted Incus project, isolated from each other and from the host, with Docker, Node 24, Claude Code, Codex, Happier, the Codex plugin for Claude Code, development tools installed at verified versions, and an agent browser with a VNC screen.
- `worker` CLI (`rw`) in each container: update, check, release resolution, browser control, logins of the command-line tools, activity probe, single lock.
- Automatic updates on the 1st and the 15th (`worker-refresh`): integrity check of the host's security settings, single release resolution with signature checks, update of `template`, `admin` and idle projects, template republication, hourly retries of deferred projects, daily integrity check, mail report.
- Observability in `admin`: SigNoz with dashboards and mail alerts through Resend, Langfuse traces of Claude Code and Codex labeled by project, OTLP ingress that redacts secrets and alone holds the Langfuse key, purge of a deleted project's telemetry.
- Happier relay in `admin` for the mobile device and the desktop app, with end-to-end encryption required.
- Off-server backups with restic to a Storage Box: nightly configuration, weekly full export of each instance and volume, restore, rebuild after loss or compromise of the server.
- Admin UI (Next.js, French and English, light and dark), behind the Tailscale identity and a password, with a nonce-based Content Security Policy: project list within the Incus limits; creation from a GitHub repository with a tested per-project token, a second project from the same repository; project page with the Overview, Guidance, Connections (Claude Code, Codex, Happier pairing, Remote Control, gh, Vercel, Supabase, Microsoft 365, Google Workspace, TWG), Screen (noVNC), Files (browse, download, upload) and Operations tabs; update, setup replay, browser and deletion operations with their history; Backups and Automations pages.
- Project lifecycle on the host: creation, export encrypted with age, revert to a snapshot, deletion.
- Expo projects: Metro in the container, the client machine's iOS simulator, EAS builds in the cloud.
- Downloads checked by signature, pinned key fingerprint or published digest wherever the vendor provides one ([docs/template.md](docs/template.md)).
- Local verification: unit, integration and end-to-end tests, screenshot harness on committed fixtures, gitleaks pre-commit hook.
