-- Migration 0014 (step 12): bulk order imports that run in the background.
--
-- imports: one row per bulk_import_orders call. Who started it (created_by,
-- from the verified token), how many rows, and where it stands:
--   queued   -> the rows are on the queue, nothing written yet
--   running  -> the consumer has handled at least one batch
--   done     -> every row has a result (done or failed)
--   refused  -> the person who started it was removed, or is no longer an
--               admin, so the remaining batches were not written
--
-- import_rows: one result per CSV row. The primary key (company, import, row)
-- means a message delivered twice UPDATES the row's result instead of adding a
-- second one, so the counts in get_import_status stay right. The order itself
-- is protected the same way by orders.idempotency_key (migration 0007): the
-- consumer uses "imp_<import>_r<row>" as the key.
--
-- Same forced row-level security as every company table. The Worker's
-- connector may read, add and change its OWN company's rows, never delete them;
-- WITH CHECK refuses a row for any other company. Like every migration it runs
-- on every tenant database, so a dedicated company's imports live in its own
-- database.

create table public.imports (
  org_id          text        not null check (org_id <> ''),
  import_id       uuid        not null,
  created_by      text        not null check (created_by <> ''),
  total_rows      int         not null check (total_rows between 1 and 500),
  status          text        not null default 'queued'
                              check (status in ('queued', 'running', 'done', 'refused')),
  refused_reason  text        check (length(refused_reason) <= 300),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  finished_at     timestamptz,
  primary key (org_id, import_id),
  -- A refused import says why; no other status has a reason.
  check ((status = 'refused') = (refused_reason is not null))
);

-- get_import_status with no ID: the caller's latest import.
create index imports_by_creator on public.imports (org_id, created_by, created_at desc);

create table public.import_rows (
  org_id      text        not null,
  import_id   uuid        not null,
  row_number  int         not null check (row_number between 1 and 500),
  status      text        not null check (status in ('done', 'failed')),
  order_id    text,
  reason      text        check (length(reason) <= 300),
  updated_at  timestamptz not null default now(),
  primary key (org_id, import_id, row_number),
  foreign key (org_id, import_id) references public.imports (org_id, import_id),
  -- A done row names its order; a failed row says why.
  check ((status = 'done' and order_id is not null and reason is null)
      or (status = 'failed' and order_id is null and reason is not null))
);

comment on table public.imports is
  'Step 12: one bulk order import (bulk_import_orders). Rows are written in the background by the queue consumer.';
comment on table public.import_rows is
  'Step 12: the result of each CSV row of an import. One row per (company, import, row number), so a repeated queue message changes nothing.';

alter table public.imports enable row level security;
alter table public.imports force row level security;
create policy tenant_isolation on public.imports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.import_rows enable row level security;
alter table public.import_rows force row level security;
create policy tenant_isolation on public.import_rows
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on public.imports, public.import_rows to stockroom_app;
revoke truncate on public.imports, public.import_rows from public, stockroom_app, neondb_owner;
