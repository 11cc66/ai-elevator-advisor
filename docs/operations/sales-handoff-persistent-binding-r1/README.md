# SalesHandoff Persistent Binding R5 Deployment Assets

## Status

```text
FORMAL SWITCH CANDIDATE V6 PROJECT OWNERSHIP PREPARED
BASELINE: REMOTE HEAD 0bb628dbbc88629c7d76991b0cfa1d9e6442d935
SOURCE: sales-handoff-r5-final-acceptance-evidence-20261129.zip
SOURCE SHA-256:
ADF8D87816C9AACBD370F206B6DFF744CB57A7F04D94A7E93F736631C638401F
FORMAL MIGRATION: NOT EXECUTED
SHARED ACL / OWNERSHIP TRANSFER: NOT EXECUTED
CONTRACT: NOT EXECUTED
DEPLOYMENT: NOT AUTHORIZED
```

This directory contains only deployment inputs derived from the accepted R5
evidence package. It does not contain the isolated acceptance SQL, synthetic
Claim vectors, test keys, fixture grants, real credentials or customer data.

## Repository Targets

| Candidate input | Repository target | Deployment class |
|---|---|---|
| `01-expand-schema.sql` | `prisma/migrations/20261129180000_sales_handoff_persistent_binding_expand/migration.sql` | Forward schema migration |
| `02-roles.sql` | `docs/operations/sales-handoff-persistent-binding-r1/02-roles.sql` | DBA, NOLOGIN groups |
| `03-login-role-bindings.sql` | `docs/operations/sales-handoff-persistent-binding-r1/03-login-role-bindings.sql` | DBA, LOGIN/default-role binding |
| `02-database-ownership.sql` | `docs/operations/sales-handoff-persistent-binding-r1/02-database-ownership.sql` | DBA, maintenance owner |
| `03-security-support.sql` | `docs/operations/sales-handoff-persistent-binding-r1/03-security-support.sql` | Controlled database stage |
| `03-security-functions.sql` | `docs/operations/sales-handoff-persistent-binding-r1/03-security-functions.sql` | Controlled database stage |
| `04-command-functions.sql` | `docs/operations/sales-handoff-persistent-binding-r1/04-command-functions.sql` | Controlled database stage |
| `05-context-guards.sql` | `docs/operations/sales-handoff-persistent-binding-r1/05-context-guards.sql` | Controlled database stage |
| `06-acl-signature-closure.sql` | `docs/operations/sales-handoff-persistent-binding-r1/06-acl-signature-closure.sql` | Controlled database stage |
| `07-contract.sql` | `docs/operations/sales-handoff-persistent-binding-r1/07-contract.sql` | Separately authorized Contract |
| `08-forward-fix-template.sql` | `docs/operations/sales-handoff-persistent-binding-r1/08-forward-fix-template.sql` | Incident-only template |
| `09-formal-runtime-acl.sql` | `docs/operations/sales-handoff-persistent-binding-r1/09-formal-runtime-acl.sql` | Web/Worker/Maintenance and pg-boss ACL |
| `10-runtime-identity-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/10-runtime-identity-verification.sql` | Read-only identity/ACL proof |
| `11-pgboss-installation-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/11-pgboss-installation-verification.sql` | Empty/populated pg-boss ownership and ACL proof |
| `12-pgboss-schedule-consumption-check.sql` | `docs/operations/sales-handoff-persistent-binding-r1/12-pgboss-schedule-consumption-check.sql` | Worker-consumed schedule job proof |
| `13-global-default-acl-probe.sql` | `docs/operations/sales-handoff-persistent-binding-r1/13-global-default-acl-probe.sql` | Transactional global/schema function default ACL proof |
| `15-project-ownership-acl-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/15-project-ownership-acl-verification.sql` | Read-only customer ownership UPDATE denial proof |
| `DEMO_CATALOG_INITIALIZATION.md` | `docs/operations/sales-handoff-persistent-binding-r1/DEMO_CATALOG_INITIALIZATION.md` | Installation/test catalog initialization boundary |
| `PROJECT_OWNERSHIP_ACCEPTANCE.md` | `docs/operations/sales-handoff-persistent-binding-r1/PROJECT_OWNERSHIP_ACCEPTANCE.md` | Synthetic no-binding / exact-owner / collaborator matrix |
| application compatibility diff | Web source and tests | Application release |
| final `sales-command-claim.ts` and `store.ts` | Web source | Application release |

V3 separated NOLOGIN `elevator_pgboss_owner` and the temporary
`elevator_pgboss_installer_login_v2` from daily Maintenance.
V4 adds the dedicated owner's global function default ACL, scoped
Maintenance-default cleanup, and a transactional owner-created probe.
V5 adds a Claim-protected atomic project creation command and moves DEMO
catalog initialization outside Web runtime.
V6 restricts customer ownership to an exact `customer.userId` binding and
removes project-membership-based adoption plus customer UPDATE privileges.
`apps/worker/scripts/enqueue-maintenance-check.ts` prepares an explicit
acceptance job without granting Web or Maintenance additional privileges.

V2 added `apps/worker/scripts/bootstrap-pgboss.ts`,
`ROLE_PERMISSION_MATRIX.md`, and `FORMAL_RUNTIME_ACCEPTANCE.md`.

Only the Expand SQL is registered under `prisma/migrations`. Cluster roles,
ownership transfer, security objects and ACL closure remain explicit
operator stages because they require identities and approvals outside the
schema migration transaction. Contract is deliberately not a Prisma migration:
running an ordinary repository-wide migration command must not silently cross
the write-drain gate.

## Required Reading

The only execution procedure is
[`FORMAL_SWITCH_RUNBOOK.md`](FORMAL_SWITCH_RUNBOOK.md). A successful patch
apply-check, Prisma validation or typecheck does not authorize database or
application deployment.
