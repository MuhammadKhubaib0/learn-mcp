-- Migration 0016 (step 14): sales reports as MCP tasks.
--
-- What changes, and why:
--   * A report now covers a period of whole months (period_start..period_end,
--     both the 1st of a month, at most 24 months), so a report longer than a
--     year can ask the user to confirm its size first. Step 13's reports were
--     one calendar year; they are filled in as January..December of that year.
--     `year` stays (step 13's tools still use it) and holds the period's last year.
--   * Two new statuses:
--       awaiting_confirmation -> a period over 12 months waits for the starter's "yes"
--       cancelled             -> the starter or an admin cancelled it (reason says who)
--   * status_message: the readable progress line a task shows ("Reading orders, page 3").
--   * confirmed_by/at and cancelled_by: who answered the size question, and who cancelled.
--
-- Safety: no row is deleted or rewritten except the backfill of the new period
-- columns. One index and two CHECK constraints are dropped and replaced by wider
-- ones in the same transaction (migrate.ts runs each file in one transaction),
-- so every existing row still satisfies them: the new status list is a superset
-- of the old one, and every old status keeps the same rule for `reason`.

-- 1. The period, filled in for existing rows from their year.
alter table public.sales_reports
  add column period_start date,
  add column period_end   date;

update public.sales_reports
   set period_start = make_date(year, 1, 1),
       period_end   = make_date(year, 12, 1)
 where period_start is null;

alter table public.sales_reports
  alter column period_start set not null,
  alter column period_end   set not null,
  add constraint sales_reports_period_check check (
    period_start = date_trunc('month', period_start)::date
    and period_end = date_trunc('month', period_end)::date
    and period_start <= period_end
    -- 24 months at most: Jan 2025 .. Dec 2026 is 23 months after the start.
    and (extract(year from period_end) * 12 + extract(month from period_end))
      - (extract(year from period_start) * 12 + extract(month from period_start)) <= 23
  ),
  add constraint sales_reports_year_matches_period_check check (year = extract(year from period_end));

-- 2. Progress text, and who confirmed or cancelled.
alter table public.sales_reports
  add column status_message text check (length(status_message) <= 300),
  add column confirmed_by   text check (confirmed_by <> ''),
  add column confirmed_at   timestamptz,
  add column cancelled_by   text check (cancelled_by <> ''),
  add constraint sales_reports_confirmed_pair_check check ((confirmed_by is null) = (confirmed_at is null));

-- 3. The status list: the six from step 13 plus the two new ones.
alter table public.sales_reports drop constraint sales_reports_status_check;
alter table public.sales_reports add constraint sales_reports_status_check check (status in (
  'running', 'awaiting_confirmation', 'awaiting_approval',
  'published', 'refused', 'expired', 'failed', 'cancelled'
));

-- 4. A reason is required exactly when a report ended without being published.
--    Same rule as step 13's sales_reports_check3, with 'cancelled' added.
alter table public.sales_reports drop constraint sales_reports_check3;
alter table public.sales_reports add constraint sales_reports_reason_required_check check (
  (status in ('refused', 'expired', 'failed', 'cancelled')) = (reason is not null)
);

-- 5. One open report per company and period (step 13 had one per year).
--    The new index covers the new open status too.
drop index public.sales_reports_one_open_per_year;
create unique index sales_reports_one_open_per_period
  on public.sales_reports (org_id, period_start, period_end)
  where status in ('running', 'awaiting_confirmation', 'awaiting_approval');

comment on table public.sales_reports is
  'Step 13: a sales report built by the SalesReportWorkflow and published after an admin approves it. Step 14: a period of up to 24 months, exposed as an MCP task.';

-- Row-level security, the policy and the grants are unchanged from 0015:
-- the new columns are covered by the existing table-level policy and grants.
