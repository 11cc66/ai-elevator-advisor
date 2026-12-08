# SalesHandoff Review Summary

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
ISOLATED POSTGRESQL / BROWSER ACCEPTANCE: PASS
FORMAL MIGRATION: NOT EXECUTED
SHARED ACL / CONTRACT / DEPLOYMENT: NOT EXECUTED
```

## Scope

The customer may share the exact ordered PDF extraction pair used for a
SalesHandoff. The candidate snapshots only fields whose latest manual review
in that exact pair is `FOLLOW_UP_REQUIRED`.

The candidate adds:

- `sales_handoff_review_snapshot`, one immutable header per SalesHandoff;
- `sales_handoff_review_snapshot_item`, immutable field snapshots bound to an
  exact manual-review revision;
- a preview command before handoff submission;
- SalesHandoff create command v3 with review sharing;
- an assigned-salesperson-only read command for the public summary.

No new role permission is introduced. Sharing requires the existing
project-scoped `sales.handoff.create` and `file.read`. Reading the SalesHandoff
summary requires project-scoped `sales.manage`, the current Handoff assignee,
and the existing read command context.

## Snapshot States

| State | Meaning |
|---|---|
| `NOT_SHARED` | Customer explicitly did not share review items |
| `SNAPSHOT_EMPTY` | Customer shared the ordered pair, but no latest reviewed field was `FOLLOW_UP_REQUIRED` |
| `SNAPSHOT_ITEMS` | One or more exact reviewed fields were copied into the immutable snapshot |
| `LEGACY_NO_SNAPSHOT` | Historical Handoff pre-dates this candidate; no current data is inferred |

The existing current Requirement/SelectionRun uniqueness remains in force.
The candidate does not overwrite a historical Handoff, owner, status, notes or
binding.

## Database Invariants

- The header belongs to an existing Handoff in the same Project.
- `NOT_SHARED` requires null pair and digest.
- `BOUND_PAIR` requires two distinct extraction IDs and a 64-character digest.
- An item references the header by the exact Handoff/Project/pair tuple.
- An item references the exact manual-review ID, Project, ordered pair,
  field key, revision and `FOLLOW_UP_REQUIRED` status.
- An item label, status and revision are append-only snapshots.
- Item insertion is allowed only in the header's creation transaction.
- Update, delete and truncate are rejected on both tables.
- The header INSERT trigger overwrites any supplied
  `creationTransactionId` with `txid_current()`, so the transaction identity
  is database-owned even when a caller supplies an explicit value.

## Concurrency And Replay

Manual review writes use a Claim-protected lock command that first validates
the HMAC Claim, `file.read` and `file.confirm`, then validates the exact
Project/pair/field. Only after those checks does it acquire:

```text
Project row
-> ordered extraction-pair advisory lock
-> field advisory lock
```

Preview records the digest of the exact latest revisions. Handoff creation
locks the Project and pair, recomputes the digest, and rejects a changed preview
as `SNAPSHOT_STALE` before writing a Handoff or snapshot.

The raw Web wrapper that accepted project/pair/field IDs without a Claim is
removed. Web can execute only
`app_lock_sales_handoff_review_context_v2(jsonb,bytea,text,text,text,text)`.
An unauthorized actor therefore consumes and rejects the Claim without entering
the explicit pair/field lock path. The existing Claim foreign key can still
take PostgreSQL's normal KEY SHARE reference lock while recording the Claim;
that is part of Claim consumption and not the review lock protocol.

Handoff, snapshot header, item rows, R2 audit and Claim finalization execute in
one database transaction. A repeated request with the same request ID and
context returns the original Handoff/snapshot receipt when current permissions
still pass. A revoked actor receives a denial without the historical Handoff or
snapshot identifiers.

The existing first-assignment rule remains unchanged: `assignedToId` may move
only from null to one user. The current snapshot is visible only to that
assignee through the controlled summary command. Effective removal of the
required permission or assignment prevents a replay from returning historical
receipt IDs.

## Runtime Privilege Matrix

| Object | Web runtime | Worker | Maintenance |
|---|---|---|---|
| snapshot header/item tables | no direct DML or SELECT | no access | no access |
| `sales_security` | no schema `USAGE`; no internal function `EXECUTE` | no access | no access |
| raw `app_lock_sales_handoff_review_context_v1` | removed | none | none |
| `sales_command.app_lock_sales_handoff_review_context_v2` | `EXECUTE`, HMAC Claim required | none | none |
| `sales_command.app_preview_sales_handoff_review_v1` | `EXECUTE` | none | none |
| `sales_command.app_sales_create_handoff_v3` | `EXECUTE` | none | none |
| `sales_command.app_get_sales_handoff_review_summary_v1` | `EXECUTE` | none | none |
| legacy `app_sales_create_handoff_v2` | `EXECUTE` revoked | none | none |

`elevator_sales_definer` receives only:

- `SELECT, INSERT` on the two snapshot tables;
- column `SELECT` required to validate the Project -> File -> FileVersion ->
  Extraction chain;
- column `SELECT` for extraction field labels and manual-review status;
- the pre-existing command/audit/Claim privileges.

Web file grants are unchanged. The sales summary does not require or grant
`file.read`; it returns only `fieldLabel` and `FOLLOW_UP_REQUIRED`. Notes, PDF
text, file identifiers, download paths and full-diff access are not returned.
Summary reads require `sales.manage` and `assignedToId = actor`; global
`project.manage` does not substitute for the current owner relationship.

## Apply Order

The V6 Contract (`07-contract.sql`) and formal runtime roles/ACL must already
exist. For an isolated V6 database:

1. Enter the SalesHandoff write-drain window. Remove old Web instances from
   traffic or set `SALES_HANDOFF_COMMAND_MODE=disabled`, restart/drain them,
   and wait for in-flight Handoff and manual-review requests to finish.
2. Apply Prisma migration
   `20261208120000_sales_handoff_review_snapshot`.
3. Run `02b-database-ownership-post-migration.sql` with expected migration
   count `32`.
4. Apply `09-formal-runtime-acl.sql`.
5. Apply `34-sales-handoff-review-summary-candidate.sql`. This migration
   revokes Web v2 handoff creation and makes the v3/Claim paths the only write
   surface.
6. Apply `35-sales-handoff-review-summary-verification.sql`.
7. Deploy the matching Web application, run health checks and v3/Claim smoke
   tests while writes remain drained.
8. Restore SalesHandoff traffic.

SQL 34 begins with a V6 role/schema/function/source-table precheck before its
first mutation. It also accepts a repeat installation after v3 was installed
and v2 Web `EXECUTE` was revoked. Any precheck, DDL, function, grants or
postcheck failure rolls back the entire file.

## Failure Handling

- Before SQL 34 commits, the previous v2 handoff command remains authoritative.
- After SQL 34 commits, the v2 Web EXECUTE grant is absent. An old Web/v2
  instance that receives a handoff write fails closed; keep it out of traffic
  until the matching v3 application is healthy.
- Existing snapshot headers, items and audit rows are additive and must not be
  deleted, updated or truncated during an application rollback.
- To recover by falling back to the pre-change Web/v2 build, keep the new
  tables/data installed, deploy the old build, and explicitly re-grant v2
  `EXECUTE` as a temporary compatibility action. The fallback cannot display
  review snapshots but does not remove them.
- To retry forward, drain the fallback, re-apply SQL 34 to revoke v2, deploy
  the matching v3 build and verify `35-sales-handoff-review-summary-verification.sql`.
- After SQL 34 commits, do not restore direct snapshot-table writes or the raw
  lock wrapper.
- If Web starts without SQL 34, preview/submission fail closed with a controlled
  dependency error; no project-latest or field-name guessing fallback exists.
- Shared-database migration, formal ACL, Contract, deployment and rollback
  require separate authorization.
