// The shape of the server's log lines.
//
// Why: OBSERVABILITY.md tells people to search the logs by these fields, and a
// log line is the easiest place to leak a name, an email or a tool's arguments.
// So one signed-in session runs a read, a write that asks first, a refusal and a
// bad input, and then every line is checked:
// - every tool_call line is JSON with EXACTLY the agreed fields, for this caller,
//   with an outcome and an error type from the agreed lists;
// - no line of any kind holds the person's name or email, or an argument value.
// A call whose arguments fail the input schema is refused by the SDK before
// withTenant runs; logInvalidInput (src/server.ts) writes its line. If an SDK
// update moves the handler map it wraps, this test fails.

import { afterEach, describe, expect, it, vi } from "vitest";
import { KARACHI_TRADERS } from "../db/seed/sample-companies";
import { PRODUCTS_URI } from "../src/resources";
import { live, newCompany } from "./company";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, modernCall } from "./mcp-client";
import { signUpAndConnect } from "./oauth";

const TOOL_CALL_FIELDS = ["clientId", "errorType", "event", "ms", "orgId", "outcome", "requestId", "tool", "traceId", "userId"];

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

// Distinctive values, so finding one in a log line can only mean it was copied there.
const PERSON = "Logcheck Persona Quill";
const TYPED = "zanzibar-mango-chutney";

describe("log lines", () => {
  afterEach(() => vi.restoreAllMocks());

  it("every tool_call line has exactly the agreed fields, and no line holds a name, an email or an argument", async () => {
    const { lines, json: parsed } = captureLines();
    const me = await signUpAndConnect(PERSON);
    const calls: Array<[tool: string, args: Record<string, unknown>, outcome: string, errorType: string | null]> = [
      ["get_started", {}, "ok", null],
      ["list_company_members", {}, "ok", null],
      ["invite_member", { email: `${TYPED}@example.com` }, "error", "confirmation_needed"], // asks first: nothing done yet
      ["remove_member", { email: me.email, unexpected_field: TYPED }, "invalid_input", "validation"],
      ["get_audit_log", { from: "2026-12-31", to: "2026-01-01" }, "error", "tool_error"],
    ];
    for (const [name, args] of calls) await asUser(me.accessToken, () => callTool(name, args));

    const toolCalls = parsed().filter((v) => v.event === "tool_call");
    expect(toolCalls.map((l) => [l.tool, l.outcome, l.errorType])).toEqual(calls.map(([tool, , outcome, errorType]) => [tool, outcome, errorType]));
    for (const line of toolCalls) {
      expect(Object.keys(line).sort(), `fields of ${String(line.tool)}`).toEqual(TOOL_CALL_FIELDS);
      expect(line).toMatchObject({ orgId: me.orgId, userId: me.userId, requestId: expect.any(String), ms: expect.any(Number) });
    }
    const all = lines.join("\n");
    expect([PERSON, me.email, TYPED, "unexpected_field"].filter((s) => all.includes(s))).toEqual([]);
  });
});

describe.skipIf(!live)("log lines for reads that aren't tool calls (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  afterEach(() => vi.restoreAllMocks());

  it("a resource read writes one company_read line with exactly the agreed fields and none of the data", async () => {
    const c = await newCompany("Log Traders", KARACHI_TRADERS);
    const { lines, json: parsed } = captureLines();
    const answer = JSON.stringify(await asUser(c.staff.accessToken, () => modernCall(1, "resources/read", { uri: PRODUCTS_URI })));
    expect(answer).toContain("Basmati Rice");
    const reads = parsed().filter((v) => v.event === "company_read");
    expect(reads).toHaveLength(1);
    expect(Object.keys(reads[0]!).sort()).toEqual(["clientId", "errorType", "event", "ms", "orgId", "outcome", "requestId", "traceId", "userId", "what"]);
    expect(reads[0]).toMatchObject({ orgId: c.staff.orgId, userId: c.staff.userId, outcome: "ok", errorType: null });
    expect(["Basmati", "RICE-5", "chawal", c.staff.email].filter((t) => lines.join("\n").includes(t))).toEqual([]);
  });
});
