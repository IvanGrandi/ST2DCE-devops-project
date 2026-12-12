# Centralized logs

Every `items-api` pod writes one JSON line per request on stdout (see "Conventions" in the README). Grafana Alloy collects these lines, and those of PostgreSQL, from the namespaces `dev`, `prod` and `pr-<number>` and pushes them to Loki. Grafana queries Loki with LogQL in **Explore**, data source **Loki**. The install commands are in the [Logs section of the README](../README.md#logs).

## Labels and fields

| Label | Example | Comes from |
|---|---|---|
| `namespace` | `dev` | namespace of the pod |
| `app` | `items-api`, `postgres` | pod label `app` |
| `pod` | `items-api-6d8f9c7b5-x2kqp` | pod name |
| `container` | `items-api` | container name |

Alloy and Loki also add `instance` (`dev/items-api-6d8f9c7b5-x2kqp:items-api`), `job` (`loki.source.kubernetes.pods`) and `service_name` (copied from `app`).

The API's lines are JSON, so `| json` turns their fields into labels at query time:

| Line | Fields |
|---|---|
| Every request | `level` (`info`, or `error` for a 5xx), `msg="request completed"`, `method`, `path`, `status`, `duration_ms` |
| Error caught by Express | `level="error"`, `msg="unhandled error"`, `error`, `stack`, `path` |
| Readiness probe that cannot reach the database | `level="warn"`, `msg="readiness check failed"`, `error` |
| Idle database connection that breaks | `level="error"`, `msg="idle database client error"`, `error` |

`path` is the real URL (`/items/42`), not the route pattern of the Prometheus metrics (`/items/:id`). The PostgreSQL lines are plain text, so they are searched with line filters (`|=`, `|~`) instead of `| json`.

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

Send some traffic to the API in `dev`: `/error` answers 500 about 30 % of the time (queries 1 and 2), `/slow` takes 0 to 2 s (query 3), and the `/items` calls feed query 5.

```bash
kubectl -n dev port-forward svc/items-api 8080:80
```

In a second terminal:

```bash
for i in $(seq 30); do curl -s -o /dev/null localhost:8080/error; done
for i in $(seq 10); do curl -s -o /dev/null localhost:8080/slow; done
for i in $(seq 10); do
  curl -s -o /dev/null -X POST localhost:8080/items -H "Content-Type: application/json" -d '{"name":"log-test"}'
  curl -s -o /dev/null localhost:8080/items
done
```

Then stop the database for half a minute (queries 4 and 6). The `curl` fails while it is down:

```bash
kubectl -n dev scale statefulset postgres --replicas=0
sleep 30
curl -s localhost:8080/items
kubectl -n dev scale statefulset postgres --replicas=1
kubectl -n dev rollout status statefulset/postgres
```

The API pods are not restarted, because `/health` does not check the database, and they become ready again by themselves once PostgreSQL answers.

In Explore, set the time range to **Last 1 hour**, then run each query on its own.
