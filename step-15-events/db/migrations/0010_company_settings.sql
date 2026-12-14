-- Migration 0010: each company's own settings (book lesson 19.11): its
-- currency, the month its fiscal year starts and its large-sale threshold.
--
-- Why a table and not code: the rules differ per company, but the code is the
-- same for all of them. One row per company, read inside that company's
-- transaction, under the same forced row-level security as every company table.
--
-- No shared default row. A company that hasn't set its settings has NO row, and
-- get_company_settings says so plainly ("not set yet; an admin can set them"),
-- rather than quietly applying another company's values or a global default.
--
-- The Worker's connector may read, add and change its OWN company's row
-- (update_company_settings, admin-only in the tool), never delete it. The
-- policy's WITH CHECK refuses writing a row for any other company.
--
-- Like every migration it runs on every tenant database (db:migrate:all), so a
-- dedicated company's settings live in its own database, next to its data.

create table public.company_settings (
  org_id                  text        not null check (org_id <> ''),
  -- ISO 4217 codes this product supports. A new currency is a new migration.
  currency                text        not null check (currency in ('PKR', 'USD', 'AED', 'SAR', 'GBP', 'EUR')),
  -- 1 = January ... 7 = July (Pakistan's fiscal year starts in July).
  fiscal_year_start_month smallint    not null check (fiscal_year_start_month between 1 and 12),
  -- Exact money, like every amount here: an order at or above this total
  -- counts as a large sale. Up to 10 billion in the currency's main unit.
  sales_threshold_cents   bigint      not null check (sales_threshold_cents between 0 and 1000000000000),
  updated_by              text        not null check (updated_by <> ''),
  updated_at              timestamptz not null default now(),
  primary key (org_id)
);

comment on table public.company_settings is
  'One company''s own settings (currency, fiscal year start, large-sale threshold). No row = not set yet; never a shared default.';

alter table public.company_settings enable row level security;
alter table public.company_settings force row level security;
create policy tenant_isolation on public.company_settings
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on public.company_settings to stockroom_app;
revoke truncate on public.company_settings from public, stockroom_app, neondb_owner;
