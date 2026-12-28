// Counting tool calls against the plan (step 20, prompt 4).
//
// Offline: the CompanyUsage counter and the plan rules.
// Live: what counts, what still works at the limit and what each person is told,
// all through /mcp; large reports; and queued work after a downgrade.
// Test 22: twenty calls at once can't get past the limit (prompt 5).
import { introspectWorkflow, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isLowerPlan } from "../src/billing-rules";
import { type CompanyUsage, companyUsage, resetsAt, usageMonth } from "../src/company-usage";
import { YOU_AGREE } from "../src/confirm";
import { type ImportMessage, startImport } from "../src/imports";
import { handleImportMessage } from "../src/imports-consumer";
import { isGivenBack } from "../src/plan-limit";
import { REFUSED, startReport } from "../src/reports";
import { reloadTenant, tenantObjectName } from "../src/tenant";
import { setPlan, setUsed, usedBy } from "./company-plan";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callConfirmed, callTool, modernRaw } from "./mcp-client";
import { type Connected, connect, signUpAndConnect } from "./oauth";
import { asOwner, copyDemoInto, deleteCompany, ownerLive } from "./owner-db";
import { resetRateLimits } from "./rate-limit-reset";

const newOrg = () => `org-${crypto.randomUUID().slice(0, 8)}`;
const objectOf = (orgId: string) => exports.CompanyUsage.getByName(tenantObjectName({ orgId, userId: "u" }, "company"));

describe("the company's counter (offline)", () => {
  it("1. twenty calls at once with five left: exactly five are counted", async () => {
    const usage = companyUsage({ orgId: newOrg(), userId: "u" });
    await usage.take(95, 100);
    const results = await Promise.all(Array.from({ length: 20 }, () => usage.take(1, 100)));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    expect((await usage.read()).used).toBe(100);
  });

  it("2. a report's 20 calls are taken together or not at all", async () => {
    const usage = companyUsage({ orgId: newOrg(), userId: "u" });
    await usage.take(81, 100);
    expect(await usage.take(20, 100)).toMatchObject({ ok: false, used: 81 });
    expect(await usage.take(19, 100)).toMatchObject({ ok: true, used: 100 });
  });

  it("3. two companies are counted apart, and everyone in one company together", async () => {
    const [a, b] = [newOrg(), newOrg()];
    await companyUsage({ orgId: a, userId: "u1" }).take(1, 100);
    await companyUsage({ orgId: a, userId: "u2" }).take(1, 100);
    expect((await companyUsage({ orgId: a, userId: "u3" }).read()).used).toBe(2);
    expect((await companyUsage({ orgId: b, userId: "u1" }).read()).used).toBe(0);
  });

  it("4. a new UTC month starts at 0, and a call given back late goes to the month it was taken in", async () => {
    const org = newOrg();
    const object = objectOf(org);
    const [last, first] = [Date.UTC(2026, 11, 31, 23, 59, 59), Date.UTC(2027, 0, 1)];
    expect(await object.take(org, 100, 100, false, last)).toEqual({ ok: true, month: "2026-12", used: 100 });
    expect(await object.take(org, 1, 100, false, last)).toMatchObject({ ok: false });
    expect(await object.take(org, 1, 100, false, first)).toEqual({ ok: true, month: "2027-01", used: 1 });
    await object.giveBack(org, "2026-12", 1);
    expect(await object.read(org, first)).toEqual({ month: "2027-01", used: 1 });
    expect(await object.read(org, last)).toEqual({ month: "2026-12", used: 99 });
    expect(resetsAt("2026-12").toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(usageMonth(first - 1)).toBe("2026-12");
  });

  it("5. a higher limit works on the next call and keeps the calls already used; a lower one stops the next call", async () => {
    const usage = companyUsage({ orgId: newOrg(), userId: "u" });
    await usage.take(100, 100);
    expect(await usage.take(1, 100)).toMatchObject({ ok: false });
    expect(await usage.take(1, 2_000)).toMatchObject({ ok: true, used: 101 });
    expect(await usage.take(1, 100)).toMatchObject({ ok: false, used: 101 });
    expect(await usage.take(1, 100, true)).toMatchObject({ ok: true, used: 102 }); // remove_member
  });

  it("6. giving calls back never goes below 0", async () => {
    const usage = companyUsage({ orgId: newOrg(), userId: "u" });
    const { month } = await usage.take(1, 100);
    await usage.giveBack(month, 5);
    expect((await usage.read()).used).toBe(0);
  });

  it("7. an object refuses a call for another company", async () => {
    // Called inside the object, so the refusal is caught there and doesn't stop the test Worker.
    await runInDurableObject(objectOf(newOrg()), (object: CompanyUsage) => {
      for (const call of [() => object.read(newOrg()), () => object.take(newOrg(), 1, 100), () => object.giveBack(newOrg(), "2026-12", 1)]) {
        expect(call).toThrow(/CompanyUsage check failed/);
      }
    });
  });

  it("8. our own failures and unanswered questions are given back; the caller's mistakes aren't", () => {
    for (const t of ["internal", "timeout", "database_error", "database_unreachable", "confirmation_needed", "plan_limit"] as const) expect(isGivenBack(t), t).toBe(true);
    for (const t of ["input", "forbidden", "tool_error", null] as const) expect(isGivenBack(t), String(t)).toBe(false);
    expect([isLowerPlan("free", "pro"), isLowerPlan("pro", "pro"), isLowerPlan("team", "pro")]).toEqual([true, false, false]);
  });
});

const live = ownerLive && !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;

describe.skipIf(!live)("plans through /mcp (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let admin: Connected;
  let member: Connected;
  const as = (who: Connected, tool: string, args: Record<string, unknown> = {}) => asUser(who.accessToken, () => callTool(tool, args));
  const tenant = async () => (await reloadTenant({ orgId: admin.orgId, userId: admin.userId, requestId: crypto.randomUUID() }, "test"))!;
  type Body = { result?: Record<string, unknown> & { resultType?: string; requestState?: string; isError?: boolean; content?: Array<{ text: string }>; structuredContent?: Record<string, unknown>; inputRequests?: Record<string, { params: { mode?: string; url?: string; message: string } }> } };
  const raw = async (who: Connected, name: string, args: Record<string, unknown>, elicitation: object, extra: object = {}) =>
    ((await asUser(who.accessToken, () => modernRaw(7, "tools/call", { name, arguments: args, ...extra }, { elicitation }))).body as Body).result!;

  beforeAll(async () => {
    admin = await signUpAndConnect("Plan Admin");
    await copyDemoInto(admin.orgId);
    member = await signUpAndConnect("Plan Member");
    await env.DB.prepare("update member set organizationId = ?, role = 'member' where userId = ?").bind(admin.orgId, member.userId).run();
    member = { ...(await connect(member.email, "correct-horse-battery")), userId: member.userId, orgId: admin.orgId, email: member.email };
  }, 240_000);
  beforeEach(async () => {
    if (!member) return;
    await setPlan(admin.orgId, "free");
    await resetRateLimits(admin, member);
  }, 60_000);
  afterAll(async () => {
    if (!admin) return;
    await setPlan(admin.orgId, "free");
    await asOwner(admin.orgId, async (c) => {
      for (const table of ["import_rows", "imports", "sales_reports"]) await c.query(`delete from ${table} where org_id = $1`, [admin.orgId]);
    });
    await deleteCompany(admin.orgId);
  }, 120_000);

  it("9. a call counts once for the whole company, a mistake counts, and refused input or a status tool doesn't", async () => {
    await as(admin, "list_orders");
    await as(member, "list_orders");
    expect(await usedBy(admin.orgId)).toBe(2);
    const wrong = await as(admin, "create_order", { customer_id: "C999", items: [{ product_id: "P001", quantity: 1 }] });
    expect(wrong.isError).toBe(true);
    expect(await usedBy(admin.orgId)).toBe(3);
    for (const [tool, args] of [["whoami", {}], ["get_my_plan", {}], ["get_report_status", {}], ["get_import_status", {}], ["list_orders", { org_id: "other" }]] as const) await as(admin, tool, args);
    expect(await usedBy(admin.orgId)).toBe(3);
  });

  it("10. a confirmation's question and answer count as one call", async () => {
    const args = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 };
    const first = await as(admin, "update_company_settings", args);
    expect(first.content[0]!.text).toContain("confirmation_token: ");
    expect(await usedBy(admin.orgId)).toBe(0);
    const asked = await raw(admin, "update_company_settings", args, {});
    expect(asked.resultType).toBe("input_required");
    expect(Object.values(asked.inputRequests!)[0]!.params.message).toContain(YOU_AGREE);
    expect(await usedBy(admin.orgId)).toBe(0);
    const done = await asUser(admin.accessToken, () => callConfirmed("update_company_settings", args));
    expect(done.isError, JSON.stringify(done)).toBeFalsy();
    expect(await usedBy(admin.orgId)).toBe(1);
  });

  it("11. at the limit: an admin gets an upgrade link, a member is sent to an admin, and nothing runs", async () => {
    await setUsed(admin.orgId, 99);
    expect((await as(admin, "list_orders")).isError).toBeFalsy(); // the 100th
    const refused = await as(admin, "list_orders");
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toBeUndefined();
    const text = refused.content[0]!.text;
    expect(text).toContain("100 tool calls a month in its Free plan");
    expect(text).toContain("Nothing was done");
    expect(text).toMatch(/00:00 UTC/);
    expect(text).toMatch(/https?:\/\/\S+\/upgrade\?link=/);
    const other = (await as(member, "list_orders")).content[0]!.text;
    expect(other).toContain("ask one of your company's admins");
    expect(other).not.toContain("/upgrade");
    expect(await usedBy(admin.orgId)).toBe(100);
  });

  it("12. at the limit, the plan, upgrade, identity, status and remove_member tools still work", async () => {
    await setUsed(admin.orgId, 100);
    for (const tool of ["whoami", "get_my_plan", "get_report_status", "get_import_status"]) expect(JSON.stringify(await as(admin, tool)), tool).not.toContain("Plan limit");
    expect((await as(admin, "upgrade_plan", { plan: "pro" })).isError).toBeFalsy();
    const removal = await as(admin, "remove_member", { email: member.email });
    expect(removal.content[0]!.text).toContain("confirmation_token: "); // it got as far as asking
  });

  it("13. an upgrade works on the next call and keeps the count; when the paid time ends, the company is on Free again", async () => {
    await setUsed(admin.orgId, 100);
    await setPlan(admin.orgId, "pro");
    expect((await as(admin, "list_orders")).isError).toBeFalsy();
    expect((await as(admin, "get_my_plan")).structuredContent).toMatchObject({ plan: "pro", used: 101, monthly_calls: 2000, left: 1899 });
    await setPlan(admin.orgId, "pro", new Date(Date.now() - 1000));
    expect((await as(admin, "list_orders")).content[0]!.text).toContain("Free plan");
  });

  it("14. get_my_plan shows the plan and usage; only an admin is told they can upgrade", async () => {
    await setUsed(admin.orgId, 40);
    const mine = await as(admin, "get_my_plan");
    expect(mine.structuredContent).toMatchObject({ plan: "free", used: 40, monthly_calls: 100, left: 60, can_upgrade: true });
    expect(mine.structuredContent!.bigger_plans).toEqual([
      { plan: "pro", name: "Pro", monthly_price_usd: 19, monthly_calls: 2000 },
      { plan: "team", name: "Team", monthly_price_usd: 49, monthly_calls: 10000 },
    ]);
    const theirs = await as(member, "get_my_plan");
    expect(theirs.structuredContent).toMatchObject({ used: 40, can_upgrade: false });
    expect(theirs.content[0]!.text).toContain("Only a company admin");
  });

  it("15. upgrade_plan opens the payment page with a URL question; agreeing doesn't change the plan", async () => {
    const asked = await raw(admin, "upgrade_plan", { plan: "pro" }, { form: {}, url: {} });
    expect(asked.resultType).toBe("input_required");
    const { mode, url, message } = asked.inputRequests!.open!.params;
    expect(mode).toBe("url");
    expect(url).toContain("/upgrade?link=");
    expect(message).toContain("$19 a month");
    expect(message).toContain(YOU_AGREE);
    const reply = (action: string) => raw(admin, "upgrade_plan", { plan: "pro" }, { form: {}, url: {} }, { inputResponses: { open: { action } }, requestState: asked.requestState });
    expect((await reply("accept")).structuredContent).toMatchObject({ status: "page_opened", current_plan: "free" });
    expect((await reply("decline")).structuredContent).toMatchObject({ status: "declined", current_plan: "free" });
    expect((await as(admin, "get_my_plan")).structuredContent).toMatchObject({ plan: "free" });
  });

  it("16. without URL questions, upgrade_plan gives the plain link; a member gets none", async () => {
    for (const elicitation of [{}, { form: {} }]) {
      const link = await raw(admin, "upgrade_plan", { plan: "team" }, elicitation);
      expect(link.structuredContent).toMatchObject({ status: "link_ready", requested_plan: "team", current_plan: "free" });
      expect(link.structuredContent!.upgrade_url).toContain("/upgrade?link=");
    }
    const refused = await as(member, "upgrade_plan", { plan: "pro" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("Ask one of your company's admins");
    expect(JSON.stringify(refused)).not.toContain("/upgrade?link=");
  });

  it("17. a paying company can't start a second purchase", async () => {
    await setPlan(admin.orgId, "pro");
    expect((await as(admin, "upgrade_plan", { plan: "team" })).content[0]!.text).toContain("already has a paid plan");
    expect((await as(admin, "upgrade_plan", { plan: "pro" })).structuredContent).toMatchObject({ status: "active", current_plan: "pro" });
  });

  it("18. a year's report says it uses 20 calls and asks; then it counts 20, a second start counts 1, and a short one 1", async () => {
    const wf = await introspectWorkflow(env.SALES_REPORT);
    try {
      await setUsed(admin.orgId, 40);
      const asked = await raw(admin, "start_sales_report", { year: 2025 }, {});
      const { message } = Object.values(asked.inputRequests!)[0]!.params;
      expect(message).toContain("uses 20 of your company's 100 tool calls for this month (20%). 60 tool calls left now.");
      expect(message).toContain(YOU_AGREE);
      expect(await usedBy(admin.orgId)).toBe(40);
      const started = await asUser(admin.accessToken, () => callConfirmed("start_sales_report", { year: 2025 }));
      expect(started.structuredContent, JSON.stringify(started)).toMatchObject({ already_running: false });
      expect(await usedBy(admin.orgId)).toBe(60);
      const again = await as(member, "start_sales_report", { year: 2025 });
      expect(again.structuredContent).toMatchObject({ already_running: true, report_id: started.structuredContent!.report_id });
      expect(await usedBy(admin.orgId)).toBe(61);
      expect((await as(admin, "generate_sales_report", { from_month: "2025-01", to_month: "2025-11" })).isError).toBeFalsy();
      expect(await usedBy(admin.orgId)).toBe(62);
    } finally {
      await wf.dispose();
    }
  });

  it("19. with fewer than 20 calls left, a year's report is refused before asking, and counts nothing", async () => {
    await setUsed(admin.orgId, 81);
    const refused = await as(admin, "start_sales_report", { year: 2024 });
    expect(refused.content[0]!.text).toContain("this needs 20 tool calls, and your company has 19 left");
    expect(refused.content[0]!.text).not.toContain("confirmation_token");
    expect(await usedBy(admin.orgId)).toBe(81);
  });

  it("20. an import stops when the company has moved to a lower plan, and goes on when it has moved up", async () => {
    const sent: Array<{ body: ImportMessage }> = [];
    const queue = { sendBatch: async (m: Array<{ body: ImportMessage }>) => { sent.push(...m); } } as unknown as Queue;
    const csv = "order_date,customer_id,product_id,quantity\n2026-10-01,C001,P001,1";
    await startImport(await tenant(), queue, csv); // on Free
    await setPlan(admin.orgId, "pro");
    await startImport(await tenant(), queue, csv); // on Pro
    expect(await handleImportMessage(sent[0]!.body)).toMatchObject({ kind: "written", done: 1 });
    await setPlan(admin.orgId, "free");
    expect(await handleImportMessage(sent[1]!.body)).toMatchObject({ kind: "refused", reason: expect.stringContaining("moved to a lower plan") });
  });

  it("21. a report started on Pro isn't published after the company has dropped to Free", async () => {
    await setPlan(admin.orgId, "pro");
    const wf = await introspectWorkflow(env.SALES_REPORT);
    try {
      const { report_id } = await startReport(await tenant(), env.SALES_REPORT, { from: "2026-01", to: "2026-02" });
      const [run] = await wf.get();
      await run!.waitForStepResult({ name: "save-report" });
      await setPlan(admin.orgId, "free");
      expect((await as(admin, "approve_report", { report_id })).isError).toBeFalsy();
      await run!.waitForStatus("complete");
      expect(await run!.getOutput()).toEqual({ outcome: "refused", reason: REFUSED.planLowerAtPublish });
      expect((await as(admin, "get_report_status", { report_id })).structuredContent).toMatchObject({ status: "refused", published_at: null });
    } finally {
      await wf.dispose();
    }
  });

  it("22. twenty tool calls at once with five left: five run, fifteen are refused, and the count stops at the limit", async () => {
    await setUsed(admin.orgId, 95);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => as(i % 2 ? member : admin, "list_orders")));
    expect(results.filter((r) => !r.isError)).toHaveLength(5);
    expect(results.filter((r) => r.isError && r.content[0]!.text.startsWith("Plan limit:"))).toHaveLength(15);
    expect(await usedBy(admin.orgId)).toBe(100);
  });
});
