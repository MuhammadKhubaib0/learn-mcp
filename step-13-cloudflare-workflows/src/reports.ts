// Year-end sales reports as a durable job (step 13): the SalesReportWorkflow,
// and what the three tools call (start_sales_report, get_report_status,
// approve_report).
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
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { z } from "zod";
import { inTenantTransaction, type Query } from "./db";
import { InputError, safeErrorForLog } from "./errors";
import { databaseUrlFor, routeFor } from "./router";
import { type TenantContext, TenantEnvelopeSchema, envelopeFor, reloadTenant } from "./tenant";

export const REPORT_WORKFLOW = "learn-mcp-step-13-sales-report";
export const APPROVAL_EVENT = "report-approval";
export const APPROVAL_WAIT = "3 days";
export const PAGE_SIZE = 200; // orders per read step
export const MAX_PAGES = 50; // 10,000 orders a year; far under the 1,024-step free limit
export const TOP_N = 5;

/** Retries for steps that talk to the databases: a short outage is retried, a long one fails the run. */
const DB_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" };

export const REPORT_STATUSES = ["running", "awaiting_approval", "published", "refused", "expired", "failed"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const ReportParamsSchema = z.strictObject({
  envelope: TenantEnvelopeSchema,
  reportId: z.uuid(),
  year: z.int().min(2000).max(2100),
});
export type ReportParams = z.infer<typeof ReportParamsSchema>;

export const REFUSED = {
  starterGone: "The person who started this report is no longer a member of the company, so it was not built.",
  starterGoneAtPublish: "The person who started this report is no longer a member of the company, so it was not published.",
  approverNotAdmin: "The person who approved this report is no longer an admin of the company, so it was not published.",
  expired: "Nobody approved this report within 3 days, so it was not published.",
} as const;

// ---- Adding up a year of orders ----------------------------------------------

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
  year: number;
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
export function mergeTotals(year: number, pages: PartialTotals[]): ReportSummary {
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
    year,
    orders: all.orders,
    total_cents: all.total_cents,
    // All 12 months, a zero where nothing was sold, so a chart has no gaps.
    by_month: Array.from({ length: 12 }, (_, i) => {
      const month = `${year}-${String(i + 1).padStart(2, "0")}`;
      return { month, ...(all.months[month] ?? { orders: 0, total_cents: 0 }) };
    }),
    top_products: Object.entries(all.products).sort(byTotal).slice(0, TOP_N)
      .map(([product_id, v]) => ({ product_id, ...v })),
    top_customers: Object.entries(all.customers).sort(byTotal).slice(0, TOP_N)
      .map(([customer_id, v]) => ({ customer_id, ...v })),
  };
}

/** One page of the year's orders, added up. Read-only, keyset-paged by (order_date, order_id). */
export async function readPage(query: Query, orgId: string, year: number, after: PartialTotals["next"]): Promise<PartialTotals> {
  const orders = await query<{ order_id: string; order_date: string; customer_id: string; customer_name: string }>(
    `select o.order_id, to_char(o.order_date, 'YYYY-MM-DD') as order_date, o.customer_id, c.name as customer_name
     from orders o join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
     where o.org_id = $1
       and o.order_date >= make_date($2, 1, 1) and o.order_date < make_date($2 + 1, 1, 1)
       and ($3::date is null or (o.order_date, o.order_id) > ($3::date, $4::text))
     order by o.order_date, o.order_id
     limit ${PAGE_SIZE}`,
    [orgId, year, after?.date ?? null, after?.orderId ?? null],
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

// ---- Writing as the report's company -------------------------------------------

/**
 * One transaction for the report's COMPANY, through the tenant router (shared
 * database or the company's own), with row-level security set to it. Used by
 * the run, which has no request; who may act is checked with reloadTenant.
 */
async function forReportCompany<T>(orgId: string, mode: "read" | "write", work: (query: Query) => Promise<T>): Promise<T> {
  const route = await routeFor(orgId);
  return inTenantTransaction(databaseUrlFor(route), orgId, mode, work);
}

/** Ends the report early with a reason, unless it has already ended. True if this call ended it. */
async function endReport(orgId: string, reportId: string, status: "refused" | "expired" | "failed", reason: string, step: string): Promise<boolean> {
  return forReportCompany(orgId, "write", async (query) =>
    (await query(
      `update sales_reports set status = $3, reason = $4, current_step = $5, updated_at = now()
       where org_id = $1 and report_id = $2 and status in ('running', 'awaiting_approval')
       returning report_id`,
      [orgId, reportId, status, reason.slice(0, 300), step],
    )).length > 0);
}

const log = (event: string, params: ReportParams | null, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ event, ...(params ? { ...params.envelope, reportId: params.reportId } : {}), ...extra }));

// ---- The Workflow ------------------------------------------------------------------

export type RunOutcome =
  | { outcome: "published" }
  | { outcome: "refused"; reason: string }
  | { outcome: "expired" }
  | { outcome: "no_report" };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<RunOutcome> {
    const parsed = ReportParamsSchema.safeParse(event.payload);
    if (!parsed.success) {
      // Not something a retry can fix, and there is no trustworthy company to write to.
      log("report_bad_params", null, { instanceId: event.instanceId });
      return { outcome: "no_report" };
    }
    const p = parsed.data;
    const { orgId, userId } = p.envelope;
    let at = "check-starter"; // the step running now, for the failure reason

    try {
      // 1. Is the starter still a member, and is this their company's report?
      const start = await step.do("check-starter", DB_STEP, async () => {
        const starter = await reloadTenant(p.envelope, "workflow");
        if (!starter) {
          await endReport(orgId, p.reportId, "refused", REFUSED.starterGone, "check-starter");
          return { ok: false as const, reason: REFUSED.starterGone };
        }
        const [row] = await forReportCompany(orgId, "write", (query) =>
          query(
            `update sales_reports set current_step = 'reading-orders', updated_at = now()
             where org_id = $1 and report_id = $2 and created_by = $3 and year = $4 and status = 'running'
             returning report_id`,
            [orgId, p.reportId, userId, p.year],
          ));
        return row ? { ok: true as const } : { ok: false as const, reason: null };
      });
      if (!start.ok) {
        log("report_stopped", p, { at });
        return start.reason ? { outcome: "refused", reason: start.reason } : { outcome: "no_report" };
      }

      // 2. Read the year's orders a page at a time. Each step saves only that page's totals.
      const pages: PartialTotals[] = [];
      let after: PartialTotals["next"] = null;
      for (let n = 1; n <= MAX_PAGES; n++) {
        at = `read-page-${n}`;
        const cursor = after;
        const page: PartialTotals = await step.do(at, DB_STEP, () =>
          forReportCompany(orgId, "read", (query) => readPage(query, orgId, p.year, cursor)));
        pages.push(page);
        after = page.next;
        if (!after) break;
        if (n === MAX_PAGES) throw new Error(`More than ${MAX_PAGES * PAGE_SIZE} orders in one year: too many for one report.`);
      }

      // 3. Add the pages up (pure), and 4. save the report for approval.
      at = "compute-totals";
      const summary = await step.do(at, async () => mergeTotals(p.year, pages));
      at = "save-report";
      const saved = await step.do(at, DB_STEP, () =>
        forReportCompany(orgId, "write", async (query) =>
          (await query(
            `update sales_reports
             set report = $3::jsonb, status = 'awaiting_approval', current_step = 'waiting-for-approval', updated_at = now()
             where org_id = $1 and report_id = $2 and status = 'running'
             returning report_id`,
            [orgId, p.reportId, JSON.stringify(summary)],
          )).length > 0));
      if (!saved) return { outcome: "no_report" }; // it ended some other way meanwhile
      log("report_saved", p, { orders: summary.orders });

      // 5. Wait (hibernating) for approve_report's wake-up, at most 3 days.
      at = "wait-for-approval";
      try {
        await step.waitForEvent("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_WAIT });
      } catch {
        await step.do("mark-expired", DB_STEP, () => endReport(orgId, p.reportId, "expired", REFUSED.expired, "expired"));
        log("report_expired", p);
        return { outcome: "expired" };
      }

      // 6. Re-check, then publish: ONE step, so every attempt re-checks right before it writes.
      at = "check-and-publish";
      const result = await step.do(at, DB_STEP, async () => {
        const [row] = await forReportCompany(orgId, "read", (query) =>
          query<{ approved_by: string | null; status: string }>(
            "select approved_by, status from sales_reports where org_id = $1 and report_id = $2",
            [orgId, p.reportId],
          ));
        if (!row || row.status !== "awaiting_approval" || !row.approved_by) return { outcome: "no_report" as const };
        const approver = await reloadTenant({ orgId, userId: row.approved_by, requestId: p.envelope.requestId }, "workflow");
        if (!approver || approver.role !== "admin") {
          await endReport(orgId, p.reportId, "refused", REFUSED.approverNotAdmin, "refused");
          return { outcome: "refused" as const, reason: REFUSED.approverNotAdmin };
        }
        if (!(await reloadTenant(p.envelope, "workflow"))) {
          await endReport(orgId, p.reportId, "refused", REFUSED.starterGoneAtPublish, "refused");
          return { outcome: "refused" as const, reason: REFUSED.starterGoneAtPublish };
        }
        await forReportCompany(orgId, "write", (query) =>
          query(
            `update sales_reports set status = 'published', published_at = now(), current_step = 'published', updated_at = now()
             where org_id = $1 and report_id = $2 and status = 'awaiting_approval' and approved_by = $3`,
            [orgId, p.reportId, row.approved_by],
          ));
        return { outcome: "published" as const };
      });
      log("report_finished", p, { outcome: result.outcome });
      return result;
    } catch (error) {
      // A step kept failing after its retries: record which, so get_report_status can say so,
      // then fail the run (it shows as errored in the dashboard).
      const reason = `The report stopped at step "${at}" after several tries, so it was not finished. Start a new one in a few minutes.`;
      await step.do("mark-failed", DB_STEP, () => endReport(orgId, p.reportId, "failed", reason, at));
      log("report_failed", p, { at, ...safeErrorForLog(error) });
      throw error;
    }
  }
}

// ---- What the tools call -------------------------------------------------------------

export interface StartedReport {
  report_id: string;
  year: number;
  status: ReportStatus;
  already_running: boolean;
}

/**
 * Starts a report for the caller's company, or returns the one already in
 * progress for that year. The row is committed BEFORE the run starts, so the
 * run always finds it.
 */
export async function startReport(tenant: TenantContext, workflow: Workflow<ReportParams>, year: number): Promise<StartedReport> {
  const reportId = crypto.randomUUID();
  const existing = await forReportCompanyAs(tenant, "write", async (query) => {
    const [open] = await query<{ report_id: string; status: ReportStatus }>(
      "select report_id, status from sales_reports where org_id = $1 and year = $2 and status in ('running', 'awaiting_approval')",
      [tenant.orgId, year],
    );
    if (open) return open;
    await query(
      "insert into sales_reports (org_id, report_id, created_by, year) values ($1, $2, $3, $4)",
      [tenant.orgId, reportId, tenant.userId, year],
    );
    return null;
  }).catch(async (error) => {
    // Two starts at the same moment: the unique index lets one in; return that one.
    if ((error as { code?: string }).code !== "23505") throw error;
    const [open] = await forReportCompanyAs(tenant, "read", (query) =>
      query<{ report_id: string; status: ReportStatus }>(
        "select report_id, status from sales_reports where org_id = $1 and year = $2 and status in ('running', 'awaiting_approval')",
        [tenant.orgId, year],
      ));
    if (!open) throw error;
    return open;
  });
  if (existing) return { report_id: existing.report_id, year, status: existing.status, already_running: true };

  const params: ReportParams = { envelope: envelopeFor(tenant), reportId, year };
  try {
    await workflow.create({ id: reportId, params });
  } catch (error) {
    await endReport(tenant.orgId, reportId, "failed", "The report job couldn't be started, so nothing was built. Try again in a minute.", "starting");
    throw error;
  }
  return { report_id: reportId, year, status: "running", already_running: false };
}

/** Like forReportCompany, for a request: the route comes from the request's own tenant context. */
function forReportCompanyAs<T>(tenant: TenantContext, mode: "read" | "write", work: (query: Query) => Promise<T>): Promise<T> {
  return inTenantTransaction(databaseUrlFor(tenant), tenant.orgId, mode, work);
}

export interface ReportStatusView {
  report_id: string;
  year: number;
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

type ReportRow = {
  report_id: string; year: number; status: ReportStatus; current_step: string; created_by: string;
  approved_by: string | null; reason: string | null; created_at: Date; published_at: Date | null; report: ReportSummary | null;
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
    `select report_id, year, status, current_step, created_by, approved_by, reason, created_at, published_at, report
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
  if (row.status === "running" || row.status === "awaiting_approval") {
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
    status: row.status,
    finished: !(row.status === "running" || row.status === "awaiting_approval"),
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

/** Rupees for the text the model reads; the structured result keeps cents. */
export const rupeesOf = (cents: number) => `Rs ${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

