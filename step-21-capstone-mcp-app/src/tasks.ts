// The MCP Tasks extension (step 14) for the sales report.
//
// Plan (why it looks like this):
// 1. One ID for three things: the task ID is the report_id, which is also the
//    Workflow instance ID. The report row in Neon (company-scoped by row-level
//    security) is the truth every answer is read from, so any copy of the
//    stateless Worker can answer for any task.
// 2. A task is only returned to a client that declared the extension on THIS
//    request (spec: "MUST NOT return CreateTaskResult to a client that did not
//    include the extension capability on its request"). Everyone else gets a
//    normal tool result and uses get_report_status / approve_report, step 13's
//    tools, which stay as the fallback (ChatGPT today).
// 3. The task ID alone is never enough. tasks/* run for the caller's company
//    from the verified token (the same tenant context as every tool, with
//    membership re-checked per request), and the row is looked up inside that
//    company's transaction. Another company's ID, a made-up ID and a malformed
//    ID all get the SAME error: -32602 "Failed to retrieve task: Task not found".
// 4. The spec's statuses map from the report's status (see taskOf). A refused
//    or expired report is a tool-level outcome, so it is "completed" with an
//    isError result; "failed" is only for a protocol-level failure.
// 5. input_required depends on WHO asks (step 14, prompt 4): the size question
//    ("confirm-size") goes only to the person who started the report, and the
//    approval form ("approve") only to a company admin. Everyone else sees the
//    same task as "working" with a message saying who it waits for.
// 6. Answers (tasks/update) and cancels are checked again at answer time
//    against the databases (reloadTenant): still a member, still an admin, still
//    the starter. Not allowed is a clear error and changes nothing.
// 7. Nothing here runs at module load: only functions, so the Worker's startup
//    cost doesn't grow (step 13's first deploy hit the startup limit once).
import { YOU_AGREE } from "./confirm";
import { ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { InputError } from "./errors";
import {
  OPEN_STATUSES, type ReportParams, type ReportRow, cancelReport, findReport, forReportCompanyAs, periodLabel, periodMonths,
  recordApproval, recordConfirmation, rupeesOf, sendApprovalEvent, sendConfirmationEvent,
} from "./reports";
import { type TenantContext, envelopeFor, reloadTenant } from "./tenant";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
/** Kept 4 days: the 3-day approval wait plus a margin. The row itself stays; get_report_status still answers after. */
export const TASK_TTL_MS = 4 * 24 * 60 * 60 * 1000;
export const TASK_POLL_MS = 5_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Did the client put the Tasks extension in this request's capabilities? */
export function clientDeclaresTasks(ctx: ServerContext): boolean {
  const caps = ctx.mcpReq.envelope?.[CLIENT_CAPABILITIES as keyof typeof ctx.mcpReq.envelope] as
    | { extensions?: Record<string, unknown> }
    | undefined;
  return !!caps?.extensions && Object.hasOwn(caps.extensions, TASKS_EXTENSION);
}

/** Spec: tasks/get, tasks/update and tasks/cancel from a client that didn't declare Tasks get -32021. */
export function requireTasksCapability(ctx: ServerContext): void {
  if (clientDeclaresTasks(ctx)) return;
  throw new ProtocolError(ProtocolErrorCode.MissingRequiredClientCapability, "Missing required client capability", {
    requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
  });
}

/** JSON-RPC server-error codes of ours (the -32000..-32099 range is for implementations). */
export const NOT_ALLOWED_CODE = -32003;
export const RATE_LIMITED_CODE = -32029;
export const notAllowed = (what: string) => new ProtocolError(NOT_ALLOWED_CODE, `Not allowed (403): ${what} Nothing was changed.`);

/** The one answer for a task that isn't the caller's company's: unknown, someone else's, or malformed. */
export const taskNotFound = () => new ProtocolError(ProtocolErrorCode.InvalidParams, "Failed to retrieve task: Task not found");

/** The report behind a task, in the CALLER's company only. Anything else is "not found". */
export async function findTaskRow(tenant: TenantContext, taskId: string): Promise<ReportRow> {
  if (!UUID.test(taskId)) throw taskNotFound(); // never reaches the database with a bad ID
  try {
    return await forReportCompanyAs(tenant, "read", (query) => findReport(query, tenant.orgId, taskId));
  } catch (error) {
    if (error instanceof InputError) throw taskNotFound(); // findReport's "No report ... found in your company"
    throw error;
  }
}

// ---- The task shape (spec 2026-07-28) ---------------------------------------------

interface TaskBase {
  taskId: string;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
}
type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
export type DetailedTask =
  | (TaskBase & { status: "working" })
  | (TaskBase & { status: "input_required"; inputRequests: Record<string, unknown> })
  | (TaskBase & { status: "completed"; result: ToolResult })
  | (TaskBase & { status: "failed"; error: { code: number; message: string } })
  | (TaskBase & { status: "cancelled" });

/** Readable progress for each Workflow step, when the run hasn't written its own message. */
const STEP_MESSAGES: Record<string, string> = {
  starting: "Starting the report.",
  "reading-orders": "Reading the period's orders.",
  "waiting-for-approval": "Built; waiting for a company admin to approve it.",
};

/** The finished report as the tool result a client gets on "completed". */
function reportResult(row: ReportRow): ToolResult {
  const r = row.report;
  const label = periodLabel({ from: row.from_month, to: row.to_month });
  const lines = [`Report ${row.report_id} (${label}) is published.`, ...(r ? [
    `${r.orders} order(s), ${rupeesOf(r.total_cents)} in total.`,
    `Top products: ${r.top_products.map((p) => `${p.name} ${rupeesOf(p.total_cents)}`).join("; ") || "none"}.`,
    `Top customers: ${r.top_customers.map((c) => `${c.name} ${rupeesOf(c.total_cents)}`).join("; ") || "none"}.`,
  ] : [])];
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: { report_id: row.report_id, status: row.status, from_month: row.from_month, to_month: row.to_month, report: r },
  };
}

/** Who is looking: input_required is only for someone who may answer. */
export type Viewer = Pick<TenantContext, "userId" | "role">;

export const CONFIRM_KEY = "confirm-size";
export const APPROVE_KEY = "approve";

/** The size question, as the spec's elicitation request (form mode). */
function confirmRequest(row: ReportRow) {
  const months = periodMonths({ from: row.from_month, to: row.to_month });
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: `This sales report covers ${months} months (${periodLabel({ from: row.from_month, to: row.to_month })}), more than a year, so it reads a lot of orders. Build it? Answering No cancels it. ${YOU_AGREE}`,
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean", title: "Build this report", description: "Yes builds it; No cancels it." } },
        required: ["confirm"],
      },
    },
  };
}

/** The approval form for an admin, with the totals to approve. */
function approveRequest(row: ReportRow) {
  const r = row.report;
  const label = periodLabel({ from: row.from_month, to: row.to_month });
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: [
        `Approve the sales report for ${label}?`,
        ...(r ? [`${r.orders} order(s), ${rupeesOf(r.total_cents)} in total.`] : []),
        "Approving publishes it after a last check that you're still an admin; answering No cancels it.",
        YOU_AGREE,
      ].join(" "),
      requestedSchema: {
        type: "object",
        properties: { approve: { type: "boolean", title: "Approve and publish", description: "Yes publishes the report; No cancels it." } },
        required: ["approve"],
      },
    },
  };
}

/**
 * A report row as a task, as `viewer` sees it. `run` is the Workflow's own
 * status while the report is open, so a run that died without writing its row
 * still shows as failed.
 */
export function taskOf(row: ReportRow, viewer: Viewer, run: string | null = null): DetailedTask {
  const base: TaskBase = {
    taskId: row.report_id,
    createdAt: row.created_at.toISOString(),
    lastUpdatedAt: row.updated_at.toISOString(),
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_MS,
  };
  const label = periodLabel({ from: row.from_month, to: row.to_month });
  if (OPEN_STATUSES.includes(row.status) && run !== null && (run === "errored" || run === "terminated")) {
    return { ...base, status: "failed", statusMessage: `The report job stopped (${run}).`,
      error: { code: ProtocolErrorCode.InternalError, message: `The report job for ${label} stopped before finishing.` } };
  }
  switch (row.status) {
    case "running":
      return { ...base, status: "working", statusMessage: row.status_message ?? STEP_MESSAGES[row.current_step] ?? `Working (${row.current_step}).` };
    case "awaiting_confirmation":
      if (row.confirmed_by) return { ...base, status: "working", statusMessage: "Confirmed; continuing." };
      if (viewer.userId === row.created_by) {
        return { ...base, status: "input_required", statusMessage: "Please confirm the report's size.", inputRequests: { [CONFIRM_KEY]: confirmRequest(row) } };
      }
      return { ...base, status: "working", statusMessage: "Waiting for the person who started it to confirm the report's size." };
    case "awaiting_approval":
      if (row.approved_by) return { ...base, status: "working", statusMessage: "Approved; publishing after a last check." };
      if (viewer.role === "admin") {
        return { ...base, status: "input_required", statusMessage: "Built; please approve or cancel it.", inputRequests: { [APPROVE_KEY]: approveRequest(row) } };
      }
      return { ...base, status: "working", statusMessage: `Built (${row.report?.orders ?? 0} orders); waiting for a company admin to approve it.` };
    case "published":
      return { ...base, status: "completed", statusMessage: "Published.", result: reportResult(row) };
    case "refused":
    case "expired":
      return { ...base, status: "completed", statusMessage: row.reason ?? row.status, result: {
        isError: true,
        content: [{ type: "text", text: `Report ${row.report_id} (${label}) was not published: ${row.reason ?? row.status}` }],
        structuredContent: { report_id: row.report_id, status: row.status, reason: row.reason },
      } };
    case "cancelled":
      return { ...base, status: "cancelled", statusMessage: row.reason ?? "Cancelled." };
    case "failed":
      return { ...base, status: "failed", statusMessage: row.reason ?? "The report failed.",
        error: { code: ProtocolErrorCode.InternalError, message: row.reason ?? "The report failed." } };
  }
}

/** The Workflow's own status, only after the row was found in the caller's company. */
async function runStatus(workflow: Workflow<ReportParams>, row: ReportRow): Promise<string | null> {
  if (!OPEN_STATUSES.includes(row.status)) return null;
  try {
    return (await (await workflow.get(row.report_id)).status()).status;
  } catch {
    return null; // past its retention: the row still answers
  }
}

/** tasks/get: the task as it stands now, for the caller's company only. */
export async function getTask(tenant: TenantContext, workflow: Workflow<ReportParams>, taskId: string): Promise<DetailedTask> {
  const row = await findTaskRow(tenant, taskId);
  return taskOf(row, tenant, await runStatus(workflow, row));
}

/** The CreateTaskResult for a report just started (or the open one returned instead). */
export async function createTaskResult(tenant: TenantContext, reportId: string): Promise<DetailedTask & { resultType: "task" }> {
  // Read back from the database, so the handle is only sent once tasks/get would find it (spec).
  const row = await findTaskRow(tenant, reportId);
  return { resultType: "task", ...taskOf(row, tenant) };
}

// ---- Answers and cancels -----------------------------------------------------------

/** An elicitation answer: "yes" (accept + true), "no" (decline, or accept + false), or nothing yet (cancel/other). */
function answerOf(response: unknown, field: string): "yes" | "no" | null {
  const r = response as { action?: unknown; content?: Record<string, unknown> } | null;
  if (r?.action === "decline") return "no";
  if (r?.action === "accept") return r.content?.[field] === true ? "yes" : r.content?.[field] === false ? "no" : null;
  return null; // "cancel" (dismissed) or a shape we don't know: leave the question open
}

/** The caller as the databases say right now (not only as this request began). */
async function current(tenant: TenantContext) {
  return reloadTenant(envelopeFor(tenant), "tasks");
}

/** May this person cancel this report? Its starter, or a CURRENT admin of the company. */
async function mayCancel(tenant: TenantContext, row: ReportRow): Promise<boolean> {
  const now = await current(tenant);
  return !!now && (row.created_by === now.userId || now.role === "admin");
}

/**
 * tasks/update. Only the keys outstanding for THIS caller are acted on; any
 * other key (unknown, already answered) is ignored, as the spec says. Answering
 * a key that's offered only to someone else (a member answering the approval)
 * is refused with a clear error.
 */
export async function updateTask(tenant: TenantContext, workflow: Workflow<ReportParams>, taskId: string, responses: Record<string, unknown>): Promise<void> {
  const row = await findTaskRow(tenant, taskId);

  if (Object.hasOwn(responses, CONFIRM_KEY) && row.status === "awaiting_confirmation" && !row.confirmed_by) {
    const answer = answerOf(responses[CONFIRM_KEY], "confirm");
    if (answer) {
      const now = await current(tenant);
      if (!now || now.userId !== row.created_by) throw notAllowed("only the person who started this report can confirm its size.");
      if (answer === "no") {
        await cancelReport(tenant, workflow, row.report_id, "Cancelled by the person who started it, at the size confirmation.");
      } else if (await recordConfirmation(tenant, row.report_id)) {
        await sendConfirmationEvent(workflow, row.report_id);
      }
    }
  }

  if (Object.hasOwn(responses, APPROVE_KEY) && row.status === "awaiting_approval" && !row.approved_by) {
    const answer = answerOf(responses[APPROVE_KEY], "approve");
    if (answer) {
      // Re-checked now: still a member AND still an admin of this company.
      const now = await current(tenant);
      if (!now || now.role !== "admin") throw notAllowed("only a company admin can approve or cancel this report.");
      if (answer === "no") {
        await cancelReport(tenant, workflow, row.report_id, "Cancelled by a company admin instead of approving it.");
      } else {
        const result = await recordApproval(now, row.report_id);
        if (result.kind === "approved") await sendApprovalEvent(workflow, row.report_id);
      }
    }
  } else if (Object.hasOwn(responses, APPROVE_KEY) && row.status === "awaiting_approval" && row.approved_by
    && answerOf(responses[APPROVE_KEY], "approve") === "yes") {
    // Already answered, so the answer itself is ignored (spec). But if the
    // wake-up was lost after the approval was written, nothing else would ever
    // wake the run. A CURRENT admin's repeated "yes" resends only the wake-up:
    // nothing new is recorded, and the publish step still re-checks everyone.
    // Anyone else's repeat does nothing.
    const now = await current(tenant);
    if (now?.role === "admin") await sendApprovalEvent(workflow, row.report_id);
  }
}

/** tasks/cancel: the starter or a current admin; a finished report is left as it is. */
export async function cancelTask(tenant: TenantContext, workflow: Workflow<ReportParams>, taskId: string): Promise<void> {
  const row = await findTaskRow(tenant, taskId);
  if (!(await mayCancel(tenant, row))) throw notAllowed("only the person who started this report or a company admin can cancel it.");
  if (!OPEN_STATUSES.includes(row.status)) return; // already finished: nothing to cancel
  const who = row.created_by === tenant.userId ? "the person who started it" : "a company admin";
  await cancelReport(tenant, workflow, row.report_id, `Cancelled by ${who}.`);
}
