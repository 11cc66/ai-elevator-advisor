# DEMO Catalog Initialization Boundary

The DEMO catalog seed is installation/test preparation. It is not a Web
runtime command.

## Required Identity

Run it with the temporary migration/initialization LOGIN whose bounded
`current_user` is `elevator_owner`. Never use the Web, Worker, Maintenance or
pg-boss runtime identities.

Required environment:

```text
DATABASE_URL=<temporary elevator_migration_login_v2 connection>
DEMO_CATALOG_ADMIN_USERNAME=<synthetic administrator username>
DEMO_CATALOG_INIT_CONFIRM=INITIALIZE_DEMO_CATALOG
```

Command:

```text
pnpm --filter @elevator/web demo:catalog:initialize
```

The script requires:

- `current_user=elevator_owner`;
- an existing synthetic administrator;
- global `catalog.manage`;
- an empty product catalog.

The Script performs a single owner-path seed using the existing deterministic
DEMO product definitions. Close the initialization identity after the step.

## Runtime Boundary

`POST /api/admin/catalog/seed-demo` is test-only. In development and
production it returns `DEMO_CATALOG_INITIALIZATION_ONLY` without reading or
writing catalog data. The admin page hides the seed button outside
`NODE_ENV=test`.

Web runtime therefore needs no manufacturer/brand UPSERT privilege merely to
prepare the DEMO catalog.
