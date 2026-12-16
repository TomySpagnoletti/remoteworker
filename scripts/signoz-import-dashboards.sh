#!/usr/bin/env bash
set -euo pipefail
exec python3 - <<'PY'
import copy, json, re, sys, time, urllib.request

REPO = "https://raw.githubusercontent.com/SigNoz/dashboards/main/"
PROJECT_VARIABLE = {
    "kind": "ListVariable",
    "spec": {
        "display": {"name": "project", "description": "Project: host.name of its container"},
        "allowAllValue": True,
        "allowMultiple": True,
        "customAllValue": "",
        "capturingRegexp": "",
        "sort": "alphabetical-asc",
        "plugin": {"kind": "signoz/DynamicVariable", "spec": {"name": "host.name", "signal": "all"}},
        "name": "project",
    },
}
UPSTREAM_SCOPE = re.compile(r"^\s*service\.name IN \$service_name\s*(?:and\s+)?", re.I)
# an unqualified log key unknown to SigNoz's metadata also searches the body as JSON, which the Foundry ClickHouse profile (allow_simdjson: 0) cannot evaluate
LOG_BODY_CONDITION = re.compile(r"^body = '[^']*'$")
LOG_EXISTS_CONDITION = re.compile(r"^([A-Za-z_][A-Za-z0-9_.]*)\s+EXISTS$", re.I)
LOG_AGGREGATION = re.compile(r"^(\w+)\(\s*([A-Za-z_][A-Za-z0-9_.]*)?(\s*,?\s*)\)$")
QUALIFIED_KEY = re.compile(r"^(?:attribute|resource|body|log)\.", re.I)


def attribute_key(key, source):
    if QUALIFIED_KEY.match(key):
        sys.exit(f"upstream log key {key!r} already carries a context, not bound again: {source!r}")
    return "attribute." + key


def fetch(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return json.load(response)


def title(dashboard):
    return dashboard["spec"]["display"]["name"]


def queries(node, match):
    if isinstance(node, dict):
        if match(node) and isinstance(node.get("spec"), dict):
            yield node["spec"]
        for value in node.values():
            yield from queries(value, match)
    elif isinstance(node, list):
        for value in node:
            yield from queries(value, match)


def builder(node):
    return node.get("kind") == "signoz/BuilderQuery" or node.get("type") == "builder_query"


def clickhouse(node):
    return node.get("kind") == "signoz/ClickHouseSQL"


def log_condition(condition):
    if not condition or LOG_BODY_CONDITION.match(condition):
        return condition
    if match := LOG_EXISTS_CONDITION.match(condition):
        return f"{attribute_key(match.group(1), condition)} EXISTS"
    sys.exit(f"upstream log filter not understood, its keys cannot be bound to the attribute context: {condition!r}")


def log_aggregation(expression):
    match = LOG_AGGREGATION.match(expression)
    if not match:
        sys.exit(f"upstream log aggregation not understood, its key cannot be bound to the attribute context: {expression!r}")
    function, key, rest = match.groups()
    return f"{function}({attribute_key(key, expression) if key else ''}{rest})"


def scope_agent(agent, metrics):
    service = f"project:%:{agent}"

    def adapt(dashboard):
        dashboard["spec"]["variables"] = [copy.deepcopy(PROJECT_VARIABLE)]
        for spec in queries(dashboard, builder):
            existing = UPSTREAM_SCOPE.sub("", (spec.get("filter") or {}).get("expression", "")).strip()
            if spec.get("signal") == "logs":
                existing = log_condition(existing)
                for field in (spec.get("groupBy") or []) + (spec.get("selectFields") or []):
                    if field.get("fieldContext") not in ("", "attribute"):
                        sys.exit(f"upstream log field {field.get('name')!r} in context {field.get('fieldContext')!r}, not an attribute")
                    field["fieldContext"] = "attribute"
                for aggregation in spec.get("aggregations") or []:
                    aggregation["expression"] = log_aggregation(aggregation["expression"])
                scope = f"resource.host.name IN $project AND resource.service.name LIKE '{service}'"
            else:
                scope = f"host.name IN $project AND service.name LIKE '{service}'"
            spec["filter"] = {"expression": scope + (f" AND ({existing})" if existing else "")}
        for spec in queries(dashboard, clickhouse):
            head, where, tail = spec["query"].partition(" WHERE ")
            if not where:
                sys.exit(f"cannot scope ClickHouse query without WHERE: {spec['query'][:120]}")
            spec["query"] = head + where + f"fingerprint IN (SELECT fingerprint FROM signoz_metrics.distributed_time_series_v4 WHERE metric_name LIKE '{metrics}' AND unix_milli >= intDiv({{{{.start_timestamp_ms}}}}, 3600000) * 3600000 AND unix_milli <= {{{{.end_timestamp_ms}}}} AND resource_attrs['service.name'] LIKE '{service}' AND (has(arrayFlatten([{{{{.project}}}}]), '__all__') OR has(arrayFlatten([{{{{.project}}}}]), resource_attrs['host.name']))) AND " + tail

    return adapt


REFRESH_PANEL = "worker-refresh-status"
REFRESH_WINDOW = "s.unix_milli >= {{.start_timestamp_ms}} AND s.unix_milli <= {{.end_timestamp_ms}}"
REFRESH_SERIES = "resource_attrs['service.name'] = 'worker-metrics' AND resource_attrs['worker.origin'] = 'host' AND unix_milli >= intDiv({{.start_timestamp_ms}}, 3600000) * 3600000 AND unix_milli <= {{.end_timestamp_ms}}"
REFRESH_QUERY = (
    "SELECT report, argMax(outcome, ts) AS outcome, round(argMax(age, ts) / 3600, 1) AS age_hours FROM ("
    "SELECT t.report AS report, t.outcome AS outcome, s.unix_milli AS ts, s.value AS age FROM signoz_metrics.distributed_samples_v4 AS s "
    "INNER JOIN (SELECT fingerprint, any(attrs['report']) AS report, any(attrs['outcome']) AS outcome FROM signoz_metrics.distributed_time_series_v4 "
    f"WHERE metric_name = 'worker.refresh.report_age' AND {REFRESH_SERIES} GROUP BY fingerprint) AS t ON s.fingerprint = t.fingerprint "
    f"WHERE s.metric_name = 'worker.refresh.report_age' AND {REFRESH_WINDOW} "
    "UNION ALL SELECT 'last COMPLETE run' AS report, 'complete' AS outcome, s.unix_milli AS ts, s.value AS age FROM signoz_metrics.distributed_samples_v4 AS s "
    f"WHERE s.metric_name = 'worker.refresh.last_success_age' AND {REFRESH_WINDOW} AND s.fingerprint IN ("
    f"SELECT fingerprint FROM signoz_metrics.distributed_time_series_v4 WHERE metric_name = 'worker.refresh.last_success_age' AND {REFRESH_SERIES})"
    ") GROUP BY report ORDER BY report"
)


def add_refresh_panel(dashboard):
    dashboard["spec"]["panels"][REFRESH_PANEL] = {
        "kind": "Panel",
        "spec": {
            "display": {"name": "worker-refresh", "description": "State at the end of the selected time range: last full run (status), last retry (retry-status), last integrity check (integrity-status) and last COMPLETE full run, outcome and age in hours, read by worker-metrics on the host."},
            "plugin": {"kind": "signoz/TablePanel", "spec": {"visualization": {"timePreference": "global_time"}, "formatting": {"columnUnits": {}, "decimalPrecision": "1"}, "thresholds": None}},
            "queries": [{"kind": "scalar", "spec": {"name": "A", "plugin": {"kind": "signoz/ClickHouseSQL", "spec": {"name": "A", "query": REFRESH_QUERY, "disabled": False, "legend": ""}}}}],
            "links": [],
        },
    }
    dashboard["spec"]["layouts"].append({"kind": "Grid", "spec": {"display": {"title": "worker-refresh", "collapse": {"open": True}}, "items": [{"x": 0, "y": 0, "width": 12, "height": 4, "content": {"$ref": "#/spec/panels/" + REFRESH_PANEL}}]}})


DASHBOARDS = (
    ("hostmetrics/hostmetrics.json", "Hosts", ["infrastructure"], add_refresh_panel),
    ("claude-code/claude-code-dashboard.json", "Claude Code", ["agent", "claude"], scope_agent("claude", "claude_code.%")),
    ("codex/codex-dashboard.json", "Codex", ["agent", "codex"], scope_agent("codex", "codex.%")),
)
VARIABLE_VALUES = {"project": ("__all__", ["check-a"], ["check-a", "check-b"]), "host.name": (["check-host"],)}
PLUGIN_QUERIES = {
    "signoz/BuilderQuery": lambda spec: [{"type": "builder_query", "spec": spec}],
    "signoz/ClickHouseSQL": lambda spec: [{"type": "clickhouse_sql", "spec": spec}],
    "signoz/CompositeQuery": lambda spec: spec["queries"],
}


def check_panels(dashboard, client):
    variable = dashboard["spec"]["variables"][0]["spec"]["name"]
    now = int(time.time() * 1000)
    failures = []
    for panel_id, panel in dashboard["spec"]["panels"].items():
        for query in panel["spec"]["queries"]:
            plugin = query["spec"]["plugin"]
            for value in VARIABLE_VALUES[variable]:
                body = {"schemaVersion": "v1", "start": now - 3600_000, "end": now, "requestType": query["kind"], "compositeQuery": {"queries": PLUGIN_QUERIES[plugin["kind"]](plugin["spec"])}, "variables": {variable: {"type": "dynamic", "value": value}}}
                try:
                    client.call("/api/v5/query_range", body)
                except signoz_api.ApiError as error:
                    failures.append(f"{panel['spec']['display']['name']} ({panel_id}) with {variable}={value}: {error}")
    return failures

sys.dont_write_bytecode = True
sys.path.insert(0, "/opt/worker/signoz")
import signoz_api

try:
    client = signoz_api.Client()
    listing = client.call("/api/v2/dashboards")["data"]
    if listing["total"] != len(listing["dashboards"]):
        sys.exit(f"dashboard listing is paged ({len(listing['dashboards'])} of {listing['total']})")
    existing = {title(item): item["id"] for item in listing["dashboards"]}
    for path, name, tags, adapt in DASHBOARDS:
        dashboard = fetch(REPO + path)
        if adapt:
            adapt(dashboard)
            if "$service_name" in json.dumps(dashboard) or "{{.service_name}}" in json.dumps(dashboard):
                sys.exit(f"{path}: upstream scoping changed, service_name variable still referenced after adaptation")
        dashboard["spec"]["display"]["name"] = name
        dashboard["tags"] = [{"key": "tag", "value": tag} for tag in tags]
        if name in existing:
            current = client.call(f"/api/v2/dashboards/{existing[name]}")["data"]
            update = {key: current[key] for key in ("schemaVersion", "name", "image", "tags", "spec") if key in current}
            update.update({key: dashboard[key] for key in ("schemaVersion", "image", "tags", "spec") if key in dashboard})
            client.call(f"/api/v2/dashboards/{existing[name]}", update, method="PUT")
            print(f"updated: {name}")
        else:
            existing[name] = client.call("/api/v2/dashboards", dashboard)["data"]["id"]
            print(f"created: {name}")
        failures = check_panels(dashboard, client)
        if failures:
            sys.exit(f"{name}: panel queries rejected by SigNoz:\n" + "\n".join(failures))
        print(f"checked: {name}, every panel query runs for {', '.join(map(str, VARIABLE_VALUES[dashboard['spec']['variables'][0]['spec']['name']]))}")
except signoz_api.ApiError as error:
    sys.exit(str(error))
PY
