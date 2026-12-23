# Final Function Registry

All functions below are fixed to `search_path=pg_catalog` and owned by
`elevator_sales_definer`. Web execute grants are withheld until
`07-contract.sql`.

| # | Function | Exact input signature | Return | Security | Claim / receipt | Caller after Contract |
|---:|---|---|---|---|---|---|
| 1 | `sales_security.canonical_field_v2` | `text` | `text` | INVOKER | none | internal only |
| 2 | `sales_security.canonical_json_v3` | `jsonb` | `text` | INVOKER | none | internal only |
| 3 | `sales_security.assert_sales_actor_v2` | `jsonb,bytea,text,text` | `text` | INVOKER | verify only | internal only |
| 4 | `sales_security.actor_has_permission_v2` | `text,text,text` | `boolean` | INVOKER | none | internal only |
| 5 | `sales_security.consume_sales_actor_claim_v3` | `jsonb,bytea,text,text,text,text` | claim rowset | DEFINER | consume/replay | internal only |
| 6 | `sales_security.finalize_sales_actor_claim_v3` | `bytea,text,text,text,jsonb` | `void` | DEFINER | terminal receipt | internal only |
| 7 | `sales_security.append_r2_audit_event_v3` | `bytea,text,text,text,text,text,text,text,jsonb,jsonb,text` | audit ID | DEFINER | active PENDING Claim | internal only |
| 8 | `sales_command.app_resolve_current_completed_selection_v2` | `text` | table | DEFINER | none | internal only |
| 9 | `sales_command.app_sales_create_handoff_v2` | `jsonb,bytea,text,text,text` | table | DEFINER | consume/receipt | Web |
| 10 | `sales_command.app_append_sales_followup_v2` | `jsonb,bytea,text,text,"public"."SalesHandoffStatus",varchar,text` | table | DEFINER | consume/receipt | Web |
| 11 | `sales_command.app_list_sales_handoffs_v2` | `jsonb,bytea,text,integer,integer` | table | DEFINER | new Claim; read replay rejected | Web |
| 12 | `sales_command.app_get_sales_handoff_context_v2` | `jsonb,bytea,text,text` | table | DEFINER | new Claim; read replay rejected; `handoff_id='CURRENT'` reads exact current binding | Web |
| 13 | `sales_command.app_create_requirement_version_v3` | `jsonb,bytea,text,text,integer,text,text,jsonb,jsonb,text,text` | table | DEFINER | consume/receipt | Web |
| 14 | `sales_command.app_confirm_requirement_v3` | `jsonb,bytea,text,text,text,integer,text` | table | DEFINER | consume/receipt | Web |
| 15 | `sales_command.app_start_advisor_conversation_v3` | `jsonb,bytea,text,text,text,jsonb,jsonb,text,text` | table | DEFINER | consume/receipt | Web |
| 16 | `sales_command.app_finish_advisor_turn_v3` | `jsonb,bytea,text,text,text,integer,integer,text,text,jsonb,jsonb,jsonb,text` | table | DEFINER | consume/receipt | Web |
| 17 | `sales_command.app_create_selection_run_v3` | `jsonb,bytea,text,text,text,integer,jsonb,jsonb,text` | table | DEFINER | consume/receipt | Web |
| 18 | `sales_command.app_create_customer_project_v1` | `jsonb,bytea,text,text,text,text` | table | DEFINER | consume/receipt | Web |
| 19 | `sales_command.app_update_selection_run_status_v3` | `jsonb,bytea,text,text,text,text,text,text` | table | DEFINER | disabled operation | no Web grant |

## Non-Registry Guard Functions

These are internal trigger functions, also owned by
`elevator_sales_definer`, with no runtime EXECUTE grant:

```text
sales_security.assert_claim_terminal_v3()
sales_security.guard_claim_consumption_insert_v3()
sales_security.protect_claim_consumption_v3()
sales_security.protect_r2_audit_event_v3()
sales_security.guard_project_identity_v3()
sales_security.guard_building_requirement_identity_v3()
sales_security.guard_selection_run_identity_v3()
sales_security.guard_sales_handoff_context_v3()
sales_security.guard_sales_follow_up_note_context_v3()
```

## ACL Invariants

- PUBLIC has no EXECUTE on any registry function.
- Web has no EXECUTE on Claim, Audit, Actor/RBAC/canonical helpers or the
  resolver.
- Web has no EXECUTE on `app_update_selection_run_status_v3`.
- Project creation accepts no role input and always creates the caller's
  project-scoped `CUSTOMER` membership.
- Worker has no EXECUTE on any Claim, Audit or sales command function.
- Web and Worker have no direct DML on SalesHandoff or SalesFollowUpNote.
- `app_get_sales_handoff_context_v2` permits `sales.manage`, or
  `sales.handoff.create` only for the `CURRENT` sentinel.
- Old follow-up, get-context, confirm, finish and selection overloads must not
  exist after Contract.
- Exact signatures are verified with `to_regprocedure`, owner/security/config
  through `pg_proc`, and execute permission through
  `has_function_privilege`.
