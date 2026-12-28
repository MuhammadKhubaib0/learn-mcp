// Year-end sales reports as a durable job (step 13): the periods, totals and
// rows both sides share, and what the tools call (start_sales_report,
// get_report_status, approve_report, and the task methods in tasks.ts). The
// Workflow itself is in report-workflow.ts (step 17: tool code and background
// code live in separate files, so ARCHITECTURE.md's database rule can be
// checked per file). The plan below covers both.
//
// Plan (why it looks like this):
// 1. A report can take longer than a tool call and must wait for a person, so
//    it runs as a Cloudflare Workflow: named steps whose results are saved. A
//    crash, redeploy or retry resumes at the first unfinished step.
// 2. The tool records the report in Neon FIRST (sales_reports, migration 0015),
//    then starts the run with the report's ID as the instance ID, and answers
//    at once. The row is the truth the tools read; the run only moves it on.
// 3. The run's params are the tenant envelope from the verified token
//    (envelopeFor), the report ID and the year. Nothing else from the model.
//    They're checked with a strict schema, because Workflows doesn't.
// 4. Every step is safe to run twice: the reads change nothing, the merge is a
//    pure function, and every write is conditional on the report's status.
//    Step names are fixed ("read-page-3"), so a retry asks for the same page.
// 5. The run waits for approval with step.waitForEvent, for at most 3 days.
//    While it waits it is saved and hibernates: no CPU, and it doesn't count
//    against the concurrent-run limit. The approval event is only a wake-up:
//    who approved is read from the report row, which approve_report wrote from
//    the approver's token.
// 6. Authority at run time: right before publishing, in the SAME step as the
//    publish, the run re-checks in the databases that the approver is still an
//    admin of the company and the starter is still a member. (A separate check
//    step would be saved once, and a later retry of the publish would reuse that
//    old answer.) If either has lost the right, the report is refused, not published.
// 7. Tools never look up a run by an ID the model sends. They find the report
//    row in the caller's company first (row-level security), so another
//    company's report ID gets the same "not found" as a made-up one.
// 8. Logs carry IDs and counts only, never sales figures.
// 9. Step 14: a report covers a PERIOD of whole months (from_month..to_month,
//    at most 24), not just a year, and is also exposed as an MCP task
//    (src/tasks.ts). start_sales_report's year is the period January..December.
import { z } from "zod";
import { forTenant, type Query } from "./db";
import { InputError, safeErrorForLog } from "./errors";
import { PLANS } from "./billing-rules";
import { type TenantContext, TenantEnvelopeSchema, envelopeFor } from "./tenant";

export const REPORT_WORKFLOW = "learn-mcp-step-20-sales-report";
export const APPROVAL_EVENT = "report-approval";
export const CONFIRM_EVENT = "report-confirmation";
/** A report over more than this many months asks the starter to confirm before it reads anything (step 14). */
export const CONFIRM_ABOVE_MONTHS = 12;
export const APPROVAL_WAIT = "3 days";
export const PAGE_SIZE = 200; // orders per read step
export const MAX_PAGES = 50; // 10,000 orders a report; far under the 1,024-step free limit
export const MAX_PERIOD_MONTHS = 24;
export const TOP_N = 5;

export const REPORT_STATUSES = [
  "running", "awaiting_confirmation", "awaiting_approval", "published", "refused", "expired", "failed", "cancelled",
] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
/** Statuses a report can still move on from (the "open" ones in migration 0016's unique index). */
export const OPEN_STATUSES: readonly ReportStatus[] = ["running", "awaiting_confirmation", "awaiting_approval"];
const OPEN_SQL = "('running', 'awaiting_confirmation', 'awaiting_approval')";

// ---- The period: whole months, "YYYY-MM" ------------------------------------------

export const MonthSchema = z.string().regex(/^(20\d\d|2100)-(0[1-9]|1[0-2])$/, { error: "Use a month written as YYYY-MM, for example 2026-03." });
export interface Period { from: string; to: string } // "YYYY-MM", both included

const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const monthOf = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
/** How many months the period covers, both ends included. */
export const periodMonths = (p: Period) => monthIndex(p.to) - monthIndex(p.from) + 1;
/** Every month of the period, in order. */
export const monthsOf = (p: Period) => Array.from({ length: periodMonths(p) }, (_, i) => monthOf(monthIndex(p.from) + i));
/** Step 13's year as a period: January to December. */
export const periodOfYear = (year: number): Period => ({ from: `${year}-01`, to: `${year}-12` });
/** The year a report is filed under: the period's last year (migration 0016). */
export const yearOf = (p: Period) => Number(p.to.slice(0, 4));
/** "2026-03" -> "2026-03-01", the date the database stores. */
export const firstDay = (m: string) => `${m}-01`;
/** "Jan 2026 to Dec 2026", for text the model reads. */
export const periodLabel = (p: Period) => p.from === p.to ? p.from : `${p.from} to ${p.to}`;

export const ReportParamsSchema = z.strictObject({
  envelope: TenantEnvelopeSchema,
  reportId: z.uuid(),
  from: MonthSchema,
  to: MonthSchema,
  /** Step 20: the company's plan when it was started. A lower plan later stops the run. */
  plan: z.enum(PLANS),
  /** Step 20: the starter already agreed to the size in the chat, so the run doesn't ask again. */
  sizeConfirmed: z.boolean(),
}).refine((p) => periodMonths(p) >= 1 && periodMonths(p) <= MAX_PERIOD_MONTHS, { error: "Bad report period." });
export type ReportParams = z.infer<typeof ReportParamsSchema>;

export const REFUSED = {
  starterGone: "The person who started this report is no longer a member of the company, so it was not built.",
  starterGoneAtPublish: "The person who started this report is no longer a member of the company, so it was not published.",
  approverNotAdmin: "The person who approved this report is no longer an admin of the company, so it was not published.",
  expired: "Nobody approved this report within 3 days, so it was not published.",
  notConfirmed: "Nobody confirmed this report's size within 3 days, so it was not built.",
  starterGoneAtConfirm: "The person who started this report is no longer a member of the company, so it was cancelled before it was built.",
  planLower: "The company moved to a lower plan after this report was started, so it was not built.",
  planLowerAtPublish: "The company moved to a lower plan after this report was started, so it was not published.",
} as const;

// ---- Adding up a period of orders ----------------------------------------------

/** What one read step saves: that page's totals (never the raw rows), and where the next page starts. */
export interface PartialTotals {
  orders: number;
  total_cents: number;
  months: Record<string, { orders: number; total_cents: number }>; // "2026-03"
  products: Record<string, { name: string; quantity: number; total_cents: number }>;
  customers: Record<string, { name: string; orders: number; total_cents: number }>;
  next: { date: string; orderId: string } | null; // null: this was the last page
}

export interface ReportSummary {
  year: number; // the period's last year
  from_month: string;
  to_month: string;
  orders: number;
  total_cents: number;
  by_month: Array<{ month: string; orders: number; total_cents: number }>;
  top_products: Array<{ product_id: string; name: string; quantity: number; total_cents: number }>;
  top_customers: Array<{ customer_id: string; name: string; orders: number; total_cents: number }>;
}

const emptyPartial = (): PartialTotals => ({ orders: 0, total_cents: 0, months: {}, products: {}, customers: {}, next: null });

/**
 * Merges the pages' totals into the report. Pure: the same pages give the same
 * report in any order, so re-running the step changes nothing. Ties are broken
 * by ID, so the top-5 lists never depend on the order the pages arrive in.
 */
export function mergeTotals(period: Period, pages: PartialTotals[]): ReportSummary {
  const all = emptyPartial();
  for (const p of pages) {
    all.orders += p.orders;
    all.total_cents += p.total_cents;
    for (const [k, v] of Object.entries(p.months)) {
      const m = (all.months[k] ??= { orders: 0, total_cents: 0 });
      m.orders += v.orders; m.total_cents += v.total_cents;
    }
    for (const [k, v] of Object.entries(p.products)) {
      const m = (all.products[k] ??= { name: v.name, quantity: 0, total_cents: 0 });
      m.quantity += v.quantity; m.total_cents += v.total_cents;
    }
    for (const [k, v] of Object.entries(p.customers)) {
      const m = (all.customers[k] ??= { name: v.name, orders: 0, total_cents: 0 });
      m.orders += v.orders; m.total_cents += v.total_cents;
    }
  }
  const byTotal = <T extends { total_cents: number }>(a: [string, T], b: [string, T]) =>
    b[1].total_cents - a[1].total_cents || a[0].localeCompare(b[0]);
  return {
    year: yearOf(period),
    from_month: period.from,
    to_month: period.to,
    orders: all.orders,
    total_cents: all.total_cents,
    // Every month of the period, a zero where nothing was sold, so a chart has no gaps.
    by_month: monthsOf(period).map((month) => ({ month, ...(all.months[month] ?? { orders: 0, total_cents: 0 }) })),
    top_products: Object.entries(all.products).sort(byTotal).slice(0, TOP_N)
      .map(([product_id, v]) => ({ product_id, ...v })),
    top_customers: Object.entries(all.customers).sort(byTotal).slice(0, TOP_N)
      .map(([customer_id, v]) => ({ customer_id, ...v })),
  };
}

/** One page of the period's orders, added up. Read-only, keyset-paged by (order_date, order_id). */
export async function readPage(query: Query, orgId: string, period: Period, after: PartialTotals["next"]): Promise<PartialTotals> {
  const orders = await query<{ order_id: string; order_date: string; customer_id: string; customer_name: string }>(
    `select o.order_id, to_char(o.order_date, 'YYYY-MM-DD') as order_date, o.customer_id, c.name as customer_name
     from orders o join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
     where o.org_id = $1
       and o.order_date >= $2::date and o.order_date < ($3::date + interval '1 month')
       and ($4::date is null or (o.order_date, o.order_id) > ($4::date, $5::text))
     order by o.order_date, o.order_id
     limit ${PAGE_SIZE}`,
    [orgId, firstDay(period.from), firstDay(period.to), after?.date ?? null, after?.orderId ?? null],
  );
  const page = emptyPartial();
  if (orders.length === 0) return page;
  const items = await query<{ order_id: string; product_id: string; product_name: string; quantity: number; unit_price_cents: string }>(
    `select i.order_id, i.product_id, p.name as product_name, i.quantity, i.unit_price_cents
     from order_items i join products p on p.org_id = i.org_id and p.product_id = i.product_id
     where i.org_id = $1 and i.order_id = any($2::text[])`,
    [orgId, orders.map((o) => o.order_id)],
  );
  const orderCents = new Map<string, number>();
  for (const it of items) {
    // bigint arrives as text; a line is at most 100,000 x the list price, far inside a safe integer.
    const cents = it.quantity * Number(it.unit_price_cents);
    orderCents.set(it.order_id, (orderCents.get(it.order_id) ?? 0) + cents);
    const p = (page.products[it.product_id] ??= { name: it.product_name, quantity: 0, total_cents: 0 });
    p.quantity += it.quantity; p.total_cents += cents;
  }
  for (const o of orders) {
    const cents = orderCents.get(o.order_id) ?? 0;
    page.orders++; page.total_cents += cents;
    const m = (page.months[o.order_date.slice(0, 7)] ??= { orders: 0, total_cents: 0 });
    m.orders++; m.total_cents += cents;
    const c = (page.customers[o.customer_id] ??= { name: o.customer_name, orders: 0, total_cents: 0 });
    c.orders++; c.total_cents += cents;
  }
  const last = orders[orders.length - 1]!;
  page.next = orders.length === PAGE_SIZE ? { date: last.order_date, orderId: last.order_id } : null;
  return page;
}

// ---- Ending a report early ----------------------------------------------------

/**
 * The update that ends a report early with a reason, unless it has already
 * ended. True if this call ended it. It opens no transaction: the run calls it
 * inside forReportCompany (report-workflow.ts), the tools inside forTenant.
 */
export async function endReportQuery(query: Query, orgId: string, reportId: string, status: "refused" | "expired" | "failed" | "cancelled", reason: string, step: string, cancelledBy: string | null = null): Promise<boolean> {
  return (await query(
    `update sales_reports set status = $3, reason = $4, current_step = $5, cancelled_by = $6, updated_at = now()
     where org_id = $1 and report_id = $2 and status in ${OPEN_SQL}
     returning report_id`,
    [orgId, reportId, status, reason.slice(0, 300), step, status === "cancelled" ? cancelledBy : null],
  )).length > 0;
}

/** The tool side: ends a report of the caller's company, in a transaction from the caller's token. */
function endReportAs(tenant: TenantContext, reportId: string, status: "failed" | "cancelled", reason: string, step: string, cancelledBy: string | null = null): Promise<boolean> {
  return forTenant(tenant, "write", (query, t) => endReportQuery(query, t.orgId, reportId, status, reason, step, cancelledBy));
}

// ---- What the tools call -------------------------------------------------------------

export interface StartedReport {
  report_id: string;
  year: number;
  from_month: string;
  to_month: string;
  created_at: string;
  status: ReportStatus;
  already_running: boolean;
}

/** The period must be in order and not too long. Throws InputError with the fix. */
export function checkPeriod(period: Period): void {
  const months = periodMonths(period);
  if (months < 1) throw new InputError(`The period ends (${period.to}) before it starts (${period.from}).`);
  if (months > MAX_PERIOD_MONTHS) throw new InputError(`A report can cover at most ${MAX_PERIOD_MONTHS} months; ${periodLabel(period)} is ${months}.`);
}

type OpenReport = { report_id: string; status: ReportStatus; created_at: Date };
async function findOpen(query: Query, orgId: string, period: Period): Promise<OpenReport | undefined> {
  const [open] = await query<OpenReport>(
    `select report_id, status, created_at from sales_reports
     where org_id = $1 and period_start = $2::date and period_end = $3::date and status in ${OPEN_SQL}`,
    [orgId, firstDay(period.from), firstDay(period.to)],
  );
  return open;
}
const alreadyRunning = (open: OpenReport, period: Period): StartedReport => ({
  report_id: open.report_id, year: yearOf(period), from_month: period.from, to_month: period.to,
  created_at: open.created_at.toISOString(), status: open.status, already_running: true,
});

/** The company's report in progress for this period, if there is one (step 20: it costs nothing extra to return). */
export async function openReport(tenant: TenantContext, period: Period): Promise<StartedReport | null> {
  const open = await forReportCompanyAs(tenant, "read", (query) => findOpen(query, tenant.orgId, period));
  return open ? alreadyRunning(open, period) : null;
}

/**
 * Starts a report for the caller's company, or returns the one already in
 * progress for that period. The row is committed BEFORE the run starts, so the
 * run (and a task's first tasks/get) always finds it. Every insert path comes
 * through here, so period_start, period_end and year are always filled
 * (they are NOT NULL from migration 0016).
 */
export async function startReport(tenant: TenantContext, workflow: Workflow<ReportParams>, period: Period, sizeConfirmed = false): Promise<StartedReport> {
  checkPeriod(period);
  const reportId = crypto.randomUUID();
  const year = yearOf(period);
  const existing = await forReportCompanyAs(tenant, "write", async (query) => {
    const open = await findOpen(query, tenant.orgId, period);
    if (open) return open;
    await query(
      `insert into sales_reports (org_id, report_id, created_by, year, period_start, period_end)
       values ($1, $2, $3, $4, $5::date, $6::date)`,
      [tenant.orgId, reportId, tenant.userId, year, firstDay(period.from), firstDay(period.to)],
    );
    return null;
  }).catch(async (error) => {
    // Two starts at the same moment: the unique index lets one in; return that one.
    if ((error as { code?: string }).code !== "23505") throw error;
    const open = await forReportCompanyAs(tenant, "read", (query) => findOpen(query, tenant.orgId, period));
    if (!open) throw error;
    return open;
  });
  if (existing) return alreadyRunning(existing, period);

  const params: ReportParams = { envelope: envelopeFor(tenant), reportId, from: period.from, to: period.to, plan: tenant.plan, sizeConfirmed };
  try {
    await workflow.create({ id: reportId, params });
  } catch (error) {
    await endReportAs(tenant, reportId, "failed", "The report job couldn't be started, so nothing was built. Try again in a minute.", "starting");
    throw error;
  }
  return { report_id: reportId, year, from_month: period.from, to_month: period.to,
    created_at: new Date().toISOString(), status: "running", already_running: false };
}

/**
 * One transaction for the caller's company, for a request. Step 17: it goes
 * through forTenant, the one door for tool code (ARCHITECTURE.md), which
 * routes by the request's own tenant context exactly as this did before.
 */
export function forReportCompanyAs<T>(tenant: TenantContext, mode: "read" | "write", work: (query: Query) => Promise<T>): Promise<T> {
  return forTenant(tenant, mode, (query) => work(query));
}

export interface ReportStatusView {
  report_id: string;
  year: number;
  from_month: string;
  to_month: string;
  status: ReportStatus;
  finished: boolean;
  current_step: string;
  started_by_you: boolean;
  approved: boolean;
  reason: string | null;
  created_at: string;
  published_at: string | null;
  report: ReportSummary | null;
  run: string | null; // the Workflow's own status while it may still be running
}

export type ReportRow = {
  report_id: string; year: number; from_month: string; to_month: string; status: ReportStatus; current_step: string;
  status_message: string | null; created_by: string; updated_at: Date;
  approved_by: string | null; confirmed_by: string | null; reason: string | null; created_at: Date; published_at: Date | null; report: ReportSummary | null;
};

const notFound = (reportId: string | null) =>
  new InputError(
    reportId
      ? `No report ${reportId} found in your company. Check the report_id that start_sales_report returned.`
      : "Your company has no sales reports yet. Use start_sales_report to start one.",
  );

/** A report of the CALLER's company: the one named, or the latest. Row-level security keeps it to that company. */
export async function findReport(query: Query, orgId: string, reportId: string | null): Promise<ReportRow> {
  const [row] = await query<ReportRow>(
    `select report_id, year, to_char(period_start, 'YYYY-MM') as from_month, to_char(period_end, 'YYYY-MM') as to_month,
            status, current_step, status_message, created_by, approved_by, confirmed_by, reason, created_at, updated_at, published_at, report
     from sales_reports where org_id = $1 and ($2::uuid is null or report_id = $2::uuid)
     order by created_at desc limit 1`,
    [orgId, reportId],
  );
  if (!row) throw notFound(reportId);
  return row;
}

export async function getReportStatus(tenant: TenantContext, workflow: Workflow<ReportParams>, reportId: string | null): Promise<ReportStatusView> {
  const row = await forReportCompanyAs(tenant, "read", (query) => findReport(query, tenant.orgId, reportId));
  let run: string | null = null;
  if (OPEN_STATUSES.includes(row.status)) {
    // Looked up only AFTER the row was found in the caller's company. A run
    // past its retention (3 days on the free plan) is gone; the row still answers.
    try {
      const s = await (await workflow.get(row.report_id)).status();
      run = s.status === "errored" ? `errored: ${s.error?.message ?? "a step failed"}` : s.status;
    } catch {
      run = null;
    }
  }
  return {
    report_id: row.report_id,
    year: row.year,
    from_month: row.from_month,
    to_month: row.to_month,
    status: row.status,
    finished: !OPEN_STATUSES.includes(row.status),
    current_step: row.current_step,
    started_by_you: row.created_by === tenant.userId,
    approved: row.approved_by !== null,
    reason: row.reason,
    created_at: row.created_at.toISOString(),
    published_at: row.published_at?.toISOString() ?? null,
    report: row.report,
    run,
  };
}

export type ApprovalResult =
  | { kind: "approved"; report_id: string; first: boolean }
  | { kind: "already_published"; report_id: string };

/**
 * Records the approval on the report row (who, from the token, and when), only
 * while it waits for one. The first approver is kept. Exported separately from
 * the wake-up so a test can change the approver's role in between.
 */
export async function recordApproval(tenant: TenantContext, reportId: string): Promise<ApprovalResult> {
  return forReportCompanyAs(tenant, "write", async (query) => {
    const row = await findReport(query, tenant.orgId, reportId);
    if (row.status === "published") return { kind: "already_published", report_id: row.report_id };
    if (row.status === "running") {
      throw new InputError(`Report ${row.report_id} is still being built (${row.current_step}). Check get_report_status, and approve it once it says awaiting_approval.`);
    }
    if (row.status !== "awaiting_approval") {
      throw new InputError(`Report ${row.report_id} can't be approved: it is ${row.status}${row.reason ? ` (${row.reason})` : ""}. Start a new report with start_sales_report.`);
    }
    const first = (await query(
      `update sales_reports set approved_by = $3, approved_at = now(), updated_at = now()
       where org_id = $1 and report_id = $2 and status = 'awaiting_approval' and approved_by is null
       returning report_id`,
      [tenant.orgId, row.report_id, tenant.userId],
    )).length > 0;
    return { kind: "approved", report_id: row.report_id, first };
  });
}

/** Wakes the run. Carries nothing the run trusts; sending it twice is harmless. */
export async function sendApprovalEvent(workflow: Workflow<ReportParams>, reportId: string): Promise<void> {
  await (await workflow.get(reportId)).sendEvent({ type: APPROVAL_EVENT, payload: { reportId } });
}

/** approve_report: the caller must already be checked as an admin. */
export async function approveReport(tenant: TenantContext, workflow: Workflow<ReportParams>, reportId: string): Promise<ApprovalResult> {
  const result = await recordApproval(tenant, reportId);
  // Sent again on a repeat approval too, in case the first wake-up was lost after the row was written.
  if (result.kind === "approved") await sendApprovalEvent(workflow, result.report_id);
  return result;
}

/**
 * Records the starter's "yes" to a report over a year (who, from the token),
 * only while it waits for one. Exported apart from the wake-up so a test can
 * remove the starter in between.
 */
export async function recordConfirmation(tenant: TenantContext, reportId: string): Promise<boolean> {
  return forReportCompanyAs(tenant, "write", async (query) =>
    (await query(
      `update sales_reports set confirmed_by = $3, confirmed_at = now(), updated_at = now()
       where org_id = $1 and report_id = $2 and status = 'awaiting_confirmation' and created_by = $3 and confirmed_by is null
       returning report_id`,
      [tenant.orgId, reportId, tenant.userId],
    )).length > 0);
}

/** Wakes the run waiting for a confirmation. Carries nothing the run trusts. */
export async function sendConfirmationEvent(workflow: Workflow<ReportParams>, reportId: string): Promise<void> {
  await (await workflow.get(reportId)).sendEvent({ type: CONFIRM_EVENT, payload: { reportId } });
}

/**
 * Cancels an open report: the row first (conditional, so a finished report is
 * never changed), then the run is terminated. If terminating fails, the run's
 * own writes are all conditional on an open status, so it can't undo this.
 * The caller must already be checked as allowed (the starter or a current admin).
 */
export async function cancelReport(tenant: TenantContext, workflow: Workflow<ReportParams>, reportId: string, reason: string): Promise<boolean> {
  const ended = await endReportAs(tenant, reportId, "cancelled", reason, "cancelled", tenant.userId);
  if (ended) {
    try {
      await (await workflow.get(reportId)).terminate();
    } catch (error) {
      console.error(JSON.stringify({ event: "report_terminate_failed", orgId: tenant.orgId, reportId, ...safeErrorForLog(error) }));
    }
  }
  return ended;
}

/** Rupees for the text the model reads; the structured result keeps cents. */
export const rupeesOf = (cents: number) => `Rs ${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

