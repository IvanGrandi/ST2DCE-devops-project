# Service level objectives: items-api

The SLOs cover the requests users make to the API, in `dev` and `prod` separately. Kubernetes probes and Prometheus scrapes (`/health`, `/ready`, `/metrics`) are left out: they are not user traffic and would hide real errors behind thousands of successful checks. The test endpoints `/slow` and `/error` are counted on purpose, so the alerts and the error budget can be shown on demand.

## Objectives

| SLO | Indicator (SLI) | Objective | Window |
|---|---|---|---|
| Availability | Share of requests that do not return a 5xx status | 99% | 30 days, rolling |
| Latency | Share of requests answered in under 300 ms | 95% | 30 days, rolling |

A 4xx is a client mistake (invalid body, unknown item), so it counts as a success.

## Queries

Availability over 30 days, for `prod`:

```promql
1 - (
  sum(increase(http_requests_total{namespace="prod",route!~"/health|/ready|/metrics",status=~"5.."}[30d]))
  /
  sum(increase(http_requests_total{namespace="prod",route!~"/health|/ready|/metrics"}[30d]))
)
```

Latency over 30 days, for `prod`. `0.3` is one of the histogram buckets in `src/app.js`, so the result is exact, not estimated:

```promql
sum(increase(http_request_duration_seconds_bucket{namespace="prod",route!~"/health|/ready|/metrics",le="0.3"}[30d]))
/
sum(increase(http_request_duration_seconds_count{namespace="prod",route!~"/health|/ready|/metrics"}[30d]))
```

## Error budget

The error budget is the share of requests allowed to fail before the SLO is missed: `100% - 99% = 1%` for availability and `5%` of requests slower than 300 ms for latency. With 100,000 requests in 30 days, 1,000 may fail. If all traffic failed at once, the 1% would last about 7 hours (1% of 30 days).

Share of the availability budget still left (1 means untouched, 0 means used up, below 0 means the SLO is missed). `or vector(0)` gives 0 errors instead of no data when there has never been a 5xx:

```promql
1 - (
  (sum(increase(http_requests_total{namespace="prod",route!~"/health|/ready|/metrics",status=~"5.."}[30d])) or vector(0))
  /
  sum(increase(http_requests_total{namespace="prod",route!~"/health|/ready|/metrics"}[30d]))
) / 0.01
```

Share of the latency budget still left, on the same scale:

```promql
1 - (
  1 - sum(increase(http_request_duration_seconds_bucket{namespace="prod",route!~"/health|/ready|/metrics",le="0.3"}[30d]))
      /
      sum(increase(http_request_duration_seconds_count{namespace="prod",route!~"/health|/ready|/metrics"}[30d]))
) / 0.05
```

Both are shown in the **Error budget left (30 days)** panel of the `Items API` Grafana dashboard, for the namespace picked at the top.

How the team uses it:

- Budget left: releases go on as usual.
- Budget used up: no new features in `prod` until the budget recovers. Only fixes and reliability work are released, and the incident gets a postmortem.

## Alerts

The alerts in `monitoring/alerts.yaml` react to symptoms users feel, not to causes such as CPU usage. Each one has a `for:` clause, a severity and a link to the runbook.

| Alert | Fires when | Severity | Link with the SLO |
|---|---|---|---|
| `ItemsApiHighErrorRate` | More than 5% of requests return a 5xx, for 5 minutes | critical | Burns the budget 5 times too fast: gone in 6 days instead of 30 |
| `ItemsApiHighLatency` | p95 latency above 300 ms, for 5 minutes | warning | More than 5% of requests are slower than the objective |
| `ItemsApiUnavailable` | No `items-api` pod ready, for 2 minutes | critical | Requests that never reach the app are not counted by the two alerts above |

To make them fire on purpose, send traffic to the test endpoints. They are set up so the alerts fire: `/error` returns a 500 three times out of ten and `/slow` waits up to 2 seconds. To trigger `ItemsApiUnavailable`, scale the Deployment to 0 or stop the database:

```bash
kubectl -n dev port-forward svc/items-api 8080:80 &
for i in $(seq 1 600); do curl -s -o /dev/null localhost:8080/error; curl -s -o /dev/null localhost:8080/slow; done
kubectl -n dev scale deployment/items-api --replicas=0   # put it back with --replicas=2
```

The alerts show up as pending, then firing after the `for:` delay, at http://localhost:9090/alerts (Prometheus) and in Alertmanager.

## Limits

- Prometheus keeps 2 days of data (`retention: 2d` in `monitoring/values.yaml`) and has no persistent volume. The 30-day queries therefore cover at most the last 2 days, and start from zero again if the Prometheus pod restarts.
- The SLIs are measured by the app itself. A request that never reaches a pod is not counted, which is why `ItemsApiUnavailable` exists.
