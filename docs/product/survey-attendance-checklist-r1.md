# Survey Attendance Checklist R1

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
FORWARD MIGRATION: PRESENT
ISOLATED POSTGRESQL 18.7 ACCEPTANCE: PASS
ISOLATED HTTP / BROWSER ACCEPTANCE: PASS
FORMAL MIGRATION / ACL / CONTRACT: NOT EXECUTED
FORMAL DEPLOYMENT: NOT EXECUTED
```

This slice tracks customer-visible information still required after a survey
visit. It does not upload attachments or create engineering conclusions,
professional confirmation or quotation content.

## Invariant

A checklist item belongs to one immutable attendance record and the same
project, SalesHandoff, Requirement revision and SelectionRun.

The attendance record's arrival time, pending-materials text and next-step
text remain unchanged. Checklist items are append-only except for one
`PENDING -> RECEIVED` transition.

Labels are unique within an attendance record, ignoring case. Repeating the
same add request returns the original item. Different content creates a new
item only when the current salesperson, Handoff owner and current
Requirement/SelectionRun context still match.

Successful and rejected writes are replayable from the finalized Claim
receipt. Before returning either kind of receipt, the command rechecks the
current sales permission, assigned owner and project/Handoff/attendance/item
bindings. A revoked or non-owner request receives no historical item ID or
timestamp.

Attachments are not part of this table. Any later attachment must use the
existing private upload, file ACL and scan gates.

## Permissions

- Sales write/read: current assigned salesperson with `sales.manage`.
- Customer read: `project.read` plus `survey.appointment.respond`.
- Administrator read: `project.manage`.
- Web, Worker and Maintenance have no direct checklist-table privilege.

Customer output is limited to label, status and received time.

## Database And Commands

Migration `20261202170000_survey_attendance_checklist` adds the checklist
table, one-way status guard, context foreign keys and label uniqueness.

Commands:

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

Install order:

1. Apply migration `20261202170000_survey_attendance_checklist`.
2. Run `02b-database-ownership-post-migration.sql` with expected count `29`.
3. Apply `28-survey-attendance-checklist-candidate.sql`.
4. Apply `29-survey-attendance-checklist-verification.sql`.

## Entrypoints

- `POST /api/admin/sales/[handoffId]/survey-attendance/[attendanceId]/checklist-items`
- `POST /api/admin/sales/[handoffId]/survey-attendance/[attendanceId]/checklist-items/[itemId]/received`
- `/admin/sales`
- `/projects/[projectId]`

When checklist commands are unavailable, the attendance record and all other
project pages remain available.

## Required Acceptance

- assigned salesperson adds a customer-visible item;
- same request returns the same item;
- customer sees pending label and status;
- assigned salesperson marks the item received;
- customer sees received status and time;
- non-owner and cross-project requests are denied;
- a Requirement change preserves historical item rows but blocks new writes
  against the old attendance context;
- missing checklist commands leave the original pages operational.

The isolated acceptance added one pending item and replayed the same request
without creating a duplicate. The customer page displayed the pending label.
The assigned salesperson marked it received; the exact retry returned the same
received time. The customer page then displayed `已收到`.

The same-context customer read succeeded. Cross-project customer read and
same-project non-owner write were denied. After creating and confirming a new
Requirement version and a new COMPLETED SelectionRun, the historical item and
its received state remained in the database, while a new checklist write
against the old attendance context returned `409 SALES_HANDOFF_CONTEXT_STALE`.
The project page remained available. The original attendance text, Requirement
and SelectionRun binding remained unchanged, and no private file row was
created.

A separate replay acceptance reissued the exact same request IDs and payloads:

- exact-label and case-only duplicate adds retained
  `409 SURVEY_CHECKLIST_ITEM_EXISTS`;
- re-marking a received item retained
  `409 CHECKLIST_ITEM_ALREADY_RECEIVED`;
- receiving after a Requirement change retained
  `409 SALES_HANDOFF_CONTEXT_STALE`;
- successful add and receive replays returned the original item ID and times;
- revoked and non-owner replays returned 403 without item IDs or timestamps;
- retries added no item or business audit and left no pending Claim.
