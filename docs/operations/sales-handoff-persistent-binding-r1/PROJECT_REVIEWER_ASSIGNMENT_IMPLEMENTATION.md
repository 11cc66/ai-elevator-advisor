# Project Reviewer Assignment

## Scope

This increment adds project-scoped assignment and revocation for:

- `QUOTE_REVIEWER`, containing only `project.read` and `quote.review`;
- `SURVEY_REVIEWER`, containing only `project.read` and `survey.review`.

It does not add a global reviewer role, grant reviewer permissions to
`SYSTEM_ADMIN`, or grant Web direct `user_role` write access.

## Install Order

Apply after the merged V6 SQL contract:

```text
28-survey-attendance-checklist-candidate.sql
29-survey-attendance-checklist-verification.sql
30-survey-document-review-candidate.sql
31-survey-document-review-verification.sql
32-project-reviewer-assignment-candidate.sql
33-project-reviewer-assignment-verification.sql
```

SQL 32 requires the shared Claim consumer's project advisory lock to precede
its Claim insert. It extends the Claim and audit operation allowlists and
installs:

```text
sales_command.app_assign_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
)
sales_command.app_revoke_project_reviewer_v1(
  jsonb,bytea,text,text,text,text
)
```

## Transaction and Authorization

Both commands consume a signed Claim before business mutation, verify global
or project-scoped `project.manage`, lock the project row, resolve only the two
supported reviewer roles, and write the role change plus append-only R2 audit
in the same transaction.

Assignment rechecks that the target is an enabled credential account. An
existing exact assignment returns the same `assignmentId` without another
`user_role` row or audit event. Revocation deletes only the exact project,
role and user tuple. Repeating an already-completed revocation returns the
original Claim receipt or a no-op completed receipt without another audit.

Before returning any stored receipt, both commands revalidate the actor's
current project-scoped `project.manage` permission. They then verify the
receipt operation, project, target user, reviewer role and stored business
outcome. Successful replay returns the original business identifiers and
state; rejected replay returns the original rejection code. If the actor's
permission has been revoked, the command returns `FORBIDDEN` with empty
assignment/business fields instead of historical receipt data.

## Permissions

- Web receives EXECUTE only on the two new commands.
- Web retains SELECT-only access to `user_role`.
- `elevator_sales_definer` receives SELECT, INSERT and DELETE on `user_role`;
  it receives no UPDATE privilege.
- Worker and Maintenance receive no EXECUTE grant and no `user_role` write.
- Reviewer project access begins only through the project-scoped role row and
  ends when that row is revoked.

## Application

The administrator project page shows current quote and survey reviewers and
allows assignment or revocation. The API is:

```text
POST   /api/admin/projects/{projectId}/reviewers
DELETE /api/admin/projects/{projectId}/reviewers
```

Both require an authenticated global `project.manage` permission and the
configured signing command. The existing quote and survey review commands
continue to reject self-review.

## Verification

`33-project-reviewer-assignment-verification.sql` checks exact command
signatures, operation constraints, reviewer role scope, Web EXECUTE and
`user_role` write denial, definer privilege scope, and command definitions.

Isolated Playwright acceptance covers administrator assignment, duplicate
assignment, current lists, both review types, self-review denial, cross-project
denial, non-admin assignment denial, revocation, and post-revocation denial.
