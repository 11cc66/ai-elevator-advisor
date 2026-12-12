# Customer Quote Publication R1

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
ISOLATED POSTGRESQL 18.7 ACCEPTANCE: PASS
ISOLATED HTTP / BROWSER ACCEPTANCE: PASS
FORMAL MIGRATION / ACL / CONTRACT: NOT EXECUTED
FORMAL DEPLOYMENT: NOT EXECUTED
```

## Publication Invariant

Only the SalesHandoff assignee with project-scoped `sales.manage` can publish
the latest quote version after it reaches `INTERNAL_REVIEW_APPROVED`.

The publication is bound to the exact project, SalesHandoff, Requirement,
SelectionRun and immutable quote version. `versionId` is unique, so repeated
submission cannot create a second publication. Publication rows are
append-only.

## Publish Command

```text
sales_command.app_sales_publish_quote_v1(
  jsonb,bytea,text,text,text,text,text
)
```

The command consumes a `QUOTE_PUBLISH` Claim, locks the project, handoff,
quotation draft and version, and revalidates:

- project-scoped `sales.manage`;
- `assignedToId`;
- current CUSTOMER_CONFIRMED Requirement;
- current COMPLETED SelectionRun;
- latest version status `INTERNAL_REVIEW_APPROVED`;
- normalized UTC validity end in the future.

The publish row, audit event and Claim receipt are written in one transaction.
An exact repeat returns the original publication with `replayed=true`.

## Customer Read

```text
sales_command.app_get_customer_quote_publication_v1(
  jsonb,bytea,text,text
)
```

The read requires project-scoped `project.read` and resolves the current
Requirement/SelectionRun without falling back to an older confirmed context.
It returns only the published quote version, scope, line items, subtotal, tax,
total, currency, `DEMO_MOCK` classification, publication time and validity
end.

Review reasons, reviewer identity, internal SalesHandoff notes, internal
summaries and unpublished versions are excluded.

## Entrypoints

- `POST /api/admin/sales/[handoffId]/quote/publish`
- `/admin/sales/[handoffId]/quote?projectId=...`
- `/projects/[projectId]`

The sales page exposes an explicit publish action for the current approved
version and replaces it with a published-state panel after success. The
customer page shows the published quote in a dedicated sidebar section.

## Verification

Isolated PostgreSQL 18.7 and browser acceptance cover approval, publication,
customer visibility, exact duplicate replay, unauthorized publication,
changed-Requirement/SelectionRun rejection, cross-project denial,
customer-field isolation and append-only publication rows.
