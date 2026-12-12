#!/usr/bin/env bash
# Demonstrates a zero-downtime rolling update and a rollback on a local kind cluster.
# Prereqs: kind cluster up, ingress-nginx + metrics-server installed, k8s/ applied (see README).
# Usage:   k8s/demo-rollout.sh | tee docs/rollout-demo.txt
set -euo pipefail

NS=pulseops
URL="${URL:-http://pulseops.localtest.me:8081/}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "### Build + load v1.1.0"
docker build -q -t pulseops:1.1.0 --build-arg APP_VERSION=1.1.0 "${ROOT}/app" >/dev/null
kind load docker-image pulseops:1.1.0 --name pulseops

echo "### Start a probe hitting the ingress every 100ms (records any non-200)"
fail=0
(
  while true; do
    code=$(curl -s -o /dev/null -w '%{http_code}' -m 2 "${URL}" || echo 000)
    [ "${code}" = "200" ] || echo "NON-200 (${code}) at $(date +%T.%N)" >>/tmp/rollout-failures.txt
    sleep 0.1
  done
) &
probe=$!
trap 'kill ${probe} 2>/dev/null || true' EXIT
rm -f /tmp/rollout-failures.txt

echo "### Rolling update 1.0.0 -> 1.1.0"
kubectl -n "${NS}" set image deployment/pulseops app=pulseops:1.1.0
kubectl -n "${NS}" set env deployment/pulseops APP_VERSION=1.1.0
kubectl -n "${NS}" annotate deployment/pulseops kubernetes.io/change-cause="upgrade to 1.1.0" --overwrite
kubectl -n "${NS}" rollout status deployment/pulseops --timeout=180s
curl -s "${URL}"; echo
kubectl -n "${NS}" rollout history deployment/pulseops

echo "### Rollback"
kubectl -n "${NS}" rollout undo deployment/pulseops
kubectl -n "${NS}" rollout status deployment/pulseops --timeout=180s
curl -s "${URL}"; echo

kill ${probe} 2>/dev/null || true
if [ -s /tmp/rollout-failures.txt ]; then
  echo "### FAILED requests during rollout:"; cat /tmp/rollout-failures.txt; fail=1
else
  echo "### Zero failed requests during update + rollback"
fi
exit ${fail}
