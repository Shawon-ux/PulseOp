#!/usr/bin/env bash
# system_health.sh - collect basic host health metrics, log them, and exit with a
# monitoring-friendly status code (0 = healthy, 1 = warning, 2 = critical).
set -euo pipefail

readonly VERSION="1.0.0"
readonly SCRIPT_NAME="${0##*/}"

# Defaults (override with flags or the matching environment variables).
CPU_THRESHOLD="${HEALTH_CPU_THRESHOLD:-90}"
MEM_THRESHOLD="${HEALTH_MEM_THRESHOLD:-85}"
DISK_THRESHOLD="${HEALTH_DISK_THRESHOLD:-80}"
LOG_FILE="${HEALTH_LOG_FILE:-./health_log.txt}"
MAX_LOG_BYTES="${HEALTH_MAX_LOG_BYTES:-1048576}"
KEEP_ROTATED="${HEALTH_KEEP_ROTATED:-5}"
WEBHOOK_URL="${HEALTH_WEBHOOK_URL:-}" # optional Slack/Discord-compatible webhook (from env only)
JSON_OUTPUT=0

usage() {
  cat <<USAGE
${SCRIPT_NAME} v${VERSION} - host health check

Usage: ${SCRIPT_NAME} [options]

Options:
  --cpu N        CPU usage warning threshold in percent   (default: ${CPU_THRESHOLD})
  --mem N        Memory usage warning threshold in percent (default: ${MEM_THRESHOLD})
  --disk N       Disk usage warning threshold in percent   (default: ${DISK_THRESHOLD})
  --log-file F   Log file to append to                     (default: ${LOG_FILE})
  --json         Emit JSON instead of plain text
  -h, --help     Show this help

Exit codes: 0 healthy, 1 warning (a threshold exceeded), 2 critical
            (a metric is >= 95% or could not be collected).

Environment: HEALTH_CPU_THRESHOLD, HEALTH_MEM_THRESHOLD, HEALTH_DISK_THRESHOLD,
  HEALTH_LOG_FILE, HEALTH_MAX_LOG_BYTES, HEALTH_KEEP_ROTATED,
  HEALTH_WEBHOOK_URL (Slack/Discord webhook; alerts are sent only when status != healthy).
USAGE
}

die() {
  printf '%s: %s\n' "${SCRIPT_NAME}" "$*" >&2
  exit 2
}

is_int() { [[ "${1:-}" =~ ^[0-9]+$ ]] && (("$1" >= 1 && "$1" <= 100)); }

require_value() { [[ $# -ge 2 && -n "${2}" ]] || die "option $1 requires a value"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --cpu) require_value "$@"; CPU_THRESHOLD="$2"; shift 2 ;;
    --mem) require_value "$@"; MEM_THRESHOLD="$2"; shift 2 ;;
    --disk) require_value "$@"; DISK_THRESHOLD="$2"; shift 2 ;;
    --log-file) require_value "$@"; LOG_FILE="$2"; shift 2 ;;
    --json) JSON_OUTPUT=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

for t in "${CPU_THRESHOLD}" "${MEM_THRESHOLD}" "${DISK_THRESHOLD}"; do
  is_int "$t" || die "thresholds must be integers between 1 and 100 (got '${t}')"
done

# ---------------------------------------------------------------- collectors
# CPU: sample /proc/stat twice, 1s apart.
cpu_usage() {
  local _ u1 n1 s1 i1 w1 q1 sq1 st1 u2 n2 s2 i2 w2 q2 sq2 st2
  read -r _ u1 n1 s1 i1 w1 q1 sq1 st1 _ </proc/stat
  sleep 1
  read -r _ u2 n2 s2 i2 w2 q2 sq2 st2 _ </proc/stat
  local idle1=$((i1 + w1)) idle2=$((i2 + w2))
  local tot1=$((u1 + n1 + s1 + i1 + w1 + q1 + sq1 + st1))
  local tot2=$((u2 + n2 + s2 + i2 + w2 + q2 + sq2 + st2))
  local dt=$((tot2 - tot1)) di=$((idle2 - idle1))
  if ((dt <= 0)); then echo 0; else echo $(((100 * (dt - di)) / dt)); fi
}

mem_usage() {
  awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END { if (t>0) printf "%d", (t-a)*100/t; else print 0 }' /proc/meminfo
}

load_avg() { cut -d' ' -f1-3 /proc/loadavg; }

# "mountpoint percent" for every real mounted filesystem.
disk_usage() {
  df -P -x tmpfs -x devtmpfs -x squashfs -x overlay 2>/dev/null |
    awk 'NR>1 { gsub("%","",$5); print $6, $5 }'
}

top_mem_procs() {
  ps -eo pid=,comm=,%mem= --sort=-%mem | head -n 5
}

# ------------------------------------------------------------------ helpers
json_escape() {
  local s="${1//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\t'/\\t}"
  printf '%s' "${s}"
}

rotate_log() {
  [[ -f "${LOG_FILE}" ]] || return 0
  local size
  size=$(wc -c <"${LOG_FILE}")
  ((size >= MAX_LOG_BYTES)) || return 0
  local i
  for ((i = KEEP_ROTATED - 1; i >= 1; i--)); do
    [[ -f "${LOG_FILE}.${i}" ]] && mv -f "${LOG_FILE}.${i}" "${LOG_FILE}.$((i + 1))"
  done
  mv -f "${LOG_FILE}" "${LOG_FILE}.1"
}

notify() {
  [[ -n "${WEBHOOK_URL}" ]] || return 0
  command -v curl >/dev/null 2>&1 || return 0
  # "text" works for Slack; Discord accepts it too via the /slack-compatible suffix, and "content" below.
  local payload
  payload=$(printf '{"text":"%s","content":"%s"}' "$(json_escape "$1")" "$(json_escape "$1")")
  curl -fsS -m 10 -H 'Content-Type: application/json' -d "${payload}" "${WEBHOOK_URL}" >/dev/null ||
    printf '%s: webhook notification failed\n' "${SCRIPT_NAME}" >&2
}

# --------------------------------------------------------------------- main
[[ -r /proc/stat && -r /proc/meminfo ]] || die "/proc is not available (Linux only)"

HOSTNAME_VAL=$(hostname)
TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
CPU=$(cpu_usage)
MEM=$(mem_usage)
LOAD=$(load_avg)

STATUS=0
WARNINGS=()
flag() { # flag <message> <critical:0|1>
  WARNINGS+=("[WARNING] $1")
  (($2 == 1)) && STATUS=2
  ((STATUS == 0)) && STATUS=1
  return 0
}

((CPU > CPU_THRESHOLD)) && flag "CPU usage ${CPU}% exceeds ${CPU_THRESHOLD}%" "$((CPU >= 95))"
((MEM > MEM_THRESHOLD)) && flag "Memory usage ${MEM}% exceeds ${MEM_THRESHOLD}%" "$((MEM >= 95))"

DISK_LINES=()
while read -r mount pct; do
  [[ -n "${mount:-}" ]] || continue
  DISK_LINES+=("${mount} ${pct}")
  ((pct > DISK_THRESHOLD)) && flag "Disk ${mount} usage ${pct}% exceeds ${DISK_THRESHOLD}%" "$((pct >= 95))"
done < <(disk_usage)

mkdir -p "$(dirname "${LOG_FILE}")"
rotate_log

case "${STATUS}" in 0) LABEL=healthy ;; 1) LABEL=warning ;; *) LABEL=critical ;; esac

if ((JSON_OUTPUT)); then
  disks_json=""
  for d in "${DISK_LINES[@]}"; do
    disks_json+="${disks_json:+,}{\"mount\":\"$(json_escape "${d% *}")\",\"used_percent\":${d##* }}"
  done
  procs_json=""
  while read -r pid comm pmem; do
    procs_json+="${procs_json:+,}{\"pid\":${pid},\"command\":\"$(json_escape "${comm}")\",\"mem_percent\":${pmem}}"
  done < <(top_mem_procs)
  warn_json=""
  for w in "${WARNINGS[@]}"; do warn_json+="${warn_json:+,}\"$(json_escape "${w}")\""; done
  OUTPUT=$(printf '{"timestamp":"%s","host":"%s","status":"%s","cpu_percent":%s,"memory_percent":%s,"load_average":"%s","disks":[%s],"top_memory_processes":[%s],"warnings":[%s]}' \
    "${TS}" "$(json_escape "${HOSTNAME_VAL}")" "${LABEL}" "${CPU}" "${MEM}" "${LOAD}" "${disks_json}" "${procs_json}" "${warn_json}")
else
  OUTPUT="[${TS}] host=${HOSTNAME_VAL} status=${LABEL} cpu=${CPU}% mem=${MEM}% load=\"${LOAD}\""
  for d in "${DISK_LINES[@]}"; do OUTPUT+=$'\n'"  disk ${d% *}: ${d##* }%"; done
  OUTPUT+=$'\n'"  top 5 processes by memory (pid command %mem):"
  while read -r line; do OUTPUT+=$'\n'"    ${line}"; done < <(top_mem_procs)
  for w in "${WARNINGS[@]}"; do OUTPUT+=$'\n'"${w}"; done
fi

printf '%s\n' "${OUTPUT}" >>"${LOG_FILE}"
printf '%s\n' "${OUTPUT}"

if ((STATUS > 0)); then
  notify "${HOSTNAME_VAL}: system health ${LABEL} - $(printf '%s; ' "${WARNINGS[@]}")"
fi

exit "${STATUS}"
