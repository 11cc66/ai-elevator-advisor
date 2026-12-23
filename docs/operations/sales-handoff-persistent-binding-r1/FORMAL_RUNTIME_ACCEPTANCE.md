# Formal Runtime Acceptance Procedure

Status: `PREPARED / NOT EXECUTED`

R1 order: run `00a` before migrations 9-19, transfer ownership before enabling
the migration LOGIN, run `02b` after Expand, migrate legacy pg-boss ownership
with `09a`, and use `11a`/`11b` for pre/post bootstrap verification.

This procedure requires a separately authorized disposable PostgreSQL 18.7
instance and test-only SCRAM credentials. It must not connect to the existing
development, test, or P1-3 validation databases.

## Identity Assertions

Before changing any role attribute, run the cluster-wide legacy-role preflight
from the formal runbook. `elevator_app` is shared by every database in the
cluster; a dependency in any second database is a stop condition.

Run `10-runtime-identity-verification.sql` separately through each LOGIN:

```text
Web:         elevator_web_login_v2
Worker:      elevator_worker_login_v2
Migration:   elevator_migration_login_v2
Maintenance: elevator_maintenance_login_v2
Installer:   elevator_pgboss_installer_login_v2 (temporary)
```

Expected `(session_user, current_user)`:

```text
(elevator_web_login_v2, elevator_web_runtime_v2)
(elevator_worker_login_v2, elevator_worker_runtime_v2)
(elevator_migration_login_v2, elevator_owner)
(elevator_maintenance_login_v2, elevator_maintenance_runtime_v2)
(elevator_pgboss_installer_login_v2, elevator_pgboss_owner)
```

Every expected non-null positive privilege and every explicit negative
privilege must be asserted by a statement that fails with a non-zero client
status. Eyes-only output review is insufficient.

The Web identity check compares the complete effective UPDATE column set, not
only individual `has_column_privilege` probes. Worker and Maintenance checks
also reject column-level or table-level INSERT/UPDATE and table-level
DELETE/TRUNCATE on all five readable P1-3 chain tables.

For an existing pre-publication-fix ACL, run `09b` rather than the full `09`
reset. Capture `09c` before and after, normalize/sort the output, and require
the diff to contain only the reviewed grants. Run
`10-runtime-identity-verification.sql` separately as Web, Worker and
Maintenance afterward.

Run `15-project-ownership-acl-verification.sql` as the DBA after Controlled
ACL closure. It must fail if either the sales definer or Web runtime retains
table-level or column-level UPDATE on `public."customer"`.

## Negative ACL Cases

Using synthetic roles/data only, require:

- Web/Worker/Maintenance cannot `SET ROLE` to owner, migrator, sales definer,
  or the other runtime roles.
- Web/Worker/Maintenance cannot `CREATE` in `public`, `pgboss`,
  `sales_security`, or `sales_command`.
- Web cannot write/read `sales_handoff` or `sales_follow_up_note` directly.
- Web cannot assign roles directly; project creation uses its exact Claim
  command and accepts no role identifier.
- Web and the sales definer have no table-level or column-level UPDATE on
  `public."customer"`.
- Worker and Maintenance cannot read/write either sales table.
- Web/Worker cannot read `sales_security.actor_hmac_key` or
  `sales_security.actor_claim_consumption`.
- Worker cannot create/update `file_upload_intent`, `file_upload_attempt`,
  `storage_object_lifecycle`, `storage_object_operation`,
  `storage_object_binding`, or `file_version`.
- Runtime roles cannot `DELETE` from `audit_log` and cannot `TRUNCATE` any
  application or pgboss table.
- Web/Worker/Maintenance are not members of `elevator_pgboss_owner`.
- Maintenance has no `pgboss` schema/table/sequence/function access.
- Current and future pg-boss tables, sequences and functions grant nothing to
  `PUBLIC`; future-function default `PUBLIC EXECUTE` is revoked.
- Web queue clients set `registerInstance=false` and `schedule=false`;
  producer registration, heartbeat, stale-instance cleanup and cron dispatch
  remain Worker responsibilities.
  Web has no DELETE or TRUNCATE privilege on pg-boss objects.
- The dedicated pg-boss owner has a global function default ACL that removes
  `PUBLIC EXECUTE`, while pgboss Schema defaults still grant Web/Worker
  execution only.
- Legacy Maintenance defaults are removed only when every surviving entry is
  scoped to the pgboss Schema; a global or other-Schema entry blocks the run.
- Installer and owner are `NOLOGIN` outside the approved install/upgrade
  window.
- Test role `elevator_test_app` is not used for any positive formal identity
  assertion.

## HTTP Smoke

Use `DEMO_MOCK` fixtures and the candidate application:

The isolated fixture runner must first verify the actual port, cluster system
identifier, database name/OID and a marker that was provisioned before the
seed. The seed must require that existing marker and must not create it.

1. Verify the Web session reports `current_user=elevator_web_runtime_v2`.
2. Login with a synthetic user; inspect `user/account/session` access and
   create/delete one Session.
3. Create one project through `/api/projects`; verify the creator receives
   exactly one project-scoped `CUSTOMER` assignment. Replay the same request
   and expect the same project. Reject a body containing a role identifier.
   Then run `pnpm --filter @elevator/web test:project-ownership:isolated`
   against the authorized disposable instance to cover no binding, exact
   existing ownership and collaborator-only membership. The collaborator case
   must leave the old customer's `userId` NULL.
4. Use a second authorized account to create another project and verify its
   own membership. Use a no-`project.create` account and require 403.
5. Save and confirm a synthetic Requirement through the application API.
6. Generate a COMPLETED SelectionRun.
7. Create SalesHandoff in command mode `required`.
8. Append one follow-up and replay the same request/payload.
9. Verify the same `noteId`, one note row and one success audit.
10. Change the Requirement and verify the old context is read-only while a new
   confirmed Requirement + COMPLETED run can create a new handoff.
11. Verify customer response omits internal notes and sales response includes
   authorized notes.
12. Verify direct SalesHandoff DML is denied for Web and Worker.

## Worker Startup

1. Run `11a-pgboss-pre-bootstrap-verification.sql` against the empty or
   existing queue schema.
2. Enable the installer LOGIN and bootstrap pg-boss with
   `PGBOSS_INSTALL_DATABASE_URL`.
3. Disable the installer LOGIN and run
   `11b-pgboss-post-bootstrap-verification.sql`; require `POPULATED`, owner
   `elevator_pgboss_owner`, and the 15-minute schedule row.
4. Run `13-global-default-acl-probe.sql` as the DBA. It creates and rolls back
   one harmless function in a non-pgboss Schema and one in `pgboss`, proving
   the global default removes PUBLIC EXECUTE while Schema defaults retain only
   the intended Web/Worker grants.
5. Start Worker with `PGBOSS_MANAGED_EXTERNALLY=true`.
6. Verify Worker `DATABASE_URL` resolves to
   `elevator_worker_runtime_v2`.
7. Verify `MAINTENANCE_DATABASE_URL` resolves to
   `elevator_maintenance_runtime_v2`.
8. Verify queue claim, heartbeat, Extraction update, audit insert and
   maintenance lease operations succeed.
9. Wait for the scheduled maintenance or enqueue a labeled maintenance job.
   Record its job ID and require a completed terminal state consumed by the
   Worker.
10. Run `pgboss:acceptance:enqueue`, capture the returned job ID, and use
   `12-pgboss-schedule-consumption-check.sql` to assert the completed state.
11. Observe one cron-created maintenance job with no explicit acceptance
    payload and require it to reach `completed`.
12. Verify Worker cannot write sales tables or create file lifecycle objects.

No step above was executed in this batch.
