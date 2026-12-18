# SalesHandoff Persistent Binding R5 Deployment Assets

## Status

```text
FORMAL SWITCH CANDIDATE V6 PROJECT OWNERSHIP PREPARED
BASELINE: REMOTE HEAD a882445e89876bbceedffc239c8934abbf26534c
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

R1 remediation adds the Phase 3.5 legacy-data gate, executable pre/post
ownership stages, the exact legacy `elevator_app` pg-boss ownership transfer,
and separate pre/post bootstrap pg-boss verification. It remains a candidate
until the independent acceptance is repeated.

## Repository Targets

| Candidate input | Repository target | Deployment class |
|---|---|---|
| `01-expand-schema.sql` | `prisma/migrations/20261129180000_sales_handoff_persistent_binding_expand/migration.sql` | Forward schema migration |
| `02-roles.sql` | `docs/operations/sales-handoff-persistent-binding-r1/02-roles.sql` | DBA, NOLOGIN groups |
| `03-login-role-bindings.sql` | `docs/operations/sales-handoff-persistent-binding-r1/03-login-role-bindings.sql` | DBA, LOGIN/default-role binding |
| `02-database-ownership.sql` | `docs/operations/sales-handoff-persistent-binding-r1/02-database-ownership.sql` | DBA, maintenance owner |
| `02b-database-ownership-post-migration.sql` | `docs/operations/sales-handoff-persistent-binding-r1/02b-database-ownership-post-migration.sql` | Post-migration ownership/Catalog check |
| `00a-legacy-data-preflight.sql` | `docs/operations/sales-handoff-persistent-binding-r1/00a-legacy-data-preflight.sql` | Read-only Phase 3.5 file-history gate |
| `03-security-support.sql` | `docs/operations/sales-handoff-persistent-binding-r1/03-security-support.sql` | Controlled database stage |
| `03-security-functions.sql` | `docs/operations/sales-handoff-persistent-binding-r1/03-security-functions.sql` | Controlled database stage |
| `04-command-functions.sql` | `docs/operations/sales-handoff-persistent-binding-r1/04-command-functions.sql` | Controlled database stage |
| `05-context-guards.sql` | `docs/operations/sales-handoff-persistent-binding-r1/05-context-guards.sql` | Controlled database stage |
| `06-acl-signature-closure.sql` | `docs/operations/sales-handoff-persistent-binding-r1/06-acl-signature-closure.sql` | Controlled database stage |
| `07-contract.sql` | `docs/operations/sales-handoff-persistent-binding-r1/07-contract.sql` | Separately authorized Contract |
| `08-forward-fix-template.sql` | `docs/operations/sales-handoff-persistent-binding-r1/08-forward-fix-template.sql` | Incident-only template |
| `09-formal-runtime-acl.sql` | `docs/operations/sales-handoff-persistent-binding-r1/09-formal-runtime-acl.sql` | Web/Worker/Maintenance and pg-boss ACL |
| `09a-legacy-pgboss-ownership.sql` | `docs/operations/sales-handoff-persistent-binding-r1/09a-legacy-pgboss-ownership.sql` | Exact legacy pg-boss owner transfer |
| `09b-formal-runtime-acl-upgrade.sql` | `docs/operations/sales-handoff-persistent-binding-r1/09b-formal-runtime-acl-upgrade.sql` | Narrow upgrade from the pre-publication-fix formal ACL |
| `09c-effective-runtime-acl-snapshot.sql` | `docs/operations/sales-handoff-persistent-binding-r1/09c-effective-runtime-acl-snapshot.sql` | Read-only normalized effective-permission snapshot |
| `10-runtime-identity-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/10-runtime-identity-verification.sql` | Read-only identity/ACL proof |
| `11-pgboss-installation-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/11-pgboss-installation-verification.sql` | Empty/populated pg-boss ownership and ACL proof |
| `11a-pgboss-pre-bootstrap-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/11a-pgboss-pre-bootstrap-verification.sql` | Pre-bootstrap verification |
| `11b-pgboss-post-bootstrap-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/11b-pgboss-post-bootstrap-verification.sql` | Post-bootstrap schedule/ACL verification |
| `12-pgboss-schedule-consumption-check.sql` | `docs/operations/sales-handoff-persistent-binding-r1/12-pgboss-schedule-consumption-check.sql` | Worker-consumed schedule job proof |
| `13-global-default-acl-probe.sql` | `docs/operations/sales-handoff-persistent-binding-r1/13-global-default-acl-probe.sql` | Transactional global/schema function default ACL proof |
| `15-project-ownership-acl-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/15-project-ownership-acl-verification.sql` | Read-only customer ownership UPDATE denial proof |
| `20-customer-quote-response-candidate.sql` | `docs/operations/sales-handoff-persistent-binding-r1/20-customer-quote-response-candidate.sql` | Quote response schema/functions/ACL after role seed |
| `21-customer-quote-response-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/21-customer-quote-response-verification.sql` | Quote response Catalog and ACL verification |
| `22-sales-quote-response-followup-candidate.sql` | `docs/operations/sales-handoff-persistent-binding-r1/22-sales-quote-response-followup-candidate.sql` | Bound sales handling of customer quote responses |
| `23-sales-quote-response-followup-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/23-sales-quote-response-followup-verification.sql` | Bound follow-up Catalog, ACL and field-isolation verification |
| `24-survey-appointment-candidate.sql` | `docs/operations/sales-handoff-persistent-binding-r1/24-survey-appointment-candidate.sql` | Survey scheduling with database-time expiry and scoped list reads |
| `25-survey-appointment-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/25-survey-appointment-verification.sql` | Read-only survey scheduling Catalog and ACL verification |
| `26-survey-attendance-candidate.sql` | `docs/operations/sales-handoff-persistent-binding-r1/26-survey-attendance-candidate.sql` | Immutable survey attendance progress commands |
| `27-survey-attendance-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/27-survey-attendance-verification.sql` | Survey attendance Catalog, ownership and ACL verification |
| `28-survey-attendance-checklist-candidate.sql` | `docs/operations/sales-handoff-persistent-binding-r1/28-survey-attendance-checklist-candidate.sql` | Customer-visible attendance checklist commands |
| `29-survey-attendance-checklist-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/29-survey-attendance-checklist-verification.sql` | Checklist Catalog, ACL and append-only verification |
| `30-survey-document-review-candidate.sql` | `docs/operations/sales-handoff-persistent-binding-r1/30-survey-document-review-candidate.sql` | Survey document completeness submission and review commands |
| `31-survey-document-review-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/31-survey-document-review-verification.sql` | Document review Catalog, ACL and append-only verification |
| `32-project-reviewer-assignment-candidate.sql` | `docs/operations/sales-handoff-persistent-binding-r1/32-project-reviewer-assignment-candidate.sql` | Project-scoped quote/survey reviewer assignment and revocation |
| `33-project-reviewer-assignment-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/33-project-reviewer-assignment-verification.sql` | Reviewer role, command, ACL and audit verification |
| `34-sales-handoff-review-summary-candidate.sql` | `docs/operations/sales-handoff-persistent-binding-r1/34-sales-handoff-review-summary-candidate.sql` | Ordered-pair review preview, immutable handoff snapshot and assigned-sales summary |
| `35-sales-handoff-review-summary-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/35-sales-handoff-review-summary-verification.sql` | Snapshot, trigger, Claim and runtime ACL verification |
| `36-sales-quote-response-context-identity-fix.sql` | `docs/operations/sales-handoff-persistent-binding-r1/36-sales-quote-response-context-identity-fix.sql` | Forward-only response-list context identity correction for existing installs |
| `37-sales-quote-response-context-identity-verification.sql` | `docs/operations/sales-handoff-persistent-binding-r1/37-sales-quote-response-context-identity-verification.sql` | Exact requirement and selection binding proof for response context state |
| `SALES_HANDOFF_REVIEW_SUMMARY_IMPLEMENTATION.md` | `docs/operations/sales-handoff-persistent-binding-r1/SALES_HANDOFF_REVIEW_SUMMARY_IMPLEMENTATION.md` | Review-summary install, transaction, replay and privilege notes |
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

Customer quote response upgrade order is fixed:

1. Apply Prisma migration `20261201160000_customer_quote_response`.
2. Run `02b-database-ownership-post-migration.sql` with expected count `25`.
3. Run `pnpm --filter @elevator/web db:seed:mvp-roles`.
4. Run `pnpm --filter @elevator/web db:seed:permissions`.
5. Apply `20-customer-quote-response-candidate.sql`.
6. Apply `21-customer-quote-response-verification.sql`.
7. Apply Prisma migration `20261202110000_sales_quote_response_followup`.
8. Run `02b-database-ownership-post-migration.sql` with expected count `26`.
9. Apply `22-sales-quote-response-followup-candidate.sql`.
10. Apply `23-sales-quote-response-followup-verification.sql`.
11. Apply Prisma migration `20261202130000_survey_appointment`.
12. Run `02b-database-ownership-post-migration.sql` with expected count `27`.
13. Run `pnpm --filter @elevator/web db:seed:mvp-roles`.
14. Run `pnpm --filter @elevator/web db:seed:permissions`.
15. Apply `24-survey-appointment-candidate.sql`.
16. Apply `25-survey-appointment-verification.sql`.
17. Apply Prisma migration `20261202160000_survey_attendance`.
18. Run `02b-database-ownership-post-migration.sql` with expected count `28`.
19. Apply `26-survey-attendance-candidate.sql`.
20. Apply `27-survey-attendance-verification.sql`.
21. Apply Prisma migration `20261202170000_survey_attendance_checklist`.
22. Run `02b-database-ownership-post-migration.sql` with expected count `29`.
23. Apply Prisma migration `20261202190000_survey_document_review`.
24. Run `02b-database-ownership-post-migration.sql` with expected count `30`.
25. Run `pnpm --filter @elevator/web db:seed:mvp-roles`.
26. Run `pnpm --filter @elevator/web db:seed:permissions`.
27. Apply `28-survey-attendance-checklist-candidate.sql`.
28. Apply `29-survey-attendance-checklist-verification.sql`.
29. Apply `30-survey-document-review-candidate.sql`.
30. Apply `31-survey-document-review-verification.sql`.
31. Apply `32-project-reviewer-assignment-candidate.sql`.
32. Apply `33-project-reviewer-assignment-verification.sql`.
33. Apply Prisma migration `20261208120000_sales_handoff_review_snapshot`.
34. Run `02b-database-ownership-post-migration.sql` with expected count `32`.
35. Apply `09-formal-runtime-acl.sql`.
36. Apply `34-sales-handoff-review-summary-candidate.sql`.
37. Apply `35-sales-handoff-review-summary-verification.sql`.
38. Apply `36-sales-quote-response-context-identity-fix.sql`.
39. Apply `37-sales-quote-response-context-identity-verification.sql`.

For the customer quote adjustment choice, apply Prisma migration
`20261218100000_quote_adjustment_response`, then run
`38-customer-quote-adjustment-response-candidate.sql` against the database
with the existing quote response write command installed. Bring up the Web
version that supports the new response type after those database steps.
The original customer response types and version bindings still apply.

For the sales adjustment-revision workflow, keep SQL `38` installed and then:

1. apply Prisma migration `20261218110000_quote_adjustment_revision`;
2. run `39-sales-quote-adjustment-revision-candidate.sql`;
3. run `40-sales-quote-adjustment-revision-verification.sql`.

The candidate SQL installs the revision creation command, makes customer
reads use the latest published quote, rejects responses and sales handling on
superseded publications, and grants only the Web runtime execute permission
while keeping direct revision-table access with `elevator_sales_definer`.
Fresh environments run `prisma migrate deploy` to the latest migration first,
then apply SQL `38`, `39`, and `40` in that order.

SQL `20` and `22` contain the corrected response-list definition for fresh
installs. Existing installs must apply forward fix `36` before verification
`37`; the fix replaces only the read function and preserves ownership,
`SECURITY DEFINER`, and existing runtime ACL.

The seed stages establish `quote.respond` on the `CUSTOMER` role while
leaving `SYSTEM_ADMIN` without that customer-only permission. Do not install
SQL 20 before these seed checks pass.

The final seed stages establish `survey.appointment.respond` on the `CUSTOMER`
role while leaving `SYSTEM_ADMIN` without it. They must run after migration
27 and before SQL 24. The appointment SQL installs three signed commands and
grants EXECUTE only to `elevator_web_runtime_v2`; Web still has no direct
SELECT or INSERT privilege on either appointment table.

Attendance progress adds no new role permission. The record write command
requires the assigned salesperson with `sales.manage`; reads allow the assigned
salesperson, the customer with `project.read` and
`survey.appointment.respond`, or an administrator with `project.manage`.
Web, Worker and Maintenance have no direct privilege on
`survey_attendance_record`.

The checklist migration and SQL add no role permission. Writes require the
current assigned salesperson and `sales.manage`; reads allow that salesperson,
the customer with `project.read` plus `survey.appointment.respond`, or an
administrator with `project.manage`. Checklist rows are insert-only except the
single `PENDING` to `RECEIVED` transition.

Document completeness review adds the project-scoped `survey.review`
permission and the `SURVEY_REVIEWER` role. Submission snapshots the exact
attendance context and all received checklist items. A pending or complete
submission freezes checklist mutation; a returned submission permits
supplementation and a new version. Reviews are append-only and cannot be
performed by the submitting salesperson.

Project reviewer assignment installs after SQL 31. It writes only the exact
project-scoped `QUOTE_REVIEWER` or `SURVEY_REVIEWER` membership through signed
commands, records append-only assignment/revocation audit, and does not grant
Web direct `user_role` writes. Repeating an existing assignment returns the
same assignment receipt without duplicate rows or audit.

## Required Reading

The only execution procedure is
[`FORMAL_SWITCH_RUNBOOK.md`](FORMAL_SWITCH_RUNBOOK.md). A successful patch
apply-check, Prisma validation or typecheck does not authorize database or
application deployment.
