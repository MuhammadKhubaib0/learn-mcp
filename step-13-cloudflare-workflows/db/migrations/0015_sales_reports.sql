-- Migration 0015 (step 13): year-end sales reports built by a Cloudflare Workflow.
--
-- sales_reports: one row per start_sales_report call. report_id is also the
-- Workflow instance's ID, so the row and the run are found from each other.
-- The row is the source of truth the tools read; the Workflow only moves it on:
--   running            -> the Workflow is reading and adding up the orders
--   awaiting_approval  -> the report is saved; it waits for an admin's approval
--   published          -> an admin approved it, and both people still had the
--                         right when it was published
--   refused            -> someone lost the right before it was published (reason says who)
--   expired            -> nobody approved it within 3 days
--   failed             -> a step kept failing after its retries (reason says which)
--
-- approved_by is written by approve_report from the verified token. The run
-- reads it from HERE right before publishing, never from the approval event.
--
-- Same forced row-level security as every company table. The connector may
-- read, add and change its OWN company's rows, never delete them. Like every
-- migration it runs on every tenant database, so a dedicated company's reports
-- live in its own database.

create table public.sales_reports (
  org_id        text        not null check (org_id <> ''),
  report_id     uuid        not null,
  created_by    text        not null check (created_by <> ''),
  year          int         not null check (year between 2000 and 2100),
  status        text        not null default 'running'
                            check (status in ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  current_step  text        not null default 'starting' check (length(current_step) <= 64),
  report        jsonb       check (report is null or octet_length(report::text) <= 16384),
  approved_by   text        check (approved_by <> ''),
  approved_at   timestamptz,
  published_at  timestamptz,
  reason        text        check (length(reason) <= 300),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (org_id, report_id),
  -- Who approved and when go together.
  check ((approved_by is null) = (approved_at is null)),
  -- Only a published report has a publish time, and it has an approver.
  check ((status = 'published') = (published_at is not null)),
  check (status <> 'published' or approved_by is not null),
  -- A report that stopped early says why; a running or finished one has no reason.
  check ((status in ('refused', 'expired', 'failed')) = (reason is not null))
);

-- At most one report in progress per company and year, so a second
-- start_sales_report for the same year gets the one already running.
create unique index sales_reports_one_open_per_year
  on public.sales_reports (org_id, year) where status in ('running', 'awaiting_approval');

-- get_report_status with no ID: the company's latest report.
create index sales_reports_by_company on public.sales_reports (org_id, created_at desc);

comment on table public.sales_reports is
  'Step 13: one year-end sales report, built by the SalesReportWorkflow and published after an admin approves it.';

alter table public.sales_reports enable row level security;
alter table public.sales_reports force row level security;
create policy tenant_isolation on public.sales_reports
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on public.sales_reports to stockroom_app;
revoke truncate on public.sales_reports from public, stockroom_app, neondb_owner;
