# Windows MVP 备份恢复演练报告

## Result

```text
SOURCE HEAD: 71715a2018a48be77ab91a61f533bda7c3703245
BACKUP: PASS
RESTORE: PASS WITH ONE INITIAL ROLE-MAPPING FAILURE
RESTORED PLAYWRIGHT: PASS
SOURCE DATABASE/STORAGE: PRESERVED
SHARED DATABASE: NOT OPERATED
```

## Synthetic Source

- Source PostgreSQL: `55442`
- Source database: `elevator_windows_mvp_merged55_f65309d_20261211`
- Source database OID: `39009`
- Source cluster identifier: `7717740738414912632`
- Source Web/Worker: both stopped; source port 3469 had no listener
- Source web/worker active jobs at backup: `0`
- Source nonterminal extractions at backup: `0`
- Source storage files: `2`
- Project: `6b980620-3477-4ec3-9020-85ec55d84878`
- Publication: `b92a8471-2060-48ff-9ba7-220de5ae3cc6`
- Document review v2:
  `56f14f12-c324-49fd-8ab3-662efa60d99a` (`COMPLETE`)

The source project already contained two recognized `DEMO_MOCK` PDFs,
`RECEIVED` checklist items, a published quote, a customer quote response, and
document completeness review v2.

## Backup

```text
Database dump size: 1,080,124 bytes
Database dump SHA-256:
  65B32FC67C91110BBDB2DC2F192EEA03D76136F8A64164BBD59D862AEF4BFD48
Storage file count: 2
Storage manifest SHA-256:
  acf71d629d3608c027a9752349a64be917a0ef5aac3426b78b879d19406bf5f8
Backup duration: 4.434 seconds
```

## Restore

- Restore PostgreSQL: `55443`
- Restore cluster identifier: `7717758156090674940`
- Restore database: `elevator_windows_mvp_restore_r1_20261211`
- Restore database OID: `16391`
- Restore storage: independent restored directory
- Database restore plus file copy duration: `2.436 seconds`
- New PostgreSQL cluster creation to Web-ready duration:
  `184.871 seconds`

### Initial restoration failure

The first `pg_restore` failed with:

```text
role "postgres" does not exist
Command was:
ALTER FUNCTION sales_security.sales_handoff_review_field_lock_key_v1(...)
OWNER TO postgres;
```

The source dump contains one migration helper function owned by the source
DBA role `postgres`. The target cluster did not yet have that role. The
restore used `--single-transaction --exit-on-error`, so no partial schema was
committed. A local `postgres` DBA role was created as `NOLOGIN`, and restore
then succeeded.

This is a restore runbook gap, not a business-data failure.

### Independent worktree setup failure

The first restored-Web runner invocation stopped in
`INFRASTRUCTURE_PRECHECK` because the new worktree did not yet have
`node_modules`, so `tsx` was unavailable. No Web or Worker process started and
no database write occurred. After `pnpm install --frozen-lockfile`,
`pnpm db:generate` and package builds, the same preflight and browser flow
passed. The runbook therefore requires dependency installation before starting
the restored environment.

## Pre-start identity checks

The restored target showed:

```text
public owner: elevator_owner
sales_security owner: elevator_sales_definer
sales_command owner: elevator_sales_definer
pgboss owner: elevator_pgboss_owner
pgboss tables: 13
queue: file-recognition, file-maintenance,
       windows-mvp-merged55-system-jobs
schedule: file-maintenance */15 * * * *
elevator_migration_login_v2: NOLOGIN
elevator_pgboss_installer_login_v2: NOLOGIN
```

The restored database and storage manifests matched for both PDF versions:

```text
objects/09283eb6-13ad-4330-9b48-f6f9e2ae89a2
objects/c3b38298-528e-4ac4-aa11-a44456e6857a
```

## Browser verification

- Web: http://127.0.0.1:3471
- Login and original project access: PASS
- Published quote and historical response: PASS
- `资料齐全` document review state: PASS
- Original PDF download: HTTP 200
- Downloaded PDF SHA-256:
  `18b24debceddba26346c28f75824fedec1b4bbd48ed726135530679eb89d6bdb`
- Database checksum and downloaded checksum: match
- Cross-project customer access: HTTP 403 / no-access page
- `customer-login-return.spec.ts`: `1 passed (28.7s)`
- `quote-response-revision.spec.ts`: `1 passed (1.9m)`
- Restored Worker processed two new synthetic PDFs:
  both FileVersion and Extraction `COMPLETED`
- pgboss jobs after restored uploads: all `completed`

## Evidence

- [`logs/backup-metadata.json`](logs/backup-metadata.json)
- [`logs/source-terminal-state.log`](logs/source-terminal-state.log)
- [`logs/source-data.log`](logs/source-data.log)
- [`logs/restore-metadata.json`](logs/restore-metadata.json)
- [`logs/restore-end-to-end-metadata.json`](logs/restore-end-to-end-metadata.json)
- [`logs/restored-database-verification.log`](logs/restored-database-verification.log)
- [`logs/restored-runtime-identity.log`](logs/restored-runtime-identity.log)
- [`logs/restored-pgboss-11b.log`](logs/restored-pgboss-11b.log)
- [`logs/restored-file-hash-comparison.json`](logs/restored-file-hash-comparison.json)
- [`logs/restored-readonly-verification.json`](logs/restored-readonly-verification.json)
- [`logs/restored-playwright-run.log`](logs/restored-playwright-run.log)
- [`logs/restored-new-upload-worker-state.log`](logs/restored-new-upload-worker-state.log)
- [`logs/restored-final-identity.log`](logs/restored-final-identity.log)

## R1 Precheck Hardening Revalidation

The follow-up drill re-ran the restored environment from a new disposable
PostgreSQL cluster on port `55444`. The source dump and synthetic source
storage were unchanged from the first drill.

### Failure-before-operation tests

A nested Junction was created under a synthetic storage tree with a sentinel
file in its target. The recursive precheck rejected the Junction and did not
enqueue its children:

```text
REPARSE_REJECTION=STORAGE_REPARSE_POINT_REJECTED:<local-path>
REPARSE_COPY_ATTEMPTED=False
REPARSE_CHILD_NOT_TRAVERSED=true
```

The same test copied a clean storage fixture, generated its expected manifest,
changed one file, and attempted the manifest comparison before starting a
service:

```text
HASH_MISMATCH_REJECTION=RESTORE_STORAGE_MANIFEST_MISMATCH
HASH_MISMATCH_SERVICE_STARTED=False
PRECHECK_NEGATIVE_VALIDATION=PASS
```

### Positive restore

```text
Dump SHA-256:
  65B32FC67C91110BBDB2DC2F192EEA03D76136F8A64164BBD59D862AEF4BFD48
Target cluster identifier:
  7717771505784300280
Target database:
  elevator_windows_mvp_restore_gates_r1_20261211
Target database OID:
  16392
Target public table count before restore:
  0
Source/backup/restored storage file count:
  2 / 2 / 2
Source/backup/restored manifest SHA-256:
  687268F115818B7F6C8604B18FD28DBD23D37EFFD084DE2D4A786D6C65E2BD64
Restore duration:
  3.212 seconds
```

The source manifest was generated before copying, the backup manifest after
copying, and the restored manifest after the database transaction completed.
All three compared equal by relative path, length, and SHA-256. The restored
directory was created only after `pg_restore --exit-on-error
--single-transaction` exited successfully. The restored database's
`storageKey`, size, and checksum also matched both restored files.

### Restored services and regression

The recovered Web and Worker used the same target database, private storage,
and queue:

```text
Web: http://127.0.0.1:3472
Queue: windows-mvp-merged55-system-jobs
Owner/Web/Worker target verification: PASS
Web/Worker/Maintenance runtime identity: PASS
pg-boss post-bootstrap verification: PASS
elevator_migration_login_v2: NOLOGIN
elevator_pgboss_installer_login_v2: NOLOGIN
PostgreSQL DBA compatibility role "postgres": NOLOGIN
```

Browser and read-only results:

```text
customer-login-return.spec.ts: 1 passed (30.5s)
quote-response-revision.spec.ts: 1 passed (1.9m)
Original PDF download: HTTP 200
Original PDF SHA-256:
  18b24debceddba26346c28f75824fedec1b4bbd48ed726135530679eb89d6bdb
Database/download checksum match: true
Cross-project API request: HTTP 403
New synthetic uploads after restore: both FileVersion/Extraction COMPLETED
File-recognition jobs: 4 completed, 0 failed
```

### New evidence

- [`logs/precheck-negative.log`](logs/precheck-negative.log)
- [`logs/precheck-positive.log`](logs/precheck-positive.log)
- [`logs/storage-manifest-comparison.log`](logs/storage-manifest-comparison.log)
- [`logs/runtime-identity.log`](logs/runtime-identity.log)
- [`logs/pgboss-verification.log`](logs/pgboss-verification.log)
- [`logs/database-storage-comparison.json`](logs/database-storage-comparison.json)
- [`logs/web-preflight.log`](logs/web-preflight.log)
- [`logs/playwright-customer-login.log`](logs/playwright-customer-login.log)
- [`logs/playwright-quote-response.log`](logs/playwright-quote-response.log)
- [`logs/readonly-verification.json`](logs/readonly-verification.json)
- [`logs/new-upload-worker-state.log`](logs/new-upload-worker-state.log)
- [`logs/final-identity.log`](logs/final-identity.log)

## Restore Entry Ordering Revalidation

The restore entry now performs these checks before `pg_restore`:

1. Confirm the target restore-storage directory does not exist.
2. Load the previously saved backup manifest.
3. Recursively recheck the backup tree and stop at any Reparse Point.
4. Recompute the backup manifest and compare relative paths, lengths, and
   SHA-256 with the saved manifest.
5. Only then execute the single-transaction database restore.

After a successful database restore, the restore directory is created from an
absent path, copied from the verified backup, checked again for Reparse Points,
and compared with the same saved manifest.

### Failure-before-operation fixtures

A clean storage fixture was copied and its manifest was persisted first. A
nested Junction and sentinel target were then added to the backup tree:

```text
POST_BACKUP_JUNCTION_REJECTION=STORAGE_REPARSE_POINT_REJECTED:<local-path>
POST_BACKUP_PG_RESTORE_ATTEMPTED=False
POST_BACKUP_FILE_COPY_ATTEMPTED=False
POST_BACKUP_CHILD_NOT_TRAVERSED=true
```

A second fixture created a pre-existing restore-storage directory while its
backup manifest still matched:

```text
TARGET_STORAGE_EXISTS_REJECTION=RESTORE_STORAGE_ALREADY_EXISTS
TARGET_STORAGE_PG_RESTORE_ATTEMPTED=False
TARGET_STORAGE_FILE_COPY_ATTEMPTED=False
RESTORE_ENTRY_GATE_NEGATIVE_VALIDATION=PASS
```

### Revised positive restore

The revised gate passed from a separate disposable cluster on port `55445`:

```text
Dump SHA-256:
  65B32FC67C91110BBDB2DC2F192EEA03D76136F8A64164BBD59D862AEF4BFD48
Target cluster identifier:
  7717775677221870068
Target database:
  elevator_windows_mvp_restore_entry_gates_r1_20261211
Target database OID:
  16392
Target public table count before restore:
  0
Restore-entry saved-manifest comparison: PASS
Source/backup/restored manifest SHA-256:
  687268F115818B7F6C8604B18FD28DBD23D37EFFD084DE2D4A786D6C65E2BD64
Restore duration:
  3.129 seconds
```

The restored database/checksum comparison, Web/Worker/Maintenance runtime
identity, pg-boss verification, and `NOLOGIN` role checks all passed.

Evidence:

- [`logs/precheck-entry-order-negative.log`](logs/precheck-entry-order-negative.log)
- [`logs/precheck-entry-order-positive.log`](logs/precheck-entry-order-positive.log)
- [`logs/entry-order-storage-manifest-comparison.log`](logs/entry-order-storage-manifest-comparison.log)
- [`logs/entry-order-runtime-identity.log`](logs/entry-order-runtime-identity.log)
- [`logs/entry-order-pgboss-verification.log`](logs/entry-order-pgboss-verification.log)
- [`logs/entry-order-database-storage-comparison.json`](logs/entry-order-database-storage-comparison.json)
- [`logs/entry-order-final-identity.log`](logs/entry-order-final-identity.log)

## Residual Risks

- This was a local filesystem backup, not provider/object-store backup.
- No backup encryption at rest or off-host copy was tested.
- No point-in-time recovery/WAL archive was tested.
- The source and restored environments use local trust authentication for the
  drill only; this is not a production credential configuration.
- The restored demo remains running for inspection; production deployment and
  shared-database recovery remain out of scope.

