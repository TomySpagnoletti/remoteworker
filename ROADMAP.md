# Roadmap

Planned work beyond the current release.

## Security
- Tailnet hardening: Tailnet Lock, or a short-lived Tailscale auth key instead of the reusable key the admin UI keeps for project creation.
- VNC screen: check the `Origin` header at the websockify bridge, so that a page opened on one of the administrator's devices cannot trigger TigerVNC's authentication blacklist and block the screen for a while.
- Happier relay: an explicit switch for its Sentry reporting once upstream offers one (the image runs with an empty DSN, [tracking.md](docs/tracking.md)).
- One Happier account per project, so that a compromised project cannot reach the others through the relay.
- Test nodes named from an installation value instead of the fixed `t-` prefix, whose pattern makes a tailnet findable in the Certificate Transparency logs ([tailnet.md](docs/tailnet.md)).

## Observability
- SigNoz retention: adjust the retention to the measured consumption.

## Clients
- T3 Code as a client of the projects, once it is stable.
- Pairing from the Happier desktop app by opening the `happier://` link (happier-dev/happier#490), in place of the paste-by-hand steps of [project.md](docs/project.md).

## Code health
- `signoz-purge-test` on `test-lib.sh` instead of its own `check`; `signoz-alerts.sh` on the `signoz_api` module instead of its own SigNoz connection; the host name in `RESERVED_PROJECTS` of `signoz-purge` derived from the system instead of written in the script.
