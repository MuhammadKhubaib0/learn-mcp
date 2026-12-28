// Step 14: the sales report as an MCP task (the Tasks extension, 2026-07-28).
//
// Offline (no database, also in CI):
// 1. The period helpers: months counted with both ends included, every month
//    listed in order, and step 13's year as January..December.
//
// Live, on the test database, as signed-in users:
// 2. The step 13 fallback still works after migration 0016: start_sales_report
//    with a year starts a report whose period is January..December of that year.
// 3. Without the Tasks capability, generate_sales_report answers with a plain
//    result (a report_id), and tasks/get is refused with -32021.
// 4. With the capability, it answers with a task handle (resultType "task" and
//    every field the spec requires), and tasks/get finds that task straight away.
// 5. The task follows the report: working (with a statusMessage) while it is
//    built, input_required (the approval form) for an admin once built, then
//    completed with the report after approve_report, the totals matching the database.
// 6. A task ID the caller's company doesn't have, a malformed one and a random
//    one all get the SAME error: -32602 "Failed to retrieve task: Task not found".
//
// Prompt 4 (input_required, answers, cancel), with a member B of the same company:
// 7. Approval as a task: a member sees "working" and no form, and the member's
//    answer is refused (-32003) with nothing recorded; an admin sees the
//    "approve" form, answers yes through tasks/update, and the task completes.
// 8. Over 12 months: only the starter gets the "confirm-size" question; "yes"
//    lets the run read the orders and build the report.
// 9. Over 12 months, "no": the report is cancelled and the run terminated.
// 10. Authority at answer time: the approver (made admin) is REMOVED from the
//     company before answering; the answer is refused and nothing is recorded.
// 11. The same with the approver DEMOTED to member before answering.
// 12. The starter's "yes" is recorded, then the starter is REMOVED before the
//     run continues: the report ends cancelled with a clear reason.
// 13. tasks/cancel by the starter: the report is cancelled (who and why) and the
//     Workflow instance is terminated.
// 14. Keys that aren't outstanding (unknown, or already answered) are ignored.
// 15. A plain member cancelling someone else's report is refused (-32003) and
//     nothing changes; a current admin may cancel it.
// 16. A lost wake-up: the approval is recorded but the run isn't woken. A
//     repeated "yes" from a demoted or removed admin does nothing; from a
//     current admin it resends the wake-up, and the report publishes.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { LIVE_RETRY } from "./live-retry";
import { TASKS_CAPS, asUser, callConfirmed, callTool, modernRaw } from "./mcp-client";
import { type Connected, connect, signUpAndConnect } from "./oauth";
import { asOwner, copyDemoInto, deleteCompany, ownerLive, ownerRows } from "./owner-db";
import { REFUSED, monthsOf, periodMonths, periodOfYear, recordApproval, recordConfirmation, sendConfirmationEvent, startReport } from "../src/reports";
import { reloadTenant } from "../src/tenant";
import { resetRateLimits } from "./rate-limit-reset";

const PASSWORD = "correct-horse-battery"; // signUpAndConnect's default

describe("report periods (offline)", () => {
  it("1. counts months with both ends included, lists them in order, and turns a year into January..December", () => {
    expect(periodMonths({ from: "2026-01", to: "2026-12" })).toBe(12);
    expect(periodMonths({ from: "2025-11", to: "2026-02" })).toBe(4);
    expect(periodMonths({ from: "2026-03", to: "2026-03" })).toBe(1);
    expect(monthsOf({ from: "2025-11", to: "2026-02" })).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(periodOfYear(2026)).toEqual({ from: "2026-01", to: "2026-12" });
  });
});

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");
const NOT_FOUND = { code: -32602, message: "Failed to retrieve task: Task not found" };

describe.skipIf(!live)("sales report as a task (live)", { timeout: 180_000, retry: LIVE_RETRY }, () => {
  let a: Connected; // an admin of company A (demo data)
  let member: Connected; // a member (not an admin) of company A

  const tenantOf = async (c: Connected) => (await reloadTenant({ orgId: c.orgId, userId: c.userId, requestId: crypto.randomUUID() }, "test"))!;
  const setRole = (c: Connected, role: "admin" | "member") =>
    env.DB.prepare("update member set role = ? where userId = ? and organizationId = ?").bind(role, c.userId, a.orgId).run();
  const removeMember = () => env.DB.prepare("delete from member where userId = ? and organizationId = ?").bind(member.userId, a.orgId).run();
  const addMember = () =>
    env.DB.prepare(
      `insert into member (id, organizationId, userId, role, createdAt)
       select ?, ?, ?, 'member', createdAt from member where userId = ? limit 1`,
    ).bind(crypto.randomUUID(), a.orgId, member.userId, member.userId).run();
  const fullRow = async (reportId: string) =>
    (await ownerRows<{ status: string; reason: string | null; approved_by: string | null; confirmed_by: string | null; cancelled_by: string | null; published_at: Date | null }>(
      a.orgId, "select status, reason, approved_by, confirmed_by, cancelled_by, published_at from sales_reports where org_id = $1 and report_id = $2", [a.orgId, reportId]))[0]!;
  const startTask = (who: Connected, from_month: string, to_month: string) =>
    asUser(who.accessToken, () => modernRaw(1, "tools/call", { name: "generate_sales_report", arguments: { from_month, to_month } }, TASKS_CAPS));
  // Step 20: the tools ask about a long report in the chat, before it starts. The
  // run's own question stays for one started without that, which is what this does.
  const startUnasked = async (who: Connected, from: string, to: string) => {
    const { report_id } = await startReport(await tenantOf(who), env.SALES_REPORT, { from, to });
    return { body: { result: { taskId: report_id } } };
  };
  const getAs = (who: Connected, taskId: string) => asUser(who.accessToken, () => modernRaw(2, "tasks/get", { taskId }, TASKS_CAPS));
  const answerAs = (who: Connected, taskId: string, inputResponses: Record<string, unknown>) =>
    asUser(who.accessToken, () => modernRaw(3, "tasks/update", { taskId, inputResponses }, TASKS_CAPS));
  const cancelAs = (who: Connected, taskId: string) => asUser(who.accessToken, () => modernRaw(4, "tasks/cancel", { taskId }, TASKS_CAPS));
  const yes = (field: string) => ({ action: "accept", content: { [field]: true } });

  const reportRow = async (reportId: string) =>
    (await ownerRows<{ status: string; year: number; from_month: string; to_month: string }>(a.orgId,
      `select status, year, to_char(period_start, 'YYYY-MM') as from_month, to_char(period_end, 'YYYY-MM') as to_month
       from sales_reports where org_id = $1 and report_id = $2`, [a.orgId, reportId]))[0];

  // The run started by the call in `start`, watched from before it began (as in reports.test.ts).
  async function watched<T>(start: () => Promise<T>) {
    const wf = await introspectWorkflow(env.SALES_REPORT);
    await wf.modifyAll(async (m) => { await m.disableRetryDelays(); });
    const started = await start();
    let runs = await wf.get();
    for (let i = 0; runs.length === 0 && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); runs = await wf.get(); }
    expect(runs).toHaveLength(1);
    return { started, run: runs[0]!, dispose: () => wf.dispose() };
  }

  beforeAll(async () => {
    a = await signUpAndConnect("Task Admin A");
    await copyDemoInto(a.orgId);
    member = await signUpAndConnect("Task Member");
    await addMember();
    member = { ...(await connect(member.email, PASSWORD, a.orgId)), userId: member.userId, orgId: a.orgId, email: member.email };
    expect((await tenantOf(member)).role).toBe("member");
  }, 240_000);

  // A retried test must not find its period's report still open from the failed attempt.
  beforeEach(async () => {
    if (!a) return;
    await asOwner(a.orgId, (c) => c.query(
      `update sales_reports set status = 'failed', reason = 'Closed by the test set-up.'
       where org_id = $1 and status in ('running', 'awaiting_confirmation', 'awaiting_approval')`, [a.orgId]));
    await setRole(a, "admin");
    if (member) {
      if (!(await env.DB.prepare("select 1 from member where userId = ? and organizationId = ?").bind(member.userId, a.orgId).first())) await addMember();
      await setRole(member, "member");
    }
    await resetRateLimits(a, ...(member ? [member] : []));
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

  it("2. the step 13 fallback still works after 0016: start_sales_report's year becomes January..December", async () => {
    const { started, run, dispose } = await watched(() => asUser(a.accessToken, () => callConfirmed("start_sales_report", { year: 2025 })));
    try {
      expect(started.isError, JSON.stringify(started)).toBeFalsy();
      const reportId = started.structuredContent!.report_id as string;
      expect(started.structuredContent).toEqual({ report_id: reportId, year: 2025, status: "running", already_running: false });
      expect(await reportRow(reportId)).toEqual({ status: "running", year: 2025, from_month: "2025-01", to_month: "2025-12" });
      await run.waitForStepResult({ name: "save-report" });
      const status = await asUser(a.accessToken, () => callTool("get_report_status", { report_id: reportId }));
      expect(status.structuredContent).toMatchObject({ report_id: reportId, year: 2025, from_month: "2025-01", to_month: "2025-12", status: "awaiting_approval" });
      expect((status.structuredContent!.report as { by_month: unknown[] }).by_month).toHaveLength(12);
    } finally {
      await dispose();
    }
  });

  it("3. without the Tasks capability: a plain result with a report_id, and tasks/get is refused with -32021", async () => {
    const { started, dispose } = await watched(() => asUser(a.accessToken, () =>
      callTool("generate_sales_report", { from_month: "2024-01", to_month: "2024-06" })));
    try {
      expect(started.isError, JSON.stringify(started)).toBeFalsy();
      const reportId = started.structuredContent!.report_id as string;
      expect(started.structuredContent).toEqual({ report_id: reportId, from_month: "2024-01", to_month: "2024-06", status: "running", already_running: false });
      expect(started).not.toHaveProperty("resultType", "task");
      const get = await asUser(a.accessToken, () => modernRaw(2, "tasks/get", { taskId: reportId }));
      expect(get.body.error, JSON.stringify(get.body)).toMatchObject({ code: -32021, data: { requiredCapabilities: { extensions: { "io.modelcontextprotocol/tasks": {} } } } });
    } finally {
      await dispose();
    }
  });

  it("4 and 5. with the capability: a task handle at once, tasks/get finds it, working while built and waiting, completed after approval", async () => {
    const [expected] = await ownerRows<{ orders: number; total_cents: string }>(a.orgId,
      `select count(distinct o.order_id)::int as orders, coalesce(sum(i.quantity * i.unit_price_cents), 0)::text as total_cents
       from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1 and o.order_date >= '2026-01-01' and o.order_date < '2026-07-01'`, [a.orgId]);
    expect(expected!.orders).toBeGreaterThan(0);

    const { started, run, dispose } = await watched(() => asUser(a.accessToken, () =>
      modernRaw(1, "tools/call", { name: "generate_sales_report", arguments: { from_month: "2026-01", to_month: "2026-06" } }, TASKS_CAPS)));
    try {
      const handle = started.body.result!;
      expect(started.status, JSON.stringify(started.body)).toBe(200);
      expect(handle).toMatchObject({ resultType: "task", status: "working", ttlMs: 4 * 24 * 60 * 60 * 1000, pollIntervalMs: 5000 });
      const taskId = handle.taskId as string;
      expect(taskId).toMatch(/^[0-9a-f-]{36}$/);
      expect(new Date(handle.createdAt as string).toISOString()).toBe(handle.createdAt);
      expect(typeof handle.lastUpdatedAt).toBe("string");
      expect(typeof handle.statusMessage).toBe("string");

      // Durably created before the answer: tasks/get finds it straight away.
      const first = await asUser(a.accessToken, () => modernRaw(2, "tasks/get", { taskId }, TASKS_CAPS));
      expect(first.body.result, JSON.stringify(first.body)).toMatchObject({ resultType: "complete", taskId });
      expect(first.body.result!.status).toBe("working");

      await run.waitForStepResult({ name: "save-report" });
      // Built: an admin (the viewer here) is asked to approve it (prompt 4).
      const waiting = await asUser(a.accessToken, () => modernRaw(3, "tasks/get", { taskId }, TASKS_CAPS));
      expect(waiting.body.result).toMatchObject({ taskId, status: "input_required" });
      expect(Object.keys(waiting.body.result!.inputRequests as object)).toEqual(["approve"]);

      const approved = await asUser(a.accessToken, () => callTool("approve_report", { report_id: taskId }));
      expect(approved.structuredContent, JSON.stringify(approved)).toEqual({ report_id: taskId, status: "approved" });
      await run.waitForStatus("complete");

      const done = await asUser(a.accessToken, () => modernRaw(4, "tasks/get", { taskId }, TASKS_CAPS));
      const task = done.body.result!;
      expect(task).toMatchObject({ taskId, status: "completed" });
      const result = task.result as { content: Array<{ text: string }>; structuredContent: { report: { orders: number; total_cents: number; by_month: unknown[] } } };
      expect(result.structuredContent.report).toMatchObject({ from_month: "2026-01", to_month: "2026-06", orders: expected!.orders, total_cents: Number(expected!.total_cents) });
      expect(result.structuredContent.report.by_month).toHaveLength(6);
      expect(result.content[0]!.text).toContain("is published");
      expect(task).not.toHaveProperty("error");
    } finally {
      await dispose();
    }
  });

  it("6. an unknown, malformed or random task ID: the same -32602 'Task not found'", async () => {
    for (const taskId of [crypto.randomUUID(), "not-a-task-id", "00000000-0000-0000-0000-000000000000"]) {
      const get = await asUser(a.accessToken, () => modernRaw(5, "tasks/get", { taskId }, TASKS_CAPS));
      expect(get.body.error, `${taskId}: ${JSON.stringify(get.body)}`).toEqual(NOT_FOUND);
    }
  });

  it("7. approval as a task: a member sees no form and can't answer; an admin answers yes through tasks/update and it completes", async () => {
    const { started, run, dispose } = await watched(() => startTask(a, "2026-01", "2026-03"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "save-report" });

      const seenByMember = (await getAs(member, taskId)).body.result!;
      expect(seenByMember).toMatchObject({ taskId, status: "working" });
      expect(seenByMember).not.toHaveProperty("inputRequests");
      expect(seenByMember.statusMessage).toContain("admin");
      const refused = await answerAs(member, taskId, { approve: yes("approve") });
      expect(refused.body.error, JSON.stringify(refused.body)).toMatchObject({ code: -32003 });
      expect(refused.body.error!.message).toContain("Not allowed (403)");
      expect(await fullRow(taskId)).toMatchObject({ status: "awaiting_approval", approved_by: null });

      const seenByAdmin = (await getAs(a, taskId)).body.result!;
      expect(seenByAdmin).toMatchObject({ taskId, status: "input_required" });
      const form = (seenByAdmin.inputRequests as Record<string, { method: string; params: { mode: string; requestedSchema: { properties: object } } }>).approve!;
      expect(form).toMatchObject({ method: "elicitation/create", params: { mode: "form" } });
      expect(form.params.requestedSchema.properties).toHaveProperty("approve");

      const ack = await answerAs(a, taskId, { approve: yes("approve") });
      expect(ack.body.error, JSON.stringify(ack.body)).toBeUndefined();
      expect(ack.body.result).toBeDefined();
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ outcome: "published" });
      expect((await getAs(a, taskId)).body.result).toMatchObject({ taskId, status: "completed" });
      expect((await fullRow(taskId)).approved_by).toBe(a.userId);
    } finally {
      await dispose();
    }
  });

  it("8. over 12 months: only the starter is asked to confirm, and yes lets the run build the report", async () => {
    const { started, run, dispose } = await watched(() => startUnasked(a, "2025-01", "2026-01"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "ask-confirmation" });
      const asked = (await getAs(a, taskId)).body.result!;
      expect(asked).toMatchObject({ taskId, status: "input_required" });
      const question = (asked.inputRequests as Record<string, { params: { message: string; requestedSchema: { properties: object } } }>)["confirm-size"]!;
      expect(question.params.message).toContain("13 months");
      expect(question.params.requestedSchema.properties).toHaveProperty("confirm");
      const seenByMember = (await getAs(member, taskId)).body.result!;
      expect(seenByMember).toMatchObject({ status: "working" });
      expect(seenByMember).not.toHaveProperty("inputRequests");

      const ack = await answerAs(a, taskId, { "confirm-size": yes("confirm") });
      expect(ack.body.error, JSON.stringify(ack.body)).toBeUndefined();
      await run.waitForStepResult({ name: "save-report" });
      expect(await fullRow(taskId)).toMatchObject({ status: "awaiting_approval", confirmed_by: a.userId });
      // Now the approval form, and no size question any more.
      const next = (await getAs(a, taskId)).body.result!;
      expect(Object.keys(next.inputRequests as object)).toEqual(["approve"]);
    } finally {
      await dispose();
    }
  });

  it("9. over 12 months, no: the report is cancelled and the run terminated", async () => {
    const { started, run, dispose } = await watched(() => startUnasked(a, "2024-01", "2025-02"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "ask-confirmation" });
      const ack = await answerAs(a, taskId, { "confirm-size": { action: "decline" } });
      expect(ack.body.error, JSON.stringify(ack.body)).toBeUndefined();
      await run.waitForStatus("terminated");
      expect(await fullRow(taskId)).toMatchObject({ status: "cancelled", cancelled_by: a.userId, confirmed_by: null });
      expect((await getAs(a, taskId)).body.result).toMatchObject({ taskId, status: "cancelled" });
    } finally {
      await dispose();
    }
  });

  it("10. the approver is REMOVED from the company before answering: refused, nothing recorded or published", async () => {
    await setRole(member, "admin");
    const { started, run, dispose } = await watched(() => startTask(a, "2026-04", "2026-05"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "save-report" });
      expect((await getAs(member, taskId)).body.result).toMatchObject({ status: "input_required" });
      await removeMember();
      const answer = await answerAs(member, taskId, { approve: yes("approve") });
      expect(answer.status !== 200 || answer.body.error !== undefined, JSON.stringify(answer)).toBe(true);
      expect(answer.body.result).toBeUndefined();
      expect(await fullRow(taskId)).toMatchObject({ status: "awaiting_approval", approved_by: null, published_at: null });
    } finally {
      await dispose();
    }
  });

  it("11. the approver is DEMOTED to member before answering: refused (-32003), nothing recorded", async () => {
    await setRole(member, "admin");
    const { started, run, dispose } = await watched(() => startTask(a, "2026-06", "2026-07"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "save-report" });
      expect((await getAs(member, taskId)).body.result).toMatchObject({ status: "input_required" });
      await setRole(member, "member");
      const answer = await answerAs(member, taskId, { approve: yes("approve") });
      expect(answer.body.error, JSON.stringify(answer.body)).toMatchObject({ code: -32003 });
      expect(await fullRow(taskId)).toMatchObject({ status: "awaiting_approval", approved_by: null, published_at: null });
    } finally {
      await dispose();
    }
  });

  it("12. the starter's yes is recorded, then the starter is REMOVED: the report ends cancelled with a clear reason", async () => {
    const { started, run, dispose } = await watched(() => startUnasked(member, "2023-01", "2024-03"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "ask-confirmation" });
      expect(await recordConfirmation(await tenantOf(member), taskId)).toBe(true);
      await removeMember();
      await sendConfirmationEvent(env.SALES_REPORT, taskId);
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ outcome: "cancelled", reason: REFUSED.starterGoneAtConfirm });
      expect(await fullRow(taskId)).toMatchObject({ status: "cancelled", reason: REFUSED.starterGoneAtConfirm, published_at: null });
      expect((await getAs(a, taskId)).body.result).toMatchObject({ taskId, status: "cancelled", statusMessage: REFUSED.starterGoneAtConfirm });
    } finally {
      await dispose();
    }
  });

  it("13. tasks/cancel by the starter: the report is cancelled and the Workflow instance terminated", async () => {
    const { started, run, dispose } = await watched(() => startUnasked(a, "2022-01", "2023-02"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "ask-confirmation" });
      const ack = await cancelAs(a, taskId);
      expect(ack.body.error, JSON.stringify(ack.body)).toBeUndefined();
      expect(ack.body.result).toBeDefined();
      await run.waitForStatus("terminated");
      expect(await fullRow(taskId)).toMatchObject({ status: "cancelled", cancelled_by: a.userId, reason: "Cancelled by the person who started it." });
      expect((await getAs(a, taskId)).body.result).toMatchObject({ status: "cancelled" });
      // Cancelling a finished task changes nothing.
      expect((await cancelAs(a, taskId)).body.error).toBeUndefined();
      expect((await fullRow(taskId)).status).toBe("cancelled");
    } finally {
      await dispose();
    }
  });

  it("14. keys that aren't outstanding (unknown, or already answered) are ignored", async () => {
    const { started, run, dispose } = await watched(() => startTask(a, "2026-08", "2026-09"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "save-report" });
      const unknown = await answerAs(a, taskId, { "not-a-key": yes("approve"), "confirm-size": yes("confirm") });
      expect(unknown.body.error, JSON.stringify(unknown.body)).toBeUndefined();
      expect(await fullRow(taskId)).toMatchObject({ status: "awaiting_approval", approved_by: null, confirmed_by: null });

      expect((await answerAs(a, taskId, { approve: yes("approve") })).body.error).toBeUndefined();
      await run.waitForStatus("complete");
      const publishedAt = (await fullRow(taskId)).published_at;
      expect(publishedAt).not.toBeNull();
      // Answering again (now answered and published) is ignored.
      expect((await answerAs(a, taskId, { approve: { action: "decline" } })).body.error).toBeUndefined();
      expect(await fullRow(taskId)).toMatchObject({ status: "published", approved_by: a.userId, published_at: publishedAt });
    } finally {
      await dispose();
    }
  });

  it("15. a member can't cancel someone else's report (-32003, nothing changes); a current admin can cancel a member's", async () => {
    const first = await watched(() => startUnasked(a, "2021-01", "2022-02"));
    try {
      const taskId = first.started.body.result!.taskId as string;
      await first.run.waitForStepResult({ name: "ask-confirmation" });
      const refused = await cancelAs(member, taskId);
      expect(refused.body.error, JSON.stringify(refused.body)).toMatchObject({ code: -32003 });
      expect(await fullRow(taskId)).toMatchObject({ status: "awaiting_confirmation", cancelled_by: null, reason: null });
      expect((await cancelAs(a, taskId)).body.error).toBeUndefined();
      await first.run.waitForStatus("terminated");
    } finally {
      await first.dispose();
    }
    const second = await watched(() => startUnasked(member, "2020-01", "2021-02"));
    try {
      const taskId = second.started.body.result!.taskId as string;
      await second.run.waitForStepResult({ name: "ask-confirmation" });
      expect((await cancelAs(a, taskId)).body.error).toBeUndefined();
      await second.run.waitForStatus("terminated");
      expect(await fullRow(taskId)).toMatchObject({ status: "cancelled", cancelled_by: a.userId, reason: "Cancelled by a company admin." });
    } finally {
      await second.dispose();
    }
  });

  it("16. a lost wake-up: a repeated yes from a demoted or removed admin does nothing; from a current admin it publishes", async () => {
    await setRole(member, "admin");
    const { started, run, dispose } = await watched(() => startTask(a, "2026-10", "2026-11"));
    try {
      const taskId = started.body.result!.taskId as string;
      await run.waitForStepResult({ name: "save-report" });
      // The approval is written, but the wake-up is "lost": no event is sent.
      expect(await recordApproval(await tenantOf(a), taskId)).toMatchObject({ kind: "approved", first: true });

      await setRole(member, "member"); // demoted
      const demoted = await answerAs(member, taskId, { approve: yes("approve") });
      expect(demoted.body.error, JSON.stringify(demoted.body)).toBeUndefined();
      await removeMember(); // removed
      const removed = await answerAs(member, taskId, { approve: yes("approve") });
      expect(removed.status !== 200 || removed.body.error !== undefined, JSON.stringify(removed)).toBe(true);
      await new Promise((r) => setTimeout(r, 3000)); // time for a wake-up to publish, if one had been sent
      expect(await fullRow(taskId)).toMatchObject({ status: "awaiting_approval", approved_by: a.userId, published_at: null });

      const resent = await answerAs(a, taskId, { approve: yes("approve") });
      expect(resent.body.error, JSON.stringify(resent.body)).toBeUndefined();
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toEqual({ outcome: "published" });
      expect(await fullRow(taskId)).toMatchObject({ status: "published", approved_by: a.userId });
    } finally {
      await dispose();
    }
  });
});
