# PulseOps — build, ship, deploy and monitor a small web service

Live demo of the app only (Render): https://pulseop.onrender.com — `/`, `/health`, `/metrics`. The real deployment target in this repo is EC2 via Terraform.

A Node.js service taken from source to a containerized, scanned, deployable and observable state:
Docker → GitHub Actions CI/CD → Terraform (AWS EC2) → Kubernetes (kind) → Prometheus/Grafana/Loki/Alloy → a production-safe health script.

> **Honesty note on verification.** Everything marked ✅ below was actually executed on my machine (Docker Desktop on Windows).
> Things marked ⚠️ were written and statically validated, but **not executed** because they need an AWS account or a Kubernetes cluster I did not have in this session.
> I have not pasted any output I did not produce.

| Area | Status |
|---|---|
| App, unit tests (12 tests, 98.7% line coverage), lint | ✅ run |
| Docker image build, non-root, healthcheck, compose with limits | ✅ run |
| Monitoring stack (6 services), provisioned datasources/dashboards, Loki log parsing, 6 alert rules loaded | ✅ run |
| `system_health.sh` (shellcheck clean, run on Ubuntu 24.04) | ✅ run |
| Terraform: `fmt` + `validate` (both stacks) | ✅ run — ⚠️ `plan`/`apply` need AWS credentials, not run |
| GitHub Actions: `actionlint` clean | ✅ — ⚠️ workflows never ran on GitHub, AWS OIDC role not created |
| Kubernetes manifests: `kustomize build` + `kubeconform -strict` (8 resources valid) | ✅ applied to a live kind cluster (2/2 pods ready, HPA reading CPU); rolling update + rollback run with 0 failed requests — transcript in [`docs/rollout-demo.txt`](docs/rollout-demo.txt) |
| cAdvisor per-container metrics | ⚠️ does **not** work on my Docker Desktop (containerd image store). Works on Linux/EC2. See [Known limitations](#known-limitations) |

---

## Table of contents
1. [Repository layout](#repository-layout)
2. [Prerequisites](#prerequisites)
3. [Run locally (app + observability)](#1-run-locally)
4. [Tests, lint, health script](#2-tests-lint-and-the-health-script)
5. [Terraform / AWS](#3-terraform--aws)
6. [Kubernetes (kind)](#4-kubernetes-kind)
7. [CI/CD and required secrets](#5-cicd)
8. [Architecture](#architecture)
9. [Observability details](#observability-details) (alerts, labels, dashboards, error-spike walkthrough)
10. [Design decisions](#design-decisions)
11. [Deployment & rollback strategy](#deployment--rollback-strategy)
12. [Security considerations](#security-considerations)
13. [Cost estimate](#monthly-aws-cost-estimate)
14. [Known limitations](#known-limitations)
15. [What I would improve with more time](#what-i-would-improve-with-more-time)
16. [AI usage](#note-on-ai-tool-usage)

## Repository layout

```
app/                     Node.js service, tests, Dockerfile, .dockerignore, eslint config
docker-compose.yml       App only (port 8080, healthcheck, restart policy, resource limits)
docker-compose.monitoring.yml   Prometheus, Grafana, Loki, Alloy, Node Exporter, cAdvisor
monitoring/              prometheus/ loki/ alloy/ grafana/{provisioning,dashboards,tools}
scripts/system_health.sh Host health check + systemd service/timer + cron entry
terraform/               EC2 + IAM + ECR + CloudWatch (root), bootstrap/ (S3 state bucket), envs/
k8s/                     Kustomize base: Deployment, Service, Ingress, ConfigMap, Secret(generator), HPA, PDB
.github/workflows/       pr.yml (checks on PRs), deploy.yml (build/scan/push/deploy on main)
docs/img/                Dashboard screenshots
```

## Prerequisites

Docker (with Compose v2), Node.js 22 (only to run tests outside Docker), `kubectl` + [kind](https://kind.sigs.k8s.io/) for Kubernetes,
Terraform ≥ 1.10 and an AWS account for the cloud part, and a GitHub repo for the pipelines.

---

## 1. Run locally

```bash
cp .env.example .env            # then edit GRAFANA_ADMIN_PASSWORD (compose refuses to start without it)

# App only
docker compose up -d --build
curl localhost:8080/            # {"message":"Hello from DevOps Task!","status":"running","version":"1.0.0"}
curl localhost:8080/health      # {"status":"ok"}
curl localhost:8080/metrics     # Prometheus text format

# App + full observability stack
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d --build
```

* Grafana: <http://localhost:3000> (user/password from `.env`). Dashboards are in the **PulseOps** folder.
* Prometheus, Loki, Alloy, Node Exporter and cAdvisor are **not** published to the host (internal Docker network only).
  To poke at Prometheus: `docker compose -f docker-compose.yml -f docker-compose.monitoring.yml exec prometheus wget -qO- localhost:9090/api/v1/targets`.
* Generate traffic and an error spike (set `ENABLE_CHAOS=true` in `.env` first; this exposes `GET /simulate-error`, which returns 500):

  ```bash
  for i in $(seq 1 200); do curl -s -o /dev/null localhost:8080/; curl -s -o /dev/null localhost:8080/simulate-error; done
  ```
* Stop: `docker compose -f docker-compose.yml -f docker-compose.monitoring.yml down` (add `-v` to delete data volumes).

### The application

| Endpoint | Behaviour |
|---|---|
| `GET /` | `{"message":"Hello from DevOps Task!","status":"running","version":"<APP_VERSION>"}` |
| `GET /health` | `200 {"status":"ok"}`; flips to `503` once SIGTERM is received so load balancers stop sending traffic while in-flight requests drain |
| `GET /metrics` | `http_requests_total`, `http_request_errors_total`, `http_request_duration_seconds` histogram + Node.js default metrics |

Config is 100% environment variables: `PORT` (8080), `LOG_LEVEL` (debug/info/warn/error), `APP_ENV`, `APP_VERSION`, `SHUTDOWN_TIMEOUT_MS` (10000), `ENABLE_CHAOS` (false).
Logs are one JSON object per line on stdout. SIGTERM/SIGINT → readiness goes 503 → `server.close()` → exit 0 (forced exit 1 after the timeout).
The `route` metric label is whitelisted (`/`, `/health`, `/metrics`, `/simulate-error`, everything else → `unmatched`) so a scanner hitting random URLs can't blow up metric cardinality.

### Docker image

* Multi-stage: `deps` stage runs `npm ci --omit=dev`; the final stage is **plain `alpine:3.21.0` + only the `node` binary + `libstdc++`**, not the full `node` image.
  (My first attempt `rm -rf`'d npm/yarn from the node image — that doesn't shrink the image at all, because deleted files still live in the lower layer. Copying only what's needed does.)
* **Size: 133 MB unpacked on disk, ≈51 MB compressed** (`docker save | wc -c` = 50.6 MB). The node binary itself is 122 MB (full-ICU build); that is the floor for this approach.
  Docker Desktop's containerd image store reports a larger "189 MB" figure for the same image; I'm quoting the numbers I could verify independently (`du` inside the container, `docker save`).
* Base images pinned to exact versions (`alpine:3.21.0`, `node:22.12.0-alpine3.21`). Digest pinning would be stricter; I chose version tags + Dependabot-style updates for readability (see improvements).
* Non-root (`USER node`, uid 1000), `HEALTHCHECK` using busybox `wget`, OCI labels, `.dockerignore`, exec-form `CMD` so Node is PID 1 and receives SIGTERM.
* Compose adds `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, CPU/memory limits, `restart: unless-stopped`.
* hadolint is clean (one deliberate, commented ignore for unpinned `apk add`).

---

## 2. Tests, lint and the health script

```bash
cd app
npm ci
npm run lint
npm test                 # node:test, no extra framework
npm run test:coverage    # fails under 80% line coverage; currently 98.7% lines / 100% branches
```

### `scripts/system_health.sh`

```bash
scripts/system_health.sh                       # human readable, appends to ./health_log.txt
scripts/system_health.sh --json --disk 70 --cpu 80 --mem 75 --log-file /var/log/system_health/health_log.txt
scripts/system_health.sh --help
echo $?                                        # 0 healthy, 1 warning, 2 critical
```

* Collects CPU (two `/proc/stat` samples 1 s apart), memory (`MemAvailable`-based), disk % for every real mounted filesystem, load average, and the top 5 processes by memory.
* Thresholds via `--cpu/--mem/--disk` (defaults 90/85/80) or `HEALTH_*` env vars. Prints `[WARNING] …` lines. Exit `1` for any breach, `2` if a metric is ≥ 95%, or on invalid input/unsupported OS.
* `--json` output; log rotation by size (default 1 MiB, keeps 5 files). `set -euo pipefail`, input validation, **shellcheck: no findings** (`koalaman/shellcheck:v0.10.0`, also enforced in CI).
* Optional bonus: `HEALTH_WEBHOOK_URL` (env only, never a flag, so it doesn't leak in `ps`) posts a Slack/Discord-compatible message when status ≠ healthy.
* Scheduling: `scripts/systemd/system-health.{service,timer}` (every 5 min, hardened unit) **or** `scripts/systemd/system-health.cron`.

  ```bash
  sudo install -m 0755 scripts/system_health.sh /usr/local/bin/
  sudo cp scripts/systemd/system-health.{service,timer} /etc/systemd/system/
  sudo systemctl daemon-reload && sudo systemctl enable --now system-health.timer
  ```
* Tested on Ubuntu 24.04 in a container: healthy run → exit 0; with thresholds forced to 1% → exit 1 with `[WARNING]` entries and valid JSON; unknown flag → usage + exit 2.
  (It is Linux-only by design — it reads `/proc`; Git-Bash on Windows is not a supported target.)

---

## 3. Terraform / AWS

What it builds (per environment): ECR repo (immutable tags, scan-on-push, keep last 20), CloudWatch log group (retention variable), security group (**only the app port**, no SSH),
IAM role + instance profile (pull from *this* ECR repo, write to *this* log group, SSM core for deploys), and a t3 EC2 instance (AL2023, IMDSv2 required, encrypted gp3 root volume)
whose user-data installs Docker and runs the container with the `awslogs` driver.

```bash
cd terraform

# 0. one-off: create the state bucket (versioned, encrypted, private)
(cd bootstrap && terraform init && terraform apply -var bucket_name=<globally-unique-name>)

# 1. put that bucket name into envs/*.backend.hcl, then per environment:
terraform init -reconfigure -backend-config=envs/staging.backend.hcl
terraform plan  -var-file=envs/staging.tfvars -out=staging.tfplan
terraform apply staging.tfplan

# production uses its own state key and tfvars
terraform init -reconfigure -backend-config=envs/production.backend.hcl
terraform plan -var-file=envs/production.tfvars

# tear down after testing
terraform destroy -var-file=envs/staging.tfvars
```

* **State**: S3 + `use_lockfile = true` (native S3 locking, Terraform ≥ 1.10 — no DynamoDB table to manage). One state key per environment, same code.
* **Environments**: `staging` / `production` differ only through `envs/*.tfvars` (instance size, log retention, ECR force-delete). Every resource is named `pulseops-<env>` and tagged.
* **Least privilege**: `ecr:GetAuthorizationToken` must be `*` (AWS limitation); every other permission is scoped to the repo / log group ARN. No static keys anywhere — the instance uses its role, CI uses OIDC.
* **Verified here**: `terraform fmt -check`, `terraform validate` on both `terraform/` and `terraform/bootstrap/` (Terraform 1.10.3 in Docker).
  **Not done**: `terraform plan/apply` — I had no AWS credentials in this session, so I have no plan output or apply screenshot to include. Don't treat the stack as battle-tested until you've run a plan in your account.
* First `apply` creates an empty ECR repo, so the boot-time deploy is best-effort (`deploy.sh` logs "initial deploy skipped"). The first pipeline run on `main` deploys the real image.

### One-time AWS/GitHub setup for the pipeline
1. Create the GitHub OIDC provider in IAM (`token.actions.githubusercontent.com`) and an IAM role trusted for `repo:<owner>/<repo>:ref:refs/heads/main` / environment `production`.
2. Give the role: `ecr:GetAuthorizationToken`, push permissions on the repo (`ecr:BatchCheckLayerAvailability`, `InitiateLayerUpload`, `UploadLayerPart`, `CompleteLayerUpload`, `PutImage`, `BatchGetImage`), and `ssm:SendCommand`/`ssm:GetCommandInvocation`/`ssm:ListCommandInvocations` limited to the instance and the `AWS-RunShellScript` document.
3. Add the repository **secret** and **variables** listed in the next section.

---

## 4. Kubernetes (kind)

```bash
# cluster with ingress ports mapped to localhost:8081/8443
kind create cluster --config k8s/kind-config.yaml
kubectl apply -f https://kind.sigs.k8s.io/examples/ingress/deploy-ingress-nginx.yaml
# the current upstream manifest no longer pins the controller to the port-mapped node; pin it and bind host ports 80/443:
kubectl -n ingress-nginx patch deploy ingress-nginx-controller --type=json -p='[
  {"op":"add","path":"/spec/template/spec/nodeSelector/ingress-ready","value":"true"},
  {"op":"add","path":"/spec/template/spec/containers/0/ports/0/hostPort","value":80},
  {"op":"add","path":"/spec/template/spec/containers/0/ports/1/hostPort","value":443}]'
# HPA needs metrics-server (kind's kubelet certs are self-signed):
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
kubectl -n kube-system patch deploy metrics-server --type=json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'

# build + load the image (no registry needed)
docker build -t pulseops:1.0.0 --build-arg APP_VERSION=1.0.0 app
kind load docker-image pulseops:1.0.0 --name pulseops

# secret: generated from a git-ignored file, nothing sensitive is committed
cp k8s/secret.env.example k8s/secret.env && $EDITOR k8s/secret.env
kubectl apply -k k8s
kubectl -n pulseops get deploy,pods,svc,ingress,hpa
curl http://pulseops.localtest.me:8081/        # *.localtest.me resolves to 127.0.0.1
# alternative without ingress:  kubectl -n pulseops port-forward svc/pulseops 8080:80
```

What's in `k8s/`: `Deployment` (2 replicas, `RollingUpdate` with `maxUnavailable: 0, maxSurge: 1`, startup/readiness/liveness probes on `/health`, requests 50m/64Mi and limits 250m/128Mi,
`runAsNonRoot`, uid 1000, `readOnlyRootFilesystem`, drop ALL caps, `seccompProfile: RuntimeDefault`, `preStop` sleep so endpoints deregister before SIGTERM), `Service`, `Ingress` (nginx),
`ConfigMap` (non-sensitive config), a `Secret` produced by kustomize's `secretGenerator` from `k8s/secret.env` (git-ignored; the example file documents the keys),
`HorizontalPodAutoscaler` (2–5 replicas at 70% of CPU request), and a `PodDisruptionBudget` (`minAvailable: 1`). The namespace enforces the Pod Security `restricted` profile.
(The app doesn't consume `APP_API_KEY` — it's there to demonstrate the Secret → env wiring.)

**Static validation I ran:** `kubectl kustomize k8s | kubeconform -strict` → `8 resources found: Valid: 8, Invalid: 0`.

### Zero-downtime rolling update and rollback

✅ **Run on a local kind cluster.** `k8s/demo-rollout.sh` builds and loads `pulseops:1.1.0`, starts a probe curling the ingress every 100 ms, performs the update and the rollback below, and fails if the probe saw a single non-200:

```bash
k8s/demo-rollout.sh | tee docs/rollout-demo.txt
```

Real output (also saved in [`docs/rollout-demo.txt`](docs/rollout-demo.txt); the per-poll "Waiting for deployment..." lines are trimmed):

```text
### Build + load v1.1.0
### Start a probe hitting the ingress every 100ms (records any non-200)
### Rolling update 1.0.0 -> 1.1.0
deployment.apps/pulseops patched
deployment.apps/pulseops annotated
deployment "pulseops" successfully rolled out
versions served by 10 requests:
     10 "version":"1.1.0"
deployment.apps/pulseops 
REVISION  CHANGE-CAUSE
4         <none>
7         <none>
8         upgrade to 1.1.0

### Rollback
Warning: resource deployments/pulseops was previously managed with 'kubectl apply'. Rolling back will not update the kubectl.kubernetes.io/last-applied-configuration annotation, which may cause unexpected behavior on future 'kubectl apply' operations. Consider using 'kubectl apply' with your previous configuration file instead.
deployment.apps/pulseops rolled back
deployment "pulseops" successfully rolled out
versions served by 10 requests:
     10 "version":"1.0.0"
### Zero failed requests during update + rollback
```

The commands it runs: `kubectl patch` (image + `APP_VERSION` in one change, so exactly one new revision), `kubectl rollout status`, `kubectl rollout history`, `kubectl rollout undo`.
The script waits ~10 s after each rollout and samples 10 requests, because the old pod keeps serving during its `preStop` drain and a single request right after `rollout status` can still hit it.

Why it is zero-downtime: `maxUnavailable: 0` keeps both old pods until a new pod passes readiness; `preStop: sleep 5` + the 503-on-SIGTERM readiness give the Service time to drop the pod; the app drains in-flight requests; the PDB protects against concurrent node drains.

### How this would change on EKS
| Concern | Local (kind) | EKS |
|---|---|---|
| Ingress | ingress-nginx on a host port | AWS Load Balancer Controller → ALB (`Ingress` with ACM TLS cert, WAF), or ingress-nginx behind an NLB; `external-dns` for DNS |
| Secrets | kustomize secretGenerator from a local file | AWS Secrets Manager / SSM Parameter Store via External Secrets Operator (or CSI driver), KMS-encrypted etcd; nothing in git |
| Images | `kind load` | ECR, immutable tags pinned by digest, Kyverno/Gatekeeper to only admit signed images from our registry |
| Node scaling | single node | Karpenter (or Cluster Autoscaler) + multiple AZs; `topologySpreadConstraints` across zones; HPA scales pods, Karpenter scales nodes |
| Pod AWS access | none | IRSA / EKS Pod Identity — one IAM role per ServiceAccount (replaces the EC2 instance profile) |
| Observability | compose stack | `kube-prometheus-stack` + Loki/Alloy as DaemonSet, or Amazon Managed Prometheus/Grafana |
| Network | open | NetworkPolicies default-deny, private subnets for nodes, VPC endpoints for ECR/S3/Logs |
| Delivery | `kubectl apply -k` | GitOps (Argo CD / Flux), progressive delivery with Argo Rollouts |

---

## 5. CI/CD

### `.github/workflows/pr.yml` — on every pull request
1. **Lint + unit tests + coverage** (`npm run lint`, `npm run test:coverage`; coverage table in the job summary; fails under 80%).
2. **hadolint** (Dockerfile) and **shellcheck** (`scripts/`, severity `style`, i.e. everything).
3. **Build image + Trivy** scan, **fails on CRITICAL** (`ignore-unfixed: true`, so it only blocks on things that can be fixed).
4. `terraform fmt -check` + `validate`, and `kubeconform` on the rendered manifests.

### `.github/workflows/deploy.yml` — on push to `main`
1. Build an amd64 image and Trivy-scan it **before anything is pushed** (CRITICAL fails the pipeline).
2. Build + push **multi-arch** (`linux/amd64`, `linux/arm64`; QEMU + Buildx) to **ECR** with GHA layer caching (`cache-from/to: type=gha`), plus provenance and an SBOM attestation.
3. **Tags**: `<semver>-<sha8>` (e.g. `1.0.0-1a2b3c4d`) and `sha-<sha8>`. Semver comes from `app/package.json`. `latest` is never used; the ECR repo is immutable.
4. **Deploy** (`production` GitHub Environment — add required reviewers there for a manual gate): `aws ssm send-command` runs `/usr/local/bin/deploy.sh <image>` on instances tagged `Project=pulseops, Environment=<env>`.
   `deploy.sh` pulls the image, replaces the container, **smoke-tests `/health` (up to 60 s)** and, if it fails, **restarts the previous image** and exits non-zero, so the job fails *and* production is already back on the old version.

AWS auth is **GitHub OIDC** — no access keys. Concurrency group prevents two deploys racing.

| Kind | Name | Purpose |
|---|---|---|
| Secret | `AWS_ROLE_ARN` | IAM role assumed through OIDC |
| Variable | `AWS_REGION` | e.g. `us-east-1` |
| Variable | `ECR_REPOSITORY` | e.g. `pulseops-production` (Terraform output `ecr_repository_url`, repo part) |
| Variable | `DEPLOY_ENVIRONMENT` | value of the instance's `Environment` tag, e.g. `production` |

No secret is in the repo. `.env`, `k8s/secret.env`, tfstate and tfvars-with-secrets are git-ignored.
⚠️ I could not execute these workflows (no GitHub repo/AWS account in this session). They pass `actionlint`, and each building block (Docker build, hadolint, shellcheck, Trivy-less build, terraform validate, kubeconform) was run locally. When you have a run, add its logs/screenshots here.

---

## Architecture

```mermaid
flowchart LR
  dev[Developer] -->|PR| pr[GitHub Actions: pr.yml<br/>lint · test · hadolint · shellcheck · Trivy · tf validate]
  dev -->|merge to main| cd[GitHub Actions: deploy.yml<br/>build · Trivy gate · multi-arch push]
  cd -->|OIDC, push| ecr[(Amazon ECR<br/>immutable tags)]
  cd -->|OIDC, SSM SendCommand| ssm[AWS SSM]
  ssm --> ec2
  subgraph AWS
    ecr -->|pull via instance profile| ec2[EC2 + Docker<br/>deploy.sh: smoke test + rollback]
    ec2 -->|awslogs driver| cw[(CloudWatch Logs<br/>retention set)]
  end
  tf[Terraform<br/>state: S3 + lockfile] -.provisions.-> AWS
```

```mermaid
flowchart TB
  subgraph k8s[Local Kubernetes - kind]
    ing[Ingress nginx] --> svc[Service] --> pods[Deployment x2-5<br/>HPA on CPU · probes /health]
  end
  subgraph compose[Docker Compose observability]
    app[app :8080] -- /metrics --> prom[Prometheus<br/>15d retention · alert rules]
    ne[Node Exporter<br/>host metrics] --> prom
    cad[cAdvisor<br/>container metrics] --> prom
    app -- stdout JSON --> docker[(Docker json-file logs)]
    docker -- docker.sock discovery --> alloy[Grafana Alloy<br/>parse JSON · label level]
    alloy --> loki[Loki<br/>7d retention]
    prom --> graf[Grafana :3000<br/>provisioned datasources + 3 dashboards]
    loki --> graf
  end
  user((You)) -->|only published port besides app| graf
```

---

## Observability details

All dashboards, datasources and alert rules are code: `monitoring/grafana/provisioning/**`, `monitoring/grafana/dashboards/*.json`
(generated by `monitoring/grafana/tools/generate_dashboards.py`, JSON committed), `monitoring/prometheus/alerts.yml`.

### Dashboards (screenshots taken from my running stack)

| Dashboard | Content |
|---|---|
| **Application** — request rate, error rate/ratio, p50/p95/p99, status codes, Node.js runtime, **Loki logs panel** with a level filter | ![application](docs/img/dashboard-application.png) |
| **Host** — CPU, memory, disk per mountpoint, network, disk I/O, load (Node Exporter) | ![host](docs/img/dashboard-host.png) |
| **Containers** — per-container CPU/memory, memory as % of limit, network (cAdvisor) | ![containers](docs/img/dashboard-containers.png) — see limitation below: empty on my Docker Desktop |

### Retention
* Prometheus: `--storage.tsdb.retention.time=15d` and `--storage.tsdb.retention.size=2GB` (whichever hits first, so a noisy day can't fill the disk).
* Loki: `limits_config.retention_period: 168h` (7 days) with the compactor's `retention_enabled: true` doing the actual deletion; `reject_old_samples` after the same window.

### Log labels and cardinality
Alloy discovers containers through the Docker socket and only keeps compose-managed ones. Labels attached to every stream: `container`, `service`, `project` (all bounded by the number of containers).
For the app's JSON logs Alloy additionally parses the line and promotes **only `level`** (4 values) to a label.
`path`, `method`, `status` and `duration_ms` stay in the log body and are used at query time: `{service="app"} | json | path="/simulate-error" | status >= 500`.
Rationale: Loki indexes label sets, every distinct value combination is a new stream; `path` and `status` are unbounded in practice (scanners, IDs in URLs), so they'd explode the index. `level` gives the cheap "show me errors" filter, which is the most common query.
(Verified: querying `{service="app", level="error"} | json | path="/simulate-error"` through Grafana returns the parsed streams.)

### Alerting rules (`monitoring/prometheus/alerts.yml`)
| Alert | Condition | `for` | Why these numbers |
|---|---|---|---|
| `AppInstanceDown` (critical) | `up{job="app"} == 0` | 1m | Scrape interval is 15 s, so 1 m = 4 consecutive misses: rides out a restart/rolling deploy, still pages quickly for a real outage. |
| `AppHighErrorRate` (critical) | 5xx / all requests over 5 m **> 5%** | 5m | A ratio (not a count) scales with traffic. 5% is well above background noise; 5 m filters single blips and lets a rollback finish. |
| `AppHighLatencyP95` (warning) | p95 > 0.5 s | 10m | The service does almost no work, so 500 ms means something is wrong; 10 m avoids paging on a short GC/CPU burst. Warning, not page. |
| `HostDiskUsageHigh` (warning) | any real filesystem > **80%** | 10m | 80% leaves time to react before 100%; disks fill slowly so 10 m is fine. tmpfs/overlay excluded to avoid noise. |
| `HostHighCpu` (warning) | CPU > 90% | 15m | Sustained saturation only; short bursts are normal. |
| `ContainerMemoryNearLimit` (warning) | working set > **90%** of the container limit | 5m | OOM-kill happens at 100%; 90% for 5 m is early warning for a leak, not a spike. Uses working-set (what the OOM killer looks at), not RSS. |

All six rules load and evaluate without error (checked via the Prometheus rules API). I did not wait out the 5-minute `for` windows to see one actually fire.
Alerts are evaluated by Prometheus and routed by Alertmanager (bonus, see [Bonus features](#bonus-features)); they are also visible in Prometheus/Grafana.

### Walkthrough: "An error spike appears on the Application dashboard. How do you find the cause?"
1. **Confirm and scope it** on the Application dashboard: the *Error rate / ratio* panel shows when the spike started and how big it is. The *Requests by status code* and *Request rate by route* panels
   show *which route* is returning 5xx (e.g. `/simulate-error` or `/`) and whether traffic changed, so you know if it's a load or a code problem. *Latency percentiles* tell you whether it also got slow (timeouts → dependency; instant 500s → code bug).
2. **Drop into the logs without leaving the page**: the Loki panel at the bottom uses the same time range. Set the **Log level** variable to `error`; the panel now shows only the 5xx request logs for the window.
   Click a line to see the parsed fields: `path`, `method`, `status`, `duration_ms`, plus `msg`/`error` for unhandled exceptions. Refine in Explore with
   `{service="app", level="error"} | json | path="/x"` and `sum by (path) (count_over_time({service="app", level="error"} | json [1m]))` to see which path dominates.
3. **Correlate with change and capacity**: did the spike start at a deploy? (the version is in the `/` response and the container logs `server started … version`). Check the *Containers* dashboard
   for memory near the limit or CPU throttling at that moment (an OOM-killed container shows a restart and a gap), and the *Host* dashboard for host-level CPU/disk/network pressure.
4. **Act**: roll back (`deploy.sh` previous image / `kubectl rollout undo`) if it's the release, otherwise fix the failing dependency; confirm the ratio falls back under the 5% alert threshold.

### Security / hygiene of the stack
* Grafana admin user/password come from env (`GRAFANA_ADMIN_USER/PASSWORD`, `.env` is git-ignored). Compose uses `${VAR:?}` so it **refuses to start** without them — no default `admin/admin`.
* Only the app (8080) and Grafana (3000) publish ports. Prometheus, Loki, Alloy, Node Exporter and cAdvisor are on a Compose network declared `internal: true` (no published ports possible, no outbound route). Grafana and the app also join it so they can query/be scraped.
* All images pinned: `prom/prometheus:v2.55.1`, `grafana/grafana:11.4.0`, `grafana/loki:3.3.2`, `grafana/alloy:v1.5.1`, `prom/node-exporter:v1.8.2`, `gcr.io/cadvisor/cadvisor:v0.52.1`.
* **Host access granted, and why:**
  * *Node Exporter*: `pid: host` and `/:/host:ro` with `--path.rootfs=/host`. Needed to read host process/CPU/filesystem data instead of the container's own. Read-only, not privileged, no host network. (On a native Linux host add `,rslave` to also see sub-mounts; Docker Desktop rejects that option.)
  * *cAdvisor*: `privileged: true` plus read-only mounts of `/`, `/sys`, `/var/run`, `/var/lib/docker`, `/dev/disk`, and `/dev/kmsg`. Needed to read cgroup counters and the Docker layer metadata for per-container stats. This is the most powerful container in the stack — it is why it sits on the internal network with no published port. Some kernels allow dropping `privileged` in favour of specific capabilities; I kept it for portability.
  * *Alloy*: `/var/run/docker.sock:ro` for container discovery and log tailing. Even `:ro` on the socket still lets a process call the full Docker API (the flag only protects the socket file), i.e. root-equivalent on the host. Mitigations here: internal network only, pinned image. Better: a socket proxy that only allows `GET /containers`, or reading `/var/lib/docker/containers/*/*-json.log` directly with `loki.source.file`.

---

## Design decisions

* **Alpine-based final image vs distroless.** Distroless/nodejs has no shell and a smaller CVE surface, but it also has no `wget` for `HEALTHCHECK` (you must write the check in Node), and no shell for debugging. Alpine + a hand-copied `node` binary gave the small size with an easily debuggable image and a native healthcheck. If this were more security-sensitive I'd switch to distroless with a Node-based healthcheck script.
* **EC2 vs ECS vs EKS.** The brief asks for a *simple deployment target* and the Free Tier. A single EC2 instance has the fewest moving parts and the cost is predictable. ECS Fargate would remove host patching and give native rolling deploys; EKS is the right answer only for many services/teams. The trade-off accepted: one instance = no HA, and deploys have a few seconds of downtime (stop old → start new). The README describes the next step (ALB + 2 instances/ASG or ECS) under improvements.
* **Deploy through SSM, not SSH.** No inbound port 22, no key pairs, every command is audited in CloudTrail, and it composes with GitHub OIDC (no long-lived credentials anywhere).
* **Rollback logic lives on the host (`deploy.sh`), not in the pipeline.** The host knows the previous image and can restore it instantly even if the pipeline runner dies mid-deploy. The pipeline just reports the non-zero exit.
* **Tagging.** `<semver>-<sha8>` is readable *and* unique; `sha-<sha8>` maps any running container back to a commit; no `latest`. ECR immutability means a tag can never be silently re-pointed, which is what makes "roll back to tag X" trustworthy.
* **Native S3 state locking** instead of DynamoDB (Terraform ≥ 1.10): one fewer resource to provision/secure.
* **Secrets strategy.** Nothing in git. Locally: `.env` / `k8s/secret.env` (git-ignored, with `*.example`). CI: GitHub OIDC (no secrets except a role ARN). AWS: instance profile. Kubernetes on EKS: External Secrets from Secrets Manager.
* **Log labels**: see above — low cardinality, `level` only.
* **Metrics**: `route` label is whitelisted; error counter is separate from the request counter so the error ratio is a cheap query; buckets 5 ms–5 s fit a service whose normal latency is ~1 ms but still show degradation.
* **Dependencies**: only `prom-client` at runtime; tests use the built-in `node:test`; no web framework needed for four routes. Smaller attack surface, smaller image.

## Deployment & rollback strategy

1. A PR must pass lint, tests (≥ 80% coverage), hadolint, shellcheck, the Trivy CRITICAL gate and IaC validation before merge.
2. Merge to `main` → the image is built and **scanned again before push**; only a clean image reaches ECR, with an immutable `version-sha` tag.
3. The `production` environment can require a human approval; then SSM runs `deploy.sh` on the host.
4. `deploy.sh` records the last *healthy* image, starts the new one, smoke-tests `/health` for up to 60 s. **Unhealthy → it restarts the recorded previous image automatically** and the pipeline fails loudly.
5. **Manual rollback** at any time: re-run the deploy workflow on an older commit (its images stay in ECR), or run `aws ssm send-command … deploy.sh <older-image-uri>`. Because tags are immutable this is exactly the bits that ran before.
6. **Kubernetes**: `RollingUpdate` (`maxUnavailable: 0`), readiness-gated; `kubectl rollout undo deployment/pulseops` returns to the previous ReplicaSet (5 revisions kept).
7. **Known gap**: the single EC2 instance has a few seconds of unavailability during container replacement. Fixing this properly means two instances behind an ALB (or ECS) with a rolling deploy.

## Security considerations

* **Secrets**: never committed; compose requires Grafana creds from env; Kubernetes Secret generated from an ignored file; CI uses OIDC. A secret scanner (gitleaks) in CI is on my to-do list.
* **Image supply chain**: pinned bases, multi-stage, minimal runtime, non-root, read-only rootfs, dropped capabilities, Trivy gate on CRITICAL in PRs *and* before push, ECR scan-on-push, SBOM + provenance attestations on the pushed image. Signing with Cosign is not implemented (bonus).
* **IAM**: instance role limited to pull from one repo, write to one log group, and SSM core. CI role should be limited to push to one repo and SSM on tagged instances. No IAM users or static keys.
* **Network**: security group exposes only `8080` (restrict `allowed_ingress_cidrs` — it defaults to `0.0.0.0/0` for the demo), no SSH, egress limited to 443. IMDSv2 enforced, encrypted EBS, TLS is *not* terminated (put an ALB/CloudFront with ACM in front for real traffic).
* **Kubernetes**: Pod Security `restricted` namespace label, non-root, read-only rootfs, no service-account token mounted, dropped capabilities, resource limits, PDB.
* **Observability stack**: see above (internal network, creds from env, privileged components documented).
* **`/simulate-error`** exists only when `ENABLE_CHAOS=true` (default false), and is a 404 otherwise.

## Monthly AWS cost estimate

Single production instance, `us-east-1`, on-demand, 24×7, rough list prices (my estimate from memory of public pricing — verify with the AWS Pricing Calculator):

| Item | Estimate |
|---|---|
| EC2 `t3.small` (2 vCPU, 2 GiB) ≈ $0.0208/h | ≈ $15.20 |
| EBS gp3 12 GB | ≈ $1.00 |
| Public IPv4 address ≈ $0.005/h | ≈ $3.65 |
| CloudWatch Logs (≈ 2 GB ingest + storage at $0.50/GB) | ≈ $1.00 |
| ECR storage (~20 small images, < 2 GB) | ≈ $0.20 |
| S3 state bucket, SSM, data transfer (low) | < $1 |
| **Total (production)** | **≈ $22 / month** |
| Staging (`t3.micro` ≈ $7.60 + the same small items) | ≈ $14 / month |

Real production would add an ALB (≈ $18–25/month) and a second instance for HA (+ ≈ $15), taking it to roughly **$60–70/month**. The Free Tier covers `t3.micro`/`t2.micro` for 12 months on new accounts.
The monitoring stack runs locally in this task; on AWS I'd use Amazon Managed Prometheus/Grafana or a second small instance (+ ≈ $10–15).

## Bonus features

| Bonus | Where | Status |
|---|---|---|
| Alertmanager with Slack/Discord routing | `monitoring/alertmanager/alertmanager.yml`, `alertmanager` service in `docker-compose.monitoring.yml` | Runs in the compose stack (Prometheus lists it as an active alertmanager, target up); webhook delivery not tested. Set `ALERT_WEBHOOK_URL` in `.env` (Slack webhook, or a Discord webhook URL with `/slack` appended). The URL is written to a file at container start, so it is never committed. Critical alerts repeat hourly, others every 4h; `AppInstanceDown` suppresses `AppHighErrorRate`. |
| Alerts from `system_health.sh` to a webhook | `HEALTH_WEBHOOK_URL` env var in `scripts/system_health.sh` | Implemented (URL from environment only; sent only when status is not healthy). |
| Image signing and SBOM | `deploy.yml`: keyless `cosign sign` on the pushed digest, SPDX SBOM artifact, plus buildx provenance/SBOM attestations | Written; runs only once the AWS variables exist. |
| Helm chart with staging/production values | `helm/pulseops/` (`values-staging.yaml`, `values-production.yaml`) | Written; `helm lint`/`template` for both environments run in the PR workflow. Install: `helm upgrade --install pulseops helm/pulseops -n pulseops -f helm/pulseops/values-staging.yaml`. The Secret must already exist (`existingSecret`). |
| Monitoring on Kubernetes | `k8s/monitoring/kube-prometheus-stack-values.yaml`, `servicemonitor.yaml` | Written; install commands are in the file header. Not run. |
| Ansible hardening + health script | `ansible/` (`ansible-playbook -i inventory.ini site.yml`) | Written; `ansible-lint` runs in the PR workflow. Disables SSH passwords/root login (validated with `sshd -t`), fail2ban, unattended upgrades, sysctl hardening, installs the health script and its systemd timer. |
| Tracing (OpenTelemetry + Tempo) | not implemented | Would need app instrumentation and a Tempo service; left out. |

## Known limitations

* **cAdvisor on Docker Desktop with the containerd image store** (`docker info` → `driver-type: io.containerd.snapshotter.v1`) cannot map containers to their read-write layer
  (`failed to identify the read-write layer ID`), so per-container series have no compose-service label and the *Containers* dashboard and the `ContainerMemoryNearLimit` alert have no data **on that setup**.
  I verified the cause in cAdvisor's logs and also tried a newer cAdvisor (0.52.1) — same result. It works on a normal Linux Docker host (and therefore on the EC2 target) and on Docker Desktop with *Settings → General → "Use containerd for pulling and storing images"* disabled — I did **not** test that, to avoid changing your Docker setup and wiping images.
  The panel queries are syntactically valid PromQL (they execute against Prometheus and return an empty result here).
* Terraform plan/apply and GitHub workflow runs were not executed (no AWS account in this session; see top table). The Kubernetes rollout/rollback demo was run on kind ([`docs/rollout-demo.txt`](docs/rollout-demo.txt)).
* Single EC2 instance: no HA, brief interruption during a deploy.
* No TLS on the EC2 endpoint, no distributed tracing (OpenTelemetry/Tempo bonus not implemented).
* Of the bonus items below, only Alertmanager was run (it starts, Prometheus reports it as an active alertmanager and its scrape target is up; no real webhook was configured, so no notification was delivered). Helm, Ansible, Cosign/SBOM and kube-prometheus-stack were written and YAML-checked but **not executed**: Helm, Ansible and an AWS account were not available.

## What I would improve with more time

1. Run everything for real and attach evidence: `terraform plan/apply` output, a successful and a failed (auto-rolled-back) pipeline run.
2. ALB + 2 instances in an ASG (or ECS Fargate) for real zero-downtime, HA deploys; TLS via ACM; WAF.
3. SLO-based burn-rate alerts instead of simple thresholds; a runbook link in every alert annotation; test the Alertmanager Slack/Discord route end to end with a real webhook.
4. Pin images by **digest** and keep them fresh with Renovate/Dependabot; Cosign signing + verification at admission; gitleaks + `terraform` security scanning (tfsec/checkov) in the PR pipeline.
5. Replace the Docker-socket mount with a read-only socket proxy or file-based log collection; evaluate rootless/capability-limited cAdvisor.
6. Helm chart (staging/production values), kube-prometheus-stack on the cluster, OpenTelemetry tracing + Tempo, trace-ID in logs.
7. Terraform: dedicated VPC module with private subnets + VPC endpoints, `terraform plan` posted on PRs, Terratest/`terraform test`.
8. Integration test in CI that boots the compose stack and checks `/health` + `/metrics` + that Prometheus targets are up.
9. Ansible playbook for host hardening (and to deploy `system_health.sh` + timer).

## Note on AI tool usage

I used an AI coding assistant (Claude Code) to generate most of the files in this repository from the assessment brief, and then ran and fixed things based on real results — for example the image-size problem (a later-layer `rm -rf` doesn't shrink an image), the `rslave` mount that Docker Desktop rejects, the cAdvisor/containerd limitation, and a broken job output in the deploy workflow found during review.
I'm responsible for being able to explain every piece; anything above marked ⚠️ is something I have *not* run and would run before relying on it.
