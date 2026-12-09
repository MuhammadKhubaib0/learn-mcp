-- Migration 0008: row-level security on every table that holds a company's rows
-- (book lessons 19.8 and 19.9).
--
-- What it does, per table:
--   ENABLE ROW LEVEL SECURITY  Postgres now asks a policy about every row. With
--                              no matching policy a row is invisible (default deny).
--   FORCE ROW LEVEL SECURITY   ...for the table's OWNER too. Without FORCE the
--                              owner skips the policies. (Our owner, neondb_owner,
--                              still skips them because it has BYPASSRLS, which
--                              Neon gives every console-made role and which no
--                              FORCE can override. That is why the Worker never
--                              connects as it: see 0006.)
--   one policy, tenant_isolation, FOR ALL commands and for ALL roles (no TO):
--     USING      (org_id = current_setting('app.tenant_id', true))
--                which existing rows a query may see, update or delete;
--     WITH CHECK (org_id = current_setting('app.tenant_id', true))
--                which rows a query may write: a row for another company is
--                refused ("new row violates row-level security policy").
--
-- The company comes from forTenant (src/db.ts), which runs
--   set_config('app.tenant_id', <company from the verified token>, true)
-- at the start of every tool call's transaction. The second argument `true` to
-- current_setting means "missing is not an error": with no company set it
-- returns NULL (or '' on a connection that set it in an earlier transaction),
-- and org_id = NULL or org_id = '' matches no row, because every org_id has a
-- CHECK (org_id <> ''). So a query that forgets the company sees NOTHING: it
-- fails closed, never open.
--
-- A policy for all roles, not only stockroom_app: any role without BYPASSRLS
-- that ever reads these tables (a future reporting role, a script) gets the
-- same rule, and a role mistake can't quietly widen it.
--
-- The 1NF/2NF teaching tables in staging hold company rows too, so they get the
-- same protection even though the connector has no rights on them.
-- public.schema_migrations has no company rows and no policy.

alter table public.categories        enable row level security;
alter table public.categories        force row level security;
create policy tenant_isolation on public.categories
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.customers         enable row level security;
alter table public.customers         force row level security;
create policy tenant_isolation on public.customers
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.products          enable row level security;
alter table public.products          force row level security;
create policy tenant_isolation on public.products
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.orders            enable row level security;
alter table public.orders            force row level security;
create policy tenant_isolation on public.orders
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.order_items       enable row level security;
alter table public.order_items       force row level security;
create policy tenant_isolation on public.order_items
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.flat_sales       enable row level security;
alter table staging.flat_sales       force row level security;
create policy tenant_isolation on staging.flat_sales
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.sales_1nf        enable row level security;
alter table staging.sales_1nf        force row level security;
create policy tenant_isolation on staging.sales_1nf
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.orders_2nf       enable row level security;
alter table staging.orders_2nf       force row level security;
create policy tenant_isolation on staging.orders_2nf
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.products_2nf     enable row level security;
alter table staging.products_2nf     force row level security;
create policy tenant_isolation on staging.products_2nf
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table staging.order_lines_2nf  enable row level security;
alter table staging.order_lines_2nf  force row level security;
create policy tenant_isolation on staging.order_lines_2nf
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
