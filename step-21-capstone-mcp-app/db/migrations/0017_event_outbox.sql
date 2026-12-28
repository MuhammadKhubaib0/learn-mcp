-- Step 15: events (the MCP Events extension).
--
-- 1. company_settings gets monthly_sales_threshold_cents: when a month's sales
--    total first reaches it, the server emits sales.threshold_reached. Empty
--    (null) means off, which is the default for every company, old and new.
--    Only an admin can set it, through update_company_settings.
--
-- 2. event_outbox: the transactional outbox. create_order writes its event row
--    in the SAME transaction as the order, so:
--    - a rolled-back order leaves no event (nothing is ever announced that
--      isn't in the database);
--    - a committed order always has its event, even if sending it to the queue
--      fails afterwards (a cron finds rows still unpublished and sends them).
--    The row is the event: event_id is the eventId every client sees, on every
--    delivery and retry.
--
-- 3. Exactly once per business fact: (org_id, name, dedupe_key) is unique.
--    order.created uses the order ID, and sales.threshold_reached uses the
--    month, so two orders crossing the threshold at the same moment can't both
--    write a threshold event: the database lets one insert win.
--
-- Row-level security is forced, as on every business table: a company sees
-- and writes only its own events. The connector role may select and insert,
-- and update only published_at (to mark a row sent): an event's name, data
-- and company can't be changed once written. Never delete or truncate.
--
-- Nothing here deletes or rewrites existing rows: one nullable column is added
-- to company_settings, and one new table is created.

alter table public.company_settings
  add column monthly_sales_threshold_cents bigint
    check (monthly_sales_threshold_cents is null or monthly_sales_threshold_cents between 1 and 1000000000000);
comment on column public.company_settings.monthly_sales_threshold_cents is
  'Step 15: sales.threshold_reached is sent the first time a month''s total reaches this. Null = off.';

create table public.event_outbox (
  org_id       text        not null check (org_id <> ''),
  event_id     uuid        not null,
  name         text        not null check (name in ('order.created', 'sales.threshold_reached')),
  dedupe_key   text        not null check (dedupe_key <> '' and length(dedupe_key) <= 64),
  data         jsonb       not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 4096),
  created_by   text        not null check (created_by <> ''),
  request_id   uuid        not null,
  occurred_at  timestamptz not null default clock_timestamp(),
  published_at timestamptz,
  primary key (org_id, event_id),
  unique (org_id, name, dedupe_key)
);

-- Polling and list_recent_events read a company's events in time order;
-- (occurred_at, event_id) is the cursor's position.
create index event_outbox_by_time on public.event_outbox (org_id, occurred_at, event_id);
-- The cron looks for events not yet handed to the queue.
create index event_outbox_unpublished on public.event_outbox (org_id, occurred_at) where published_at is null;

comment on table public.event_outbox is
  'Step 15: the transactional outbox. One row per event, written in the same transaction as the change that caused it, then published through the events queue.';

alter table public.event_outbox enable row level security;
alter table public.event_outbox force row level security;
create policy tenant_isolation on public.event_outbox
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- Select and insert, and update of published_at only: once written, an
-- event's name, data and company can never be changed.
grant select, insert on public.event_outbox to stockroom_app;
grant update (published_at) on public.event_outbox to stockroom_app;
revoke truncate on public.event_outbox from public, stockroom_app, neondb_owner;
