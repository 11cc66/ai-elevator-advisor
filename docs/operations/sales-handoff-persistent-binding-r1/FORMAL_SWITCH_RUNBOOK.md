# SalesHandoff R5 Formal Switch Runbook V6-R1

## 1. Status And Authorization

```text
PREPARED — READY FOR FINAL INDEPENDENT REVIEW
DATABASE CHANGE: NOT AUTHORIZED BY CANDIDATE PREPARATION
APPLICATION DEPLOYMENT: NOT AUTHORIZED BY CANDIDATE PREPARATION
CONTRACT: REQUIRES A SEPARATE CHANGE APPROVAL
```

This R1 candidate runbook is derived from
`sales-handoff-r5-final-acceptance-evidence-20261129.zip`
(`ADF8D87816C9AACBD370F206B6DFF744CB57A7F04D94A7E93F736631C638401F`).
It covers the exact accepted candidate. Do not substitute SQL from R4-R9 or
modify the candidate during a change window.

The formal Release Manager, DBA change owner, application owner and security
owner must approve the target database, maintenance window, backup restore
point and secret handover before Stage 1.

## 2. Target Identity Record

Record all fields without credentials:

| Field | Required value |
|---|---|
| PostgreSQL cluster system identifier | Exact `pg_control_system().system_identifier` |
| Database OID | Exact `pg_database.oid` |
| Database name | Exact `current_database()` |
| Server version | Expected PostgreSQL 18.7 |
| Current database owner | Value immediately before change |
| Approved maintenance principal | `elevator_maintenance_login_v2` |
| Prisma migration principal | `elevator_migration_login_v2` |
| Web runtime principal | `elevator_web_login_v2` |
| Worker runtime principal | `elevator_worker_login_v2` |
| pg-boss installer principal | `elevator_pgboss_installer_login_v2` |
| Traffic gate owner | Named ingress/service identity that can hard-stop Web traffic |
| Evidence directory | Immutable, access-controlled location outside the repository |

The no-login roles in the candidate are:

```text
elevator_owner
elevator_migration
elevator_sales_definer
elevator_web_runtime_v2
elevator_worker_runtime_v2
elevator_maintenance_runtime_v2
elevator_pgboss_owner
```

The LOGIN/default-role mapping is:

| LOGIN (`session_user`) | Default runtime (`current_user`) |
|---|---|
| `elevator_web_login_v2` | `elevator_web_runtime_v2` |
| `elevator_worker_login_v2` | `elevator_worker_runtime_v2` |
| `elevator_migration_login_v2` | `elevator_owner` |
| `elevator_maintenance_login_v2` | `elevator_maintenance_runtime_v2` |
| `elevator_pgboss_installer_login_v2` | `elevator_pgboss_owner` |

`03-login-role-bindings.sql` sets the memberships and default roles. The DBA
provisions each LOGIN password from the approved secret manager and requires
`scram-sha-256` in `pg_hba.conf`. Runtime LOGINs do not inherit owner,
migrator, sales-definer, or another runtime role.

`elevator_migration_login_v2` is created `NOLOGIN`. The DBA enables it only
for the approved migration step, then immediately returns it to `NOLOGIN`
after Catalog verification:

```text
ALTER ROLE "elevator_migration_login_v2" LOGIN;
-- approved migration only
ALTER ROLE "elevator_migration_login_v2" NOLOGIN;
```

`elevator_pgboss_installer_login_v2` follows the same closed-by-default
pattern. It is enabled only for bootstrap/upgrade and returned to `NOLOGIN`
before Web or Worker startup.

## 3. Scope Freeze And Preconditions

The accepted Expand sets `selection_run.requirementProjectId` to `NOT NULL`.
The old application's selection-creation path does not write that column.
Therefore this candidate does not provide a zero-downtime mixed-version
window. It requires one write-free maintenance window from immediately before
Expand until the new Web release is serving with command mode `required`.

At Stage 0:

1. Obtain an approved, independently restored backup taken immediately before
   any candidate SQL runs. Record backup label, start/end LSN, WAL segment and
   restore-test timestamp.
2. Confirm there are no prepared transactions:

   ```sql
   SELECT count(*) FROM pg_prepared_xacts WHERE database = current_database();
   ```

3. Record counts and content digests for historical handoffs, notes, Claim
   receipts and R2 audit events. These rows must never be deleted or rebound.
4. Confirm `sales_handoff_projectId_key` exists and
   `sales_handoff_project_context_key` does not exist.
5. Confirm no cross-project `selection_run`/`building_requirement` relation
   exists. Expand fails closed if any exist.
6. Confirm the target has enough lock timeout, statement timeout and disk
   headroom for the Expand backfill and index checks.
7. Run the candidate preflight read-only inventory in
   `00-preflight.sql`; store a redacted result.

STOP if the database identity is not the approved target, backup restoration
has not been proven, prepared transactions exist, or either handoff index is
not in the expected pre-Expand state.

## 4. Maintenance Freeze And Writer Drain

1. Close the ingress traffic gate so no new Web request reaches the app.
2. Stop rolling or blue/green app instances and wait for in-flight requests.
3. Wait until no application backend remains for the target database. Any
   forced termination of an application backend requires a separate approved
   emergency decision and a recorded backend identity.
4. Recheck `pg_prepared_xacts`, active writers and row digests.
5. Keep the traffic gate closed until Stage 10 succeeds.

The old application must not run against the expanded database as a fallback:
its selection creation omits the new NOT NULL column.

## 5. Roles, Ownership And Migration Order

### 5.0 Cluster-Wide Legacy Role Gate

`elevator_app` is a PostgreSQL cluster role, not a target-database-only
principal. `ALTER ROLE "elevator_app" NOLOGIN` changes login eligibility for
every database in the same cluster. Before any role or ownership change:

1. Take a `pg_dumpall --globals-only` snapshot of the approved cluster.
2. Record `rolcanlogin`, role attributes, memberships, role settings,
database ownership, database CONNECT ACLs, active sessions, prepared
transactions and cross-database `pg_shdepend` entries.
3. Run `00b-cluster-old-role-preflight.sql` with the exact target database,
database OID, cluster identifier, port, legacy role and pre-existing target
marker.
4. STOP if another database in the same cluster depends on `elevator_app`.
That includes ownership, object/default ACL dependencies, CONNECT grants,
memberships, role settings or active sessions. A second database using the
same account is a cluster change, not an isolated target change.
5. Resolve the dependency through an approved application migration or a
dedicated replacement role. Do not guess that an unrelated database is idle.

The marker used by this check must already exist before the acceptance seed
runs. The seed must not create or update the marker that authorized its own
execution.

Recovery evidence must include the exact pre-change state of:

```text
elevator_app LOGIN
memberships involving elevator_app
pg_db_role_setting rows for elevator_app
databases owned by elevator_app
database CONNECT grants to elevator_app
cross-database object/default-ACL dependencies
```

If a pre-Contract stage fails after `ALTER ROLE ... NOLOGIN`, first verify
whether the role change was inside a rolled-back transaction. If it committed,
restore `LOGIN` only after rerunning the cluster-wide preflight and proving no
non-target dependency. Restore memberships and settings only from the approved
globals snapshot or deterministic SQL; never infer them. After Contract has
committed, do not re-enable the legacy LOGIN as an application rollback.

The Phase 3.5 target still owns its database and public objects as
`elevator_app`. Ownership transfer must precede the first use of the migration
LOGIN because that LOGIN must read and write `_prisma_migrations`.

Using the approved controlled-window DBA principal:

1. Execute `02-roles.sql` with `psql`, `ON_ERROR_STOP=1`.
2. Execute `03-login-role-bindings.sql`.
3. Provision SCRAM passwords from the secret manager.
4. Run `00a-legacy-data-preflight.sql` with the exact target database name:

   ```text
   -v expected_database=<exact-current-database>
   ```

   If any file, FileVersion, upload-intent or extraction row exists, STOP.
   `WP1-OD-07` has no approved historical backfill.

5. Run the pre-migration ownership transfer:

   ```text
   psql ... -v expected_database=<exact-current-database> \
            -v expected_legacy_owner=elevator_app \
            -f 02-database-ownership.sql
   ```

   This transfers the database, `public` schema and every existing
   non-extension public relation/function/type owned by the legacy owner. It
   does not assume that post-Phase-3.5 tables already exist.

6. Verify the database owner, `public` owner and `_prisma_migrations` owner are
   `elevator_owner`.
7. Enable `elevator_migration_login_v2`.
8. Apply migrations 9-19 through the approved Prisma migration identity.
9. Run `00-preflight.sql` requiring 19/19 migrations.
10. Take and separately restore the pre-Expand backup.
11. Apply
    `20261129180000_sales_handoff_persistent_binding_expand`.
12. Run
    `02b-database-ownership-post-migration.sql` with
    `-v expected_migration_count=20`.
13. Run the post-migration Catalog checks.
14. Return `elevator_migration_login_v2` to `NOLOGIN`.

No Web, Worker or Maintenance process may use the migration credential.

STOP if:

- the legacy-data preflight rejects the target;
- pre-migration ownership cannot be transferred or verified;
- the cross-project precheck or exact derivation fails;
- the old project-only unique disappears during Expand;
- any constraint remains `NOT VALID`;
- the migration cannot be retried without a database restore;
- any runtime membership can reach owner or definer privileges;
- any application table remains owned by a runtime or legacy `elevator_app`
  identity.

## 6. Controlled Security Objects

With Web and Worker still stopped, execute these files in order. The DBA
identity must have membership in both `elevator_owner` and
`elevator_pgboss_owner`, or must be the controlled-window superuser:

```text
09a-legacy-pgboss-ownership.sql
03-security-support.sql
03-security-functions.sql
04-command-functions.sql
05-context-guards.sql
06-acl-signature-closure.sql
09-formal-runtime-acl.sql
```

For a database already carrying the earlier formal ACL from `25a94f98`,
do not rerun the full `09-formal-runtime-acl.sql` merely to add this fix.
Capture `09c-effective-runtime-acl-snapshot.sql`, run
`09b-formal-runtime-acl-upgrade.sql`, and capture the snapshot again. The only
effective additions must be the two Web `updatedAt` column grants and the
Worker/Maintenance `SELECT` grants on the five P1-3 chain tables. The full
`09` remains the install path for a new or fully reset formal environment.

Run `09a-legacy-pgboss-ownership.sql` with:

```text
-v expected_database=<exact-current-database>
-v expected_pgboss_schema=pgboss
-v expected_legacy_owner=elevator_app
```

It transfers only the `pgboss` schema and objects owned by the exact legacy
owner to `elevator_pgboss_owner`, preserving queue, job and schedule history.

Every file must use `psql`, `ON_ERROR_STOP=1`, a fresh connection, and the exact
target identity record. Preserve the first error and SQLSTATE if any file
fails.

After `06`:

- all 19 registry functions exist once with the recorded signatures;
- function owners are `elevator_sales_definer`;
- definer functions use `search_path=pg_catalog`;
- PUBLIC, Web and Worker have no helper, resolver, audit or disabled-operation
  EXECUTE;
- Web and Worker have no direct SalesHandoff/SalesFollowUpNote DML;
- Web, Worker and Maintenance have no DDL or private sales-schema access;
- `pgboss` and all contained objects are owned by NOLOGIN
  `elevator_pgboss_owner`;
- the old project-only unique remains present;
- no exact-context row has been removed or guessed.

After `09b` on an existing formal ACL:

- Web `file` UPDATE is exactly `currentVersionId, updatedAt`;
- Web `file_version` UPDATE is exactly `integrityStatus,
  lastIntegrityVerifiedAt, recognitionStatus, updatedAt`;
- table-wide Web UPDATE remains denied on both tables;
- Worker/Maintenance can read Intent, Attempt, binding, lifecycle and operation
  rows required by the P1-3 deferred triggers;
- Worker/Maintenance retain no INSERT, UPDATE, DELETE or TRUNCATE privilege on
  those five P1-3 tables;
- sales-command, schema, sequence and pg-boss grants remain unchanged.

STOP on any signature, owner, search path, trigger or ACL mismatch. Do not
repair by granting direct table access.

## 6.1 pg-boss Bootstrap

`09-formal-runtime-acl.sql` creates the `pgboss` schema or transfers an
existing v2 installation to NOLOGIN `elevator_pgboss_owner`. It transfers all
current tables/partitions, sequences, functions and enum types, revokes runtime
DDL and installs owner default privileges. It also revokes the implicit
`PUBLIC EXECUTE` globally for functions created by the dedicated pg-boss
owner, while retaining the pgboss Schema grants for Web and Worker.
Legacy Maintenance defaults are removed only after the script proves that
every surviving default-ACL entry belongs to the pgboss Schema.

Before enabling the installer, run
`11a-pgboss-pre-bootstrap-verification.sql`. It accepts `EMPTY` or an existing
`POPULATED` queue installation and checks ownership and effective ACLs without
requiring the schedule that bootstrap has not created yet.

Enable `elevator_pgboss_installer_login_v2`, set
`PGBOSS_INSTALL_DATABASE_URL` to that LOGIN, then run:

```text
pnpm --filter @elevator/worker db:bootstrap:pgboss
```

The bootstrap installs/migrates pg-boss, creates `system-jobs`,
`file-recognition`, `file-maintenance`, and registers the 15-minute
maintenance schedule. It must run without Web or Worker traffic. Disable the
installer LOGIN immediately after the bootstrap, rerun `09` to normalize ACLs,
then run `11b-pgboss-post-bootstrap-verification.sql` and require
`pgboss_state=POPULATED` and the schedule row.

STOP if pg-boss installs under any owner other than
`elevator_pgboss_owner`, if Maintenance becomes schema owner or member, if a
runtime role gains schema CREATE, if any current or future pg-boss object is
reachable by `PUBLIC`, or if any queue partition is not covered by the declared
default privileges.

The Worker process owns periodic scheduling and queue consumption. Its both
startup and 15-minute scheduled callbacks invoke the same
`runFileMaintenance` implementation. The Worker's pg-boss connection uses the
Worker runtime; `MAINTENANCE_DATABASE_URL` is used only for the database work
inside that job. Acceptance must show the `pgboss.schedule` row and a
`file-maintenance` job completing after it is enqueued.

After Worker startup, enqueue one explicit acceptance job through the Worker
runtime:

```text
pnpm --filter @elevator/worker pgboss:acceptance:enqueue
```

Record the returned `jobId`, wait for Worker consumption, then run
`12-pgboss-schedule-consumption-check.sql` with that job ID. The job must be
`completed`; enqueue alone is not a pass.

Separately observe a job created by the registered cron schedule. The job
created by the schedule must have an empty/default schedule payload rather than
the explicit `R5_PGBOSS_ACCEPTANCE` payload, and must also reach `completed`.
The Worker owns scheduling supervision; `PGBOSS_MANAGED_EXTERNALLY=true`
disables runtime schema DDL only.

Run `13-global-default-acl-probe.sql` as the DBA. Its harmless non-pgboss and
pgboss functions are created and rolled back in one transaction. The first
proves the global default removes `PUBLIC EXECUTE`; the second proves Schema
defaults retain only Web/Worker execution.

## 6.2 Runtime Identity Verification

Run `10-runtime-identity-verification.sql` separately as each runtime,
migration and temporary installer LOGIN with:

```text
-v expected_session_role=<approved LOGIN>
-v expected_runtime_role=<mapped NOLOGIN runtime>
```

Every assertion must exit non-zero on failure. Do not substitute
`elevator_test_app` for any positive formal-role test.

Run `15-project-ownership-acl-verification.sql` as the DBA. Also run
`pnpm --filter @elevator/web test:project-ownership:isolated` in a separately
authorized disposable database. The synthetic cases cover exact customer
ownership, a missing binding, and collaborator-only project membership. The
last case must create a new customer and leave the old customer's `userId`
unchanged.

## 7. Claim Key Handover

Use an approved secret manager. The key material must never appear in Git,
shell history, terminal transcript, application logs or this runbook.

1. Generate at least 32 random bytes.
2. Insert one row into `sales_security.actor_hmac_key` with an approved
   environment-specific `key_id`, decoded secret, `not_before` and `not_after`.
3. Give the Web runtime only the matching `SALES_HANDOFF_CLAIM_KEY_ID` and
   `SALES_HANDOFF_CLAIM_SECRET_HEX` through its runtime secret injection.
4. Set `SALES_HANDOFF_COMMAND_MODE=required`.
5. Verify the key row and runtime key ID match without printing the secret.
6. Record a rotation owner and overlap/revocation times.

For rotation, add the next key first, roll all Web instances to that key, drain
Claims signed by the old key, then revoke the old row. Worker receives no Claim
key.

STOP if a secret is printed, the Web and database key IDs differ, the key is
shorter than 32 bytes, the validity window is invalid, or command mode can
silently fall back to direct sales writes. Contract's revoked direct DML is
the final fail-closed control for a misconfigured fallback.

## 8. Contract Gate

The cluster-wide role preflight from section 5.0 must be rerun immediately
before Contract. Contract's `ALTER ROLE "elevator_app" NOLOGIN` is a
transactional Catalog change but remains cluster-wide when committed.

Before Contract, capture an immutable acceptance-evidence digest. It must bind
the candidate ZIP hash, reviewed patch hash, isolated HTTP/Catalog/ACL results
and the target identity record.

Confirm again:

```text
ingress traffic gate: closed
old and new Web instances: stopped
Worker: not using SalesHandoff commands
pg_prepared_xacts in target database: 0
old project-only unique: present
exact-context unique: present and valid
```

Run `07-contract.sql` in one `psql` session after setting the evidence digest:

```text
SET sales_handoff.contract_evidence_sha256 = '<approved-evidence-sha256>';
\i 07-contract.sql
```

The file starts and commits one transaction. Contract fails if the evidence
digest is absent, a final signature is missing, a prepared transaction exists,
the old unique is absent, an old overload remains or a postcheck fails.

Successful Contract must prove:

- the old project-only unique is absent;
- the exact-context unique remains;
- the five named old overloads are absent;
- Web has EXECUTE only on the ten supported command functions;
- Web and Worker direct SalesHandoff/note writes are false;
- the legacy `elevator_app` is NOLOGIN and cannot CONNECT;
- historical bound, legacy-unbound, note and R2 audit rows are unchanged.

STOP before COMMIT on each failed condition.

## 9. Contract Failure Semantics

If Contract returns an error before `COMMIT`, the transaction rolls back. The
pre-Contract database state, including the old project-only unique and
historical sentinel rows, must still be present.

The same rollback must restore the prior cluster role login state because
`ALTER ROLE ... NOLOGIN` is executed inside the Contract transaction. Verify
`elevator_app.rolcanlogin=true`, the old project-only index, the old function
overloads and the pre-Contract grants after the failed transaction. Then use a
new connection with the old application identity against a separately restored
8/8 legacy database to prove the rollback result; the failed session is not
evidence.

That rollback is not a full release rollback. Expand remains committed, and the
old application cannot safely create SelectionRuns against it. Unless a
separately accepted application build can tolerate both schema states, restore
the verified pre-Expand backup and keep traffic closed.

Do not manually recreate a partially removed index, ACL or trigger. Capture the
first SQLSTATE, repair only the repository-external candidate, rebuild a fresh
isolated instance from the approved pre-change backup, and rerun the complete
Expand-to-Contract chain.

If Contract committed but a later defect is found, never recreate the old
project-only unique and never restore an old writer. Use a separately approved
forward-only repair following `08-forward-fix-template.sql`. Preserve every
historical handoff, note and audit row.

## 10. Application Cutover

Deploy the reviewed Web source with the approved database/secret
configuration. Required settings:

```text
SALES_HANDOFF_COMMAND_MODE=required
SALES_HANDOFF_CLAIM_KEY_ID=<matching approved key ID>
SALES_HANDOFF_CLAIM_SECRET_HEX=<injected secret, never logged>
PGBOSS_MANAGED_EXTERNALLY=true
```

Before deployment, use a clean candidate checkout and run:

```text
pnpm install --frozen-lockfile
pnpm db:generate
pnpm build:packages
pnpm --filter @elevator/web build
pnpm --filter @elevator/worker build
```

The Web and Worker production builds must resolve workspace packages through
their generated `package.json` exports and `dist` declarations. START/DEV
servers are diagnostic only and do not satisfy this gate.

Keep `SALES_HANDOFF_MULTI_CONTEXT_WRITE` irrelevant to the command-mode path;
the database exact-context unique is authoritative.

Before starting Web in a DEMO/test rollout, initialize the demo catalog with
the temporary migration identity, not Web. Follow
`DEMO_CATALOG_INITIALIZATION.md`; the initialization command must run with
`current_user=elevator_owner`, then the migration LOGIN must be returned to
`NOLOGIN`. The runtime seed endpoint is test-only.

Process database URLs:

```text
Web DATABASE_URL         -> elevator_web_login_v2
Worker DATABASE_URL      -> elevator_worker_login_v2
Worker MAINTENANCE_DATABASE_URL
                         -> elevator_maintenance_login_v2
Migration DATABASE_URL   -> elevator_migration_login_v2
PGBOSS_INSTALL_DATABASE_URL
                         -> temporary installer LOGIN
```

The Web and Worker pg-boss clients use the corresponding runtime URL with
`PGBOSS_MANAGED_EXTERNALLY=true`. Their `start()` paths therefore do not perform
schema migration, schema creation or background supervision.

Startup order:

1. Start one canary Web instance behind the closed traffic gate.
2. Verify configuration, database role, command signatures, exact-context
   read and sales-table direct-write denial.
3. Run one synthetic `DEMO_MOCK` command canary with an approved test identity.
4. Start the remaining Web instances.
5. Verify every instance reports command mode `required` and the same key ID.
6. Start Worker with `DATABASE_URL` on the Worker LOGIN and
   `MAINTENANCE_DATABASE_URL` on the Maintenance LOGIN. Verify both
   `current_user` mappings, no SalesHandoff command/table write access, and
   that the installer LOGIN is `NOLOGIN`.
7. Open the traffic gate.

STOP if any instance is in disabled/test mode, any direct sales table access is
available, or a missing key returns anything other than a controlled failure.

## 11. Post-Switch Acceptance

Use only synthetic or `DEMO_MOCK` data for smoke checks. Verify:

- Web `(session_user,current_user)` and Worker/Maintenance mappings match the
  role matrix;
- Worker can start its queue loop without schema DDL;
- Worker is the scheduler/consumer; the 15-minute schedule row exists and a
  maintenance job reaches a completed terminal state;
- customer current handoff has exact Requirement/SelectionRun binding;
- customer response does not contain internal notes;
- authorized sales response contains authorized notes;
- a newer historical handoff does not replace the exact current tuple;
- old context remains read-only after requirement version changes;
- a new confirmed Requirement and COMPLETED SelectionRun can create an
  independent handoff;
- repeated follow-up with the same request ID and payload returns the same
  `noteId` with `replayed=true` and creates one note and one success audit;
- CLOSED, LEGACY_UNBOUND, CONTEXT_STALE, CONTEXT_EXISTS,
  CONTEXT_UNAVAILABLE and IDEMPOTENCY_KEY_REUSED receipts are stable on replay;
- `public.audit_log` file-lifecycle writers and behavior are unchanged.

Do not mark deployment complete from unit tests alone. Record HTTP status,
receipt, database row counts, Claim state and R2 audit counts.

## 12. Forward Repair And Recovery

Before Contract commit, recovery is transaction rollback plus the approved
Expand rollback plan.

After Contract commit, the database schema and ACL are forward-only. Recovery
options are:

1. roll back application to a version that uses the final command signatures;
2. apply a reviewed forward-only database repair;
3. restore an approved snapshot only under a separate disaster-recovery
   decision with explicit RPO/RTO acceptance.

Never restore a project-wide single-handoff unique, an old function overload,
direct runtime sales-table grants or a guessed binding for a legacy row.

## 13. Required Evidence

Record and retain:

- source ZIP, candidate patch and every deployed SQL SHA-256;
- target cluster system identifier, database OID/name and server version;
- backup label, LSN, restore-test result;
- role attributes, memberships and ACL query output with secrets redacted;
- migration, Catalog, constraint, index and trigger results;
- Claim key ID and window, never the secret;
- Contract evidence digest, transaction result and postcheck;
- application build SHA and every instance's non-secret configuration proof;
- synthetic smoke HTTP receipts and database row counts;
- first error/SQLSTATE for every failed attempt;
- final historical-row digests;
- release start/end time and Git commit/push status.
