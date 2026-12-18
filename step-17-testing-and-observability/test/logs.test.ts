// Step 17, prompt 3: the shape of the server's log lines (live, on step-17-dev).
//
// Why: OBSERVABILITY.md (prompt 5) will tell people to search the logs by these
// fields, and the audit and support work of steps 16 to 18 count on them. A
// log line is also the easiest place to leak a customer's name, an email or a
// tool's arguments. So one session as a real signed-in user runs read tools,
// write tools, a refusal and a bad input, and then every line is checked:
// - every tool_call line is JSON with EXACTLY the agreed fields, for this
//   caller, with an outcome from the agreed list and a duration in ms;
// - no line of any kind holds the person's name or email, a customer's name or
//   city from the company's data, or an argument value the caller typed.
//
// What it pins (prompt 5's format): event, tool, orgId, userId, clientId,
// tier, requestId, outcome, errorType, traceId, ms. errorType is a fixed label
// or null (null exactly when the outcome is ok or input_required); traceId is
// null where the runtime has no tracing (local dev and Vitest).
//
// The gap prompt 3 pinned is closed: a call whose arguments fail the input
// schema (refused by the SDK before withTenant runs) now writes one tool_call
// line with outcome "invalid_input" and errorType "validation", still without
// the arguments. If an SDK update moves the handler map that logInvalidInput
// wraps, test 1 fails here.
//
// Test 2 follows background work: the bulk_import_orders call and the queue
// consumer's job lines share one requestId, the link OBSERVABILITY.md tells
// people to search by.

import { env } from "cloudflare:workers";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callConfirmed, callTool } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";
import { copyDemoInto, deleteCompany, ownerLive, ownerRows } from "./owner-db";

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");

const TOOL_CALL_FIELDS = ["clientId", "errorType", "event", "ms", "orgId", "outcome", "requestId", "tier", "tool", "traceId", "userId"];
const OUTCOMES = ["ok", "refused", "limited", "error", "threw", "input_required", "invalid_input"];
const ERROR_TYPES = ["validation", "input", "forbidden", "rate_limited", "database_unreachable", "timeout", "database_error", "tool_error", "internal"];
const JOB_FIELDS = ["errorType", "event", "kind", "ms", "orgId", "outcome", "requestId", "traceId", "userId"];
// Index in `calls` of the bad-input call (see the header).
const BAD_INPUT = 9;

// Every console line while `work` runs, and the ones that are JSON objects.
function captureLines(): { lines: string[]; json: () => Array<Record<string, unknown>> } {
  const lines: string[] = [];
  for (const level of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  }
  return {
    lines,
    json: () => lines.flatMap((l) => { try { const v = JSON.parse(l); return v && typeof v === "object" ? [v as Record<string, unknown>] : []; } catch { return []; } }),
  };
}

// Distinctive values this session types or owns, so finding one in a log line
// can only mean it was copied there.
const PERSON = "Logcheck Persona Quill";
const QUESTION_WORDS = "zanzibar mango chutney discount";

describe.skipIf(!live)("log lines (live, step-17-dev)", { timeout: 180_000, retry: LIVE_RETRY }, () => {
  let me: Connected | undefined;
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => { if (me) await deleteCompany(me.orgId); }, 120_000);

  it("1. every tool_call line has exactly the agreed fields, and no line holds a name, an email or an argument", async () => {
    const { lines, json: parsed } = captureLines();

    me = await signUpAndConnect(PERSON);
    await copyDemoInto(me.orgId);
    // Names and cities from this company's own data: none may reach a log.
    const customers = await ownerRows<{ name: string; city: string }>(me.orgId, "select name, city from customers where org_id = $1", [me.orgId]);
    expect(customers.length).toBeGreaterThan(0);

    const calls: Array<[string, Record<string, unknown>]> = [
      ["whoami", {}],
      ["list_orders", { customer_id: "C003", limit: 5 }],
      ["get_sales_summary", { group_by: "customer" }],
      ["search_sales_policy", { question: QUESTION_WORDS }],
      ["find_products", { query: QUESTION_WORDS }],
      ["view_draft", {}],
      ["add_to_draft", { items: [{ product_id: "P001", quantity: 7 }] }],
      ["list_company_members", {}],
      ["list_recent_events", {}],
      ["list_orders", { customer_id: "C003", unexpected_field: QUESTION_WORDS }], // a bad input: refused by the SDK
      ["list_orders", { customer_id: "C999999" }],                                 // an unknown customer
    ];
    for (const [name, args] of calls) await asUser(me.accessToken, () => callTool(name, args));

    const toolCalls = parsed().filter((v) => v.event === "tool_call");
    expect(toolCalls.map((l) => l.tool), "one tool_call line per call, the bad input included").toEqual(calls.map(([n]) => n));
    for (const line of toolCalls) {
      expect(Object.keys(line).sort(), `fields of ${String(line.tool)}`).toEqual(TOOL_CALL_FIELDS);
      expect(line.orgId).toBe(me.orgId);
      expect(line.userId).toBe(me.userId);
      expect(line.tier).toBe("shared");
      expect(OUTCOMES, String(line.tool)).toContain(line.outcome);
      expect(typeof line.ms).toBe("number");
      expect(typeof line.requestId).toBe("string");
      // errorType: null exactly when the call succeeded (or is waiting for the person), else a fixed label.
      if (line.outcome === "ok" || line.outcome === "input_required") expect(line.errorType, String(line.tool)).toBeNull();
      else expect(ERROR_TYPES, String(line.tool)).toContain(line.errorType);
      expect(line.traceId === null || typeof line.traceId === "string").toBe(true);
    }
    expect(toolCalls[BAD_INPUT]).toMatchObject({ tool: "list_orders", outcome: "invalid_input", errorType: "validation" });

    const all = lines.join("\n");
    const forbidden = [PERSON, me.email, QUESTION_WORDS, "unexpected_field", ...customers.flatMap((c) => [c.name, c.city])];
    expect(forbidden.filter((s) => s && all.includes(s))).toEqual([]);
  });

  it("2. an import's job lines carry the requestId of the bulk_import_orders call that queued it", async () => {
    if (!me) { me = await signUpAndConnect(PERSON); await copyDemoInto(me.orgId); }
    const { lines, json: parsed } = captureLines();
    const csv = ["order_date,customer_id,product_id,quantity", "2026-10-01,C001,P001,2", "2026-10-02,C002,P002,1"].join("\n");
    const started = await asUser(me.accessToken, () => callConfirmed("bulk_import_orders", { csv }));
    expect(started.isError, started.content[0]?.text).toBeFalsy();
    const { import_id } = started.structuredContent as { import_id: string };

    // The queue delivers to this Worker's queue() handler in the background.
    let finished = false;
    for (let i = 0; i < 40 && !finished; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const status = await asUser(me.accessToken, () => callTool("get_import_status", { import_id }));
      finished = (status.structuredContent as { finished?: boolean } | undefined)?.finished === true;
    }
    expect(finished, "the import finished").toBe(true);

    const json = parsed();
    const queued = json.find((v) => v.event === "tool_call" && v.tool === "bulk_import_orders" && v.outcome === "ok");
    expect(queued, "the confirmed bulk_import_orders call").toBeDefined();
    const jobs = json.filter((v) => v.event === "job" && v.kind === "import_batch");
    expect(jobs.length, "one job line per batch").toBeGreaterThan(0);
    for (const job of jobs) {
      expect(job.requestId, "same requestId as the tool call").toBe(queued!.requestId);
      expect(job.orgId).toBe(me.orgId);
      expect(job.userId).toBe(me.userId);
      expect(job.outcome).toBe("ok");
      expect(job.errorType).toBeNull();
      for (const f of JOB_FIELDS) expect(Object.keys(job), `job line has ${f}`).toContain(f);
    }
    // The CSV's cells never reach a log line.
    expect(lines.join("\n")).not.toContain("2026-10-02,C002");
  });
});
