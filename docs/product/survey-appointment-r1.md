# Survey Appointment R1

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
FORWARD MIGRATION: PRESENT
ISOLATED POSTGRESQL 18.7 ACCEPTANCE: PASS
ISOLATED HTTP / BROWSER ACCEPTANCE: PASS
FORMAL MIGRATION / ACL / CONTRACT: NOT EXECUTED
FORMAL DEPLOYMENT: NOT EXECUTED
```

This slice records a survey appointment arrangement only. It does not create a
survey report, engineering conclusion, professional confirmation or quotation
basis.

## Invariant

An appointment is bound to one SalesHandoff in the same project. The Handoff
must remain open, assigned to the proposing salesperson, and bound to the
project's latest `CUSTOMER_CONFIRMED` Requirement and current `COMPLETED`
SelectionRun.

Each appointment can receive at most one customer response. History rows are
append-only. A request to reschedule does not mutate the original appointment;
the assigned salesperson proposes a new appointment, preserving the old
appointment and its response.

An unresponded appointment expires when database time reaches
`proposedAt`. The `<=` comparison deliberately makes the exact boundary
expired. An expired appointment cannot accept a new customer response, but
the assigned salesperson may create a later proposal. A confirmed appointment
remains confirmed and visible in history regardless of its proposed time.

The same request ID returns the original receipt. Concurrent customer
responses are serialized on the project row: one durable response is written
and duplicate submissions return the same response ID.

When two different request IDs concurrently confirm the same appointment, the
first writes the response and the later request receives that same response
ID and `createdAt`. Repeating the later request resolves through its finalized
Claim receipt instead of searching by its own request key. Before returning
the receipt, the command rechecks project read and appointment-response
permission, then verifies the response's customer, project, appointment,
action and note. A revoked customer receives no historical response fields.

Repeated rejected requests use the finalized Claim receipt as well. An expired
request remains `APPOINTMENT_EXPIRED`, and a conflicting response remains
`APPOINTMENT_ALREADY_RESPONDED`; neither retry creates a pending Claim,
response or success audit.

## Permissions

- Sales proposal/read: the SalesHandoff assignee with project-scoped
  `sales.manage`.
- Customer response/read: project-scoped `project.read` and
  `survey.appointment.respond`.
- `SYSTEM_ADMIN` does not automatically receive
  `survey.appointment.respond`.
- Web, Worker and Maintenance have no direct table privileges on
  `survey_appointment` or `survey_appointment_response`.

List reads are authorized inside the controlled SQL function:

- a salesperson must have project-scoped `sales.manage` and be the exact
  `assignedToId`;
- a customer must have project-scoped `project.read` and
  `survey.appointment.respond`;
- an administrator may read for supervision only with project-scoped
  `project.manage`;
- the Handoff must belong to the requested project, and every denied
  consumed Claim is finalized as `REJECTED`.

## Database And Commands

Prisma migration `20261202130000_survey_appointment` creates the two
append-only scheduling tables and their project/foreign-key identity
constraints.

The controlled commands are installed by
`docs/operations/sales-handoff-persistent-binding-r1/24-survey-appointment-candidate.sql`:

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

Mutation commands consume a signed actor Claim, lock the project, revalidate
the exact current context, append the scheduling row and audit event, and
finalize the Claim in the same transaction. Every post-consumption business
rejection is finalized as `REJECTED`, including closed/stale Handoffs, missing
objects, invalid timing, active appointments and conflicting responses.

## Application Entrypoints

- `POST /api/admin/sales/[handoffId]/survey-appointments`
- `POST /api/projects/[projectId]/survey-appointments/[appointmentId]/responses`
- `/admin/sales`
- `/admin/projects/[projectId]`
- `/projects/[projectId]`

The sales workbench lets the assigned salesperson propose a time and shows
current state plus appointment history. The customer project page lets the
customer confirm the latest proposal or request a reschedule. Both pages show
the customer's response note in history, while customer pages never read
sales-internal notes.

If the appointment SQL is not installed, existing project and sales pages
continue to render without an appointment section. Proposal and response APIs
fail closed with `503 SURVEY_APPOINTMENT_COMMAND_UNAVAILABLE`. Only Prisma
`P2010` with PostgreSQL `42883` for one of the three exact appointment
functions receives this treatment; no direct appointment-table fallback is
used.

## Install Order

1. Apply Prisma migration `20261202130000_survey_appointment`.
2. Run `02b-database-ownership-post-migration.sql` with expected migration
   count `27`.
3. Run `pnpm --filter @elevator/web db:seed:mvp-roles`.
4. Run `pnpm --filter @elevator/web db:seed:permissions`.
5. Apply `24-survey-appointment-candidate.sql`.
6. Apply `25-survey-appointment-verification.sql`.

The role seed must run before SQL 24 so the permission catalog and
`CUSTOMER` role are ready. SQL 24 is transactional and grants the three
commands only to `elevator_web_runtime_v2`.

## Required Acceptance

- assigned salesperson proposes an appointment;
- customer confirms or requests a reschedule;
- a reschedule creates a separate later proposal without modifying history;
- two concurrent confirmations return the same response ID and leave one
  response row;
- another salesperson cannot read or propose for the Handoff;
- a customer outside the project cannot respond;
- a changed Requirement/SelectionRun makes the old appointment stale;
- CLOSED Handoffs reject new proposals;
- successful create/respond operations each append one audit event and leave
  no pending Claim;
- an unresponded appointment at or past its proposed time displays
  `已过期` and cannot be confirmed;
- the assigned salesperson can replace an expired proposal without mutating
  history;
- an assigned salesperson, customer and administrator can read; another
  same-project salesperson, revoked customer or cross-project customer cannot;
- denied list requests leave no pending Claim;
- no survey report or conclusion object is created.

The final synthetic-data acceptance produced two immutable appointments, two
responses and four corresponding audit events. Two concurrent confirmations
returned HTTP 200 with the same response ID. A second proposal while the latest
appointment was active returned HTTP 409, another salesperson received HTTP
403, and the database contained no pending survey Claims or `survey_report`
object.

The expiry and scoped-list remediation was repeated on a separate one-time
PostgreSQL 18.7 cluster. An appointment inserted at the database time boundary
returned `409 SURVEY_APPOINTMENT_EXPIRED`, created no response, and finalized
its Claim as `REJECTED`. The assigned salesperson then created a later
proposal. Concurrent confirmation produced one response, and the same request
replayed after the proposed time passed with the original response ID.

In the same acceptance:

- the assigned salesperson, customer and project administrator could read;
- another SALES member in the same project was denied;
- a customer using a different project/handoff combination was denied;
- a customer whose project membership was temporarily revoked was denied;
- every allowed read finalized as `COMPLETED`, every denied read finalized as
  `REJECTED`, and no Claim remained `PENDING`.

The confirmation replay acceptance used two different request IDs against the
same future appointment. The two concurrent HTTP responses and the later
request replay all returned the same response ID and response time. The
database retained exactly one response and one success audit. Replaying after
customer membership revocation returned `SALES_ACCESS_DENIED`; repeated expired
and conflicting requests retained their original controlled rejection and
left no pending Claim.

Formal migration, shared ACL, Contract, deployment and Git publication remain
outside this document's implementation status.
