# ST2DCE DevOps project

- **GitHub repository:** https://github.com/IvanGrandi/ST2DCE-devops-project
- **Video demo:** [OneDrive](https://1drv.ms/v/c/e15829d2931eea26/IQDgYp7Xk0iRSasH1ojUTEUtAQ81rfONSBrD4l7rI32lAT4?e=4HQeiH) (if it does not open: [Google Drive](https://drive.google.com/file/d/132K4kGq7oWOlTym8HxB7Cx3x-Z6J0Tzj/view?usp=sharing))

An Express API that stores items in PostgreSQL, built and operated with a full DevOps toolchain: CI/CD with GitHub Actions, containers, Kubernetes, Terraform, Prometheus, Grafana and Loki.

## Team

- Ivan Grandi
- Christopher Dubois
- Antoine Cortial

## Contributions

**Ivan Grandi** set up the repository from the labs, with the branch protection and the Git workflow, and contributed on the development of the delivery chain: the CI pipeline (lint, unit tests, Trivy scans of the code and the image, push to GHCR tagged with the commit SHA), the Terraform code for the kind cluster and its namespaces with the workflow that runs `validate` and `plan`, and the deploy job that updates `prod` from the self-hosted runner, runs a smoke test and rolls back on failure. He installed Prometheus and Grafana, wrote the ServiceMonitor and built the `Items API` dashboard. During the incident he was the responder: he found the cause with the runbook and Loki, rolled back, fixed the bug through a pull request and wrote the incident timeline.

**Christopher Dubois** wrote the Kubernetes manifests with Kustomize: the API Deployment with its probes, resources and rolling update, the Services, the ConfigMap, the PostgreSQL StatefulSet and the `dev` and `prod` overlays. He built the ephemeral environment created for each pull request and destroyed when it closes (Terraform in `infra/preview` and the `preview.yml` workflow). On the observability side he wrote the Prometheus alert rules, the SLOs with the error budget panel, and the runbook. He drew the architecture diagrams. For the incident he injected the fault through a normal pull request and wrote the blameless postmortem.

**Antoine Cortial** connected the API to PostgreSQL: the `/items` routes, the database layer, the JSON logger and the first database schema. He wrote the first Dockerfiles, the Docker Compose stack and the `.dockerignore`. He set up the centralized logs with Loki and Grafana Alloy and documented the LogQL queries.

## GenAI usage

We used Claude (Anthropic), mostly through Claude Code, as an assistant during the project:

- Styling: rewording and shortening the documentation, fixing grammar and spelling.
- Debugging: reading errors from the pipeline, Kubernetes, Helm and Terraform and finding their cause.
- Suggestions: comparing tools and design options before choosing one.
- Code review: checking our changes before merging them.

## Architecture

![Runtime architecture of items-api on the kind cluster devops](docs/images/architecture-runtime.png)

![Delivery pipeline of items-api, from pull request to the kind cluster devops](docs/images/architecture-delivery.png)

Terraform creates a local Kubernetes cluster (kind) with the namespaces `dev`, `prod` and `monitoring`. GitHub Actions tests and scans every pull request, creates a preview environment `pr-<number>` for it, and on `main` pushes the image to GHCR and deploys it to `prod` through a self-hosted runner. Prometheus, Grafana, Alertmanager and Loki watch the API. Each component is described in [docs/architecture.md](docs/architecture.md).

## Prerequisites

| Tool | Version tested | Needed for |
|---|---|---|
| Git and Git Bash | 2.51 | All commands are bash: on Windows, run them in Git Bash, not PowerShell (`openssl` comes with Git Bash) |
| Node.js | 22 | Running the API without Docker |
| Docker (Docker Desktop on Windows) | 28.5 | Docker Compose, image builds, kind |
| kind | 0.33 | The Kubernetes cluster |
| Terraform | 1.17 (at least 1.6) | The cluster, the namespaces and the preview environments |
| kubectl | 1.34 | Deploying and checking the app |
| Helm | 4.3 | The monitoring and logs stacks |

The cluster with the monitoring and logs stacks uses about 3 GB of memory: give Docker at least 4 GB.

## Run locally

### With Node.js (API only)

Requires Node.js 22.

```bash
npm ci
npx eslint .
npm test
npm start
```

The API listens on http://localhost:3000:

```bash
curl http://localhost:3000/
curl http://localhost:3000/health
curl http://localhost:3000/metrics
```

### With Docker Compose (API + PostgreSQL)

Requires Docker. Create `.env` from the template and set a password (the file is gitignored):

```bash
cp .env.example .env
docker compose up --build -d
docker compose ps
```

Check the API:

```bash
curl localhost:3000/health
curl localhost:3000/ready
curl localhost:3000/items
curl -X POST localhost:3000/items -H "Content-Type: application/json" -d '{"name":"pen"}'
curl localhost:3000/metrics
```

Useful commands:

```bash
docker compose logs -f api
docker compose exec db psql -U items -d items
docker compose up --build -d
docker compose down
docker compose down -v
```

## Run on Kubernetes

Requires Docker, kind, Terraform, kubectl and Helm (see [Prerequisites](#prerequisites)). Commands run from the repository root. They are bash commands: on Windows, run them in Git Bash, not PowerShell.

### Create the cluster

Terraform creates the kind cluster `devops` (1 control plane, 1 worker by default) and the namespaces `dev`, `prod` and `monitoring`. The state is local and gitignored: the cluster only exists on this machine.

```bash
cd infra
terraform init
terraform apply
cd ..
kubectl config use-context kind-devops
kubectl get nodes
```

To change the defaults, copy `infra/terraform.tfvars.example` to `infra/terraform.tfvars` and edit it.

### Deploy the app to `dev` by hand

The `dev` overlay uses the image tag `local`, so the image is built here and loaded into kind instead of pulled from GHCR. The database password lives only in the Secret `postgres-secret`, created by command and never committed:

```bash
docker build -t ghcr.io/ivangrandi/st2dce-devops-project:local .
kind load docker-image ghcr.io/ivangrandi/st2dce-devops-project:local --name devops

PG_PASSWORD=$(openssl rand -base64 24) && \
  kubectl -n dev create secret generic postgres-secret --from-literal=password="$PG_PASSWORD"

kubectl apply -k k8s/overlays/dev
kubectl -n dev rollout status deployment/items-api --timeout=180s
kubectl -n dev get pods
```

Create the Secret only once, before the first `apply`: PostgreSQL saves the password in its volume the first time it starts and ignores later changes, so a new Secret makes the API fail with `password authentication failed`. To change the password, delete the volume too, then restart the pods:

```bash
kubectl -n dev delete statefulset postgres
kubectl -n dev delete pvc data-postgres-0
kubectl apply -k k8s/overlays/dev
kubectl -n dev rollout restart deployment/items-api
```

The warning about the missing `ghcr-secret` is expected in `dev`: the image is already in the cluster. Check the API:

```bash
kubectl -n dev port-forward svc/items-api 8080:80
curl localhost:8080/ready
curl localhost:8080/items
```

After a code change, rebuild, load the image again and run `kubectl -n dev rollout restart deployment/items-api`.

### Deploy to `prod`

`prod` is deployed by the pipeline only: every merge into `main` runs the `deploy` job on the self-hosted runner (label `kind`), which creates `postgres-secret` and `ghcr-secret` from the repository secrets `POSTGRES_PASSWORD` and `GHCR_TOKEN`, sets the image to the commit SHA, waits for the rollout, runs a smoke test and rolls back if it fails. Each revision records its commit:

```bash
kubectl -n prod rollout history deployment/items-api
```

To set up `prod` on a new machine, once, after creating the cluster:

1. In the repository settings (Secrets and variables → Actions), add `POSTGRES_PASSWORD` (a new strong password) and `GHCR_TOKEN` (a classic personal access token with only `read:packages`: GHCR refuses fine-grained tokens).
2. In Settings → Actions → Runners, add a self-hosted runner on the machine that runs the cluster, with the label `kind`.
3. Start it from your own session with `./run.cmd` (Windows) or `./run.sh`, not as a service: it needs your `~/.kube/config` and Docker. Jobs wait in the queue while it is off.

The next merge into `main` deploys `prod`.

### Destroy

```bash
cd infra
terraform destroy
cd ..
```

## Hybrid and multi-cloud

Most of the design already works on any Kubernetes cluster: the image is in a registry every cluster can pull from, the manifests are plain Kustomize with nothing specific to kind, and the app gets its database settings from environment variables. Running it on several clouds, or on a cloud and on premises, changes these parts:

| Layer | Today | Hybrid or multi-cloud |
|---|---|---|
| Clusters | One kind cluster from `infra/` | One Terraform root per cluster: a managed cluster (EKS, GKE or AKS) replaces `kind_cluster`, the namespaces stay the same. A kind or on-premises cluster can keep `dev` and the previews while `prod` runs in the cloud |
| Terraform state | Local file | A remote backend with locking (S3, GCS or Azure Blob), so the pipeline and the team share it |
| Deployment | `deploy` job on a self-hosted runner | The same job runs once per cluster (a matrix over the kube contexts) with cloud credentials from OIDC, and deploys the same image SHA everywhere. A GitOps tool (Argo CD, Flux) in each cluster can replace it |
| Configuration | Overlays `dev` and `prod` | One overlay per cluster for what differs: replicas, storage class, Ingress or load balancer |
| Traffic | `kubectl port-forward` | An Ingress per cluster behind a global DNS or load balancer with health checks, which sends users to a healthy cluster |
| Database | One PostgreSQL StatefulSet per namespace | The hardest part: a managed database (RDS, Cloud SQL) with a replica in the second cloud, or one primary reached over a VPN. Only the `PG*` settings and the Secret change |
| Secrets | Created by command | A secrets manager (Vault or the cloud's) synced into each cluster, for example with External Secrets |
| Observability | One Prometheus and one Loki | One Prometheus and one Alloy per cluster with a `cluster` label, sending to a shared store (Thanos or Mimir, one Loki), so the same dashboard and alerts cover every cluster |

## Conventions

Everyone uses these names, so each part of the project can be built in parallel. To change one, open a PR and tell the team.

### Application and database

| Item | Value |
|---|---|
| Application | Express API on Node.js 22, name `items-api`, port `3000` |
| Database | PostgreSQL, image `postgres:16.16-alpine` |
| Database name and user | `items` |

```sql
CREATE TABLE IF NOT EXISTS items (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
```

| Endpoint | Purpose |
|---|---|
| `GET /` | App name and status |
| `GET /health` | Liveness: the process is up (does not check the database) |
| `GET /ready` | Readiness: the database answers |
| `GET /metrics` | Prometheus metrics |
| `GET /items`, `POST /items` | List and create items (body `{"name": "..."}`) |
| `GET /items/:id`, `DELETE /items/:id` | Read and delete one item |
| `GET /slow`, `GET /error` | Test endpoints for the latency and error rate alerts |

The app reads the database settings from `PGHOST` (`postgres`), `PGPORT` (`5432`), `PGDATABASE` (`items`), `PGUSER` (`items`) and `PGPASSWORD`. The password comes from the Secret `postgres-secret` (key `password`) and is never written in a committed file.

### Image and Kubernetes

| Item | Value |
|---|---|
| Image | `ghcr.io/ivangrandi/st2dce-devops-project`, tagged with the full commit SHA |
| Namespaces | `dev`, `prod`, `pr-<number>` (ephemeral), `monitoring` |
| API Deployment and Service | `items-api`, label `app: items-api`, Service port `80` named `http`, target port `3000` |
| ConfigMap | `items-api-config` |
| PostgreSQL | StatefulSet and Service `postgres`, label `app: postgres`, port `5432` |
| GHCR pull secret | `ghcr-secret` |

### Monitoring

| Item | Value |
|---|---|
| Prometheus stack | Helm release `monitoring` (`kube-prometheus-stack`) in namespace `monitoring` |
| ServiceMonitor and PrometheusRule label | `release: monitoring` |
| Loki | Helm release `loki` in namespace `monitoring` |
| Log collector | Helm release `alloy` (Grafana Alloy) in namespace `monitoring` |
| Metrics | `http_requests_total` (`method`, `route`, `status`), `http_request_duration_seconds` (`method`, `route`) |

`route` is the route pattern (`/items/:id`), never the real URL, so IDs never become labels. Unknown URLs use `route="unmatched"`.

Logs are one JSON line per request on stdout, with `level` set to `error` for every 5xx:

```json
{"timestamp":"2026-12-05T10:00:00.000Z","level":"info","msg":"request completed","method":"GET","path":"/items","status":200,"duration_ms":12}
```

### Git workflow

- `main`: stable version, only receives PRs from `develop`.
- `develop`: integration branch. Every `feat/<area>-<topic>` or `fix/<topic>` branch starts from it and goes back to it through a PR.
- Every PR needs one approval from another member. Each person pushes their own work.
- Commit messages follow Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `ci:`, `chore:`.
- Never commit a secret (password, token, kubeconfig). If it happens, tell the team: the secret must be changed, deleting the file is not enough.

### Deployment flow

| Event | Result |
|---|---|
| PR opened or updated | CI runs (lint, tests, Trivy) and an ephemeral environment `pr-<number>` is created |
| PR closed | The ephemeral environment is destroyed |
| Merge into `develop` | CI runs again (lint, tests, Trivy). No image is published |
| Merge into `main` | Image pushed to GHCR with the commit SHA, deployed to `prod` and smoke tested |

### Repository structure

| Path | Content |
|---|---|
| `src/`, `tests/` | API code and tests |
| `Dockerfile`, `docker-compose.yml` | Container image and local stack |
| `k8s/` | Kubernetes manifests (Kustomize) |
| `.github/workflows/` | CI/CD pipelines |
| `infra/` | Terraform: cluster, namespaces, ephemeral environments |
| `monitoring/` | Prometheus, Grafana dashboards, Loki, alert rules |
| `docs/` | Architecture, SLO, runbook, incident timeline, postmortem |

## Preview environment per pull request

`.github/workflows/preview.yml` runs on the self-hosted runner. When a PR is opened or updated, it creates the namespace `pr-<number>` and its `postgres-secret` with Terraform (`infra/preview`, one workspace per PR), deploys the PR image and runs a smoke test. When the PR is closed, it destroys the environment. The Terraform state is a Secret in the cluster (`tfstate-pr-<number>-preview` in `default`), so an environment created by the workflow can be destroyed by hand, and the other way round.

To do the same by hand from the repository root (needs the `devops` cluster from `infra/`, Terraform, Docker, kind and kubectl):

```bash
PR=42
NS=pr-$PR
IMAGE=ghcr.io/ivangrandi/st2dce-devops-project
TAG=$(git rev-parse HEAD)

# Create: namespace and Secret, image, deployment
cd infra/preview
terraform init -backend-config="config_context=kind-devops"
terraform workspace select -or-create $NS
terraform apply -var pr_number=$PR -var kube_context=kind-devops
cd ../..
docker build --label preview-pr=$PR -t $IMAGE:$TAG .
kind load docker-image $IMAGE:$TAG --name devops
mkdir -p k8s/overlays/$NS
cat > k8s/overlays/$NS/kustomization.yaml <<EOF
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: $NS
resources:
  - ../dev
images:
  - name: $IMAGE
    newTag: $TAG
EOF
kubectl --context kind-devops apply -k k8s/overlays/$NS
kubectl --context kind-devops -n $NS rollout status deployment/items-api --timeout=180s
kubectl --context kind-devops -n $NS port-forward svc/items-api 8080:80

# Destroy: deleting the namespace removes everything in it, volume included
cd infra/preview
terraform workspace select $NS
terraform destroy -var pr_number=$PR -var kube_context=kind-devops
terraform workspace select default
terraform workspace delete $NS
cd ../..
rm -rf k8s/overlays/$NS
docker image prune -af --filter label=preview-pr=$PR
```

## Monitoring

Prometheus, Grafana and Alertmanager come from the Helm chart `kube-prometheus-stack`, pinned to version `94.5.0` so a rebuild installs the same thing. Prometheus scrapes the `items-api` pods in `dev` and `prod` through `monitoring/servicemonitor.yaml`. The Grafana dashboard `Items API` lives in `monitoring/dashboards/` and is loaded automatically from a ConfigMap, so a fresh install needs no manual import. Grafana also gets a `Loki` data source for the logs (see [Logs](#logs)).

From the repository root (needs the `devops` cluster from `infra/`, Helm and kubectl):

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update

# Grafana admin login, generated and kept only in the cluster (must exist before the install)
kubectl -n monitoring create secret generic grafana-admin \
  --from-literal=admin-user=admin \
  --from-literal=admin-password="$(openssl rand -base64 24)"

helm upgrade --install monitoring prometheus-community/kube-prometheus-stack \
  -n monitoring -f monitoring/values.yaml --version 94.5.0 --wait --timeout 10m
kubectl apply -f monitoring/servicemonitor.yaml
kubectl apply -f monitoring/alerts.yaml
kubectl apply -k monitoring/dashboards
```

Open the UIs:

```bash
kubectl -n monitoring port-forward svc/monitoring-grafana 3001:80
kubectl -n monitoring port-forward svc/monitoring-kube-prometheus-prometheus 9090:9090
kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d
```

To remove the stack: `helm uninstall monitoring -n monitoring`. The ServiceMonitor, the PrometheusRule, the dashboard ConfigMap and the `grafana-admin` Secret are not part of the release and stay until the cluster is destroyed.

## Logs

Grafana Alloy reads the logs of the pods in `dev`, `prod` and `pr-<number>` through the Kubernetes API and pushes them to Loki. Loki runs as a single pod and keeps 48 hours of logs. Grafana reads them through the `Loki` data source declared in `monitoring/values.yaml`, so install the monitoring stack first. The LogQL queries and how to make each one return results are in [docs/logging.md](docs/logging.md).

The Loki chart comes from the `grafana-community` repository, where the open source chart moved in March 2026. Since its version 20 it rejects unknown values, so a misspelt key fails the install. Alloy replaces Promtail, which reached end of life in March 2026.

From the repository root, after the monitoring stack (needs the `devops` cluster from `infra/`, Helm and kubectl):

```bash
helm repo add grafana-community https://grafana-community.github.io/helm-charts
helm repo add grafana https://grafana.github.io/helm-charts
helm repo update

helm upgrade --install loki grafana-community/loki \
  -n monitoring -f monitoring/loki-values.yaml --version 21.6.7 --wait --timeout 10m
helm upgrade --install alloy grafana/alloy \
  -n monitoring -f monitoring/alloy-values.yaml --version 1.16.1 --wait --timeout 5m
```

If the monitoring stack was installed before the `Loki` data source was added to `monitoring/values.yaml`, run its `helm upgrade --install monitoring ...` command again.

To remove the logs stack (the Loki volume is kept after an uninstall, so delete it too):

```bash
helm uninstall alloy -n monitoring
helm uninstall loki -n monitoring
kubectl -n monitoring delete pvc -l app.kubernetes.io/instance=loki
```
