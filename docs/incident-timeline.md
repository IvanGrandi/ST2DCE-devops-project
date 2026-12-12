# Incident timeline: 500 errors on `GET /items/:id`

Simulated incident, run on 12 December 2026 in `prod`. All times are UTC. The analysis (root cause, 5 Whys, actions) is in the [postmortem](postmortem.md).

- **Fault:** a change added the column `updated_at` to the query of `GET /items/:id`, but the `items` table has no such column. Every call to that route returned 500.
- **Roles:** Christopher injected the fault through a normal PR. Ivan responded with the [runbook](runbook.md#itemsapihigherrorrate) (Scenario 1).
- **Traffic:** a pod in `prod` called `GET /items` and `GET /items/1` once per second for the whole incident, so that the error-rate alert has requests to measure.

## Summary

| | |
|---|---|
| User impact | 20:44:45 → 20:55:40, about 11 min |
| Failed requests | about 690, all on `GET /items/:id`: about half of the user requests in that window. Other routes kept working. |
| Time to detect | 45 s from deploy to alert pending, 5 min 45 s to alert firing |
| Time to mitigate | 4 min 30 s from alert firing to rollback |
| Time to fix in `prod` | 23 min from rollback to fix deployed by the pipeline |
| Fault to all-clear | 35 min |

## Timeline

| Time | Stage | Event | Proof |
|---|---|---|---|
| 20:36:14 | Fault | Christopher opens PR #22 `feat(items): return updated_at in GET /items/:id` into `develop`. CI and the preview environment pass: the unit tests mock the database, and the smoke test does not call `GET /items/:id`. | [01](#01-bad-pr-opened) |
| 20:38:10 | Fault | PR #22 merged into `develop`, without review (`develop` requires no approval). | |
| 20:40:24 | Fault | Release PR #23 `develop` → `main` opened. Ivan approves it at 20:40:52, before CI has finished. | [02](#02-release-pr-approved) |
| 20:42:44 | Fault | PR #23 merged. The pipeline builds and pushes image `9078234`. | [03](#03-release-pr-merged) |
| 20:44:44 | Fault | Deploy job: rollout finished, smoke test green. `prod` runs revision 3 (`deploy 9078234`). `GET /items/:id` starts returning 500. | |
| 20:45:25 | Detect | First error logs in Loki: `column "updated_at" does not exist`. | [04](#04-first-errors-in-loki) |
| 20:45:30 | Detect | `ItemsApiHighErrorRate` **pending**. | [05](#05-alert-pending) |
| 20:50:30 | Detect | `ItemsApiHighErrorRate` **firing** (critical), error ratio about 50%. | [06](#06-alert-firing), [07](#07-error-ratio-on-the-dashboard) |
| 20:51:47 | Triage | Ivan starts the response with runbook Scenario 1. | |
| 20:52:12 | Triage | Prometheus: the only failing route is `/items/:id`, status 500. | [08](#08-failing-route-in-prometheus) |
| 20:53:18 | Triage | Loki: the `unhandled error` lines show `column "updated_at" does not exist` at `src/app.js:120`. | [09](#09-root-cause-in-loki) |
| 20:54:00 | Triage | `rollout history` and ReplicaSets: revision 3 was deployed 9 min earlier, when the errors started. Cause: the last deployment. | [10](#10-rollout-history) |
| 20:55:01 | Mitigate | `kubectl rollout undo`: `prod` goes back to the previous version, revision 4 (`deploy 34956f8`), with no downtime. | [11](#11-rollback) |
| 20:55:40 | Mitigate | Last 500 logged. | [15](#15-last-error-in-loki) |
| 21:00:16 | Mitigate | Alert still firing at 8%: the 5-minute window still holds the errors from before the rollback. | [12](#12-alert-still-firing-after-the-rollback) |
| 21:00:30 | Mitigate | `ItemsApiHighErrorRate` resolved. Error ratio back to 0. | [13](#13-alert-resolved), [14](#14-dashboard-after-the-rollback) |
| 21:08:23 | Fix | Ivan opens PR #24: reverts the query and adds `GET /items/:id` to the smoke tests (deploy and preview), as the runbook asks. CI green, and the preview smoke test now calls `GET /items/<id>`. | [16](#16-fix-pr-green) |
| 21:10:31 | Fix | PR #24 merged into `develop`. | |
| 21:13:31 | Fix | Release PR #25 `develop` → `main` opened. Christopher approves it at 21:13:47. | [17](#17-fix-release-approved) |
| 21:15:32 | Fix | PR #25 merged. | |
| 21:17:48 | Fix | Deploy job green: the smoke test calls `GET /items/<id>`. `prod` runs revision 5 (`deploy 1402d1f`). | [18](#18-fix-deployed) |
| 21:18:51 | Verify | Over the last 3 minutes: 0 5xx, all `GET /items` and `GET /items/:id` requests return 200, and the 3 `items-api` alerts are inactive. | |
| 21:19:35 | All-clear | All-clear announced to the team. Traffic pod stopped. | |

`rollout history` after the incident: revision 3 = bad version, 4 = rollback to `34956f8`, 5 = fix `1402d1f`. Kubernetes renumbers the revision it goes back to, so revision 2 became 4.

## Screenshots

### 01 Bad PR opened

![Bad PR opened](images/incident/01-bad-pr-opened.png)

### 02 Release PR approved

![Release PR approved](images/incident/02-release-pr-approved.png)

### 03 Release PR merged

![Release PR merged](images/incident/03-release-pr-merged.png)

### 04 First errors in Loki

![First errors in Loki](images/incident/04-loki-first-errors.png)

### 05 Alert pending

![Alert pending](images/incident/05-alert-pending.png)

### 06 Alert firing

![Alert firing](images/incident/06-alert-firing.png)

### 07 Error ratio on the dashboard

![Error ratio on the dashboard](images/incident/07-dashboard-error-ratio.png)

### 08 Failing route in Prometheus

![Failing route in Prometheus](images/incident/08-promql-failing-route.png)

### 09 Root cause in Loki

![Root cause in Loki](images/incident/09-loki-root-cause.png)

### 10 Rollout history

![Rollout history](images/incident/10-rollout-history.png)

### 11 Rollback

![Rollback](images/incident/11-rollback.png)

### 12 Alert still firing after the rollback

![Alert still firing after the rollback](images/incident/12-alert-firing-after-rollback.png)

### 13 Alert resolved

![Alert resolved](images/incident/13-alert-resolved.png)

### 14 Dashboard after the rollback

![Dashboard after the rollback](images/incident/14-dashboard-recovered.png)

### 15 Last error in Loki

![Last error in Loki](images/incident/15-loki-last-error.png)

### 16 Fix PR green

![Fix PR green](images/incident/16-fix-pr-green.png)

### 17 Fix release approved

![Fix release approved](images/incident/17-fix-release-approved.png)

### 18 Fix deployed

![Fix deployed](images/incident/18-fix-deployed.png)
