# Quote Internal Review R1

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
ISOLATED POSTGRESQL 18.7 ACCEPTANCE: PASS
ISOLATED HTTP / BROWSER ACCEPTANCE: PASS
FORMAL MIGRATION / ACL / CONTRACT: NOT EXECUTED
FORMAL DEPLOYMENT: NOT EXECUTED
```

This slice keeps draft quotations internal and customer-invisible. It adds one
project-scoped reviewer permission and does not reuse `sales.manage`.

## Permission Model

- `QUOTE_REVIEWER` contains only `project.read` and `quote.review`.
- `SYSTEM_ADMIN` does not automatically receive `quote.review`.
- A reviewer can review only versions in projects where the actor has
  `quote.review`.
- A version creator cannot review that version.
- Web, Worker, and Maintenance have no direct SELECT/DML privilege on
  `quotation_draft_review`.

## Version States

```text
DRAFT
-> INTERNAL_REVIEW_PENDING
-> INTERNAL_REVIEW_REJECTED
-> new DRAFT version based on the rejected version
-> INTERNAL_REVIEW_PENDING
-> INTERNAL_REVIEW_APPROVED
```

- Rejection requires a nonblank reason.
- Approval may include an optional reason.
- `INTERNAL_REVIEW_PENDING` and `INTERNAL_REVIEW_APPROVED` versions are locked.
- A rejected version remains immutable and visible in history.
- An approved version cannot be replaced by another draft in the same
  SalesHandoff/Requirement/SelectionRun context.
- The same context retains one quotation draft and sequential versions.

## Database Objects

`prisma/migrations/20261201130000_quote_internal_review_status_values`
adds the two terminal review statuses. PostgreSQL enum changes must remain in a
separate migration transaction from code that uses the new labels.

`prisma/migrations/20261201131000_quote_internal_review_schema` adds:

- `quotation_draft_review`;
- one review per quote version;
- reason and protocol constraints;
- append-only update/delete guard;
- deferred review/binding consistency triggers.

The command candidate
`docs/operations/sales-handoff-persistent-binding-r1/16-sales-quote-command-candidate.sql`
adds:

```text
sales_command.app_sales_review_quote_draft_v1(
  jsonb,bytea,text,text,text,text,text
)
sales_command.app_list_quote_reviews_v1(
  jsonb,bytea,text
)
```

Both commands consume a signed actor Claim. The mutation command locks the
project, current SalesHandoff, draft, and version; revalidates the latest
confirmed Requirement and current completed SelectionRun; writes the review,
status transition, audit event, and Claim receipt in one transaction.

## Application Entrypoints

- `/admin/quote-reviews`
- `/admin/quote-reviews/[versionId]?projectId=...`
- `POST /api/admin/quote-reviews/[versionId]`
- `/admin/sales/[handoffId]/quote?projectId=...`

The sales page shows review state and reason history. Customer project pages do
not read or render quotation lines, amounts, reviewer identities, review
reasons, or internal audit data.

## Verification

The isolated acceptance performed:

- 23 Prisma migrations from an empty database;
- Contract, assignment SQL, quote/review SQL, and quote verification;
- HTTP submission, rejection, replacement draft, resubmission, approval, and
  duplicate-decision denial;
- customer-page isolation;
- sales self-review denial;
- append-only review update/delete denial;
- exact Web command ACLs with no direct quote-table access;
- Playwright page checks for customer, sales, reviewer, and approved states.

The exact commands, logs, screenshots, and database counts are retained outside
the repository evidence directory for this candidate.

## Upgrade From PR #5

The upgrade target is the merged PR #5 state at
`827cc193c8e6cfad6c601c987f7ce6cc1e37f5fb`, with 21 applied migrations.

Stop Web and Worker writers before applying the database changes. Use this
order:

```text
verify target database identity and take a recoverable backup
-> enable migration LOGIN
-> apply migrations
  20261201130000_quote_internal_review_status_values
  20261201131000_quote_internal_review_schema
-> disable migration LOGIN
-> run 02b-database-ownership-post-migration.sql with expected count 23
-> run 16-sales-quote-command-candidate.sql
-> run 17-sales-quote-verification.sql
-> run db:seed:mvp-roles
-> configure Claim signing and start the new Web release
```

The updated 16 SQL accepts either zero or exactly the three previously
installed PR #5 quote commands before installation. Any partial legacy quote
installation, unexpected Web EXECUTE grant, direct quote-table privilege, or
non-Web command grant stops the transaction before its first mutation.

Do not modify old quotation versions, lines or audit rows during this upgrade.
Existing DRAFT and INTERNAL_REVIEW_PENDING versions remain readable and become
available to the new review workflow after the controlled SQL and role seed.
