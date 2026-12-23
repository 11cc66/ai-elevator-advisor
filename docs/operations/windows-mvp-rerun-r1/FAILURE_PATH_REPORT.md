# Empty-Database Failure Path Report

## Scope

This report verifies the failure-safe PowerShell sequence in
[`README.md`](README.md). No business code was changed.

The test used a disposable database:

```text
PostgreSQL: 18.7
Port: 55442
Database: elevator_windows_mvp_failpath2_f65309d_20261211
```

## Injected Failure

After role creation, database creation and all 32 Prisma Migrations, the
Migration LOGIN window intentionally executed:

```sql
SELECT 1 / 0;
```

The command returned non-zero and the checked runner recorded:

```text
ERROR: division by zero
PRIMARY_FAILURE=COMMAND_FAILED:INTENTIONAL_CRITICAL_PSQL_FAILURE:exit=1
```

No Seed, security installation, pg-boss bootstrap, Contract or Candidate SQL
ran after the failure:

```text
SUBSEQUENT_INITIALIZATION_REACHED=False
POST_FAILURE_STATE=0|true|true
```

The post-failure state means:

- `0` users, so Seed did not run;
- `sales_security.actor_hmac_key` is absent;
- `pgboss.version` is absent.

## Cleanup

Even after the primary failure, both `NOLOGIN` commands were executed and
their exit codes checked independently:

```text
NOLOGIN_RESULT=elevator_pgboss_installer_login_v2:exit=0
NOLOGIN_RESULT=elevator_migration_login_v2:exit=0
TEMPORARY_ROLE_ASSERTION=PASS
FAILURE_PATH_VALIDATION=PASS
```

A separate final cluster-wide query confirmed that exactly both expected roles
exist and neither can log in:

```text
elevator_migration_login_v2        | f
elevator_pgboss_installer_login_v2 | f
```

## Evidence

- [`logs/07-failure-path-injected.log`](logs/07-failure-path-injected.log)
- [`logs/08-failure-path-final-roles.log`](logs/08-failure-path-final-roles.log)

