# Binding Entry-Point Audit

## Write Paths

### Candidate command mode

| Route | Claim operation | Database function | Binding source |
|---|---|---|---|
| `POST /api/projects/[projectId]/sales-handoff` | `SALES_HANDOFF_CREATE` | `sales_command.app_sales_create_handoff_v2` | DB resolver chooses current Requirement and SelectionRun under Project lock |
| `POST /api/admin/sales/[handoffId]/notes` | `SALES_FOLLOW_UP_NOTE` | `sales_command.app_append_sales_followup_v2` | handoff row exact binding and current DB resolver |

Both routes call `requireApiActor` first. The signed Claim uses:

```text
actorUserId  = authenticated session.user.id
authSessionId= authenticated session.session.id
requestId    = validated X-Request-Id or generated UUID
```

The candidate switch defaults off. Command mode requires explicit test-only
configuration and is rejected in non-test `NODE_ENV`.

### Compatibility direct-DML mode

`createSalesHandoff`:

- locks Project first;
- resolves the latest confirmed Requirement and unique completed current run;
- queries the exact `(projectId, boundRequirementId, boundSelectionRunId)` row;
- same exact context and same `createPayload`: returns existing row;
- same exact context and different payload: `CONTEXT_EXISTS`;
- CLOSED exact row: read-only;
- different context: requires the explicit multi-context compatibility flag;
- insert stores the exact binding tuple and payload, then uses the context
  unique constraint as the concurrency backstop.

`addSalesFollowUp`:

- locks Project then SalesHandoff;
- rejects CLOSED;
- resolves current Requirement/SelectionRun;
- rejects missing, stale and ambiguous contexts;
- writes status and append-only note only for a current context.

## Read Paths

| Path | Candidate behavior |
|---|---|
| customer project page | `getLatestSalesHandoff` uses deterministic `findFirst` |
| administrator project page | same |
| sales workbench page | `listSalesHandoffs` returns all old and new rows |
| admin sales API | `listSalesHandoffs` |
| notes API project resolution | query by exact handoff ID, then DB command revalidates binding |

When command mode is active, those paths use:

| Path | Controlled command |
|---|---|
| customer project page | `app_get_sales_handoff_context_v2(...,'CURRENT')` |
| administrator project page | `app_get_sales_handoff_context_v2(...,'CURRENT')` |
| sales workbench page | `app_list_sales_handoffs_v2` |
| admin sales API | `app_list_sales_handoffs_v2` |
| notes API | request project ID is used only to sign/verify scope; the append command rechecks the handoff |

The current-handoff function resolves latest confirmed Requirement, unique
current SelectionRun and exact bound handoff in one SQL statement snapshot.
`updatedAt` ordering only picks display/history order.

`updatedAt DESC, id DESC` is used only to select the latest row for a
single-handoff project display or to sort history. It is not treated as the
write identity.

## Legacy and CLOSED

- A legacy row has all binding and create-payload fields NULL.
- Legacy rows remain readable.
- `LEGACY_UNBOUND`, `CONTEXT_STALE`, and `CLOSED` reject new writes.
- A new bound context creates a separate row after Contract.
- Existing legacy/old rows and notes are never rewritten to infer a binding.
- The database trigger independently blocks new unbound rows and edits to
  legacy or CLOSED rows.

## Static Call-Site Result

The candidate tree contains:

```text
salesHandoff.findUnique:       0
sales_handoff_projectId_key:   0 outside migration/candidate documentation
ON CONFLICT ("projectId"):     0 outside historical design text
```

The running repository retains the old call sites because the candidate patch
has not been applied outside the temporary validation copy.
