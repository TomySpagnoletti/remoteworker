#!/usr/bin/env bash
set -euo pipefail
cd /opt/worker/signoz
set -a
. ./.env
. ./alerting/signoz.env
set +a
exec python3 - "$@" <<'PY'
import json, os, sys, urllib.error, urllib.parse, urllib.request

API = "http://127.0.0.1:8080"
CHANNEL = "email"
SAMPLES = "signoz_metrics.distributed_samples_v4"
SERIES = "signoz_metrics.distributed_time_series_v4"
SERIES_WINDOW = "unix_milli >= toUnixTimestamp(toStartOfHour(now() - INTERVAL 1 HOUR)) * 1000"


def since(seconds):
    return f"unix_milli >= (toUnixTimestamp(now()) - {seconds}) * 1000"


TRUSTED = "resource_attrs['worker.origin'] = 'host'"


def host_series(metric, service, where, label):
    return (
        f"SELECT fingerprint, any({label}) AS target FROM {SERIES} WHERE metric_name = '{metric}' AND {TRUSTED} AND resource_attrs['service.name'] = '{service}' AND {where} AND {SERIES_WINDOW} GROUP BY fingerprint"
    )


def per_minute(metric, service, where, label, seconds, value="avg(s.value)"):
    return (
        f"SELECT t.target AS target, toStartOfMinute(toDateTime(intDiv(s.unix_milli, 1000))) AS ts, {value} AS value "
        f"FROM {SAMPLES} AS s INNER JOIN ({host_series(metric, service, where, label)}) AS t ON s.fingerprint = t.fingerprint "
        f"WHERE s.metric_name = '{metric}' AND s.{since(seconds)} GROUP BY target, ts"
    )


def sustained(query, minutes):
    return f"SELECT target, toStartOfMinute(now()) AS ts, min(value) AS value FROM ({query}) GROUP BY target HAVING count() >= {minutes}"


DISK = (
    "SELECT target, ts, value FROM ("
    + per_minute("system.filesystem.utilization", "host", "attrs['mountpoint'] IN ('/', '/mnt/incus')", "attrs['mountpoint']", 300, "max(s.value)")
    + " UNION ALL "
    + per_minute("worker.volume.utilization", "worker-metrics", "attrs['volume'] = 'admin-docker'", "attrs['volume']", 300, "max(s.value)")
    + ") ORDER BY target, ts"
)
MEMORY = sustained(per_minute("system.memory.utilization", "host", "attrs['state'] = 'used'", "'host memory'", 600, "max(s.value)"), 10)
CPU = sustained(per_minute("system.cpu.utilization", "host", "attrs['state'] = 'idle'", "'host cpu'", 900, "1 - avg(s.value)"), 15)
COLLECTORS = (
    f"SELECT t.project AS project, t.instance AS instance, uniqExact(toStartOfMinute(toDateTime(intDiv(s.unix_milli, 1000)))) AS minutes, max(s.value) AS best, max(s.unix_milli) AS last_ms FROM {SAMPLES} AS s "
    f"INNER JOIN (SELECT fingerprint, any(attrs['project']) AS project, any(attrs['instance']) AS instance FROM {SERIES} WHERE metric_name = 'worker.collector.active' AND {TRUSTED} AND resource_attrs['service.name'] = 'worker-metrics' AND {SERIES_WINDOW} GROUP BY fingerprint) AS t ON s.fingerprint = t.fingerprint "
    f"WHERE s.metric_name = 'worker.collector.active' AND s.{since(600)} GROUP BY project, instance"
)
SILENT = (
    f"SELECT project, instance, toStartOfMinute(now()) AS ts, toFloat64(1) AS value FROM ({COLLECTORS}) "
    f"WHERE best = 0 AND minutes >= 10 AND last_ms >= (toUnixTimestamp(now()) - 180) * 1000 "
    f"UNION ALL SELECT 'host' AS project, 'worker-metrics (silent for 5 min)' AS instance, toStartOfMinute(now()) AS ts, toFloat64(1) AS value "
    f"WHERE (SELECT count() FROM ({per_minute('worker.notify.pending', 'worker-metrics', '1', chr(39) + 'worker-metrics' + chr(39), 300)})) = 0 "
    f"UNION ALL SELECT 'host' AS project, 'host collector (silent for 5 min)' AS instance, toStartOfMinute(now()) AS ts, toFloat64(1) AS value "
    f"WHERE (SELECT count() FROM ({per_minute('system.memory.usage', 'host', '1', chr(39) + 'host' + chr(39), 300)})) = 0"
)
BACKUP = " UNION ALL ".join(
    f"SELECT '{job}' AS target, toStartOfMinute(now()) AS ts, if(count() = 0, toFloat64(1000), max(age) / {limit}) AS value FROM (SELECT value AS age FROM ("
    + per_minute("worker.backup.last_success_age", "worker-metrics", f"attrs['job'] = '{job}'", "attrs['job']", 600, "max(s.value)")
    + "))"
    for job, limit in (("nightly", 2 * 86400), ("weekly", 8 * 86400))
)
DISK_PROBLEMS = (
    ("worker.disk.nvme.critical_warning", "1", "concat(attrs['device'], ' NVMe critical warning')", "value != 0"),
    ("worker.disk.nvme.media_errors", "1", "concat(attrs['device'], ' NVMe media errors')", "value != 0"),
    ("worker.disk.nvme.percentage_used", "1", "concat(attrs['device'], ' NVMe wear (percentage used)')", "value > 80"),
    ("worker.disk.btrfs.errors", "1", "concat(attrs['device'], ' btrfs ', attrs['kind'])", "value != 0"),
    ("worker.disk.scrub.errors", "1", "'btrfs scrub of the pool'", "value != 0"),
    ("worker.disk.scrub.age", "1", "'btrfs scrub of the pool older than 40 days'", "value > 40 * 86400"),
    ("worker.collect.ok", "attrs['source'] IN ('nvme', 'btrfs', 'scrub')", "concat('disk data not collected: ', attrs['source'])", "value = 0"),
)
DISK_HEALTH = "SELECT target, ts, value FROM (" + " UNION ALL ".join(
    f"SELECT target, ts, toFloat64({condition}) AS value FROM (" + per_minute(metric, "worker-metrics", where, label, 600, "min(s.value)" if metric == "worker.collect.ok" else "max(s.value)") + ")"
    for metric, where, label, condition in DISK_PROBLEMS
) + ") ORDER BY target, ts"
REFRESH = (
    "SELECT 'worker-refresh' AS target, toStartOfMinute(now()) AS ts, if(count() = 0, toFloat64(1000), max(age) / (18 * 86400)) AS value FROM (SELECT value AS age FROM ("
    + per_minute("worker.refresh.last_success_age", "worker-metrics", "1", "'worker-refresh'", 600, "max(s.value)")
    + "))"
)
REFRESH_STATUS = "SELECT target, ts, toFloat64(value = 0) AS value FROM (" + per_minute("worker.collect.ok", "worker-metrics", "attrs['source'] = 'refresh_reports'", "'worker-refresh status files'", 600, "min(s.value)") + ") ORDER BY target, ts"
MAIL = "SELECT target, ts, value FROM (" + per_minute("worker.notify.failed", "worker-metrics", "1", "'alert mails failed'", 300, "max(s.value)") + ") ORDER BY target, ts"

RULES = [
    ("Disk space below 15 % free", DISK, 0.85, "5m0s", "5", "Utilization of {{$labels.target}} is {{$value}} (alert above 0.85, i.e. under 15 % free): pool /mnt/incus, root /, volume admin-docker.", True),
    ("Host memory above 90 % for 10 min", MEMORY, 0.9, "10m0s", "1", "Host memory utilization above 0.9 on each of the last 10 minutes (lowest {{$value}}).", True),
    ("Container collector silent for 10 min", SILENT, 0, "5m0s", "1", "{{$labels.project}}/{{$labels.instance}}: otelcol-contrib not active (seen by the host with incus exec) on each of the last 10 minutes of a running instance, or worker-metrics or the host collector silent for 5 min.", True),
    ("Alert mail failed", MAIL, 0, "5m0s", "5", "{{$value}} alert mail(s) in /var/lib/worker-notify/failed on the host: Resend did not accept them within their attempts. See worker-notify failed, then worker-notify retry <id> or drop <id>.", False),
    ("Backup older than its schedule", BACKUP, 1, "5m0s", "5", "Last committed {{$labels.target}} backup is {{$value}} times its age limit (nightly 2 days, weekly 8 days); 1000 = no commit recorded in /var/lib/worker-backup/last-success-{{$labels.target}}. See /var/lib/worker-backup/status on the host.", True),
    ("Host CPU above 90 % for 15 min", CPU, 0.9, "15m0s", "1", "Host CPU utilization above 0.9 on each of the last 15 minutes (lowest {{$value}}).", True),
    ("Disk health problem", DISK_HEALTH, 0, "5m0s", "5", "{{$labels.target}}: NVMe critical warning or media errors, NVMe wear above 80 %, btrfs device errors of the pool, or errors in the last btrfs scrub, no scrub for 40 days, or disk data not collected by worker-metrics. See worker-metrics and /var/lib/worker-scrub/last.json on the host (docs/host.md section 15).", True),
    ("Refresh status unreadable", REFRESH_STATUS, 0, "5m0s", "5", "worker-metrics cannot read /var/lib/worker-refresh/status, integrity-status or retry-status on the host (missing, malformed or without a run line): the refresh state shown in SigNoz is stale. See journalctl -u worker-metrics.", True),
    ("Refresh older than 18 days", REFRESH, 1, "5m0s", "5", "Last complete worker-refresh is {{$value}} times 18 days old (it runs on the 1st and the 15th, up to 17 days apart); 1000 = no age reported from /var/lib/worker-refresh/last-success-refresh. See /var/lib/worker-refresh/status on the host.", True),
]


def call(path, data=None, token=None, method=None):
    headers = {"Content-Type": "application/json"} if data is not None else {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(API + path, data=None if data is None else json.dumps(data).encode(), headers=headers, method=method or ("POST" if data is not None else "GET"))
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            body = response.read()
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as error:
        sys.exit(f"{request.get_method()} {path}: HTTP {error.code} {error.read()[:500].decode(errors='replace')}")


def rule(name, query, target, window, match, description, mail):
    legend = "{{project}}/{{instance}}" if "AS instance" in query else "{{target}}"
    body = {
        "alert": name,
        "alertType": "METRIC_BASED_ALERT",
        "ruleType": "threshold_rule",
        "version": "v5",
        "labels": {"severity": "critical"},
        "annotations": {"summary": name, "description": description},
        "disabled": False,
    }
    composite = {"queryType": "clickhouse_sql", "panelType": "graph", "queries": [{"type": "clickhouse_sql", "spec": {"name": "A", "query": query, "legend": legend, "disabled": False}}]}
    if mail:
        body.update(evalWindow=window, frequency="1m0s", preferredChannels=[CHANNEL], condition={"compositeQuery": composite, "op": "1", "target": target, "matchType": match, "selectedQueryName": "A"})
    else:
        body.update(
            schemaVersion="v2alpha1",
            evaluation={"kind": "rolling", "spec": {"evalWindow": window, "frequency": "1m0s"}},
            notificationSettings={"usePolicy": True},
            condition={"compositeQuery": composite, "selectedQueryName": "A", "thresholds": {"kind": "basic", "spec": [{"name": "critical", "op": "1", "matchType": match, "target": target, "channels": []}]}},
        )
    return body


if sys.argv[1:] == ["sql"]:
    print(json.dumps({name: query for name, query, *_ in RULES}))
    sys.exit()
if sys.argv[1:] == ["rules"]:
    print(json.dumps({spec[0]: rule(*spec) for spec in RULES}))
    sys.exit()
if sys.argv[1:]:
    sys.exit("usage: alerts.sh [sql|rules]")

email, password = os.environ["SIGNOZ_ADMIN_EMAIL"], os.environ["SIGNOZ_ADMIN_PASSWORD"]
org = call(f"/api/v2/sessions/context?email={urllib.parse.quote(email)}")["data"]["orgs"][0]["id"]
token = call("/api/v2/sessions/email_password", {"email": email, "password": password, "orgId": org})["data"]["accessToken"]

receiver = {"name": CHANNEL, "email_configs": [{"send_resolved": True, "to": os.environ["ALERT_TO"]}]}
channels = {c["name"]: c["id"] for c in call("/api/v1/channels", token=token)["data"]}
if CHANNEL in channels:
    call(f"/api/v1/channels/{channels[CHANNEL]}", receiver, token, method="PUT")
    print(f"channel updated: {CHANNEL} -> {os.environ['ALERT_TO']}")
else:
    call("/api/v1/channels", receiver, token)
    print(f"channel created: {CHANNEL} -> {os.environ['ALERT_TO']}")

stored = [c for c in call("/api/v1/channels", token=token)["data"] if c["name"] == CHANNEL]
recipients = [c.get("to") for s in stored for c in json.loads(s["data"]).get("email_configs", [])]
if recipients != [os.environ["ALERT_TO"]]:
    sys.exit(f"channel {CHANNEL} stored with recipients {recipients}, expected [{os.environ['ALERT_TO']}]")
print(f"channel verified: {CHANNEL} -> {recipients[0]}")

existing = {r["alert"]: r["id"] for r in call("/api/v1/rules", token=token)["data"]["rules"]}
for spec in RULES:
    body = rule(*spec)
    if spec[0] in existing:
        call(f"/api/v1/rules/{existing[spec[0]]}", body, token, method="PUT")
        print(f"rule updated: {spec[0]}")
    else:
        call("/api/v1/rules", body, token)
        print(f"rule created: {spec[0]}")
PY
