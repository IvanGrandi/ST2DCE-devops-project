# Centralized logs

Every `items-api` pod writes one JSON line per request on stdout (see "Conventions" in the README). Grafana Alloy collects these lines, and those of PostgreSQL, from the application namespaces and pushes them to Loki. Grafana queries Loki with LogQL next to the Prometheus metrics, so the log lines behind a spike on the dashboard are one query away.

```mermaid
flowchart LR
  subgraph apps["namespaces dev, prod, pr-*"]
    api["items-api pods<br/>JSON lines on stdout"]
    pg["postgres pod<br/>plain text"]
  end
  subgraph mon["namespace monitoring"]
    alloy["Grafana Alloy<br/>1 pod"]
    loki[("Loki<br/>1 pod, 48 h of logs")]
    graf["Grafana<br/>data source Loki"]
  end
  api -->|"read through the Kubernetes API"| alloy
  pg --> alloy
  alloy -->|"push"| loki
  graf -->|"LogQL"| loki
```

## Components

| Component | Role | Configuration |
|---|---|---|
| Grafana Alloy | One pod. Finds the pods of `dev`, `prod` and `pr-<number>`, follows their logs through the Kubernetes API and pushes them to Loki. | Helm release `alloy`, `monitoring/alloy-values.yaml` |
| Loki | Stores the logs and answers LogQL queries. One pod (Monolithic mode), data on a 5 Gi volume, 48 h retention like Prometheus. | Helm release `loki`, `monitoring/loki-values.yaml` |
| Grafana data source | `Loki` (uid `loki`), URL `http://loki.monitoring.svc.cluster.local:3100` | `grafana.additionalDataSources` in `monitoring/values.yaml` |

The install and removal commands are in the [Logs section of the README](../README.md#logs).

### Design choices

- **Alloy rather than Promtail.** Promtail reached end of life on 2 March 2026 and gets no more fixes. Alloy is its replacement.
- **Logs read through the Kubernetes API** (`loki.source.kubernetes`). Alloy needs no DaemonSet, no root user and no access to the nodes' disks, and one small pod covers the whole cluster. On a large cluster, a DaemonSet reading `/var/log/pods` (`loki.source.file`) puts less load on the kubelets.
- **Few labels.** Only `namespace`, `app`, `pod` and `container` become Loki labels, because each combination of label values is a separate stream in Loki's index. The JSON fields (`level`, `status`, `path`, `duration_ms`...) are read at query time with `| json`. Turning `path` or `status` into labels would multiply the streams.
- **A small Loki.** One pod, without the memcached caches (the chunks cache alone requests about 10 GiB of memory by default), the nginx gateway or the canary. This is enough for a few lines per second and fits in 512 MiB.
- **Only the application namespaces.** The logs of `monitoring` and `kube-system` are left out to save memory. To add a namespace, extend the `keep` rule in `monitoring/alloy-values.yaml`.

## Labels and fields

| Label | Example | Comes from |
|---|---|---|
| `namespace` | `dev` | namespace of the pod |
| `app` | `items-api`, `postgres` | pod label `app` |
| `pod` | `items-api-6d8f9c7b5-x2kqp` | pod name |
| `container` | `items-api` | container name |

Loki also adds `service_name`, copied from `app`.

The API's lines are JSON, so `| json` turns their fields into labels at query time:

| Line | Fields |
|---|---|
| Every request | `level` (`info`, or `error` for a 5xx), `msg="request completed"`, `method`, `path`, `status`, `duration_ms` |
| Error caught by Express | `level="error"`, `msg="unhandled error"`, `error`, `stack`, `path` |
| Readiness probe that cannot reach the database | `level="warn"`, `msg="readiness check failed"`, `error` |
| Idle database connection that breaks | `level="error"`, `msg="idle database client error"`, `error` |

`path` is the real URL (`/items/42`), not the route pattern of the Prometheus metrics (`/items/:id`).

The PostgreSQL lines are plain text, so they are searched with line filters (`|=`, `|~`) instead of `| json`.

## Check the pipeline

1. Both pods are running:

   ```bash
   kubectl -n monitoring get pods -l app.kubernetes.io/instance=loki    # loki-0     Running
   kubectl -n monitoring get pods -l app.kubernetes.io/instance=alloy   # alloy-...  Running
   ```

2. Loki answers and has received labels:

   ```bash
   kubectl -n monitoring port-forward svc/loki 3100:3100
   # in a second terminal
   curl -s localhost:3100/ready                          # ready
   curl -s localhost:3100/loki/api/v1/labels             # app, container, namespace, pod, service_name
   curl -s localhost:3100/loki/api/v1/label/app/values   # items-api, postgres
   ```

3. Alloy follows the containers. Its UI lists one target per container under `loki.source.kubernetes.pods`, with the labels above:

   ```bash
   kubectl -n monitoring port-forward deploy/alloy 12345:12345   # then open http://localhost:12345
   ```

4. Grafana sees Loki. Open Grafana (see the Monitoring section of the README), go to **Connections > Data sources > Loki** and click **Test**. Then open **Explore**, pick the **Loki** data source, switch the editor to **Code** and run:

   ```logql
   {namespace="dev", app="items-api"}
   ```

   Each line shows the labels `namespace`, `app`, `pod` and `container`, and its JSON fields.

## Queries

The queries look at `dev`. Use `namespace="prod"` for production, or `namespace=~"dev|prod"` for both. The next section shows how to produce the lines each query needs.

### 1. All errors of the API

Answers: what went wrong in the API, on which pod, with which message?

```logql
{namespace="dev", app="items-api"} | json | level="error"
```

Returns every request that ended in a 5xx and every error caught by Express, with its message and stack.

### 2. Server errors per path

Answers: which URLs fail, and how often?

```logql
sum by (path) (
  count_over_time({namespace="dev", app="items-api"} | json | __error__="" | status >= 500 [5m])
)
```

Number of 5xx per path over sliding 5-minute windows. The error-rate alert says that errors went up; this query says where. `__error__=""` skips the rare lines that are not JSON (a Node.js warning, for example), which would otherwise make a metric query fail.

### 3. Slow requests

Answers: which requests took more than one second?

```logql
{namespace="dev", app="items-api"} | json | __error__="" | duration_ms > 1000
```

Returns the slow requests with their path, status and pod. It explains what the latency alert measures.

### 4. Database connection errors

Answers: can the API reach PostgreSQL, and if not, why?

```logql
{namespace="dev", app="items-api"}
  |~ "ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout|Connection terminated|terminating connection|password authentication failed|the database system is"
  | json
  | level=~"warn|error"
  | line_format "{{.pod}} {{.msg}}: {{.error}}"
```

While the database is unreachable, every API pod logs `readiness check failed` every 5 seconds (the readiness probe), and each request that needs the database logs `unhandled error`. The `error` field gives the cause:

| `error` contains | Likely cause | First check |
|---|---|---|
| `ECONNREFUSED` | the PostgreSQL pod is not running | `kubectl -n <namespace> get pods -l app=postgres` |
| `ENOTFOUND`, `EAI_AGAIN` | the `postgres` Service or the DNS is missing | `kubectl -n <namespace> get svc postgres` |
| `timeout`, `Connection terminated` | PostgreSQL is overloaded or the network is slow | events and resources of the PostgreSQL pod |
| `password authentication failed` | wrong password in `postgres-secret` | the Secret against the database password |
| `the database system is starting up` | PostgreSQL is restarting | wait, then check again |

To count these errors per pod, for a panel or a quick check:

```logql
sum by (pod) (count_over_time({namespace="dev", app="items-api"} |~ "ECONNREFUSED|ENOTFOUND|EAI_AGAIN|timeout|Connection terminated|terminating connection|password authentication failed|the database system is" [5m]))
```

### 5. Real traffic per route

Answers: what do users call, once the probes and the Prometheus scrapes are left out?

```logql
sum by (method, path) (
  count_over_time({namespace="dev", app="items-api"} | json | __error__="" | msg="request completed" | path!~"/health|/ready|/metrics" [5m])
)
```

Without the `path!~` filter, most lines come from the Kubernetes probes (`/health` every 10 s and `/ready` every 5 s, per pod) and from Prometheus (`/metrics`).

### 6. PostgreSQL errors

Answers: what does the database itself report?

```logql
{namespace="dev", app="postgres"} |~ "FATAL|ERROR|PANIC"
```

Shows wrong passwords, rejected connections and shutdowns. These lines stay in Loki after the pod is gone, when `kubectl logs` can no longer show them.

## Make every query return results

Send some traffic to the API in `dev`:

```bash
kubectl -n dev port-forward svc/items-api 8080:80
# in a second terminal
for i in $(seq 30); do curl -s -o /dev/null localhost:8080/error; done   # about 30 % are 500: queries 1 and 2
for i in $(seq 10); do curl -s -o /dev/null localhost:8080/slow; done    # 0 to 2 s each: query 3
for i in $(seq 10); do                                                   # query 5
  curl -s -o /dev/null -X POST localhost:8080/items -H "Content-Type: application/json" -d '{"name":"log-test"}'
  curl -s -o /dev/null localhost:8080/items
done
```

Then stop the database for half a minute (queries 4 and 6):

```bash
kubectl -n dev scale statefulset postgres --replicas=0
sleep 30
curl -s localhost:8080/items        # fails: the database is down
kubectl -n dev scale statefulset postgres --replicas=1
kubectl -n dev rollout status statefulset/postgres
```

The port-forward goes straight to one pod, so it keeps working while the pods are not ready. The API pods are not restarted, because `/health` does not check the database, and they become ready again by themselves once PostgreSQL answers.

In Explore, set the time range to **Last 15 minutes** or more, then run each query.

## Troubleshooting

| Symptom | Check | Fix |
|---|---|---|
| `helm upgrade --install loki` fails with `additional properties ... not allowed` | the key named in the message | The chart rejects unknown values since its version 20: fix or remove the key. |
| `loki-0` stays `Pending` | `kubectl -n monitoring describe pod loki-0` | No default StorageClass. kind provides `standard`; on another cluster, set `singleBinary.persistence.storageClass`. |
| `loki-0` restarts with `OOMKilled` | `kubectl -n monitoring describe pod loki-0` | Raise `singleBinary.resources.limits.memory` to `1Gi`. |
| No Loki data source in Grafana | `helm get values monitoring -n monitoring` | Run the `helm upgrade --install monitoring ...` command of the README again, then `kubectl -n monitoring rollout restart deployment monitoring-grafana`. |
| The data source test fails | `kubectl -n monitoring get svc loki` | The URL must use the `loki` Service on port 3100. |
| Explore finds no logs | `kubectl -n monitoring logs deploy/alloy -c alloy --tail 50` | An error when pushing means Loki is not ready yet. An error on `pods/log` means Alloy lacks permissions: `rbac.create` must stay `true` in the Alloy chart. |
| Query 4 or 6 returns nothing | the time range | The database never went down in that range: follow the previous section. |
