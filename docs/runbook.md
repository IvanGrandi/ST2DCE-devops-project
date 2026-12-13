# Runbook: items-api

What to do when an `items-api` alert fires. Each alert in `monitoring/alerts.yaml` links to its section here. Follow the steps in order: check, mitigate first (users get a working service back), then look for the root cause.

| Alert | Severity | Usual cause | Section |
|---|---|---|---|
| `ItemsApiHighErrorRate` | critical | A new version returns 5xx errors | [Scenario 1](#itemsapihigherrorrate) |
| `ItemsApiUnavailable` | critical | PostgreSQL is down or unreachable, so no API pod is ready | [Scenario 2](#itemsapiunavailable) |
| `ItemsApiHighLatency` | warning | Pods short of CPU, slow database, or a slow new version | [Scenario 3](#itemsapihighlatency) |

## Before you start

Commands run in Bash (Git Bash on Windows) from the repository root, against the `devops` cluster.

```bash
kubectl config use-context kind-devops
export NS=prod
export MSYS_NO_PATHCONV=1
```

Set `NS` to the namespace named in the alert (`prod` or `dev`). `MSYS_NO_PATHCONV=1` is only for Git Bash: it stops it from rewriting `/paths` in kubectl arguments.

Open the tools, each in its own terminal:

```bash
kubectl -n monitoring port-forward svc/monitoring-kube-prometheus-prometheus 9090:9090
kubectl -n monitoring port-forward svc/monitoring-grafana 3001:80
kubectl -n $NS port-forward svc/items-api 8080:80
```

Prometheus alerts are on http://localhost:9090/alerts (type `ItemsApi` in the search box to see only ours: it matches alert names, so `items-api` finds nothing), Grafana on http://localhost:3001 (dashboard `Items API`), the API on http://localhost:8080. The Grafana password: `kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d`.

First look, whatever the alert:

```bash
kubectl -n $NS get deployment,statefulset,pods -o wide
kubectl -n $NS get events --sort-by=.lastTimestamp | tail -20
kubectl -n $NS rollout history deployment/items-api
```

Write down the time the alert fired and every action you take, with its time: the postmortem needs this timeline.

## ItemsApiHighErrorRate

**Scenario 1: error rate after a bad deployment.**

### Symptoms

- Users get `500 {"error":"internal server error"}` on some or all routes.
- Grafana, dashboard `Items API`: **Error ratio** goes up, often right after a deployment.
- The pods are `Running` and ready: the probes (`/health`, `/ready`) still pass, only real requests fail.

The CI already rolls back by itself when the smoke test fails after a deploy to `prod`. This scenario is the bad version that passed the smoke test, for example a bug on a route the smoke test does not call.

### Alert

`ItemsApiHighErrorRate`, critical: more than 5% of user requests return a 5xx for 5 minutes. At that rate the 30-day error budget is gone in 6 days.

### Triage

1. Find which routes fail. In Prometheus (http://localhost:9090/graph):

   ```promql
   sum by (route, status) (rate(http_requests_total{namespace="prod",status=~"5..",route!~"/health|/ready|/metrics"}[5m]))
   ```

   If the only failing route is `/error`, it is the test endpoint (30% of its calls fail on purpose): someone is running the alert demo, it is not an incident.

2. Read the errors in the logs. Every 5xx is logged with `"level":"error"`, and the `unhandled error` lines carry the message and the stack trace:

   ```bash
   kubectl -n $NS logs -l app=items-api --since=15m --prefix --tail=-1 | grep '"level":"error"' | tail -20
   ```

   `kubectl logs` only reads the pods that still exist: after a rollback, the pods of the bad version are gone, and their logs with them. Loki keeps them. In Grafana, **Explore**, data source **Loki** (set `namespace` to the one in the alert):

   ```logql
   {namespace="prod", app="items-api"} | json | level="error"
   ```

3. Check whether a deployment matches the start of the errors. In `prod`, the CI writes the commit in `CHANGE-CAUSE` (`deploy <sha>`):

   ```bash
   kubectl -n $NS rollout history deployment/items-api
   kubectl -n $NS get replicaset -l app=items-api -o wide
   kubectl -n $NS get deployment items-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
   ```

   Each ReplicaSet is one version: `AGE` says when it was created, `IMAGES` gives its image tag. A new ReplicaSet created a few minutes before the errors started points at the deployment. Only the CI updates `CHANGE-CAUSE`: a change made by hand (`kubectl set image`, `kubectl set resources`, `rollout restart`) creates a revision that keeps the previous text. To see what a revision really runs (image, limits, variables):

   ```bash
   kubectl -n $NS rollout history deployment/items-api --revision=<n>
   ```

   If nothing was deployed, check the database first ([Scenario 2](#itemsapiunavailable)): when PostgreSQL fails, the requests that reach a pod before it turns not ready also return 500.

### Mitigate: roll back

Go back to the previous version. This does not wait for a fix:

```bash
kubectl -n $NS rollout undo deployment/items-api
kubectl -n $NS rollout status deployment/items-api --timeout=180s
```

To go back further than one version, pick the revision from `rollout history` and check its image first:

```bash
kubectl -n $NS rollout history deployment/items-api --revision=<n>
kubectl -n $NS rollout undo deployment/items-api --to-revision=<n>
```

`rollout undo` prints a warning about `last-applied-configuration`: it is expected, the next `kubectl apply -k` of the CI sets the image again. The version you went back to gets a new revision number in `rollout history` (revision 1 becomes 3, for example), so recognize it by its `CHANGE-CAUSE` or image, not its number.

The rollback only changes the cluster. The bad commit is still on `main`, and the next deploy will replace the Deployment anyway, so the fix must go through Git (see below) before the next merge into `main`.

### Check it is fixed

```bash
kubectl -n $NS get deployment items-api -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
kubectl -n $NS get pods -l app=items-api
curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/items
```

- The image is the previous tag, all pods are `READY 1/1` with a recent `AGE`, and `/items` returns `200` (restart the port-forward if it stopped).
- No new `"level":"error"` lines in the logs of the new pods.
- The 5xx query from step 1 and **Error ratio** go down slowly and reach 0 about 5 minutes after the rollback: they average over the last 5 minutes.
- The alert leaves http://localhost:9090/alerts within those 5 minutes (about 4 minutes in our test).

### Root cause and follow-up

1. Take the SHA of the bad version (`CHANGE-CAUSE`, or the image tag) and look at what changed:

   ```bash
   git log --oneline <good-sha>..<bad-sha>
   git diff <good-sha> <bad-sha> -- src/
   ```

2. Reproduce locally with the bad commit (`docker compose up --build -d`, then call the route found in step 1 of the triage).
3. Fix with a `fix/<topic>` branch, or `git revert` the bad commit, through a PR to `develop` then to `main`. Add a test that would have caught it, and the route to the smoke test if it was missing.
4. Write the postmortem, with the error budget used (panel **Error budget left (30 days)**).

## ItemsApiUnavailable

**Scenario 2: PostgreSQL down or unreachable.**

### Symptoms

- `kubectl get pods`: the `items-api` pods are `Running` but `READY 0/1`. They are not restarted, because liveness (`/health`) does not check the database.
- Users: requests to the API time out, because the Service has no ready pod left to send them to. Requests sent in the first 15 seconds, before the pods turn not ready, return 500.
- Through `kubectl port-forward svc/items-api`, which reaches a pod even when it is not ready: `/ready` returns `503 NOT READY` and `/items` returns 500 after a few seconds.
- Grafana: **Database up** shows 0 (no `postgres` pod ready), or 1 when the database runs but refuses the app (wrong password).
- The app logs repeat `readiness check failed` with the database error in `error`, every 5 seconds.
- Wrong password only: it often shows first as a stuck deployment. The new pods stay `0/1` while the old ones (started with the old password) keep serving, `rollout status` times out, and in `prod` the CI rolls back. The outage comes later, when the old pods are replaced.

### Alert

`ItemsApiUnavailable`, critical: no `items-api` pod has been ready for 2 minutes (it fires about 3 minutes after the database stops). `ItemsApiHighErrorRate` can fire too, from the 500s sent before the pods were taken out of the Service.

The alert only says that no pod is ready. Check the database first, it is the usual cause; if PostgreSQL is fine, see [When PostgreSQL is fine](#when-postgresql-is-fine).

### Triage

1. Read why the app is not ready. The `error` field tells you which check to do next:

   ```bash
   kubectl -n $NS get pods -l app=items-api
   kubectl -n $NS logs -l app=items-api --since=5m --prefix --tail=-1 | grep 'readiness check failed' | tail -5
   curl -s localhost:8080/ready
   ```

   | `error` in the log | Go to |
   |---|---|
   | `Connection terminated due to connection timeout`, `getaddrinfo ENOTFOUND postgres`, `connect ECONNREFUSED` | Check 1 (pod) and 2 (`pg_isready`) |
   | `password authentication failed for user "items"` | Check 4 (password Secret) |
   | `could not write`, `No space left on device`, other database errors | Check 3 (volume) |

2. **Check 1: the PostgreSQL pod.**

   ```bash
   kubectl -n $NS get statefulset postgres
   kubectl -n $NS get pod postgres-0 -o wide
   kubectl -n $NS describe pod postgres-0 | tail -20
   kubectl -n $NS logs postgres-0 --tail=50
   kubectl -n $NS logs postgres-0 --previous --tail=50
   ```

   The StatefulSet must show `READY 1/1`. The `Events` at the end of `describe` show scheduling, volume and probe problems. `--previous` gives the logs of the last crash, when `RESTARTS` is above 0.

   - `statefulset postgres` at `0/0`: someone scaled it down. `kubectl -n $NS scale statefulset/postgres --replicas=1`.
   - No `postgres-0` pod, or `CrashLoopBackOff`: the logs say why (volume, permissions, configuration).
   - `Pending`: see check 3, the volume is usually the cause.

3. **Check 2: does PostgreSQL accept connections?**

   ```bash
   kubectl -n $NS exec postgres-0 -- pg_isready -U items -d items -h 127.0.0.1
   ```

   `accepting connections` means the database is up. Then check that the app can reach it through the Service:

   ```bash
   kubectl -n $NS get service postgres
   kubectl -n $NS get endpointslices -l kubernetes.io/service-name=postgres
   ```

   `ENDPOINTS` must show the IP of `postgres-0`. `ENDPOINTS` empty (`<unset>`) while `postgres-0` runs: the pod is not ready (see its readiness probe in `describe`), or the Service selector does not match the pod's `app: postgres` label. The Service is headless, so the app cannot even resolve the name `postgres` then, and its connections time out.

4. **Check 3: the volume.**

   ```bash
   kubectl -n $NS get pvc data-postgres-0
   kubectl -n $NS describe pvc data-postgres-0 | tail -10
   kubectl -n $NS exec postgres-0 -- df -h /var/lib/postgresql/data
   ```

   - PVC `Bound`: the volume is fine.
   - PVC `Pending`: the storage class cannot create the volume (`describe` gives the reason).
   - Disk at 100%: free space on the node (on kind, the Docker Desktop disk). Never delete the PVC to fix it: it deletes the data.

5. **Check 4: the password Secret.** PostgreSQL saves the password only the first time it starts on an empty volume. If `postgres-secret` changed afterwards, the app (which reads the Secret when it starts) and the database no longer agree. The PostgreSQL log shows `FATAL:  password authentication failed for user "items"`.

   ```bash
   kubectl -n $NS get secret postgres-secret
   kubectl -n $NS logs postgres-0 --since=10m | grep 'password authentication failed'
   ```

   The Secret must exist, with `1` in `DATA`. The Secret is the reference: in `prod` the CI rewrites it at each deploy from the repository secret `POSTGRES_PASSWORD`, and in a `pr-<n>` namespace Terraform owns it. So change the database password to match the Secret, without printing it. The PostgreSQL pod is restarted first so that it loads the current Secret into `POSTGRES_PASSWORD`, then the API pods are restarted so that they load it too:

   ```bash
   kubectl -n $NS rollout restart statefulset/postgres
   kubectl -n $NS rollout status statefulset/postgres --timeout=120s
   kubectl -n $NS exec -i postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v pw="$POSTGRES_PASSWORD"' <<'SQL'
   ALTER USER items PASSWORD :'pw';
   SQL
   kubectl -n $NS rollout restart deployment/items-api
   ```

   `psql` prints `ALTER ROLE`. `psql` inside the pod connects through the local socket, which does not ask for a password, so this works even when the old password is lost.

### Restart and recover

Once the cause is fixed, the API pods recover on their own within seconds: the readiness probe retries every 5 seconds and the connection pool reconnects. If a pod stays not ready more than a minute after `pg_isready` succeeds, restart the API:

```bash
kubectl -n $NS rollout restart deployment/items-api
kubectl -n $NS rollout status deployment/items-api --timeout=180s
```

Restarting PostgreSQL itself is safe, the data stays on the volume: `kubectl -n $NS rollout restart statefulset/postgres`.

### Check it is fixed

```bash
kubectl -n $NS exec postgres-0 -- pg_isready -U items -d items -h 127.0.0.1
kubectl -n $NS get pods -l app=items-api
curl -s localhost:8080/ready
curl -s localhost:8080/items
```

- `pg_isready` prints `accepting connections`, all API pods are `READY 1/1`, `/ready` returns `READY` and `/items` still lists the items (restart the port-forward if it stopped).
- Grafana: **Database up** is back to 1, **Error ratio** to 0.
- `ItemsApiUnavailable` leaves http://localhost:9090/alerts within a minute.

### When PostgreSQL is fine

If `pg_isready` succeeds and the logs show no database error, the pods are not ready for another reason:

```bash
kubectl -n $NS describe deployment items-api | tail -15
kubectl -n $NS describe pods -l app=items-api | grep -A10 Events
```

- `replicas: 0`: scale back up, `kubectl -n $NS scale deployment/items-api --replicas=3` (2 in `dev`).
- `ImagePullBackOff`: the image tag does not exist or `ghcr-secret` is missing or expired.
- `CrashLoopBackOff`: the app crashes at startup, read `kubectl -n $NS logs <pod> --previous`. If it started with a deployment, roll back as in [Scenario 1](#itemsapihigherrorrate).

## ItemsApiHighLatency

**Scenario 3 (optional): high latency.**

### Symptoms

- Requests are slow but most succeed.
- Grafana: **p95 latency** above 300 ms. If requests start taking more than 2 seconds, **Error ratio** goes up too: the app waits at most 2 seconds for a database connection, then returns 500.

### Alert

`ItemsApiHighLatency`, warning: the 95th percentile of user requests stayed above 300 ms for 5 minutes. More than 5% of requests miss the latency objective.

### Triage

1. Find which routes are slow:

   ```promql
   histogram_quantile(0.95, sum by (route, le) (rate(http_request_duration_seconds_bucket{namespace="prod",route!~"/health|/ready|/metrics"}[5m])))
   ```

   If only `/slow` is slow, it is the test endpoint (it waits up to 2 seconds on purpose): someone is running the alert demo, it is not an incident.

2. Check whether a change matches the start of the slowness, as in step 3 of [Scenario 1](#itemsapihigherrorrate): a new image, but also a lower CPU limit or other setting (`rollout history --revision=<n>`). If so, roll back the same way.

3. Check whether the API pods are short of CPU. Their limit is 250m (a quarter of a core). Share of time each pod was throttled (above 0.25, the pod is held back; pods deleted in the last 5 minutes still show up):

   ```promql
   sum by (pod) (rate(container_cpu_cfs_throttled_periods_total{namespace="prod",container="items-api"}[5m]))
     /
   sum by (pod) (rate(container_cpu_cfs_periods_total{namespace="prod",container="items-api"}[5m]))
   ```

   CPU used, in cores, to compare with the limit (0.25). The value is too low during the first 2 minutes of a new pod:

   ```promql
   sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="prod",container="items-api"}[5m]))
   ```

   The same queries with `container="postgres"` show whether the database is short of CPU (its limit is 500m).

4. Check whether the database is slow. Queries running for a long time:

   ```bash
   kubectl -n $NS exec postgres-0 -- psql -U items -d items -c \
     "SELECT pid, state, now() - query_start AS running_for, left(query, 60) AS query FROM pg_stat_activity WHERE datname = 'items' AND state <> 'idle' ORDER BY running_for DESC;"
   ```

5. Read the slow requests in the logs (`duration_ms` of 100 ms or more):

   ```bash
   kubectl -n $NS logs -l app=items-api --since=10m --tail=-1 | grep -E '"duration_ms":[0-9]{3,}' | tail -20
   ```

### Mitigate

- Slowness that started with a change (step 2): roll back as in [Scenario 1](#itemsapihigherrorrate). Adding pods does not help when the change itself is the cause.
- Pods short of CPU because there is more traffic than usual (the **Traffic** panel went up, nothing was changed): add pods.

  ```bash
  kubectl -n $NS scale deployment/items-api --replicas=5
  kubectl -n $NS rollout status deployment/items-api
  ```

  Then follow the p95 over the last minute, which reacts faster than the alert. If it does not go down within 2 to 3 minutes, more pods are not the answer: go back to the triage.

  ```promql
  histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{namespace="prod",route!~"/health|/ready|/metrics"}[1m])))
  ```

  It is temporary: the next deploy puts back the count from `k8s/overlays/<namespace>`. If more pods are needed for good, change the overlay (or the CPU limit in `k8s/base/deployment.yaml`) through a PR.

- A database query blocks the others: stop it with `kubectl -n $NS exec postgres-0 -- psql -U items -d items -c "SELECT pg_cancel_backend(<pid>);"`, using the `pid` from step 4.

### Check it is fixed

- The query from step 1 goes back under 0.3 for the user routes, and **p95 latency** under 300 ms.
- The p95 over the last minute drops in about a minute. `ItemsApiHighLatency` leaves http://localhost:9090/alerts later, up to 5 minutes, the length of its `rate` window.

## After the incident

- Write the timeline (alert, actions, back to normal) and the postmortem in `docs/`.
- Note the error budget left (panel **Error budget left (30 days)**). If it is used up, only fixes go to `prod` until it recovers (see `docs/slo.md`).
- If this runbook was wrong or missing a step, fix it in the same PR as the postmortem.
