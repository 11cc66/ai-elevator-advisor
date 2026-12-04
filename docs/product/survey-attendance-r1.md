# Survey Attendance R1

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
FORWARD MIGRATION: PRESENT
ISOLATED POSTGRESQL 18.7 ACCEPTANCE: PASS
ISOLATED HTTP / BROWSER ACCEPTANCE: PASS
FORMAL MIGRATION / ACL / CONTRACT: NOT EXECUTED
FORMAL DEPLOYMENT: NOT EXECUTED
```

This slice records field attendance progress only. It does not create survey
findings, engineering conclusions, professional confirmation or formal
quotation content.

## Invariant

An attendance record belongs to exactly one confirmed, current survey
appointment and to the same project and SalesHandoff. It stores the current
Requirement revision and COMPLETED SelectionRun present on the Handoff at the
time of registration.

The original appointment and all reschedule history remain immutable. A
superseded appointment or a changed Requirement/SelectionRun cannot receive a
new attendance record.

One appointment has at most one attendance record. Repeating the same payload
returns the original record. Different attendance content for an already
recorded appointment is rejected.

Rejected attendance requests are replayable from the finalized Claim receipt.
Before returning either a success or rejection receipt, the command rechecks
the current sales permission and confirms that the SalesHandoff is still
assigned to that salesperson and that the project, Handoff and appointment
bindings are exact. A revoked or non-owner salesperson receives no historical
attendance ID or timestamp.

## Permissions

- Sales write/read: the assigned salesperson with project-scoped
  `sales.manage`.
- Customer read: project-scoped `project.read` and
  `survey.appointment.respond`.
- Administrator read: project-scoped `project.manage`.
- Web, Worker and Maintenance have no direct privilege on
  `survey_attendance_record`.

The customer response includes only:

- attendance state;
- actual arrival time;
- public pending materials;
- public next-step arrangement.

Internal notes, engineering conclusions and quotation review data are not
part of this record.

## Database And Commands

Prisma migration `20261202160000_survey_attendance` creates the append-only
table and composite relationships to the project, Handoff, appointment,
Requirement and SelectionRun.

The controlled commands are:

```text
sales_command.app_sales_record_survey_attendance_v1(
  jsonb,bytea,text,text,text,text,text,text,text
)
sales_command.app_get_survey_attendance_v1(
  jsonb,bytea,text,text,text
)
```

Install order:

1. Apply migration `20261202160000_survey_attendance`.
2. Run `02b-database-ownership-post-migration.sql` with expected migration
   count `28`.
3. Apply `26-survey-attendance-candidate.sql`.
4. Apply `27-survey-attendance-verification.sql`.

## Entrypoints

- `POST /api/admin/sales/[handoffId]/survey-attendance`
- `/admin/sales`
- `/projects/[projectId]`

When the attendance SQL is not installed, existing project and sales pages
continue to render. The attendance area reports that field progress is
temporarily unavailable; no direct table fallback is used.

## Required Acceptance

- confirmed current appointment can be recorded by the assigned salesperson;
- repeated identical submission returns the same attendance record;
- different content for the same appointment is rejected;
- another salesperson, cross-project access and superseded appointment are
  rejected;
- Requirement/SelectionRun changes prevent writes for the old appointment;
- customer page displays only the public attendance fields;
- original appointment, response and reschedule history remain unchanged;
- missing attendance commands leave the rest of the pages operational.

The isolated acceptance recorded one attendance record against a confirmed
current appointment and verified its stored Requirement/SelectionRun values
equal the Handoff binding. The same request returned the original attendance
ID and recorded time with one row and one success audit. Different content was
rejected. Another same-project salesperson and a cross-project request were
denied. After creating a newer appointment, the old appointment returned
`APPOINTMENT_STALE`. The customer page showed only the public arrival time,
pending materials and next-step arrangement.

Rejection replay was then exercised on a separate synthetic database:

- a different payload for an already recorded appointment first returned
  `409 SURVEY_ATTENDANCE_ALREADY_RECORDED`; the exact retry returned the same
  result and original attendance ID;
- after a newer appointment appeared, the old appointment first returned
  `409 SURVEY_APPOINTMENT_STALE`; the exact retry returned the same rejection;
- successful replay returned the same attendance ID and recorded time;
- revoking sales project access and replaying as another salesperson were both
  rejected without attendance ID or time fields;
- retries added no attendance row or business audit, and no Claim remained
  `PENDING`.
