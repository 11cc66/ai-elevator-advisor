# Project Ownership Acceptance

## Invariant

Customer ownership is determined only by the unique
`public."customer"."userId" = actor.userId` relationship.

Project-scoped `user_role` membership is authorization evidence, not customer
ownership evidence. It must never cause an unbound customer to be adopted.

## Synthetic scenarios

Run these only in a newly authorized disposable PostgreSQL instance after the
normal Expand and simulated Contract chain.

| Case | Synthetic state | Required result |
|---|---|---|
| `OWN-01-NO-BINDING` | Actor has no `customer.userId` binding and has no project membership | Create a new customer whose `userId` is the actor; create the project, one project-scoped `CUSTOMER` membership and the project audit row |
| `OWN-02-OWN-CUSTOMER` | Actor already owns a customer through exact `customer.userId` | Reuse that exact customer; do not create another customer |
| `OWN-03-COLLABORATOR` | Actor has a project-scoped membership on an old project whose customer has `userId IS NULL` | Create a new customer for the actor; the old customer's `userId` remains `NULL`; the old project remains unchanged |

For every case:

1. the returned `customer_id` for an exact existing binding equals the existing
   customer ID;
2. the project `customerId` equals the returned customer ID;
3. exactly one `CUSTOMER` project membership exists for the new project and
   actor;
4. exactly one `project.created` audit row exists for the new project;
5. the Claim becomes `COMPLETED` in the same transaction;
6. replaying the same request returns the original project ID and
   `replayed=true`;
7. replay creates no additional project, membership or audit row.

## Required database assertions

```sql
-- Case 02: exact owner reuse
SELECT count(*)
FROM public."customer"
WHERE "userId" = :'actor_user_id';
-- Expected: 1

-- Case 03: the old collaborator customer was not adopted
SELECT "userId"
FROM public."customer"
WHERE id = :'old_customer_id';
-- Expected: NULL

-- Successful non-replay
SELECT count(*)
FROM public."user_role" AS ur
JOIN public."role" AS r ON r.id = ur."roleId"
WHERE ur."projectId" = :'project_id'
  AND ur."userId" = :'actor_user_id'
  AND ur.scope = 'PROJECT'
  AND r.code = 'CUSTOMER';
-- Expected: 1

SELECT count(*)
FROM public."audit_log"
WHERE "objectId" = :'project_id'
  AND action = 'project.created';
-- Expected: 1

SELECT state, receipt_id, response_payload
FROM sales_security.actor_claim_consumption
WHERE request_id = :'request_id'
  AND actor_user_id = :'actor_user_id';
-- Expected: COMPLETED, project ID, matching receipt
```

## ACL assertions

Run `15-project-ownership-acl-verification.sql`. Expected:

```text
definer customer SELECT               = true
definer customer INSERT               = true
definer customer table UPDATE         = false
definer customer any-column UPDATE    = false
web customer table UPDATE             = false
web customer any-column UPDATE        = false
```

## Execution status

This V6 batch was not granted a new disposable PostgreSQL instance. The
synthetic database scenarios and ACL verification above are prepared but
`NOT EXECUTED`.

The executable synthetic-data harness is:

```powershell
pnpm --filter @elevator/web test:project-ownership:isolated
```

It requires `R5V6_OWNER_DATABASE_URL`, `R5V6_WEB_DATABASE_URL`,
`DATABASE_URL`, `R5V6_ISOLATED_MARKER`, `R5V6_CLAIM_KEY_ID`, and
`R5V6_CLAIM_SECRET_HEX`. `DATABASE_URL` must exactly equal
`R5V6_WEB_DATABASE_URL`. The harness refuses databases whose name does not
start with `elevator_r5v6_isolated_` or whose
`r5_v6_isolated_marker` does not match. It uses only synthetic
`DEMO_MOCK` rows and does not print connection URLs or the Claim secret.
