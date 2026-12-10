# Windows MVP Cold-Start Verification Report

## Revision

```text
Target branch: codex/latest-local-sync-20261128
Baseline/remote HEAD before testing:
  f65309d91b95f402e8aa9402d8f88ca2991810cd
```

## Isolated Environment

```text
PostgreSQL: 18.7
Port: 55442
Cluster system identifier: 7717740738414912632
Database: elevator_windows_mvp_rerun_r1_final_f65309d_20261211
Database OID: 19915
Marker:
  windows_mvp_rerun_r1_final_f65309d_20261211_isolation_3a6e18d4b7c24905
Web port: 3467
Worker system queue: windows-mvp-rerun-r1-final-system-jobs
Next dist directory: .p13-releases/windows-mvp-rerun-r1-final
Playwright output: outside the Web source tree
```

The isolated database was created empty. All 32 Prisma Migrations were
applied, ownership/Catalog checks passed, formal Web/Worker/Maintenance role
identity checks passed, pg-boss was owned by `elevator_pgboss_owner`, and the
15-minute `file-maintenance` schedule was present.

## First Execution: Infrastructure Guard

The first invocation intentionally pointed Worker at port `55441` while Owner
and Web targeted `55442`.

```text
RUN_PHASE_START=INFRASTRUCTURE_PRECHECK
INFRASTRUCTURE_EXPECTED_FAILURE_EXIT=1
WORKER_OWNER_DATABASE_MISMATCH
```

No Worker or Web process started and no business test ran. This is classified
as an infrastructure preflight failure.

Log:

- [`logs/01-infrastructure-worker-target-mismatch.log`](logs/01-infrastructure-worker-target-mismatch.log)

## First Correct Cold Run

The next run passed database/role preflight, Worker readiness, Web health and
login readiness, then entered `BUSINESS_PLAYWRIGHT`.

The complete `quote-response-revision.spec.ts` business chain passed with
two real PDF recognition jobs and downstream quote/appointment/checklist/
document-review assertions. The login-return test failed before browser
assertions because Playwright executed files in filename order, placing
`customer-login-return.spec.ts` before the business test that creates its
published-quote fixture.

Classification: test orchestration failure, not an application business
failure. The environment itself was ready.

Log:

- [`logs/02-first-cold-test-order-failure.log`](logs/02-first-cold-test-order-failure.log)

The runner was changed to execute `-TestFile` entries strictly in the supplied
order and stop on the first non-zero test.

## Final Cold Run

A second fresh isolated database was created to avoid reusing test data from
the first run. The final run used a new queue and a new Next dist directory.

Results:

```text
INFRASTRUCTURE_PRECHECK: PASS
owner/web/worker database target: PASS
web/worker runtime roles: PASS
worker queue readiness: PASS
Web health and login readiness: PASS
quote-response-revision.spec.ts: 1 passed (2.1m)
customer-login-return.spec.ts: 1 passed (22.2s)
RUN_PHASE_PASS=BUSINESS_PLAYWRIGHT
```

The business test created:

```text
Project: a3d1485d-f23f-47d4-9276-ce97663378ff
Project code: DEMO-MVP-CCFE742A
Revised handoff: 5e521189-b5ff-4c95-a595-53a67733d098
Requirement: ca763434-2444-4a66-8395-8ae0e9172414
Selection run: eb865eba-d52c-49dc-8d49-bf9cee0ea90f
Document review v1: c1b69a4d-d156-436a-a3b8-25f1a6556146
Document review v2: 37417573-2544-4587-9cd5-48fc9467f383
```

The login-return test reused the published quote created by that business
run and created its own cross-project fixture through the administrator's
existing project creation endpoint.

Logs:

- [`logs/04-final-cold-pass.log`](logs/04-final-cold-pass.log)
- [`logs/final-preflight.log`](logs/final-preflight.log)
- [`logs/final-worker-instance.log`](logs/final-worker-instance.log)
- [`logs/final-web-instance.log`](logs/final-web-instance.log)
- [`logs/final-playwright.log`](logs/final-playwright.log)

## Fixes Validated By This Run

1. Owner, Web and Worker targets are checked before process startup. A remote
   port/database mismatch fails before writes.
2. Worker is checked for
   `elevator_worker_login_v2 -> elevator_worker_runtime_v2`; Web is checked for
   `elevator_web_login_v2 -> elevator_web_runtime_v2`.
3. Web and Worker must use the same non-reparse directory for private storage.
4. Worker must log readiness for the configured system queue,
   `file-recognition` and `file-maintenance`.
5. Web readiness requires both health 200 and login page 200.
6. Playwright trace/screenshots are written outside the Next source tree so
   Next dev does not hot-reload while the browser test is running.
7. External Playwright expectations have a bounded 30-second readiness window
   for first-compile routes; no business assertion was removed.
8. File upload response listeners are installed before selecting the synthetic
   PDF.
9. Sales qualification and cross-project fixtures are created through their
   existing authorized application commands when absent.
10. Multiple Playwright files run sequentially in the declared business order.

## Not Verified

- production deployment or production startup gate;
- shared database migration or ACL changes;
- real AI/OCR provider;
- external object storage;
- destructive file lifecycle operations.

No shared database or production system was used.

