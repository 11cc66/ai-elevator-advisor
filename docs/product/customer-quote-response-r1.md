# Customer Quote Response R1

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
ISOLATED POSTGRESQL 18.7 ACCEPTANCE: PASS
ISOLATED HTTP / BROWSER ACCEPTANCE: PASS
FORMAL MIGRATION / ACL / CONTRACT: NOT EXECUTED
FORMAL DEPLOYMENT: NOT EXECUTED
```

## Invariant

A customer response records intent only. It is bound to one immutable
`quotation_draft_publication` row and the exact project, Requirement and
SelectionRun held by that publication.

One customer can create at most one response for a publication. A repeated
request returns the original response. A different response type for the same
publication is rejected. Response rows are append-only.

## Permissions

- Customer write: project-scoped `project.read` and `quote.respond`.
- Sales read: the SalesHandoff assignee with project-scoped `sales.manage`.
- SYSTEM_ADMIN does not receive `quote.respond` from permission seeding.

The Web runtime has no direct table privileges on
`quotation_draft_publication_response`.

## Controlled Commands

```text
sales_command.app_create_customer_quote_response_v1(
  jsonb,bytea,text,text,text,text
)

sales_command.app_list_sales_quote_responses_v1(
  jsonb,bytea,text
)
```

The create command consumes a `QUOTE_RESPONSE_CREATE` Claim, locks the project
and publication, and revalidates:

- project-scoped `project.read` and `quote.respond`;
- exact publication project;
- the SalesHandoff is not closed and retains its exact Requirement and
  SelectionRun binding;
- the current CUSTOMER_CONFIRMED Requirement and current COMPLETED
  SelectionRun resolve to the publication context;
- `validUntil` is still in the future for a new response.

The sales read command returns only responses for handoffs assigned to the
authenticated salesperson and still visible under project-scoped
`sales.manage`. It includes the bound quote version and whether the response
belongs to the current or historical context.

## Entrypoints

- `POST /api/projects/[projectId]/quote-responses`
- `/projects/[projectId]`
- `/admin/sales`

Customer pages expose only the two reviewed choices, the recorded response
time and the immutable publication version. Internal sales notes, review
reasons and reviewer identity remain excluded.

## Verification

Install order:

1. Prisma migration `20261201160000_customer_quote_response`.
2. `02b-database-ownership-post-migration.sql` with expected migration count
   `25`.
3. Run `pnpm --filter @elevator/web db:seed:mvp-roles`.
4. Run `pnpm --filter @elevator/web db:seed:permissions`.
5. `20-customer-quote-response-candidate.sql`.
6. `21-customer-quote-response-verification.sql`.

The role seed stages must run before the controlled response SQL. They
create `quote.respond` in the permission catalog, grant it to `CUSTOMER`, and
must leave `SYSTEM_ADMIN` without that customer-only permission. Existing
customer accounts receive the permission through their `CUSTOMER` role
without a per-user rewrite.

## Missing Command Fault Isolation

When signed sales commands are configured but SQL 20 is not installed,
Prisma `P2010` plus PostgreSQL `42883` is recognized only for the exact
customer response create/list function names.

The sales workbench remains available: handoffs and follow-up controls render
normally, while the customer response area shows `回应暂不可用`. The customer
response API fails closed with `503 QUOTE_RESPONSE_COMMAND_UNAVAILABLE`.
Unrelated database errors and missing commands continue to propagate.

No direct response-table read is used as a fallback.

Required acceptance covers sales publication, customer response, sales
visibility, exact replay, concurrent duplicate submission, expired quote,
Requirement/SelectionRun change and cross-project denial.

## Isolated Acceptance Result

The PostgreSQL 18.7 acceptance applied migration `20261201160000`, SQL 20 and
verification SQL 21 on synthetic data. Browser and HTTP checks passed:

- approved quote publication through the sales page;
- customer response recorded through the project page;
- the same concurrent request returned one `responseId` with one durable row;
- the assigned salesperson saw the response and quote version;
- a Requirement change returned `QUOTE_RESPONSE_CONTEXT_STALE`;
- a near-expiry publication returned `QUOTE_RESPONSE_QUOTE_EXPIRED`;
- a salesperson outside the project received `403 PROJECT_ACCESS_DENIED`.
