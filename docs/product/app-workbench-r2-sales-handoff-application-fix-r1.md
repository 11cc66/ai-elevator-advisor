# APP-WORKBENCH-R2 SalesHandoff Application Fix R1

## 0. Status

```text
APPLICATION-LAYER SLICE:
IMPLEMENTED / DEMO-MOCK TESTS PASS

CURRENT REQUIREMENT / CURRENT SELECTION CONSISTENCY:
IMPLEMENTED

SALES WRITE CONTEXT GUARD:
IMPLEMENTED / MOCKED TRANSACTION TESTS PASS

R9 DATABASE FUNCTIONS / CLAIM / R2 AUDIT / ACL:
NOT IMPLEMENTED / BLOCKED

POSTGRESQL CAS / CATALOG / CONCURRENCY:
NOT VERIFIED
```

## 1. Baseline

```text
Branch: codex/latest-local-sync-20261128
HEAD: 0bb628dbbc88629c7d76991b0cfa1d9e6442d935
Parent: 101e8a362e430f4fa7b31b67c56823cb702eb1e6
```

Existing uncommitted R3A work was preserved:

```text
M  packages/authority-core/src/index.ts
?? packages/authority-core/src/protocol-v2.ts
?? packages/authority-core/tests/protocol-v2-contract.test.ts
?? docs/architecture/file-lifecycle-p13-c6-2-l8a7-20-r3a-contract-test-report.md
```

The protected untracked items were not read, hashed, modified, moved or deleted.

Latest SalesHandoff records reviewed:

- R9 design: `docs/product/app-workbench-r2-sales-handoff-invalidation-design-r9.md`
- latest independent review: `docs/product/app-workbench-r2-sales-handoff-design-independent-review-r7.md`

## 2. Application Changes

### 2.1 Shared current-context resolver

`apps/web/src/modules/workbench/selection-consistency.ts` now exposes:

```text
resolveSalesHandoffSelection(requirement, runs, handoffUpdatedAt?)
```

States:

```text
CURRENT_COMPLETED
CURRENT_INCOMPLETE
CURRENT_NO_MATCH
STALE
NOT_GENERATED
NO_REQUIREMENT
REQUIREMENT_NOT_CONFIRMED
AMBIGUOUS
INVALID_TIMESTAMP
```

`isActionable` is true only when:

- Requirement is `CUSTOMER_CONFIRMED`;
- exactly one current-run winner can be determined;
- run status is `COMPLETED`;
- the handoff, when one exists, is not older than that current run.

### 2.2 Customer Project page

`apps/web/src/app/projects/[projectId]/page.tsx`:

- marks the current run versus historical runs;
- keeps all prior selection runs visible;
- shows a warning when the current requirement needs a new selection;
- only enables `CreateSalesHandoffForm` when the current selection is
  actionable.

### 2.3 Administrator project page

`apps/web/src/app/admin/projects/[projectId]/page.tsx`:

- uses the same resolver as the customer page;
- shows current/stale status;
- shows review required when the handoff predates the current selection.

### 2.4 Sales workbench

`apps/web/src/app/admin/sales/page.tsx`:

- shows `currentSelectionStatus`;
- shows old selection runs as history;
- keeps note history;
- disables follow-up writes when the current selection is stale, incomplete,
  ambiguous, missing, or older than the handoff context.

`apps/web/src/modules/mvp/types.ts` now exposes:

```text
selectionState
selectionActionable
currentSelectionStatus
handoffRequiresReview
selectionRuns
notes
```

`followUpNotes` remains as a compatibility alias for existing callers.

### 2.5 Direct write entries

`apps/web/src/modules/mvp/store.ts`:

`createSalesHandoff`

- locks the Project row before reading requirement/selection state;
- resolves the same current-selection context;
- rejects stale/missing/incomplete context before writing;
- accepts creation/update only when current selection is completed.

`addSalesFollowUp`

- locks Project then SalesHandoff;
- re-resolves current requirement/selection;
- rejects stale selection and stale handoff contexts before status/note writes;
- rejects `CLOSED` handoffs before status/note writes;
- only the supported current-context path updates status and appends a note.

`createSalesHandoff`

- also rejects updates to an existing `CLOSED` handoff;
- permits a normal context refresh only while the handoff remains open.

Error codes:

```text
SALES_HANDOFF_CONTEXT_STALE
SALES_HANDOFF_CONTEXT_REVIEW_REQUIRED
SALES_HANDOFF_SELECTION_REQUIRED
```

### 2.6 Selection generation recheck

`createSelectionRun` now locks the Project row and re-reads the latest
Requirement inside the same transaction before writing SelectionRun or
Recommendation rows.

The write is accepted only when:

- Requirement ID equals the requested ID;
- Requirement version equals the expected version;
- Requirement status is `CUSTOMER_CONFIRMED`.

This closes the application-level check-then-write race when a requirement is
updated after `runPreliminarySelection` read but before SelectionRun insertion.

List ordering is deterministic:

```text
handoff: updatedAt DESC, id DESC
notes: createdAt DESC, id DESC
```

## 3. User-visible Flow

Supported flow:

```text
确认当前需求
-> 生成当前需求 COMPLETED 选型
-> 创建/刷新销售交接
-> 销售追加跟进
```

Requirement update:

```text
需求产生新版本
-> 旧选型继续显示为历史
-> 旧选型不能创建/推进销售交接
-> 页面提示重新生成初步选型
-> 新需求生成 COMPLETED 选型
-> 重新提交销售交接后可继续跟进
```

## 4. Tests

Command:

```powershell
node apps/web/node_modules/vitest/vitest.mjs run --root apps/web `
  tests/selection-consistency.test.ts `
  tests/workbench-presentation.test.ts `
  tests/sales-handoff-context-write.test.ts `
  --reporter=verbose
```

Result:

```text
Test Files: 3 passed
Tests: 45 passed
Exit: 0
```

New/updated coverage:

- completed current selection is actionable;
- old requirement run becomes `STALE`;
- new matching run restores actionability;
- draft, missing, incomplete, no-match states are distinct;
- handoff older than current completed selection requires review;
- customer/admin presentation uses shared labels and stale warning;
- direct `createSalesHandoff` rejects stale context;
- direct `createSalesHandoff` accepts current completed context;
- direct `addSalesFollowUp` rejects stale selection;
- direct `addSalesFollowUp` rejects handoff older than current run;
- direct `addSalesFollowUp` accepts refreshed current context;
- CLOSED handoff rejects handoff-summary updates;
- CLOSED handoff rejects status changes and note insertion;
- direct SelectionRun creation rejects a stale Requirement ID/version;
- direct SelectionRun creation accepts the latest confirmed Requirement;
- sales list retains historical runs and notes.

Typecheck:

```text
pnpm --filter @elevator/web typecheck
exit 0

pnpm typecheck
exit 0
```

`git diff --check`:

```text
exit 0
Existing LF/CRLF warnings only.
```

No PostgreSQL database, Migration, E2E, Browser, Build, Provider, service,
Storage or Windows native operation was executed.

## 5. Remaining Blockers

### Database sales functions

R9 still defines but has not implemented:

- complete sales SQL/PLpgSQL function bodies;
- Claim consumption/finalize/receipt;
- R2 Audit Event;
- composite Requirement/SelectionRun/Handoff binding;
- exact ACL/owner transfer;
- prepared-transaction Contract.

Current application writes therefore use Prisma/raw SQL plus application-level
Project locking. They are not equivalent to the final database command protocol.

### Advisor version

Application path:

```text
startAdvisorConversation
-> createRequirementVersion
-> Project row FOR UPDATE
-> COALESCE(MAX(version), 0) + 1
```

This is present by inspection in current TypeScript.

R9 `app_start_advisor_conversation_v3` SQL remains:

```text
NOT IMPLEMENTED
NOT COMPILED
NOT POSTGRESQL-TESTED
```

### Historical handoff binding

Current `SalesHandoff` schema still has only one row per Project and no persisted
`boundRequirementId` / `boundSelectionRunId`. The application can show current
selection, old selection runs and note history, but cannot reconstruct an exact
immutable old handoff-to-selection binding without the R4/R9 Schema Expand.

## 6. Persistent Binding Design Admission

### 6.1 Reviewed authoritative versions

```text
R8 design:
docs/product/app-workbench-r2-sales-handoff-invalidation-design-r8.md

R9 corrections:
docs/product/app-workbench-r2-sales-handoff-invalidation-design-r9.md

Latest independent review:
docs/product/app-workbench-r2-sales-handoff-design-independent-review-r7.md
FAIL — DESIGN CORRECTIONS REQUIRED
```

R8/R9 provide the final SQL direction, but no R8/R9 independent review exists
in the current repository.

### 6.2 Actual schema versus designed binding

| Invariant | Current source | Status |
|---|---|---|
| SelectionRun belongs to a Project | `selection_run.projectId` FK | IMPLEMENTED |
| SelectionRun references a Requirement | `selection_run.requirementId` FK | IMPLEMENTED |
| SelectionRun Requirement belongs to same Project | no composite FK `(projectId, requirementId)` | BLOCKED |
| Handoff binds exact Requirement | no `boundRequirementId` | DESIGN ONLY |
| Handoff binds exact SelectionRun | no `boundSelectionRunId` | DESIGN ONLY |
| Handoff and bound SelectionRun share same context | no composite columns/FKs | DESIGN ONLY |
| One handoff per exact context | current `UNIQUE(projectId)` prevents multiple contexts | BLOCKED |
| Legacy handoff preserved as unbound | no `LEGACY_UNBOUND` fields/state | BLOCKED |
| CLOSED immutable in database | application has no persistent DB guard | BLOCKED |

Current evidence:

- `prisma/schema.prisma:959` — BuildingRequirement.
- `prisma/schema.prisma:1097` — SelectionRun.
- `prisma/schema.prisma:1136` — SalesHandoff.
- `prisma/schema.prisma:1151` — `@@unique([projectId])`.
- `prisma/migrations/20261123130000_full_mvp_domain/migration.sql:259` —
  SelectionRun project/requirement are separate FKs.
- `prisma/migrations/20261123130000_full_mvp_domain/migration.sql:307` —
  `sales_handoff_projectId_key`.

R8 lines 69–88 already list the required Expand fields. Those fields are not in
the current Schema. R8 lines 1552–1593 use the designed bound context in
`app_sales_create_handoff_v2`, but that SQL is not implemented.

### 6.3 Rule closure

| Rule | R8/R9 decision | Admission |
|---|---|---|
| Handoff binds same-Project Requirement and SelectionRun | exact bound IDs plus project/requirement composite keys | DESIGNED; NOT IMPLEMENTED |
| SelectionRun points to that Requirement | `requirementProjectId` and composite relation | DESIGNED; NOT IMPLEMENTED |
| Requirement/selection change preserves old handoff | old row remains; resolver marks historical | DESIGNED; CURRENT APP-LEVEL PARTIAL |
| Old context cannot advance | `CONTEXT_STALE` in append function; application guard added | DESIGNED / TESTED at mock level |
| New context creates independent handoff | existing-row lookup by bound pair, otherwise insert | DESIGNED; BLOCKED by current project unique |
| Same-context retry | `createPayload` comparison and replay-safe result | DESIGNED; NOT VERIFIED |
| CLOSED terminal | create/follow-up reject `CLOSED`; no note insert | DESIGNED; CURRENT APP NOT ENFORCED AT DB |
| Timestamps display/sort only | binding identity is IDs, not time | DESIGNED |

### 6.4 Expand / Contract blockers

The current design is not safe to implement until these are corrected in one
forward migration plan:

1. **P1 — context uniqueness is undefined.** `sales_handoff_projectId_key`
   must eventually be replaced by an exact-context unique key, but R8/R9 do not
   specify the Expand/Contract transition or rollback boundary.
2. **P1 — old code depends on project uniqueness.** Current
   `createSalesHandoff` still uses `ON CONFLICT ("projectId") DO UPDATE`.
   Dropping the unique index while old instances run can break writes.
3. **P1 — historical rows have no deterministic disposition.** Existing rows
   must remain unbound legacy records; they must not be guessed into a current
   Requirement/SelectionRun pair.
4. **P1 — SelectionRun cross-project protection is absent.** Separate FKs do
   not prove that `requirementId` belongs to `projectId`.
5. **P1 — exact handoff history is not persistable today.** Time and latest-run
   inference cannot identify the original handoff basis after a new Requirement
   or SelectionRun exists.
6. **P2 — no independent R8/R9 review.** R7 review is the latest completed
   independent review; it predates R8/R9 corrections.

### 6.5 Isolation validation matrix

| Case | Business result | Required database evidence |
|---|---|---|
| Cross-project Requirement/SelectionRun | reject | composite FK/trigger error; no Handoff row |
| Old Requirement attempts follow-up | `CONTEXT_STALE`; no note/status change | original handoff row unchanged; no note row |
| New SelectionRun attempts to revive old handoff | reject; new context requires new handoff | old row remains; new row only for new bound pair |
| Same exact context concurrent create | one row / idempotent same result | one unique winner; one replay/idempotent result |
| Requirement update races sales write | one ordered outcome only | Project lock order; old handoff unchanged |
| Old web version writes during cutover | blocked before project unique removal | old backend absent; old function ACL denied |
| Migration failure after unique replacement | no half-switched writes | transaction rollback or documented forward fix |
| Legacy row display | read-only historical display | bound IDs NULL; context `LEGACY_UNBOUND` |
| CLOSED follow-up | no note/status mutation | CLOSED row and note count unchanged |

These tests require an isolated PostgreSQL database clone and are not executed
in this batch.

### 6.6 Admission conclusion

```text
APPLICATION-LEVEL CURRENT-CONTEXT GUARD:
READY FOR REVIEW

PERSISTENT HANDOFF BINDING DESIGN:
READY FOR INDEPENDENT DESIGN REVIEW WITH P1 GAPS

IMPLEMENTATION OF SCHEMA/MIGRATION:
BLOCKED

UNIQUE(projectId) CUTOVER PLAN:
MISSING
```

## 7. Verification Boundary

The direct write tests use a mocked Prisma transaction and DEMO_MOCK fixtures.
They prove control flow and rejection behavior, not PostgreSQL transaction or
Catalog behavior.

The follow-up items remain `NOT VERIFIED`:

- real Project lock behavior;
- cross-connection races;
- unique/composite FK constraints;
- Claim consumption;
- R2 Audit Event transactionality;
- ACL/catalog enforcement;
- real E2E/browser flow.

## 8. Final Status

```text
WORKBENCH APPLICATION FIX:
PASS WITH WARNINGS

DEMO-MOCK UNIT/PRESENTATION/TEST-DOUBLE EVIDENCE:
PASS

DATABASE FUNCTION IMPLEMENTATION:
BLOCKED / NOT IMPLEMENTED

REAL DATABASE CONCURRENCY:
NOT VERIFIED

READY FOR INTEGRATED REVIEW
```
