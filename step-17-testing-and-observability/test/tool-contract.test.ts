// Step 17, prompt 3: the tool contract (offline, runs in CI).
//
// Why: tool names, titles, descriptions and annotations are what the model
// reads to choose a tool. Unit and integration tests don't notice when one is
// renamed, dropped, or loses a hint; a client would, after release. This file
// pins the contract so any change to it is a deliberate, reviewed edit here:
// - the exact list of 30 tools;
// - every tool has a title, a description within a budget, an output schema
//   and all four annotations;
// - read-only tools are never destructive; every destructive tool asks for a
//   confirmation (its input has confirmation_token), and the confirmed tools
//   are exactly the six step 16 chose;
// - each screen is linked from exactly the tools that should open it.
// It builds the server in the Workers runtime and reads what tools/list would
// send, so it needs no database, no sign-in and no network.

import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";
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

// The tool list. Adding, renaming or removing a tool means changing this list
// on purpose, and re-running the eval set (evals/) for the tools it touches.
const TOOLS = [
  "add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "bulk_import_orders",
  "clear_draft", "compare_designs", "create_order", "describe_schema", "find_products",
  "generate_sales_report", "get_audit_log", "get_company_settings", "get_import_status", "get_report_status",
  "get_sales_summary", "invite_member", "list_company_members", "list_my_companies", "list_orders",
  "list_recent_events", "open_order_form", "remove_member", "search_sales_policy", "start_sales_report",
  "submit_draft", "update_company_playbook", "update_company_settings", "view_draft", "whoami",
];

// Step 16 (prompt 4): the tools that need the person's confirmation.
const CONFIRMED = ["add_policy_document", "bulk_import_orders", "clear_draft", "remove_member", "update_company_playbook", "update_company_settings"];

// Which screen each tool opens (MCP Apps, step 9 onward).
const SCREENS: Record<string, string> = {
  whoami: WIDGET_URIS.hello,
  list_orders: WIDGET_URIS["orders-table"],
  get_sales_summary: WIDGET_URIS["sales-chart"],
  open_order_form: WIDGET_URIS["order-form"],
  get_report_status: WIDGET_URIS["task-status"],
  generate_sales_report: WIDGET_URIS["task-status"],
};

// A description is a prompt for the model: long enough to say when to use the
// tool and when not to, short enough that 30 of them stay cheap in context.
const MIN_DESCRIPTION = 150;
const MAX_DESCRIPTION = 1200;
const MAX_TITLE = 60;
// generate_sales_report answers with a task handle to clients that support MCP
// Tasks and a plain result to the rest, so it has no single output schema.
const NO_OUTPUT_SCHEMA = ["generate_sales_report"];

describe("the tool contract (offline)", () => {
  it("1. the server registers exactly these 30 tools", () => {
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

  it("5. the confirmed tools are exactly step 16's six, and every destructive tool is one of them", () => {
    const confirmed = tools().filter(([, t]) => t.inputSchema?.shape && "confirmation_token" in t.inputSchema.shape).map(([n]) => n).sort();
    expect(confirmed).toEqual([...CONFIRMED].sort());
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
});
