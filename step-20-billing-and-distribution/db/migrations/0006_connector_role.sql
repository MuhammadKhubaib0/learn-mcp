-- Migration 0006: a least-privilege role for the Worker (book lesson 19.8).
--
-- Two roles from now on:
--   neondb_owner   runs migrations and the seed script, from your computer only.
--                  It owns every table and, because Neon made it in the console,
--                  belongs to neon_superuser and has BYPASSRLS: it skips row-level
--                  security. So the Worker must never connect as it.
--   stockroom_app  the CONNECTOR: the only role the Worker (through Hyperdrive)
--                  uses. It can read the business tables and add orders, and
--                  nothing else: no schema changes, no UPDATE, DELETE or TRUNCATE,
--                  and NOBYPASSRLS.
--
-- Why in SQL and not in the Neon console: a role made in the console or API
-- joins neon_superuser and gets BYPASSRLS, which skips every policy. A role
-- made with CREATE ROLE gets only what we grant below.
--
-- No password here: this file is committed. scripts/set-connector-password.ts
-- sets a random one per branch and writes the connection string straight into a
-- git-ignored file. Until then the role can't log in at all.

-- Roles belong to the branch (each Neon branch is its own Postgres). A branch
-- made from one that already ran this file has the role, so create it only once.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    create role stockroom_app login nobypassrls nosuperuser nocreatedb nocreaterole noinherit noreplication;
  end if;
end
$$;
-- No ALTER ROLE to restate these: since Postgres 16, only a role that has
-- REPLICATION (or BYPASSRLS) may even name that attribute on another role, and
-- neondb_owner lacks REPLICATION. test/connector-role.test.ts checks the
-- attributes instead, on every run.

-- Schemas: may look up objects in them, but never create anything.
grant usage on schema public, staging to stockroom_app;
revoke create on schema public, staging from public;
revoke create on schema public, staging from stockroom_app;

-- Tables: start from nothing, then grant only what the tools use.
revoke all on all tables in schema public, staging from stockroom_app;

-- Read: the five business tables (describe_schema, answer_business_question,
-- and step 06's list and summary tools) and the old spreadsheet, which
-- compare_designs and describe_schema read.
grant select on public.categories, public.customers, public.products,
                public.orders, public.order_items, staging.flat_sales
  to stockroom_app;

-- Write: create_order adds an order and its lines. Insert only: no tool
-- changes or deletes a row, so the role can't either.
grant insert on public.orders, public.order_items to stockroom_app;

-- No rights at all on public.schema_migrations or the 1NF/2NF teaching tables
-- (staging.sales_1nf, orders_2nf, products_2nf, order_lines_2nf).

-- TRUNCATE empties a table without row-level security ever being asked (it isn't
-- subject to policies), so neither role may run it, the owner included.
revoke truncate on all tables in schema public, staging from public;
revoke truncate on all tables in schema public, staging from stockroom_app;
revoke truncate on all tables in schema public, staging from neondb_owner;
