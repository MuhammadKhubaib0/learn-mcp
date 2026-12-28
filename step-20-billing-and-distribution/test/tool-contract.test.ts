// Step 17, prompt 3: the tool contract (offline, runs in CI).
//
// Why: tool names, titles, descriptions and annotations are what the model
// reads to choose a tool. Unit and integration tests don't notice when one is
// renamed, dropped, or loses a hint; a client would, after release. This file
// pins the contract so any change to it is a deliberate, reviewed edit here:
// - the exact list of 32 tools;
// - every tool has a title, a description within a budget, an output schema
//   and all four annotations;
// - read-only tools are never destructive; every destructive tool asks for a
//   confirmation (its input has confirmation_token), and the confirmed tools
//   are exactly the seven listed in CONFIRMED (SECURITY.md, R2);
// - each screen is linked from exactly the tools that should open it;
// - every handler is withTenant(<its own name>) (ARCHITECTURE.md rule 6);
// - no tool's input names a company or a user, and every input schema is
//   strict (ARCHITECTURE.md rule 10; the live version is in tenant.test.ts);
// - server/discover sends the short tool-choice instructions, and every tool
//   they name exists (so a rename can't leave them pointing at nothing).
// It builds the server in the Workers runtime and reads what tools/list would
// send, so it needs no database, no sign-in and no network.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SERVER_INSTRUCTIONS, WRAPPED_TOOL, createServer } from "../src/server";
import { SKILL_FILES } from "../src/skills.generated";
import { WIDGET_URIS } from "../src/widgets";

type Annotations = { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
type Tool = {
  title?: string;
  description?: string;
  annotations?: Annotations;
  inputSchema?: { shape?: Record<string, unknown> };
  outputSchema?: unknown;
  _meta?: { ui?: { resourceUri?: string } };
};
const tools = () => Object.entries((createServer() as unknown as { _registeredTools: Record<string, Tool> })._registeredTools);
// Each tool's registered input schema (the Zod object), as the SDK keeps it.
const schemas = () => Object.entries((createServer() as unknown as { _registeredTools: Record<string, { inputSchema?: unknown }> })._registeredTools)
  .map(([name, t]) => [name, t.inputSchema] as const);
// The SDK keeps each tool's own handler on its registration.
const handlers = () => Object.entries((createServer() as unknown as { _registeredTools: Record<string, { handler?: unknown }> })._registeredTools)
  .map(([name, t]) => [name, t.handler] as const);

// The tool list. Adding, renaming or removing a tool means changing this list
// on purpose, and re-running the eval set (evals/) for the tools it touches.
const TOOLS = [
  "add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "bulk_import_orders",
  "clear_draft", "compare_designs", "create_order", "describe_schema", "find_products",
  "generate_sales_report", "get_audit_log", "get_company_settings", "get_import_status", "get_my_plan", "get_report_status",
  "get_sales_summary", "invite_member", "list_company_members", "list_my_companies", "list_orders",
  "list_recent_events", "open_order_form", "remove_member", "search_sales_policy", "start_sales_report",
  "submit_draft", "update_company_playbook", "update_company_settings", "upgrade_plan", "view_draft", "whoami",
];

// The tools that need the person's confirmation: six from step 16 (prompt 4),
// and invite_member from step 18 (REVIEW.md, "Review 1"): it gives access.
// Step 20 adds the two report tools: a year or more uses 20 of the month's calls.
const CONFIRMED = ["add_policy_document", "bulk_import_orders", "clear_draft", "generate_sales_report", "invite_member", "remove_member", "start_sales_report", "update_company_playbook", "update_company_settings"];

// Which screen each tool opens (MCP Apps, step 9 onward).
const SCREENS: Record<string, string> = {
  whoami: WIDGET_URIS.hello,
  list_orders: WIDGET_URIS["orders-table"],
  get_sales_summary: WIDGET_URIS["sales-chart"],
  open_order_form: WIDGET_URIS["order-form"],
  answer_business_question: WIDGET_URIS["kpi-card"],
  view_draft: WIDGET_URIS["kpi-card"],
  get_import_status: WIDGET_URIS["kpi-card"],
  get_report_status: WIDGET_URIS["task-status"],
  generate_sales_report: WIDGET_URIS["task-status"],
  get_my_plan: WIDGET_URIS["plan-card"],
};

// A description is a prompt for the model: long enough to say when to use the
// tool and when not to, short enough that 32 of them stay cheap in context.
const MIN_DESCRIPTION = 150;
const MAX_DESCRIPTION = 1200;
const MAX_TITLE = 60;
// generate_sales_report answers with a task handle to clients that support MCP
// Tasks and a plain result to the rest, so it has no single output schema.
const NO_OUTPUT_SCHEMA = ["generate_sales_report"];

describe("the tool contract (offline)", () => {
  it("1. the server registers exactly these 32 tools", () => {
    expect(tools().map(([name]) => name).sort()).toEqual([...TOOLS].sort());
  });

  it("2. every tool has a short title, a description within the budget, and an output schema (except the task tool)", () => {
    for (const [name, t] of tools()) {
      expect(t.title?.trim(), `${name}: title`).toBeTruthy();
      expect(t.title!.length, `${name}: title length`).toBeLessThanOrEqual(MAX_TITLE);
      const d = t.description ?? "";
      expect(d.length, `${name}: description at least ${MIN_DESCRIPTION} characters`).toBeGreaterThanOrEqual(MIN_DESCRIPTION);
      expect(d.length, `${name}: description at most ${MAX_DESCRIPTION} characters`).toBeLessThanOrEqual(MAX_DESCRIPTION);
      if (NO_OUTPUT_SCHEMA.includes(name)) expect(t.outputSchema, `${name}: no single output schema`).toBeUndefined();
      else expect(t.outputSchema, `${name}: outputSchema`).toBeDefined();
    }
  });

  it("3. every tool sets all four annotations, and none reaches the open world", () => {
    for (const [name, t] of tools()) {
      const a = t.annotations ?? {};
      for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
        expect(typeof a[key], `${name}: ${key}`).toBe("boolean");
      }
      expect(a.openWorldHint, `${name}: openWorldHint`).toBe(false);
    }
  });

  it("4. a read-only tool is never destructive and is always safe to repeat", () => {
    for (const [name, t] of tools()) {
      if (t.annotations?.readOnlyHint !== true) continue;
      expect(t.annotations.destructiveHint, `${name}: destructiveHint`).toBe(false);
      expect(t.annotations.idempotentHint, `${name}: idempotentHint`).toBe(true);
    }
  });

  it("5. the confirmed tools are exactly these nine, and every destructive tool is one of them", () => {
    const confirmed = tools().filter(([, t]) => t.inputSchema?.shape && "confirmation_token" in t.inputSchema.shape).map(([n]) => n).sort();
    expect(confirmed).toEqual([...CONFIRMED].sort());
    // 0.12.1: invite_member says who confirms, so a client doesn't wait for the invited person.
    expect(tools().find(([n]) => n === "invite_member")![1].description).toContain("It is not the person named in the request, and no one else needs to agree.");
    for (const [name, t] of tools()) {
      if (t.annotations?.destructiveHint === true) expect(CONFIRMED, `${name} is destructive, so it must ask for a confirmation`).toContain(name);
      if (CONFIRMED.includes(name)) expect(t.annotations?.readOnlyHint, `${name}: a confirmed tool isn't read-only`).toBe(false);
    }
  });

  it("6. each screen is opened by exactly the tools that should open it, and every screen is used", () => {
    const linked = Object.fromEntries(tools().filter(([, t]) => t._meta?.ui?.resourceUri).map(([n, t]) => [n, t._meta!.ui!.resourceUri]));
    expect(linked).toEqual(SCREENS);
    expect(new Set(Object.values(linked))).toEqual(new Set(Object.values(WIDGET_URIS)));
  });

  it("7. every registered tool's handler is a withTenant wrapper for that same tool (ARCHITECTURE.md rule 6)", () => {
    // Closes the gap the count check leaves: one tool wrapped twice and another
    // not at all would balance the counts, but not this.
    const wrongOrMissing = handlers()
      .map(([name, handler]) => [name, (handler as { [WRAPPED_TOOL]?: string } | undefined)?.[WRAPPED_TOOL]] as const)
      .filter(([name, mark]) => mark !== name);
    expect(wrongOrMissing, "tools whose handler isn't withTenant(<its own name>)").toEqual([]);
    expect(handlers()).toHaveLength(TOOLS.length);
  });

  it("8. no tool's input names a company, tenant or user, and every input schema refuses unknown fields (ARCHITECTURE.md rule 10)", () => {
    // The company and user come only from the verified token. This reads the
    // schemas the server registers, so a field added through a shared or spread
    // shape is caught too. tenant.test.ts checks the same through tools/list,
    // live; this copy runs offline, in CI, on every push.
    const named: string[] = [];
    const notStrict: string[] = [];
    for (const [name, t] of schemas()) {
      if (!t) { notStrict.push(`${name} (no input schema)`); continue; }
      const json = z.toJSONSchema(t as z.ZodType, { io: "input" }) as { properties?: Record<string, unknown>; additionalProperties?: unknown };
      for (const field of Object.keys(json.properties ?? {})) if (/org|company|tenant|user/i.test(field)) named.push(`${name}.${field}`);
      if (json.additionalProperties !== false) notStrict.push(name);
    }
    expect(named, "input fields naming a company, tenant or user").toEqual([]);
    expect(notStrict, "input schemas that don't refuse unknown fields").toEqual([]);
    expect(schemas()).toHaveLength(TOOLS.length);
  });

  it("9. server/discover sends short tool-choice instructions, and every tool they name exists", () => {
    // What the SDK answers to server/discover (protocol 2026-07-28).
    const discover = (createServer().server as unknown as { _ondiscover: () => { instructions?: string } })._ondiscover();
    expect(discover.instructions).toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS.length, "instructions stay short").toBeLessThanOrEqual(700);
    // The eval failures they're for: case 8, case 22 and case 13.
    for (const tool of ["compare_designs", "list_recent_events", "add_to_draft"]) expect(SERVER_INSTRUCTIONS).toContain(tool);
    const named = SERVER_INSTRUCTIONS.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
    expect(named.length).toBeGreaterThan(0);
    for (const name of named) expect(TOOLS, `instructions name ${name}, which isn't a tool`).toContain(name);
  });

  it("10. the sales review skill names only real tools, reads the fiscal year for a quarter, and allows no forecast (step 19)", () => {
    // skills.test.ts checks the served copy, live; this one runs offline.
    const text = Object.values(SKILL_FILES["monthly-sales-review"]!).join("\n");
    const fields = ["group_by", "data_range", "last_order_date", "fiscal_year_start_month"];
    const named = [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)/g)].map((m) => m[1]!).filter((n) => !fields.includes(n));
    for (const name of named) expect(TOOLS, `the skill names ${name}, which isn't a tool`).toContain(name);
    for (const tool of ["get_company_settings", "get_sales_summary", "list_orders"]) expect(named).toContain(tool);
    expect(text).toContain("Stockroom has no forecast");
    // For clients that don't load skills, the chart's tool says the same two things itself.
    const summary = tools().find(([n]) => n === "get_sales_summary")![1].description!;
    expect(summary).toContain("There is NO forecast");
    expect(summary).toContain("get_company_settings");
  });
});
