# Empty-Database Startup Documentation Fix

## Revision

```text
Candidate branch: codex/windows-mvp-rerun-r1-candidate-20261211
Expected starting remote Head:
  62af235b5240d6235164c2f7072b7df484034e2c
Target base:
  f65309d91b95f402e8aa9402d8f88ca2991810cd
```

## Verified Scope

The runbook was corrected to:

- list every connection variable consumed by the external runner, including
  `PGBOSS_INSTALL_DATABASE_URL`;
- load variables from the operator-selected local environment file before
  Seed and DEMO catalog initialization;
- overwrite the loaded development URLs with the current isolated migration
  URL and verify `current_database()`, `session_user` and `current_user`;
- keep Migration, Seed, security SQL, Contract, Candidate SQL, runtime
  identity checks and DEMO catalog inside one Migration LOGIN window;
- keep pg-boss bootstrap and installer identity verification inside the
  installer LOGIN window, then close that LOGIN before running the `09` ACL
  postcheck;
- restore temporary LOGINs to `NOLOGIN` on both success and failure.

## Final Fresh Run

A new `pwsh -NoProfile` session executed the revised sequence against:

```text
PostgreSQL: 18.7
Port: 55442
Database: elevator_windows_mvp_docsfix4_f65309d_20261211
Marker:
  windows_mvp_docsfix4_f65309d_20261211_isolation_a6e52d807f3c4b19
Web port: 3468
Worker queue: windows-mvp-docsfix4-system-jobs
Next dist directory: .p13-releases/windows-mvp-docsfix-r4
```

Before every Seed/catalog step, the environment file was loaded again and
then the current round URLs were restored. The observed identity was:

```text
current_database = elevator_windows_mvp_docsfix4_f65309d_20261211
session_user     = elevator_migration_login_v2
current_user     = elevator_owner
```

Final Playwright results:

```text
quote-response-revision.spec.ts
1 passed (1.9m)

customer-login-return.spec.ts
1 passed (21.5s)

RUN_PHASE_PASS=BUSINESS_PLAYWRIGHT
```

Final temporary LOGIN check:

```text
elevator_migration_login_v2        | f
elevator_pgboss_installer_login_v2 | f
```

The `DO` assertion also passed, proving both LOGIN roles are `NOLOGIN`.

## Validation Iterations

`05-docsfix-01-psql-uri-failure.log` records the first stopped run: Prisma URLs
contain `?schema=public`, but psql URIs do not accept that parameter. This is
an infrastructure/documentation failure and did not reach Seed or business
tests.

`05-docsfix-02-installer-order-failure.log` records the second stopped run:
`09-formal-runtime-acl.sql` correctly rejected an enabled installer LOGIN. The
order was corrected to close the installer window before `09` and `11b`.

`05-docsfix-03-verification-helper-failure.log` records a validation-script
assertion error after pg-boss bootstrap and installer identity verification.
The temporary roles were still restored by `finally`; the final run replaced
the helper with a direct read-only role-state query.

These were infrastructure/document-order failures, not business-assertion
failures.

## Evidence

- [`logs/05-docsfix-01-psql-uri-failure.log`](logs/05-docsfix-01-psql-uri-failure.log)
- [`logs/05-docsfix-02-installer-order-failure.log`](logs/05-docsfix-02-installer-order-failure.log)
- [`logs/05-docsfix-03-verification-helper-failure.log`](logs/05-docsfix-03-verification-helper-failure.log)
- [`logs/05-docsfix-new-session-full-run.log`](logs/05-docsfix-new-session-full-run.log)
- [`logs/06-docsfix-final-nologin.log`](logs/06-docsfix-final-nologin.log)

No shared database, formal migration, ACL change outside the isolated cluster,
or deployment was performed.

