# Architecture

`items-api` is an Express API that stores items in PostgreSQL. It runs on a local Kubernetes cluster (kind) created by Terraform, is delivered by GitHub Actions and is watched by Prometheus, Grafana, Alertmanager and Loki. The names used below are the ones in the **Conventions** section of the `README.md`.


## Runtime

![Runtime architecture of items-api on the kind cluster devops](images/architecture-runtime.png)

A request goes through the Service `items-api`, which spreads it over the ready pods. Each pod reaches PostgreSQL through the Service `postgres`. A pod only receives traffic once `/ready` answers, that is once the database answers, so a pod that cannot reach the database is taken out of the Service instead of returning errors.

## Delivery

![Delivery pipeline of items-api, from pull request to the kind cluster devops](images/architecture-delivery.png)

| Event | Result |
|---|---|
| PR opened or updated | CI runs and the preview environment `pr-<number>` is created or updated |
| PR closed | The preview environment is destroyed |
| Merge into `develop` | Nothing runs again: the PR already ran CI. The PR is closed, so its preview environment is destroyed |
| Merge into `main` | The image is pushed to GHCR with the commit SHA, deployed to `prod` and smoke tested |

## Components

### Express API (`items-api`)

Serves `/items`, the probes `/health` and `/ready`, and `/metrics`. It creates the `items` table itself, so a new environment needs no migration step. It handles `SIGTERM` to finish the requests in progress before it stops. Node.js 22 and Express keep the app small, so the project can focus on how it is built and operated.

### Container image

A multi-stage `Dockerfile` on `node:22.24.0-alpine3.25`: production dependencies only, npm removed, running as uid 1000. Small and without a shell tool chain, it gives Trivy little to report and runs under the restricted security settings of the Deployment (non-root, read-only root file system, no capabilities).

### PostgreSQL

A StatefulSet with one replica, image `postgres:16.16-alpine`, and a 1 Gi volume per pod from `volumeClaimTemplates`, so the data survives a pod restart. The headless Service `postgres` gives it a stable DNS name. The password comes from the Secret `postgres-secret`, which is never in Git. PostgreSQL is a standard relational database and runs in the cluster, so each environment, previews included, gets its own database.

### Kubernetes manifests (Kustomize)

`k8s/base` holds the Deployment, Services, ConfigMap and StatefulSet. `k8s/overlays/dev` and `k8s/overlays/prod` only change the namespace, the number of replicas and the image tag. Kustomize is built into `kubectl`, so there is no template language and no extra tool. The Deployment uses a rolling update with `maxUnavailable: 0` and a `preStop` pause, so a new version is rolled out without dropping requests, and `kubectl rollout undo` brings the previous one back.

### kind cluster

A cluster with one control-plane node and one worker, running in Docker on a team PC. It is free, starts in a minute and behaves like a real cluster for everything the project uses. The Services are `ClusterIP`, so they are reached with `kubectl port-forward`.

### Terraform

`infra/` creates the cluster `devops` and the namespaces `dev`, `prod` and `monitoring`, so the whole platform can be rebuilt from scratch with one `terraform apply`. `infra/preview` creates the namespace `pr-<number>` and its `postgres-secret` with a random password, one Terraform workspace per PR, with the state kept as a Secret in the cluster. Terraform was chosen because the same tool describes the cluster and what runs in it, and shows a plan before every change.

### GitHub Actions

`ci.yml` lints, tests and scans the code and the image with Trivy on every PR, then on `main` pushes the image and deploys it to `prod`. `terraform.yml` checks every change to `infra/`. `preview.yml` creates and destroys the preview environments. GitHub Actions comes with the repository, so there is no CI server to run.

### Self-hosted runner

The kind cluster only exists on a team PC, which GitHub-hosted runners cannot reach. A GitHub runner on that PC, with the labels `self-hosted` and `kind`, runs the jobs that talk to the cluster (preview and deploy). The other jobs stay on `ubuntu-latest`.

### GitHub Container Registry (GHCR)

Stores the images built on `main`, tagged with the full commit SHA, so each deployment points to an exact version and a rollback reuses an image that already exists. GHCR uses the same accounts and permissions as the repository. The cluster pulls from it with the Secret `ghcr-secret`. Preview images are not pushed: they are built on the runner and loaded into kind with `kind load`.

### Prometheus

Installed with the Helm chart `kube-prometheus-stack` (release `monitoring`, version pinned in the `README.md`). It scrapes `/metrics` on the `items-api` pods in `dev` and `prod` through the ServiceMonitor `items-api`, and evaluates the alert rules of the PrometheusRule `items-api-alerts`. It is the standard for Kubernetes metrics, and the chart installs Grafana and Alertmanager with it.

### Alertmanager

Comes with `kube-prometheus-stack`. It receives the alerts that fire (`ItemsApiHighErrorRate`, `ItemsApiHighLatency`, `ItemsApiUnavailable`), groups them and sends them on. Each alert links to its section in `docs/runbook.md`.

### Grafana

Comes with `kube-prometheus-stack`. The dashboard `Items API` is stored in `monitoring/dashboards/` and loaded from a ConfigMap, so a fresh install needs no manual import. It shows traffic, errors, latency and the error budget of the SLOs in `docs/slo.md`, and reads the logs from Loki.

### Loki

Helm release `loki` in the namespace `monitoring`. The app writes one JSON line per request on stdout, with `level`, `method`, `path`, `status` and `duration_ms`. Grafana Alloy (Helm release `alloy`) reads these lines from the pods in `dev`, `prod` and `pr-<number>` through the Kubernetes API and sends them to Loki, and Grafana queries them with LogQL. Loki indexes only the labels, not the full text, so it stays light enough for a kind cluster, and it shares Grafana with the metrics.
