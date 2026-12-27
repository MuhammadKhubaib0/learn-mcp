-- Migration 0009: the tenants catalog, which says where each company's data
-- lives (TENANCY.md, decision 1 and rule 5).
--
-- One row per company that is NOT on the default shared tier:
--   tier = 'dedicated' and database_binding = the name of the Worker's
--   Hyperdrive binding for that company's own Neon database (for example
--   HYPERDRIVE_ENTERPRISE). The router (src/router.ts) reads the row and
--   connects through that binding instead of the shared one.
-- A company with no row is on the shared tier: it is the default product, and
-- every new company that signs up starts there, needing nothing written
-- anywhere. A row may also say 'shared' explicitly (with no binding), for
-- example after a company moves back.
--
-- Why it fails safe: if a dedicated company's row went missing, its calls would
-- go to the SHARED database, which holds none of its rows (they live in its own
-- database), so it would see an empty company, never another company's data.
-- And a row naming a binding the Worker doesn't have is refused by the router,
-- never quietly sent to the shared database.
--
-- Who writes it: only the operator, with `npm run db:tenant` (scripts/tenant.ts)
-- as the owner. The connector role, stockroom_app, may only SELECT, and only
-- its own company's row: the same forced row-level security and policy as
-- every other company table (0008), so a call can't even learn which OTHER
-- companies are dedicated.
--
-- Like every migration, this runs on EVERY tenant database (npm run
-- db:migrate:all), so all of them keep the same schema. Only the shared
-- database's copy is read; in a dedicated database the table stays empty.

create table public.tenants (
  org_id           text        not null check (org_id <> ''),
  tier             text        not null check (tier in ('shared', 'dedicated')),
  -- The Worker binding name, never a connection string: no secret lives here.
  database_binding text        check (database_binding ~ '^HYPERDRIVE_[A-Z0-9_]{1,40}$'),
  -- Book lessons 18.9 and 19.7: move a company only for a reason you can write down.
  reason           text        not null check (length(reason) between 5 and 300),
  updated_at       timestamptz not null default now(),
  primary key (org_id),
  -- A dedicated company must name its database; a shared one must not.
  constraint tenants_binding_matches_tier check (
    (tier = 'dedicated' and database_binding is not null)
    or (tier = 'shared' and database_binding is null)
  )
);

comment on table public.tenants is
  'Where each company''s data lives. No row = shared tier. Written only by the operator (scripts/tenant.ts); the connector reads its own row.';

alter table public.tenants enable row level security;
alter table public.tenants force row level security;
create policy tenant_isolation on public.tenants
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Read-only for the Worker: the catalog is changed by people, not by tool calls.
grant select on public.tenants to stockroom_app;
revoke truncate on public.tenants from public, stockroom_app, neondb_owner;
