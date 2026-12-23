# Formal Runtime Role And Permission Matrix

## Connection Binding

The PostgreSQL URL username is the approved LOGIN principal. Its default
database role is bound with both `SET TRUE` membership and
`ALTER ROLE ... SET role`. Therefore:

| Process | `session_user` | `current_user` | URL username |
|---|---|---|---|
| Web | `elevator_web_login_v2` | `elevator_web_runtime_v2` | `elevator_web_login_v2` |
| Worker | `elevator_worker_login_v2` | `elevator_worker_runtime_v2` | `elevator_worker_login_v2` |
| Migration | `elevator_migration_login_v2` | `elevator_owner` | `elevator_migration_login_v2` |
| Maintenance | `elevator_maintenance_login_v2` | `elevator_maintenance_runtime_v2` | `elevator_maintenance_login_v2` |
| pg-boss installer | `elevator_pgboss_installer_login_v2` | `elevator_pgboss_owner` | `elevator_pgboss_installer_login_v2` |

`session_user` remains the accountable LOGIN. `current_user` is the bounded
runtime capability role. Runtime LOGIN roles do not inherit owner, migrator,
sales-definer, or another runtime role.

`elevator_migration_login_v2` starts `NOLOGIN` and is enabled only for the
approved Expand/security window, then returned to `NOLOGIN`.

Before enabling it, the controlled DBA transfers the database, `public`
schema, existing public objects and `_prisma_migrations` to `elevator_owner`.
After Expand, `02b-database-ownership-post-migration.sql` must prove 24/24
migrations and complete owner coverage.

The DBA must provision SCRAM passwords from the approved secret manager after
running `03-login-role-bindings.sql`. Passwords are not in the patch.

## Actual Access Paths

| Table / object | Web | Worker | Maintenance |
|---|---|---|---|
| `user`, `role`, `role_permission`, `user_role` | SELECT | SELECT | none |
| `session` | SELECT/INSERT/UPDATE/DELETE | none | none |
| `account` | SELECT | none | none |
| `customer` | SELECT/INSERT before Contract; SELECT after Contract; no UPDATE | none | none |
| `project` | SELECT/INSERT/UPDATE (`id`) | none | none |
| `building`, `installation_unit` | SELECT/INSERT | none | none |
| advisor tables | SELECT/INSERT; conversation UPDATE (`updatedAt`) | none | none |
| requirement/revision/selection tables | SELECT/INSERT | none | none |
| product tables | SELECT/INSERT; product_model scoped UPDATE | none | none |
| `audit_log` | SELECT/INSERT | INSERT | INSERT |
| `system_metadata` | SELECT | SELECT | SELECT/INSERT/UPDATE |
| file and upload lifecycle tables | Web upload/finalize path only; `file` UPDATE limited to `currentVersionId`,`updatedAt`; FileVersion UPDATE limited to integrity/recognition timestamps | read Intent/Attempt and binding/lifecycle/operation invariants; read/update processing fields | read Intent/Attempt and binding/lifecycle/operation invariants; read/update recovery fields |
| `file_security_event` | SELECT/INSERT | INSERT | INSERT |
| `sales_handoff`, `sales_follow_up_note` | none | none | none |
| `sales_security` | no schema USAGE | none | none |
| `sales_command` | USAGE plus the ten V6 command EXECUTE grants, three reviewed assignment-candidate EXECUTE grants, ten quote/review/publication/response EXECUTE grants, three survey-appointment EXECUTE grants, two survey-attendance EXECUTE grants, three checklist EXECUTE grants, five document-review EXECUTE grants, two project-reviewer assignment EXECUTE grants, and four review-summary EXECUTE grants; legacy Web EXECUTE on `app_sales_create_handoff_v2` is revoked | none | none |
| `quotation_draft`, `quotation_draft_version`, `quotation_draft_line`, `quotation_draft_review`, `quotation_draft_publication`, `quotation_draft_publication_response` | no direct table privileges; controlled quote/review/publication/response commands only | none | none |
| `survey_appointment`, `survey_appointment_response` | no direct table privileges; controlled scheduling commands only | none | none |
| `survey_attendance_record` | no direct table privileges; controlled attendance commands only | none | none |
| `survey_attendance_checklist_item` | no direct table privileges; controlled checklist commands only | none | none |
| `survey_document_submission`, `survey_document_review` | no direct table privileges; controlled document-review commands only | none | none |
| `sales_handoff_review_snapshot`, `sales_handoff_review_snapshot_item` | no direct table privileges; controlled snapshot commands only | none | none |
| `pgboss` tables/sequences/functions | queue producer SELECT/INSERT/UPDATE; no instance registration or scheduler; no DELETE/TRUNCATE; no DDL | queue worker DML and scheduler; no DDL | no access |

For a database already using the earlier formal ACL, apply
`09b-formal-runtime-acl-upgrade.sql` instead of re-running the full `09` ACL
reset. It changes only Web UPDATE on `file`/`file_version` and the read-only
P1-3 chain access of Worker/Maintenance. Use
`09c-effective-runtime-acl-snapshot.sql` before and after to prove that sales
commands, schema grants, sequence grants and pg-boss ACLs are unchanged.

The Worker process remains the pg-boss scheduler and consumer. It executes the
maintenance job through a separate `MAINTENANCE_DATABASE_URL` Prisma
connection. The Maintenance database role has no direct pg-boss schema, table,
sequence or function privilege.

Project creation is a Claim-protected definer command. It accepts no role
identifier and creates exactly one project-scoped `CUSTOMER` assignment for
the authenticated creator in the same database transaction. Web retains no
direct `user_role` INSERT privilege.

`SALES_QUALIFIED` is a global zero-permission role. Its only purpose is to make
an otherwise valid account eligible for the administrator's assignment
candidate pool. It grants no project read, global sales list, sales follow-up
or administrative capability. Project access begins only after the controlled
assignment command creates a project-scoped `SALES` membership.

Customer ownership is resolved only by `customer.userId = actor.userId`.
Project membership in `user_role` is not evidence of ownership and must never
be used to adopt an unbound customer. Both the controlled command and the
temporary compatibility path create a new customer for the authenticated
actor when no exact `userId` binding exists. Neither path needs UPDATE
privilege on `customer`.

DEMO catalog initialization is an installation/test step executed by the
temporary migration identity with `current_user=elevator_owner`; the Web
runtime seed endpoint fails closed outside `NODE_ENV=test`.

The three reviewed assignment-candidate commands are:

```text
sales_command.app_grant_sales_qualification_v1(jsonb,bytea,text,text)
sales_command.app_assign_sales_handoff_v1(jsonb,bytea,text,text,text,text)
sales_command.app_get_customer_sales_handoff_progress_v1(jsonb,bytea,text,text)
```

Only `elevator_web_runtime_v2` receives EXECUTE on these signatures. The
candidate SQL checks this boundary before its first mutation and rejects
unexpected Web grants, direct sales-table privileges, or Worker/Maintenance
EXECUTE.

The ten quote/review/publication/response candidate commands are:

```text
sales_command.app_sales_save_quote_draft_v1(
  jsonb,bytea,text,text,text,jsonb,text,text
)
sales_command.app_sales_submit_quote_draft_v1(
  jsonb,bytea,text,text,text,text
)
sales_command.app_sales_get_quote_draft_v1(
  jsonb,bytea,text,text,text
)
sales_command.app_sales_review_quote_draft_v1(
  jsonb,bytea,text,text,text,text,text
)
sales_command.app_list_quote_reviews_v1(
  jsonb,bytea,text
)
sales_command.app_sales_publish_quote_v1(
  jsonb,bytea,text,text,text,text,text
)
sales_command.app_get_customer_quote_publication_v1(
  jsonb,bytea,text,text
)
sales_command.app_create_customer_quote_response_v1(
  jsonb,bytea,text,text,text,text
)
sales_command.app_list_sales_quote_responses_v1(
  jsonb,bytea,text
)
sales_command.app_append_sales_quote_response_followup_v1(
  jsonb,bytea,text,text,text,text,
  public."SalesHandoffStatus",varchar,text,text
)
```

Only `elevator_web_runtime_v2` receives EXECUTE. The quote and review tables
remain denied to Web, Worker, and Maintenance. The definer role receives only
`SELECT`/`INSERT` on the draft/review tables plus the status and timestamp
columns required by the reviewed transitions. Quote commands verify
project-scoped `sales.manage`, the exact `assignedToId`, the current confirmed
Requirement, and the exact current completed SelectionRun before reading or
mutating a draft. Review commands verify project-scoped `quote.review`, the
same exact current context, and the creator-reviewer separation. Publishing
additionally requires the assigned salesperson, the latest approved version
and matching `sales.manage`. Customer reads require `project.read`, resolve
only the exact current Requirement/SelectionRun context, and return only
published quote fields. Review and publication rows are append-only;
publication is unique per quote version. Response rows are append-only and
unique per publication/customer. The bound follow-up command verifies the
assigned salesperson, exact response/publication relationship and current
context before inserting the normal append-only follow-up note. Customer
reads expose only the public handling state and time, never contact status or
follow-up note text.

The three survey appointment candidate commands are:

```text
sales_command.app_sales_propose_survey_appointment_v1(
  jsonb,bytea,text,text,text,text
)
sales_command.app_customer_respond_survey_appointment_v1(
  jsonb,bytea,text,text,text,text,text
)
sales_command.app_list_survey_appointments_v1(
  jsonb,bytea,text,text,text
)
```

Only `elevator_web_runtime_v2` receives EXECUTE. Web, Worker and Maintenance
have no direct privilege on either appointment table. The sales definer can
only SELECT and INSERT appointment history. Proposal requires the assigned
salesperson, project-scoped `sales.manage`, an open Handoff and the exact
current Requirement/SelectionRun binding. Customer response requires
project-scoped `project.read` plus the customer-only
`survey.appointment.respond`; `SYSTEM_ADMIN` does not receive that permission
from seeding. Both mutation commands finalize a consumed Claim as
`COMPLETED` or `REJECTED` before commit. Appointment and response rows are
append-only, and scheduling never creates a survey finding or conclusion.

The two survey attendance candidate commands are:

```text
sales_command.app_sales_record_survey_attendance_v1(
  jsonb,bytea,text,text,text,text,text,text,text
)
sales_command.app_get_survey_attendance_v1(
  jsonb,bytea,text,text,text
)
```

Only `elevator_web_runtime_v2` receives EXECUTE. The sales definer can only
SELECT and INSERT attendance history; Web, Worker and Maintenance have no
direct privilege on `survey_attendance_record`. Writes require the assigned
salesperson and project-scoped `sales.manage`. Reads allow that salesperson,
the customer with `project.read` and `survey.appointment.respond`, or an
administrator with `project.manage`. Attendance is append-only and records
progress only, not engineering conclusions or formal quotations.

The three survey attendance checklist candidate commands are:

```text
sales_command.app_sales_add_survey_checklist_item_v1(
  jsonb,bytea,text,text,text,text,text
)
sales_command.app_sales_mark_survey_checklist_received_v1(
  jsonb,bytea,text,text,text,text,text
)
sales_command.app_get_survey_attendance_checklist_v1(
  jsonb,bytea,text,text,text,text
)
```

Only `elevator_web_runtime_v2` receives EXECUTE. The sales definer receives
only SELECT/INSERT plus the single status transition UPDATE. Web, Worker and
Maintenance have no direct privilege on `survey_attendance_checklist_item`.
Writes require the current assigned salesperson. Checklist item labels and
context are immutable; only `PENDING` to `RECEIVED` is allowed.

The five survey document completeness commands are:

```text
sales_command.app_sales_submit_survey_document_review_v1(
  jsonb,bytea,text,text,text,text
)
sales_command.app_sales_review_survey_document_review_v1(
  jsonb,bytea,text,text,text,text,text
)
sales_command.app_get_survey_document_review_v1(
  jsonb,bytea,text,text,text,text
)
sales_command.app_get_customer_survey_document_review_v1(
  jsonb,bytea,text,text,text,text
)
sales_command.app_list_survey_document_reviews_v1(
  jsonb,bytea,text
)
```

Only `elevator_web_runtime_v2` receives EXECUTE. Web, Worker and Maintenance
have no direct table privilege. Submission requires the current Handoff owner,
`sales.manage`, the exact current Requirement/SelectionRun and an all-received
checklist. Review requires `survey.review`, cannot be self-review, and writes
one append-only decision for a submission version. `SURVEY_REVIEWER` contains
only `project.read` and `survey.review`; `SYSTEM_ADMIN` does not receive this
reviewer permission automatically.

The two project reviewer assignment commands are:

```text
sales_command.app_assign_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
)
sales_command.app_revoke_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
)
```

Only Web receives EXECUTE. The commands require `project.manage`, lock the
project row, and write only an exact project-scoped `QUOTE_REVIEWER` or
`SURVEY_REVIEWER` membership plus append-only audit. Web remains SELECT-only on
`user_role`. `elevator_sales_definer` has SELECT/INSERT/DELETE on `user_role`
for these commands and no UPDATE privilege. Repeated assignments return the
existing receipt without duplicate rows or audit.

The four SalesHandoff review-summary commands are:

```text
sales_command.app_lock_sales_handoff_review_context_v2(
  jsonb,bytea,text,text,text,text
)
sales_command.app_preview_sales_handoff_review_v1(
  jsonb,bytea,text,text,text
)
sales_command.app_sales_create_handoff_v3(
  jsonb,bytea,text,text,text,
  public."SalesHandoffReviewShareMode",text,text,text
)
sales_command.app_get_sales_handoff_review_summary_v1(
  jsonb,bytea,text,text
)
```

Only Web receives EXECUTE. Web has no `USAGE` on `sales_security` and no direct
privilege on either snapshot table. The `sales_definer` role has only the
column reads needed to validate the Project/File/FileVersion/Extraction chain,
the exact manual-review revision, and `SELECT, INSERT` for the immutable
snapshot tables. Preview requires `sales.handoff.create` and `file.read`;
handoff v3 also requires those permissions and rejects a preview whose exact
latest revision digest changed. The lock command validates a signed Claim,
`file.read`, `file.confirm` and the exact Project/pair/field before entering
the Project -> pair -> field lock path. Summary reads require `sales.manage`
and `assignedToId = actor`; `project.manage` alone cannot substitute for the
current Handoff owner. Responses contain only field labels and
`FOLLOW_UP_REQUIRED`.

## pg-boss

- `pgboss` is owned by NOLOGIN `elevator_pgboss_owner`.
- `elevator_pgboss_installer_login_v2` is NOLOGIN outside the approved
  install/upgrade window and maps only to `elevator_pgboss_owner`.
- Runtime roles cannot create/alter/drop `pgboss` objects.
- The bootstrap runs only as the installer LOGIN with
  `PGBOSS_INSTALL_DATABASE_URL`; it installs/migrates the schema and creates
  the three queues.
- The exact legacy `elevator_app` pg-boss owner is migrated by
  `09a-legacy-pgboss-ownership.sql` before `09-formal-runtime-acl.sql`.
- Web runs with `PGBOSS_MANAGED_EXTERNALLY=true`, `migrate=false`,
  `createSchema=false`, `supervise=false`, `schedule=false` and
  `registerInstance=false`.
- Worker runs with schema DDL disabled but keeps scheduling supervision
  enabled so cron-created maintenance jobs are dispatched.
- Default privileges bind future pg-boss tables, sequences and functions to
  the approved runtime roles.
- Future pg-boss tables, sequences and functions revoke every `PUBLIC`
  privilege. PostgreSQL's implicit `PUBLIC EXECUTE` on new functions is
  explicitly removed globally for the dedicated pg-boss owner in addition to
  revoking existing function ACLs.
- Any v2 default privileges recorded under
  `elevator_maintenance_runtime_v2` are also stripped of runtime and
  `PUBLIC` grants so stale defaults cannot revive access after ownership
  migration.
- Existing v2 objects are explicitly transferred from Maintenance to
  `elevator_pgboss_owner`; empty schemas start directly with that owner.

## Not Verified

No role, ACL, table grant or connection identity was changed in this batch.
Actual `session_user`, `current_user`, pg-boss installation, role membership,
SCRAM login, Worker startup and table-operation acceptance remain
`NOT EXECUTED`.
