// The sales report Workflow (step 13), moved out of reports.ts in step 17
// without changing what it does: the background side of a report. A run has
// no token, so it opens transactions for the envelope's company with
// inTenantTransaction (through forReportCompany) and re-checks the people with
// reloadTenant; the tools, in reports.ts, use forTenant only. The plan for both
// sides is at the top of reports.ts.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { isLowerPlan } from "./billing-rules";
import { inTenantTransaction, type Query } from "./db";
import { safeErrorForLog } from "./errors";
import { errorTypeOf, logJob, span } from "./observe";
import {
  APPROVAL_EVENT, APPROVAL_WAIT, CONFIRM_ABOVE_MONTHS, CONFIRM_EVENT, MAX_PAGES, PAGE_SIZE, type PartialTotals, type Period,
  REFUSED, type ReportParams, ReportParamsSchema, endReportQuery, firstDay, mergeTotals, periodLabel, periodMonths, readPage,
} from "./reports";
import { databaseUrlFor, routeFor } from "./router";
import { reloadTenant } from "./tenant";

/** Retries for steps that talk to the databases: a short outage is retried, a long one fails the run. */
const DB_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" };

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
function endReport(orgId: string, reportId: string, status: "refused" | "expired" | "failed" | "cancelled", reason: string, step: string): Promise<boolean> {
  return forReportCompany(orgId, "write", (query) => endReportQuery(query, orgId, reportId, status, reason, step));
}

const log = (event: string, params: ReportParams | null, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ event, ...(params ? { ...params.envelope, reportId: params.reportId } : {}), ...extra }));

// ---- The Workflow ------------------------------------------------------------------

export type RunOutcome =
  | { outcome: "published" }
  | { outcome: "refused"; reason: string }
  | { outcome: "expired" }
  | { outcome: "cancelled"; reason: string }
  | { outcome: "no_report" };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  /**
   * Step 17: the run, observed. Each invocation is one span with a span per
   * step inside it (named by the step, never its data), and it writes one job
   * line with the same requestId as the tool call that started the report.
   * A run that waits for approval is invoked again later, so a report can
   * have several job lines: the last one says how it ended.
   */
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<RunOutcome> {
    const started = Date.now();
    const envelope = (event.payload as { envelope?: { orgId?: unknown; userId?: unknown; requestId?: unknown } } | undefined)?.envelope;
    const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : undefined);
    const ids = { orgId: text(envelope?.orgId), userId: text(envelope?.userId), requestId: text(envelope?.requestId) };
    // A view of `step` whose do() wraps each callback in a span. `step` is an
    // RPC stub, so its methods are only ever called directly (step.do(...)),
    // never through .call/.apply/.bind, which the stub would send on as remote
    // methods. The casts only forward the same arguments past do()'s overloads.
    type AnyStep = { do: (...a: unknown[]) => Promise<unknown>; waitForEvent: (...a: unknown[]) => Promise<unknown>; sleep: (...a: unknown[]) => Promise<unknown> };
    const raw = step as unknown as AnyStep;
    const traced = {
      do: (name: string, ...rest: unknown[]) => {
        const at = rest.findIndex((r) => typeof r === "function");
        const callback = rest[at] as (ctx: unknown) => Promise<unknown>;
        rest[at] = (ctx: unknown) => span("workflow.step", { ...ids, kind: name.slice(0, 64) }, () => callback(ctx));
        return raw.do(name, ...rest);
      },
      waitForEvent: (...a: unknown[]) => raw.waitForEvent(...a),
      sleep: (...a: unknown[]) => raw.sleep(...a),
    } as unknown as WorkflowStep;
    try {
      const result = await span("workflow.report_run", { ...ids, kind: "report_run" }, () => this.steps(event, traced), (r) => ({ outcome: r.outcome }));
      logJob({ kind: "report_run", ...ids, reportId: text((event.payload as { reportId?: unknown } | undefined)?.reportId), outcome: result.outcome === "published" ? "ok" : result.outcome, ms: Date.now() - started });
      return result;
    } catch (error) {
      logJob({ kind: "report_run", ...ids, outcome: "failed", errorType: errorTypeOf(error), ms: Date.now() - started });
      throw error;
    }
  }

  private async steps(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<RunOutcome> {
    const parsed = ReportParamsSchema.safeParse(event.payload);
    if (!parsed.success) {
      // Not something a retry can fix, and there is no trustworthy company to write to.
      log("report_bad_params", null, { instanceId: event.instanceId });
      return { outcome: "no_report" };
    }
    const p = parsed.data;
    const period: Period = { from: p.from, to: p.to };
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
        if (isLowerPlan(starter.plan, p.plan)) {
          await endReport(orgId, p.reportId, "refused", REFUSED.planLower, "check-starter");
          return { ok: false as const, reason: REFUSED.planLower };
        }
        const [row] = await forReportCompany(orgId, "write", (query) =>
          query(
            `update sales_reports set current_step = 'reading-orders', status_message = $6, updated_at = now()
             where org_id = $1 and report_id = $2 and created_by = $3
               and period_start = $4::date and period_end = $5::date and status = 'running'
             returning report_id`,
            [orgId, p.reportId, userId, firstDay(p.from), firstDay(p.to), `Reading the orders for ${periodLabel(period)}.`],
          ));
        return row ? { ok: true as const } : { ok: false as const, reason: null };
      });
      if (!start.ok) {
        log("report_stopped", p, { at });
        return start.reason ? { outcome: "refused", reason: start.reason } : { outcome: "no_report" };
      }

      // 1b. Step 14: a period over a year waits for the starter to confirm its size
      //     first (input_required for a Tasks client). A "No" cancels the report
      //     from the request side; here the run only ever sees a confirmation.
      //     Step 20: the report tools now ask in the chat before they start a long
      //     report, so this waits only for a run started without that question.
      if (periodMonths(period) > CONFIRM_ABOVE_MONTHS && !p.sizeConfirmed) {
        at = "ask-confirmation";
        const asked = await step.do(at, DB_STEP, () =>
          forReportCompany(orgId, "write", async (query) =>
            (await query(
              `update sales_reports set status = 'awaiting_confirmation', current_step = 'waiting-for-confirmation', status_message = $3, updated_at = now()
               where org_id = $1 and report_id = $2 and status = 'running'
               returning report_id`,
              [orgId, p.reportId, `This report covers ${periodMonths(period)} months, more than a year; waiting for the person who started it to confirm.`],
            )).length > 0));
        if (!asked) return { outcome: "no_report" };
        at = "wait-for-confirmation";
        try {
          await step.waitForEvent("wait-for-confirmation", { type: CONFIRM_EVENT, timeout: APPROVAL_WAIT });
        } catch {
          await step.do("mark-not-confirmed", DB_STEP, () => endReport(orgId, p.reportId, "expired", REFUSED.notConfirmed, "expired"));
          log("report_not_confirmed", p);
          return { outcome: "expired" };
        }
        // Re-check in the SAME step as the write: the confirmation is read from
        // the row (written from the starter's token), and the starter must still
        // be a member right now.
        at = "check-confirmation";
        const confirmed = await step.do(at, DB_STEP, async () => {
          const [row] = await forReportCompany(orgId, "read", (query) =>
            query<{ status: string; confirmed_by: string | null }>(
              "select status, confirmed_by from sales_reports where org_id = $1 and report_id = $2", [orgId, p.reportId]));
          if (!row || row.status !== "awaiting_confirmation" || row.confirmed_by !== userId) return { ok: false as const, reason: null };
          const starter = await reloadTenant(p.envelope, "workflow");
          if (!starter || isLowerPlan(starter.plan, p.plan)) {
            const reason = starter ? REFUSED.planLower : REFUSED.starterGoneAtConfirm;
            await endReport(orgId, p.reportId, "cancelled", reason, "cancelled");
            return { ok: false as const, reason };
          }
          const moved = await forReportCompany(orgId, "write", async (query) =>
            (await query(
              `update sales_reports set status = 'running', current_step = 'reading-orders', status_message = $3, updated_at = now()
               where org_id = $1 and report_id = $2 and status = 'awaiting_confirmation'
               returning report_id`,
              [orgId, p.reportId, `Confirmed; reading the orders for ${periodLabel(period)}.`],
            )).length > 0);
          return { ok: moved, reason: null };
        });
        if (!confirmed.ok) {
          log("report_stopped", p, { at });
          return confirmed.reason ? { outcome: "cancelled", reason: confirmed.reason } : { outcome: "no_report" };
        }
      }

      // 2. Read the period's orders a page at a time. Each step saves only that page's totals.
      const pages: PartialTotals[] = [];
      let after: PartialTotals["next"] = null;
      for (let n = 1; n <= MAX_PAGES; n++) {
        at = `read-page-${n}`;
        const cursor = after;
        const page: PartialTotals = await step.do(at, DB_STEP, () =>
          forReportCompany(orgId, "read", (query) => readPage(query, orgId, period, cursor)));
        pages.push(page);
        after = page.next;
        if (!after) break;
        if (n === MAX_PAGES) throw new Error(`More than ${MAX_PAGES * PAGE_SIZE} orders in one period: too many for one report.`);
      }

      // 3. Add the pages up (pure), and 4. save the report for approval.
      at = "compute-totals";
      const summary = await step.do(at, async () => mergeTotals(period, pages));
      at = "save-report";
      const saved = await step.do(at, DB_STEP, () =>
        forReportCompany(orgId, "write", async (query) =>
          (await query(
            `update sales_reports
             set report = $3::jsonb, status = 'awaiting_approval', current_step = 'waiting-for-approval', status_message = null, updated_at = now()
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
        if (isLowerPlan(approver.plan, p.plan)) {
          await endReport(orgId, p.reportId, "refused", REFUSED.planLowerAtPublish, "refused");
          return { outcome: "refused" as const, reason: REFUSED.planLowerAtPublish };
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
