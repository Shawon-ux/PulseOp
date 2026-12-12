#!/usr/bin/env python3
"""Generate the Grafana dashboard JSON files (dashboards-as-code).

Run from the repo root:  python3 monitoring/grafana/tools/generate_dashboards.py
The generated JSON is committed; this script only exists to keep it maintainable.
"""
import json
import pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "dashboards"
PROM = {"type": "prometheus", "uid": "prometheus"}
LOKI = {"type": "loki", "uid": "loki"}
_id = 0


def _next():
    global _id
    _id += 1
    return _id


def target(expr, legend="", ds=PROM, ref="A", **kw):
    return {"datasource": ds, "expr": expr, "legendFormat": legend, "refId": ref, **kw}


def panel(title, targets, x, y, w=12, h=8, unit="short", kind="timeseries", ds=PROM,
          minv=None, maxv=None, desc=""):
    defaults = {"unit": unit, "custom": {"fillOpacity": 10, "lineWidth": 1}}
    if minv is not None:
        defaults["min"] = minv
    if maxv is not None:
        defaults["max"] = maxv
    for i, t in enumerate(targets):
        t["refId"] = chr(ord("A") + i)
    return {"id": _next(), "type": kind, "title": title, "description": desc, "datasource": ds,
            "gridPos": {"x": x, "y": y, "w": w, "h": h}, "targets": targets,
            "fieldConfig": {"defaults": defaults, "overrides": []},
            "options": {"legend": {"displayMode": "table", "placement": "bottom",
                                   "calcs": ["lastNotNull", "max"]},
                        "tooltip": {"mode": "multi"}}}


def stat(title, expr, x, y, unit="short", w=6, h=4, thresholds=None):
    p = panel(title, [target(expr)], x, y, w, h, unit, kind="stat")
    p["options"] = {"reduceOptions": {"calcs": ["lastNotNull"]}, "colorMode": "value"}
    if thresholds:
        p["fieldConfig"]["defaults"]["thresholds"] = {
            "mode": "absolute", "steps": [{"color": c, "value": v} for c, v in thresholds]}
    return p


def logs(title, expr, x, y, w=24, h=10):
    return {"id": _next(), "type": "logs", "title": title, "datasource": LOKI,
            "gridPos": {"x": x, "y": y, "w": w, "h": h},
            "targets": [{"datasource": LOKI, "expr": expr, "refId": "A", "queryType": "range"}],
            "options": {"showTime": True, "wrapLogMessage": True, "sortOrder": "Descending",
                        "enableLogDetails": True, "prettifyLogMessage": True}}


def dashboard(uid, title, panels, variables=None, tags=None):
    return {"uid": uid, "title": title, "tags": ["pulseops"] + (tags or []), "schemaVersion": 39,
            "version": 1, "editable": False, "refresh": "10s", "timezone": "browser",
            "time": {"from": "now-30m", "to": "now"},
            "templating": {"list": variables or []}, "annotations": {"list": []}, "panels": panels}


def write(name, d):
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / name).write_text(json.dumps(d, indent=2) + "\n")


# ---------------------------------------------------------------- Application
RATE = "sum by (route) (rate(http_requests_total{{{f}}}[1m]))"
app_panels = [
    stat("Request rate (req/s)", 'sum(rate(http_requests_total[1m]))', 0, 0, "reqps"),
    stat("Error ratio (5xx)", 'sum(rate(http_request_errors_total[5m])) / clamp_min(sum(rate(http_requests_total[5m])), 1e-9)',
         6, 0, "percentunit", thresholds=[("green", None), ("orange", 0.01), ("red", 0.05)]),
    stat("p95 latency", 'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))',
         12, 0, "s", thresholds=[("green", None), ("orange", 0.25), ("red", 0.5)]),
    stat("Instances up", 'sum(up{job="app"})', 18, 0, "short",
         thresholds=[("red", None), ("green", 1)]),
    panel("Request rate by route", [target(RATE.format(f=''), "{{route}}")], 0, 4, unit="reqps"),
    panel("Error rate (5xx req/s) and error ratio",
          [target('sum by (route) (rate(http_request_errors_total[1m]))', "5xx {{route}}"),
           target('sum(rate(http_request_errors_total[1m])) / clamp_min(sum(rate(http_requests_total[1m])), 1e-9)',
                  "error ratio")],
          12, 4, unit="short",
          desc="Error spikes show up here first; use the Logs panel below to find the cause."),
    panel("Latency percentiles (p50 / p95 / p99)",
          [target(f'histogram_quantile({q}, sum by (le) (rate(http_request_duration_seconds_bucket[1m])))', f"p{int(q*100)}")
           for q in (0.5, 0.95, 0.99)], 0, 12, 24, 8, unit="s"),
    panel("Requests by status code", [target('sum by (status) (rate(http_requests_total[1m]))', "{{status}}")],
          0, 20, unit="reqps"),
    panel("Node.js event loop lag / heap", [target('nodejs_eventloop_lag_p99_seconds', "event loop lag p99"),
                                            target('nodejs_heap_size_used_bytes / 1e9', "heap used (GB)")],
          12, 20),
    logs("App logs (errors highlighted via level filter; same time range as the metrics above)",
         '{service="app", level=~"$level"} | json', 0, 28),
]
level_var = {"name": "level", "label": "Log level", "type": "custom", "multi": True, "includeAll": True,
             "query": "debug,info,warn,error", "current": {"text": "All", "value": "$__all"},
             "allValue": "debug|info|warn|error"}
write("application.json", dashboard("pulseops-app", "PulseOps / Application", app_panels, [level_var], ["app"]))

# ---------------------------------------------------------------------- Host
H = 'instance=~".*"'
host_panels = [
    stat("CPU usage", '100 - avg(rate(node_cpu_seconds_total{mode="idle"}[2m])) * 100', 0, 0, "percent",
         thresholds=[("green", None), ("orange", 70), ("red", 90)]),
    stat("Memory usage", '100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)', 6, 0, "percent",
         thresholds=[("green", None), ("orange", 75), ("red", 90)]),
    stat("Fullest disk",
         'max(100 * (1 - node_filesystem_avail_bytes{fstype=~"ext4|xfs|btrfs|zfs"} / node_filesystem_size_bytes{fstype=~"ext4|xfs|btrfs|zfs"}) unless on(instance, device, mountpoint) node_filesystem_readonly == 1)',
         12, 0, "percent", thresholds=[("green", None), ("orange", 70), ("red", 80)]),
    stat("Load average (1m)", 'node_load1', 18, 0),
    panel("CPU usage by mode", [target('sum by (mode) (rate(node_cpu_seconds_total{mode!="idle"}[1m])) * 100', "{{mode}}")],
          0, 4, unit="percent", minv=0),
    panel("Memory", [target('node_memory_MemTotal_bytes', "total"),
                     target('node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes', "used"),
                     target('node_memory_Cached_bytes', "page cache")], 12, 4, unit="bytes"),
    panel("Disk usage by mountpoint (%)",
          [target('100 * (1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay|squashfs"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay|squashfs"}) unless on(instance, device, mountpoint) node_filesystem_readonly == 1',
                  "{{mountpoint}}")], 0, 12, unit="percent", minv=0, maxv=100),
    panel("Network throughput", [target('sum by (device) (rate(node_network_receive_bytes_total{device!~"lo|veth.*|br-.*|docker.*"}[1m]))', "rx {{device}}"),
                                 target('-sum by (device) (rate(node_network_transmit_bytes_total{device!~"lo|veth.*|br-.*|docker.*"}[1m]))', "tx {{device}}")],
          12, 12, unit="Bps"),
    panel("Disk I/O", [target('sum by (device) (rate(node_disk_read_bytes_total[1m]))', "read {{device}}"),
                       target('-sum by (device) (rate(node_disk_written_bytes_total[1m]))', "write {{device}}")],
          0, 20, unit="Bps"),
    panel("Load average", [target('node_load1', "1m"), target('node_load5', "5m"), target('node_load15', "15m")], 12, 20),
]
write("host.json", dashboard("pulseops-host", "PulseOps / Host (Node Exporter)", host_panels, tags=["host"]))

# ---------------------------------------------------------------- Containers
SVC = 'container_label_com_docker_compose_service!=""'
cont_panels = [
    panel("CPU usage per container (cores)",
          [target(f'sum by (container_label_com_docker_compose_service) (rate(container_cpu_usage_seconds_total{{{SVC}}}[1m]))',
                  "{{container_label_com_docker_compose_service}}")], 0, 0, unit="short"),
    panel("Memory working set per container",
          [target(f'sum by (container_label_com_docker_compose_service) (container_memory_working_set_bytes{{{SVC}}})',
                  "{{container_label_com_docker_compose_service}}")], 12, 0, unit="bytes"),
    panel("Memory usage relative to limit (%)",
          [target(f'100 * sum by (container_label_com_docker_compose_service) (container_memory_working_set_bytes{{{SVC}}}) '
                  f'/ (sum by (container_label_com_docker_compose_service) (container_spec_memory_limit_bytes{{{SVC}}}) > 0)',
                  "{{container_label_com_docker_compose_service}}")],
          0, 8, unit="percent", minv=0, maxv=100,
          desc="Alert ContainerMemoryNearLimit fires above 90% for 5 minutes."),
    panel("Network I/O per container",
          [target(f'sum by (container_label_com_docker_compose_service) (rate(container_network_receive_bytes_total{{{SVC}}}[1m]))', "rx {{container_label_com_docker_compose_service}}"),
           target(f'-sum by (container_label_com_docker_compose_service) (rate(container_network_transmit_bytes_total{{{SVC}}}[1m]))', "tx {{container_label_com_docker_compose_service}}")],
          12, 8, unit="Bps"),
    panel("Container restarts / last seen",
          [target(f'time() - container_last_seen{{{SVC}}}', "{{container_label_com_docker_compose_service}}")],
          0, 16, unit="s", desc="Seconds since cAdvisor last saw the container (growing = container gone)."),
    logs("All container logs (Loki)", '{project="pulseops"}', 12, 16, 12, 8),
]
write("containers.json", dashboard("pulseops-containers", "PulseOps / Containers (cAdvisor)", cont_panels, tags=["containers"]))
print("dashboards written to", OUT)
