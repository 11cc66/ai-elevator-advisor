# Customer Quote Response R1

## Status

```text
APPLICATION IMPLEMENTATION: COMPLETE
ISOLATED POSTGRESQL 18.7 ACCEPTANCE: PASS
ISOLATED HTTP / BROWSER ACCEPTANCE: PASS
SALES RESPONSE HANDLING: COMPLETE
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
7. Prisma migration `20261202110000_sales_quote_response_followup`.
8. `02b-database-ownership-post-migration.sql` with expected migration count
   `26`.
9. `22-sales-quote-response-followup-candidate.sql`.
10. `23-sales-quote-response-followup-verification.sql`.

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

If migration 26 is present but SQL 22 is not installed, the existing sales
workbench and quote page remain usable. The request to handle a response fails
closed with `503 SALES_QUOTE_RESPONSE_FOLLOW_UP_UNAVAILABLE`; no direct
follow-up write fallback is attempted.

## Sales Handling

The assigned salesperson sees `待联系` for a `CONTACT_REQUESTED` response and
`待处理` for an `INTERESTED` response. Opening the corresponding quote passes
the exact `quoteResponseId` to the existing follow-up form.

The bound follow-up command writes the normal `sales_follow_up_note` row,
sets the SalesHandoff status, and stores both:

- `quoteResponseId`;
- `quotePublicationId`.

The note is unique per response. Repeating the same handling request returns
the original note; a different result for an already handled response is
rejected. The original response type and creation time are never updated.

For a new request ID carrying the exact same handling payload, the command
revalidates sales permission, assigned owner, response/publication/Handoff
binding, then returns the existing note even if the Handoff is now `CLOSED`.
This read-only replay does not update the Handoff and does not append audit.
Only a request with no existing receipt is rejected by `CLOSED` or stale
context checks. A different payload remains a conflict, and revoked sales
permission cannot retrieve the historical receipt.

After handling, the sales workbench shows `已处理`. The customer sees only
`已处理` and the handled time. Internal contact status, follow-up notes and
review data remain excluded from the customer response.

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

The sales-handling extension was then verified on a separate synthetic
PostgreSQL 18.7 instance:

- a `CONTACT_REQUESTED` response appeared as `待联系`;
- the assigned salesperson opened the bound quote and recorded contact result
  through the existing follow-up form;
- the follow-up row stored the exact response and publication IDs;
- the workbench changed to `已处理` and retained the internal note;
- the customer saw `已处理：请销售联系` without contact details or note text;
- duplicate customer and handling requests replayed one response and one note;
- another salesperson received `403 SALES_ACCESS_DENIED`;
- a Requirement change returned `409 SALES_QUOTE_RESPONSE_CONTEXT_STALE` and
  created no handling note;
- upgrading old response data from migration 25 to 26 preserved response type,
  row count and legacy notes;
- with SQL 22 not installed, the workbench remained usable and the handling
  request failed closed with `503 SALES_QUOTE_RESPONSE_FOLLOW_UP_UNAVAILABLE`.
- first handling set the Handoff to `CLOSED`; a new request ID with the same
  payload returned the same noteId, handledAt and result without updating the
  Handoff or adding audit;
- a different payload returned conflict, and revoked sales permission returned
  403 without exposing the historical receipt.
