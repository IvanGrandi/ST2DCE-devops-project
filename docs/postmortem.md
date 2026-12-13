# Postmortem: 500 errors on GET /items/:id after a release

| | |
|---|---|
| Date | 2026-12-12 |
| Environment | `prod` |
| Severity | Critical (`ItemsApiHighErrorRate`) |
| Status | Resolved |
| Responder | Ivan Grandi |
| Author | Christopher Dubois |
| Detailed timeline | [incident-timeline.md](incident-timeline.md) |

This postmortem is blameless: it looks at how the process let the bug through, not at who wrote it.

## Summary

Release `9078234` (PR #23) changed the query of `GET /items/:id` to also return an `updated_at` column. That column does not exist in the `items` table. The pipeline deployed the release and its smoke test passed, because the smoke test never calls `GET /items/:id`. From then on, every `GET /items/:id` in `prod` returned `500 {"error":"internal server error"}`.

`ItemsApiHighErrorRate` fired 5 min 45 s after the deploy. The responder followed runbook Scenario 1, found the failing route in Prometheus and the cause in Loki (`column "updated_at" does not exist`), and rolled the Deployment back with `kubectl rollout undo`. The fix (revert of the query, plus `GET /items/:id` in both smoke tests) then went through PR #24, release PR #25 and the pipeline.

## Impact

- **Users:** every `GET /items/:id` failed for about 11 minutes, from 20:44Z (deploy) to 20:55Z (rollback serving). The other routes (`GET /items`, `POST /items`, `DELETE /items/:id`, `/health`, `/ready`) kept working.
- **Error ratio:** about 50% of user requests, about 690 failed requests. The traffic during the incident was one `GET /items` and one `GET /items/1` per second.
- **Data:** none lost or changed. The broken query was a read, and the table was not touched.
- **Error budget:** **Error budget left (30 days)** panel at −923% at 22:04Z, after the incident: about 10% of the 6,770 user requests in `prod` failed, against 1% allowed (SLO: 99% of requests without a 5xx, see [slo.md](slo.md)). Prometheus keeps only 2 days of data, and `prod` gets almost no traffic outside the exercise, so these failed requests weigh much more than they would against 30 days of real traffic. Per the SLO policy, only fixes go to `prod` until the budget recovers.

## Timeline (UTC)

| Time | Event |
|---|---|
| 20:25 | Commit `014d8bb` `feat(items): return updated_at in GET /items/:id` pushed |
| 20:36 | PR #22 opened into `develop`. Unit tests, CI and preview `pr-22` green |
| 20:38 | PR #22 merged into `develop`, without an approval (`develop` requires none) |
| 20:40 | Release PR #23 opened and approved, before its CI had finished |
| 20:42 | Release PR #23 merged into `main` (`9078234`) |
| 20:44 | `deploy` job green, smoke test passed, `prod` runs revision 3. **Start of impact** |
| 20:45 | `ItemsApiHighErrorRate` pending |
| 20:50 | `ItemsApiHighErrorRate` firing. **Detection** |
| 20:51 | Responder opens runbook Scenario 1 |
| 20:52–20:54 | Prometheus: only `/items/:id` returns 500. Loki: `column "updated_at" does not exist`. `rollout history`: the newest revision is `deploy 9078234...`, created when the errors started |
| 20:55 | `kubectl rollout undo deployment/items-api`, previous version (`34956f8`) serving. **End of impact** |
| 21:00 | Alert resolved, error ratio back to 0 |
| 21:10 | Fix PR #24 merged into `develop`, its preview smoke test calls `GET /items/:id` |
| 21:17 | Fix release PR #25 deployed by the pipeline (`1402d1f`), smoke test calls `GET /items/:id` |
| 21:19 | All-clear announced |

| Measure | Value |
|---|---|
| Time to detect (deploy → alert firing) | 5 min 45 s (45 s to pending) |
| Time to mitigate (alert firing → rollback) | 4 min 30 s |
| Time to fix (rollback → fix deployed) | 23 min |
| Impact duration | 11 min |

## Root cause

The code of `GET /items/:id` started reading a column, `updated_at`, that the database schema does not have. The app creates the `items` table itself (`CREATE TABLE IF NOT EXISTS` with `id`, `name`, `created_at`), and the change did not touch that schema. PostgreSQL rejected the query, and the app turned the error into a 500.

## Why the bug reached `prod` (5 Whys)

1. **Why did `GET /items/:id` return 500?** The query selects `updated_at`, which is not a column of `items`.
2. **Why did the unit tests not catch it?** They do not test the `/items` routes at all. And even with such tests, they mock the database, so a query with a wrong column would still pass.
3. **Why did CI, the preview and the deploy not catch it?** They run against a real PostgreSQL, but their smoke tests call `/health`, `/ready`, `POST /items` and `GET /items`, not `GET /items/:id`. The automatic rollback in the deploy job only triggers when the smoke test fails, so it did not trigger.
4. **Why did no review stop it?** The PR into `develop` was merged without an approval, although the README Conventions ask for one: the branch rule on `develop` does not enforce it. The release PR into `main` had one, but it was given before its CI finished, and a release PR bundles every change since the last release, so a one-line change in a SQL string is easy to miss there.
5. **Why was there no schema change with the code?** There is no rule or check that a new column used in a query comes with its schema change in the same PR. The schema lives in the app's startup code (`src/db.js`), far from the routes that use it.

## What went well

- The alert fired on a symptom users felt (5xx ratio), and its `runbook_url` led straight to the right scenario.
- The runbook steps found the cause quickly. The PromQL query named the failing route, and Loki gave the exact SQL error from the logs.
- `CHANGE-CAUSE` (`deploy <sha>`) in `rollout history` tied the errors to a release at once.
- `rollout undo` put the previous version back in seconds, with no downtime (rolling update, `maxUnavailable: 0`).
- The fix went through the same pipeline as any change, with its preview.

## What went wrong

- Detection took 5 min 45 s. The alert went pending after 45 s, then needed 5 minutes above 5% (`for: 5m`) to fire.
- The pipeline was green at every step, so it gave false confidence.
- After the rollback, `main` still held the bug: any new merge into `main` would have deployed it again until the fix was released.
- The runbook reads the errors with `kubectl logs`. After the rollback, the pods of the bad version are deleted and their logs with them. Loki keeps them, but the runbook did not give the Loki query for Scenario 1.
- On the Prometheus alerts page, the search box matches alert names: `items-api` shows nothing, `ItemsApi` shows the 3 alerts. The runbook did not say it.

## Where we got lucky

- The broken query was a read. A wrong `INSERT` or `UPDATE` could have failed in a way that left bad data.
- Only one route was broken, so the service stayed partly usable.
- The alert rules (`monitoring/alerts.yaml`) were not loaded in the cluster until the preparation of the exercise, where they were found missing and applied. Without that check, no alert would have fired.

## Action items

| # | Action | Type | Owner | Deadline | Status |
|---|---|---|---|---|---|
| 1 | Call `GET /items/:id` with the id returned by `POST /items` in the smoke tests of `ci.yml` (prod deploy) and `preview.yml` | Detect earlier | Ivan | 2026-12-12 | Done in PR #24 |
| 2 | Run integration tests in CI against a real PostgreSQL (service container) that call every `/items` route | Prevent | Ivan | 2026-12-15 | Open |
| 3 | Add unit tests for the `/items` routes (status codes, response shape) | Prevent | Antoine | 2026-12-15 | Open |
| 4 | Require 1 approval on PRs into `develop`, as in the Git workflow of the README Conventions | Prevent | Ivan (admin) | 2026-12-13 | Open |
| 5 | Add to the README Conventions: a change that uses a new column also changes the schema in `src/db.js` (for example `ALTER TABLE items ADD COLUMN IF NOT EXISTS ...`) in the same PR | Prevent | Christopher | 2026-12-15 | Open |
| 6 | Runbook: add the Loki query `{namespace="prod", app="items-api"} \| json \| level="error"` to Scenario 1, to read the errors of deleted pods, and the `ItemsApi` search on the alerts page | Respond | Christopher | 2026-12-13 | Done in this PR |
| 7 | Check that the 3 alerts are loaded (`kubectl -n monitoring get prometheusrule items-api-alerts`) in the rebuild-from-scratch test | Detect | Ivan | 2026-12-15 | Open |
