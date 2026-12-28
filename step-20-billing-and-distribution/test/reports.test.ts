// Step 13: year-end sales reports as a Cloudflare Workflow.
//
// Offline (no database, also in CI):
// 1. The run's params are checked strictly: only the envelope, the report ID
//    and the year; a company or user anywhere else is refused.
// 2. Merging the pages' totals gives the same report in any page order, with
//    all 12 months and ties broken by ID.
//
// Live, on the test database, as signed-in users. Each run is
// watched with introspectWorkflow (cloudflare:test), retry delays turned off:
// 3. End to end through /mcp: start_sales_report answers at once, the run
//    builds the report, get_report_status shows it waiting, approve_report
//    publishes it, and the totals match the database. A second start for the
//    same year returns the open report, and approving again changes nothing.
// 4. A member can't approve, and nothing is recorded.
// 5. Retries: the first read step fails once; the run retries it and the
//    report is the same, saved once.
// 6. Authority at run time: the approval is recorded, then the APPROVER is
//    DEMOTED to member before the run publishes. The report is refused, not published.
// 7. The same when the STARTER is REMOVED from the company after approval.
// 8. The approval wait times out (forced): the report is expired, not published.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callConfirmed, callTool } from "./mcp-client";
import { type Connected, connect, signUpAndConnect } from "./oauth";
import { asOwner, copyDemoInto, deleteCompany, ownerLive, ownerRows } from "./owner-db";
import { type PartialTotals, REFUSED, ReportParamsSchema, mergeTotals, periodOfYear, recordApproval, sendApprovalEvent, startReport } from "../src/reports";
import { reloadTenant } from "../src/tenant";

const PASSWORD = "correct-horse-battery"; // signUpAndConnect's default

describe("sales report: params and totals (offline)", () => {
  it("1. the run's params are only the envelope, the report ID, the period, the starting plan and the yes to its size", () => {
    const envelope = { orgId: "org-a", userId: "user-a", requestId: "req-1" };
    const reportId = crypto.randomUUID();
    expect(ReportParamsSchema.safeParse({ envelope, reportId, from: "2026-01", to: "2026-12", plan: "free", sizeConfirmed: true }).success).toBe(true);
    for (const bad of [
      { envelope, reportId, from: "2026-01", to: "2026-12", plan: "free", sizeConfirmed: true, orgId: "org-b" }, // a company next to the envelope
      { envelope: { ...envelope, role: "admin" }, reportId, from: "2026-01", to: "2026-12", plan: "free", sizeConfirmed: true }, // a role inside it
      { envelope, reportId: "not-a-uuid", from: "2026-01", to: "2026-12", plan: "free", sizeConfirmed: true },
      { envelope, reportId, year: 1999 },
      { envelope, reportId, from: "2026-01", to: "2026-12", sizeConfirmed: true }, // no starting plan
      { reportId, from: "2026-01", to: "2026-12", plan: "free", sizeConfirmed: true },
    ]) expect(ReportParamsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it("2. merging pages gives the same report in any order, with 12 months and ties broken by ID", () => {
    const page = (month: string, product: string, customer: string, cents: number): PartialTotals => ({
      orders: 1, total_cents: cents,
      months: { [month]: { orders: 1, total_cents: cents } },
      products: { [product]: { name: `Product ${product}`, quantity: 1, total_cents: cents } },
      customers: { [customer]: { name: `Customer ${customer}`, orders: 1, total_cents: cents } },
      next: null,
    });
    const pages = [page("2026-01", "P002", "C002", 500), page("2026-03", "P001", "C001", 500), page("2026-03", "P003", "C001", 200)];
    const one = mergeTotals(periodOfYear(2026), pages);
    expect(mergeTotals(periodOfYear(2026), [...pages].reverse())).toEqual(one);
    expect(one.orders).toBe(3);
    expect(one.total_cents).toBe(1200);
    expect(one.by_month).toHaveLength(12);
    expect(one.by_month[2]).toEqual({ month: "2026-03", orders: 2, total_cents: 700 });
    expect(one.by_month[1]).toEqual({ month: "2026-02", orders: 0, total_cents: 0 });
    expect(one.top_products.map((p) => p.product_id)).toEqual(["P001", "P002", "P003"]); // P001 and P002 tie at 500: by ID
    expect(one.top_customers.map((c) => c.customer_id)).toEqual(["C001", "C002"]);
  });
});

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");

describe.skipIf(!live)("sales report Workflow (live)", { timeout: 180_000, retry: LIVE_RETRY }, () => {
  let a: Connected; // an admin of company A (demo data)
  let member: Connected; // a member (not an admin) of company A

  const tenantOf = async (c: Connected) => (await reloadTenant({ orgId: c.orgId, userId: c.userId, requestId: crypto.randomUUID() }, "test"))!;
  const reportRow = async (reportId: string) =>
    (await ownerRows<{ status: string; reason: string | null; approved_by: string | null; published_at: Date | null; report: { orders: number; total_cents: number } | null }>(
      a.orgId, "select status, reason, approved_by, published_at, report from sales_reports where org_id = $1 and report_id = $2", [a.orgId, reportId]))[0];
  const setRole = (c: Connected, role: "admin" | "member") =>
    env.DB.prepare("update member set role = ? where userId = ? and organizationId = ?").bind(role, c.userId, a.orgId).run();
  const addMember = () =>
    env.DB.prepare(
      `insert into member (id, organizationId, userId, role, createdAt)
       select ?, ?, ?, 'member', createdAt from member where userId = ? limit 1`,
    ).bind(crypto.randomUUID(), a.orgId, member.userId, member.userId).run();

  // The run started by the call in `start`, watched from before it began.
  async function watched<T>(start: () => Promise<T>, modify?: Parameters<Awaited<ReturnType<typeof introspectWorkflow>>["modifyAll"]>[0]) {
    const wf = await introspectWorkflow(env.SALES_REPORT);
    await wf.modifyAll(async (m) => { await m.disableRetryDelays(); if (modify) await modify(m); });
    const started = await start();
    let runs = await wf.get();
    for (let i = 0; runs.length === 0 && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); runs = await wf.get(); }
    expect(runs).toHaveLength(1);
    return { started, run: runs[0]!, dispose: () => wf.dispose() };
  }

  beforeAll(async () => {
    a = await signUpAndConnect("Report Admin A");
    await copyDemoInto(a.orgId);
    member = await signUpAndConnect("Report Member");
    await addMember();
    member = { ...(await connect(member.email, PASSWORD, a.orgId)), userId: member.userId, orgId: a.orgId, email: member.email };
    expect((await tenantOf(a)).role).toBe("admin");
  }, 240_000);

  // A retried test must not find its year's report still open from the failed attempt.
  beforeEach(async () => {
    if (!a) return;
    await asOwner(a.orgId, (c) => c.query(
      "update sales_reports set status = 'failed', reason = 'Closed by the test set-up.' where org_id = $1 and status in ('running', 'awaiting_approval')",
      [a.orgId]));
    await setRole(a, "admin");
    if (member && !(await env.DB.prepare("select 1 from member where userId = ? and organizationId = ?").bind(member.userId, a.orgId).first())) await addMember();
  });

  afterAll(async () => {
    if (!a) return;
    await asOwner(a.orgId, (c) => c.query("delete from sales_reports where org_id = $1", [a.orgId]));
    await deleteCompany(a.orgId);
    if (member) {
      const own = await env.DB.prepare("select organizationId as o from member where userId = ? and organizationId <> ?").bind(member.userId, a.orgId).first<{ o: string }>();
      if (own) await deleteCompany(own.o);
    }
  }, 180_000);

  it("3. end to end: starts at once, builds the report, waits for approval, publishes; totals match the database", async () => {
    const [expected] = await ownerRows<{ orders: number; total_cents: string }>(a.orgId,
      `select count(distinct o.order_id)::int as orders, coalesce(sum(i.quantity * i.unit_price_cents), 0)::text as total_cents
       from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1 and o.order_date >= '2026-01-01' and o.order_date < '2027-01-01'`, [a.orgId]);
    expect(expected!.orders).toBeGreaterThan(0);

    const { started, run, dispose } = await watched(() => asUser(a.accessToken, () => callConfirmed("start_sales_report", { year: 2026 })));
    try {
      expect(started.isError, JSON.stringify(started)).toBeFalsy();
      const reportId = started.structuredContent!.report_id as string;
      expect(started.structuredContent).toMatchObject({ year: 2026, status: "running", already_running: false });

      await run.waitForStepResult({ name: "save-report" });
      const waiting = await asUser(member.accessToken, () => callTool("get_report_status", { report_id: reportId }));
      expect(waiting.structuredContent).toMatchObject({ status: "awaiting_approval", finished: false, started_by_you: false, approved: false });
      expect(waiting.structuredContent!.report).toMatchObject({ year: 2026, orders: expected!.orders, total_cents: Number(expected!.total_cents) });

      // A second start for the same year gets the open report, not a new run.
      const again = await asUser(member.accessToken, () => callTool("start_sales_report", { year: 2026 }));
      expect(again.structuredContent).toMatchObject({ report_id: reportId, already_running: true });

      const approved = await asUser(a.accessToken, () => callTool("approve_report", { report_id: reportId }));
      expect(approved.structuredContent, JSON.stringify(approved)).toEqual({ report_id: reportId, status: "approved" });
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ outcome: "published" });

      const done = await asUser(a.accessToken, () => callTool("get_report_status", {}));
      expect(done.structuredContent).toMatchObject({ report_id: reportId, status: "published", finished: true, started_by_you: true, approved: true });
      const publishedAt = done.structuredContent!.published_at;
      expect(publishedAt).toBeTruthy();

      const twice = await asUser(a.accessToken, () => callTool("approve_report", { report_id: reportId }));
      expect(twice.structuredContent).toEqual({ report_id: reportId, status: "already_published" });
      expect((await asUser(a.accessToken, () => callTool("get_report_status", { report_id: reportId }))).structuredContent!.published_at).toBe(publishedAt);
    } finally {
      await dispose();
    }
  });

  it("4. a member can't approve, and nothing is recorded", async () => {
    const { started: s, run, dispose } = await watched(async () => startReport(await tenantOf(member), env.SALES_REPORT, periodOfYear(2025)));
    try {
      await run.waitForStepResult({ name: "save-report" });
      const refused = await asUser(member.accessToken, () => callTool("approve_report", { report_id: s.report_id }));
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toMatch(/^Not allowed \(403\): only company admins can approve reports/);
      expect(await reportRow(s.report_id)).toMatchObject({ status: "awaiting_approval", approved_by: null });
    } finally {
      await dispose();
    }
  });

  it("5. a read step that fails once is retried, and the report is the same, saved once", async () => {
    const { started, run, dispose } = await watched(
      async () => startReport(await tenantOf(a), env.SALES_REPORT, periodOfYear(2026)),
      async (m) => { await m.mockStepError({ name: "read-page-1" }, new Error("Simulated Neon outage"), 1); },
    );
    try {
      await run.waitForStepResult({ name: "save-report" });
      const row = await reportRow(started.report_id);
      const [expected] = await ownerRows<{ orders: number }>(a.orgId,
        "select count(*)::int as orders from orders where org_id = $1 and order_date >= '2026-01-01' and order_date < '2027-01-01'", [a.orgId]);
      expect(row).toMatchObject({ status: "awaiting_approval" });
      expect(row!.report!.orders).toBe(expected!.orders);
      expect(await ownerRows(a.orgId, "select 1 from sales_reports where org_id = $1 and report_id = $2", [a.orgId, started.report_id])).toHaveLength(1);
    } finally {
      await dispose();
    }
  });

  it("6. the approver is DEMOTED between approval and publish: refused, not published", async () => {
    const { started, run, dispose } = await watched(async () => startReport(await tenantOf(member), env.SALES_REPORT, periodOfYear(2024)));
    try {
      await run.waitForStepResult({ name: "save-report" });
      expect(await recordApproval(await tenantOf(a), started.report_id)).toMatchObject({ kind: "approved", first: true });
      await setRole(a, "member"); // after the approval was recorded, before the run publishes
      await sendApprovalEvent(env.SALES_REPORT, started.report_id);
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ outcome: "refused", reason: REFUSED.approverNotAdmin });
      expect(await reportRow(started.report_id)).toMatchObject({ status: "refused", reason: REFUSED.approverNotAdmin, approved_by: a.userId, published_at: null });
    } finally {
      await setRole(a, "admin");
      await dispose();
    }
  });

  it("7. the starter is REMOVED between approval and publish: refused, not published", async () => {
    const { started, run, dispose } = await watched(async () => startReport(await tenantOf(member), env.SALES_REPORT, periodOfYear(2023)));
    try {
      await run.waitForStepResult({ name: "save-report" });
      expect(await recordApproval(await tenantOf(a), started.report_id)).toMatchObject({ kind: "approved" });
      await env.DB.prepare("delete from member where userId = ? and organizationId = ?").bind(member.userId, a.orgId).run();
      await sendApprovalEvent(env.SALES_REPORT, started.report_id);
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ outcome: "refused", reason: REFUSED.starterGoneAtPublish });
      expect(await reportRow(started.report_id)).toMatchObject({ status: "refused", reason: REFUSED.starterGoneAtPublish, published_at: null });
    } finally {
      await addMember();
      await dispose();
    }
  });

  it("8. nobody approves within the wait (forced timeout): expired, not published", async () => {
    const { started, run, dispose } = await watched(
      async () => startReport(await tenantOf(a), env.SALES_REPORT, periodOfYear(2022)),
      async (m) => { await m.forceEventTimeout({ name: "wait-for-approval" }); },
    );
    try {
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ outcome: "expired" });
      expect(await reportRow(started.report_id)).toMatchObject({ status: "expired", reason: REFUSED.expired, approved_by: null, published_at: null });
      const status = await asUser(a.accessToken, () => callTool("get_report_status", { report_id: started.report_id }));
      expect(status.content[0]!.text).toContain("expired");
    } finally {
      await dispose();
    }
  });
});
