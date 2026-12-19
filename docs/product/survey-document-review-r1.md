# Survey Document Completeness Review R1

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
FORWARD MIGRATION: PRESENT
CANDIDATE SQL / VERIFICATION: PRESENT
ISOLATED POSTGRESQL 18.7 ACCEPTANCE: PASS
ISOLATED PLAYWRIGHT HTTP / PAGE ACCEPTANCE: PASS
FORMAL MIGRATION / ACL / CONTRACT: NOT EXECUTED
FORMAL DEPLOYMENT: NOT EXECUTED
```

This slice confirms whether the current survey attendance record and its
received checklist are complete enough for the next internal step. It does
not record engineering conclusions, professional confirmation or quotation
approval.

## Invariant

A submission belongs to one project, SalesHandoff, attendance record,
Requirement revision and SelectionRun. The salesperson must be the current
Handoff owner and have `sales.manage`.

Submitting requires that every checklist item in that exact context is
`RECEIVED`. The command creates an immutable JSON snapshot containing the
item IDs, labels, creation times and received times. Later checklist changes
are rejected while the latest submission is `PENDING_REVIEW` or `COMPLETE`;
after `RETURNED`, the salesperson can supplement the checklist and create a
new submission version.

The submission sequence is:

```text
no submission -> PENDING_REVIEW -> RETURNED -> PENDING_REVIEW -> COMPLETE
                                  \--------------------------> COMPLETE
```

`RETURNED` and `COMPLETE` are terminal for a submission version. A later
review uses a new submission version and never changes an older one.

## Review Authority

- Sales submit/read: current assigned salesperson with `sales.manage`.
- Review: project-scoped or global `survey.review`.
- Customer read: `project.read` plus `survey.appointment.respond`.
- Administrator read: `project.manage`.
- The submitting salesperson cannot review their own submission.
- `SYSTEM_ADMIN` does not receive `survey.review` from the role seed.
- A revoked reviewer receives `403` before any historical submission ID or
  timestamp is returned.

Customer output is limited to the public status, submission and review times,
checklist item count and a reviewer-authored public supplement request.
Reviewer identity, checklist snapshot details and any internal fields are not
returned to the customer.

## Database

Migration `20261202190000_survey_document_review` adds:

- `survey_document_submission`;
- `survey_document_review`;
- exact composite context foreign keys;
- append-only and one-way status triggers;
- a checklist freeze while a submission is pending or complete.

The forward command assets are:

```text
30-survey-document-review-candidate.sql
31-survey-document-review-verification.sql
```

Install order:

1. Apply Prisma migration `20261202190000_survey_document_review`.
2. Run `pnpm --filter @elevator/web db:seed:mvp-roles`.
3. Run `pnpm --filter @elevator/web db:seed:permissions`.
4. Apply SQL 28 and SQL 29 so checklist writes can enforce the freeze state.
5. Apply SQL 30.
6. Apply SQL 31.

SQL 30 rejects before its first mutation when the migration, V6 command
contract, formal roles, prior checklist command or `survey.review` seed are
missing.

## Commands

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
have no direct table privilege. `elevator_sales_definer` receives only the
table operations needed by the controlled commands.

## Entrypoints

- `POST /api/admin/sales/[handoffId]/survey-attendance/[attendanceId]/document-review`
- `POST /api/admin/survey-document-reviews/[submissionId]`
- `/admin/sales`
- `/admin/survey-document-reviews`
- `/projects/[projectId]`

If SQL 30 is not installed, the three pages remain available and show an
explicit unavailable state. Mutation requests return
`503 SURVEY_DOCUMENT_REVIEW_COMMAND_UNAVAILABLE`; there is no direct table
fallback.

## Acceptance

The isolated Playwright flow created a new `DEMO_MOCK` project and used normal
HTTP entrypoints for requirement confirmation, selection, Handoff assignment,
appointment confirmation, attendance and checklist records.

Verified results:

- incomplete checklist submission and exact replay both returned
  `409 SURVEY_DOCUMENT_CHECKLIST_INCOMPLETE`;
- successful submission replay returned the same submission and version;
- reviewer return and exact replay returned the same decision and review time;
- customer page displayed `待补充` and the exact public supplement request;
- sales supplemented the checklist and created submission v2;
- reviewer confirmation and exact replay returned the same `COMPLETE` result;
- customer and sales pages displayed `资料齐全`;
- revoked reviewer replay returned `403` without a historical submission ID;
- restored permission allowed the same review receipt to replay;
- two submissions retained snapshots of 2 and 3 items;
- two review rows retained the `RETURNED` and `CONFIRMED` decisions;
- exactly four document review business audits were written;
- final pending Claim count was 0;
- after temporarily hiding all five candidate commands, sales, customer and
  reviewer pages still returned 200 with the expected unavailable states.

## Boundaries

Checklist entries track material receipt, not file upload completion. Private
attachments continue to use the separate upload, scan and file ACL lifecycle.
No real customer data, engineering decision, quotation approval, formal
database migration, shared ACL, Contract or deployment is included.

## R1 Checklist Freeze Correction

The checklist add and receive commands now take the same project row lock as
document submission, then inspect the latest submission status. A fresh write
against `PENDING_REVIEW` or `COMPLETE` finalizes the Claim as `REJECTED`,
returns `CHECKLIST_FROZEN`, and is exposed as:

```text
409 SURVEY_CHECKLIST_FROZEN
```

Replaying the same request and payload restores that rejection. A previously
successful add or receive receipt remains replayable when the current sales
permission and owner checks still pass, even after the checklist is frozen.
The database trigger remains as defense in depth.

The sales checklist remains visible in frozen states but hides add/receive
controls and displays the reason. A `RETURNED` submission restores editable
behavior.

Isolated R1 acceptance used a new database in PostgreSQL 18.7:

- concurrent submission and checklist add resolved to one valid serialization;
  the submit retry succeeded only after the concurrent item was received;
- every item in the submitted snapshot was `RECEIVED` and the snapshot count
  matched the attendance item count;
- pending and complete direct add/receive calls and their exact replays all
  returned `409 SURVEY_CHECKLIST_FROZEN`;
- successful pre-freeze add and receive request replays returned 200 with the
  original item IDs;
- after `RETURNED`, the sales page restored the add control and a new item was
  accepted, received and submitted as version 2;
- after `COMPLETE`, the sales page remained visible but read-only;
- final pending Claim count was 0 and only the two document submissions and
  two business review audits were retained.
