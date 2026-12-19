# SalesHandoff First Assignment

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
ISOLATED HTTP / DATABASE ACCEPTANCE: PASS
FORMAL MIGRATION: NOT AUTHORIZED
FORMAL SHARED ACL: NOT EXECUTED
DEPLOYMENT: NOT EXECUTED
```

## Scope

This candidate closes the missing administrator step between a customer-created
SalesHandoff and the assigned salesperson's follow-up work.

The implementation reuses:

- project-scoped `SALES` membership in `user_role`;
- the existing `SalesHandoff.assignedToId` field;
- the existing Claim-protected definer command pattern;
- the append-only R2 audit event table;
- the existing project-scoped sales visibility filter.

No Web runtime grant is added for direct `user_role` INSERT, UPDATE or DELETE.

## Eligibility Model

The candidate adds the zero-permission global role `SALES_QUALIFIED`. An
account is eligible when:

- `user.emailVerified = true`;
- a credential account exists;
- the user has a global `SALES_QUALIFIED` role assignment.

`SALES_QUALIFIED` has no permission rows. It cannot read projects, invoke the
global sales list, enter the administrator inbox or add follow-up notes. It only
makes an account visible in the administrator's assignment candidate list.

An administrator grants qualification through a Claim-protected command and
audited admin API. The target account may have no project membership at all.

The selected target must not already have a SALES assignment on the target
project. Existing SALES members on other projects do not receive access to the
target project.

## Administrator Inbox

`GET /api/admin/sales/assignments` is limited to a globally scoped
`project.manage` actor.

The inbox is derived from the controlled sales read command and contains only a
handoff that:

1. is the exact current bound handoff;
2. corresponds to the latest `CUSTOMER_CONFIRMED` Requirement;
3. corresponds to the unique current `COMPLETED` SelectionRun;
4. is not `CLOSED`;
5. has no effective project-scoped SALES assignment.

The pending row also reports one of:

```text
NO_SALES_OWNER
OWNER_NOT_APPLIED
MULTIPLE_SALES_MEMBERS
MULTIPLE_HISTORICAL_OWNERS
INVALID_SALES_OWNER
INVALID_ASSIGNED_OWNER
```

Ordinary SALES and CUSTOMER actors receive HTTP 403.

`INVALID_ASSIGNED_OWNER` is a terminal first-assignment state: the current
handoff already has an `assignedToId`, but that account has since become
invalid. The administrator inbox displays the reason, omits the assignment
form, and keeps the original owner, binding, status and notes. The command also
rejects any attempt to overwrite the existing owner. By contrast,
`INVALID_SALES_OWNER` describes a current handoff that is still unassigned
because its historical owner or sole project sales member is invalid; that
current handoff remains eligible for the administrator's first assignment.

## Assignment Command

Candidate SQL:

```text
12-sales-assignment-command-candidate.sql
```

Function:

```text
sales_command.app_assign_sales_handoff_v1(
  jsonb, bytea, text, text, text, text
)
```

The function:

- consumes a `SALES_ASSIGN` Claim;
- requires a global `project.manage` permission;
- locks the Project and SalesHandoff rows;
- re-runs the current Requirement/SelectionRun resolver;
- verifies the exact handoff binding;
- rejects stale, closed and unavailable contexts;
- rechecks the target account and sales qualification in the database;
- writes only the first NULL-to-user `assignedToId` transition;
- inserts one project-scoped `SALES` user role;
- writes one `SALES_ASSIGN` R2 audit event;
- stores the terminal Claim receipt in the same transaction.

Same-account repeat requests return the original business result with
`replayed=true` and do not create another audit event. A different account is
rejected with `ASSIGNMENT_CONFLICT`.

Existing project SALES members are not deleted. The handoff's
`assignedToId` plus the controlled list/follow-up filters determine which sales
account may read or continue the current handoff.

The project trigger now permits only a one-time `assignedToId` transition from
NULL to a non-NULL value. Later changes to the assignee remain rejected.

The SQL file starts with a V6 Contract/ACL preflight before its first
`ALTER TABLE`. It refuses an installation unless:

- the post-Contract `sales_handoff_project_context_key` exists and the legacy
  project-only unique index is absent;
- the final V6 create, list, context and follow-up signatures exist;
- the formal runtime roles and private sales schemas exist;
- Web has the post-Contract schema boundary and no direct sales-table DML;
- Worker and Maintenance cannot execute sales command/security functions; and
- every Web sales-function grant is on the reviewed Contract/candidate
  allowlist.

The gate runs before role rows, constraints, functions or ACLs are changed, so
a missing prerequisite rolls back without a partial candidate installation.

## Customer-Safe Progress

Function:

```text
sales_command.app_get_customer_sales_handoff_progress_v1(
  jsonb, bytea, text, text
)
```

The function returns only:

- handoff status / progress state;
- handoff ID and update time;
- the submitted summary when `SalesHandoff.createdById` equals the authenticated
  customer user.

It never returns internal follow-up notes, budget notes or arbitrary sales
conclusions. A stale old handoff is not returned as current progress.

Customer-facing states:

```text
WAITING_ASSIGNMENT
WAITING_FOLLOW_UP
IN_FOLLOW_UP
CUSTOMER_RESPONDED
CLOSED
NONE
```

## New-context owner reuse

When a customer confirms a newer Requirement, completes a new SelectionRun and
creates a new SalesHandoff, the creation command:

1. reads distinct historical non-null handoff owners for the project;
2. reuses the previous owner only when exactly one historical owner exists and
   that account is still a valid project SALES member with a credential;
3. otherwise uses the sole project SALES member only when there is no
   historical owner, exactly one total project SALES membership, and that one
   membership is valid;
4. otherwise leaves `assignedToId` null and records the precise binding for
   administrator resolution.

Historical handoffs retain their requirement/run binding, assigned owner,
status and notes.

One valid and one invalid project SALES membership therefore remains
unassigned as `MULTIPLE_SALES_MEMBERS`. The application inbox and database
create command use the same precedence: unique historical owner, then unique
total-and-valid membership, otherwise administrator resolution.

## Apply Order

For an existing isolated V6 database:

```text
07-contract.sql
-> 09-formal-runtime-acl.sql
-> 12-sales-assignment-command-candidate.sql
-> application candidate deployment
```

For a future formal installation, this command and its exact ACL must be
approved and placed in the release migration/operation sequence. This file is
not registered under `prisma/migrations`.

## Required Formal ACL

The Web runtime retains:

```text
SELECT on user, role, role_permission, user_role
no INSERT/UPDATE/DELETE on user_role
EXECUTE on:
  sales_command.app_grant_sales_qualification_v1(jsonb,bytea,text,text)
  sales_command.app_assign_sales_handoff_v1(jsonb,bytea,text,text,text,text)
  sales_command.app_get_customer_sales_handoff_progress_v1(jsonb,bytea,text,text)
no USAGE on sales_security
no direct SELECT/INSERT/UPDATE/DELETE on sales_handoff or
  sales_follow_up_note
```

`elevator_sales_definer` receives only the additional column privilege needed
to set `SalesHandoff.assignedToId`, plus SELECT on credential accounts for the
target-account recheck. Web still has no INSERT/UPDATE/DELETE on `user_role`.
Worker and Maintenance receive no EXECUTE on any sales command/security
function.

## Failure handling

- The candidate file runs in one transaction. Any function, constraint, role or
  ACL failure rolls back the complete installation.
- Before Contract, existing V6 migration/function state remains usable.
- After candidate commit, an application rollback must keep the candidate role
  and command functions installed; old direct `user_role` writes are not a
  fallback.
- If qualification/assignment succeeds but the application release fails,
  withdraw the Web deployment while retaining candidate role, user_role rows,
  handoff assignments and audit history for forward repair.
- Do not restore the old project-only SalesHandoff uniqueness model.
- If a target owner is invalid or ownership is ambiguous, no automatic
  rebinding is performed. The administrator must choose explicitly.

## Verification Boundary

Isolated application/HTTP acceptance and isolated PostgreSQL catalog/ACL checks
are separate evidence. A formal shared-database migration, ACL change,
Contract, deployment and signed production release remain separately
authorized work.
