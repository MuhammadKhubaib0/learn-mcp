// The tool contract (offline).
//
// Why: tool names, titles, descriptions and annotations are what the model
// reads to choose a tool. Other tests don't notice when one is renamed, dropped,
// or loses a hint; a client would, after release. This file pins the contract,
// so any change to it is a deliberate, reviewed edit here. It builds the server
// in the Workers runtime and reads what tools/list would send, so it needs no
// database, no sign-in and no network.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SERVER_INSTRUCTIONS, WRAPPED_TOOL, createServer } from "../src/server";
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

// The tool list. Adding, renaming or removing a tool means changing this list on purpose.
const TOOLS = [
  "get_audit_log", "get_started", "invite_member", "list_company_members", "remove_member",
  "get_product", "save_product", "list_suppliers", "save_supplier", "save_supplier_price", "update_company_settings",
  "list_stock", "record_movement", "correct_stock", "review_reorders", "get_stock_dashboard",
  "list_purchase_orders", "get_purchase_order", "create_purchase_order", "approve_purchase_order", "cancel_purchase_order",
];

// The tools that need the person's confirmation: they give or end access, or
// change something already there.
const CONFIRMED = [
  "invite_member", "remove_member", "save_product", "save_supplier", "save_supplier_price", "update_company_settings",
  "correct_stock", "approve_purchase_order", "cancel_purchase_order",
];

// Which screen each tool opens (MCP Apps).
const SCREENS: Record<string, string> = {
  list_stock: "ui://stockroom/stock-table.html",
  review_reorders: "ui://stockroom/reorder-form.html",
  get_purchase_order: "ui://stockroom/purchase-order.html",
  get_stock_dashboard: "ui://stockroom/stock-dashboard.html",
};

// A description is a prompt for the model: long enough to say when to use the
// tool and when not to, short enough that all of them stay cheap in context.
const MIN_DESCRIPTION = 150;
const MAX_DESCRIPTION = 1200;
const MAX_TITLE = 60;

describe("the tool contract (offline)", () => {
  it("1. the server registers exactly these tools", () => {
    expect(tools().map(([name]) => name).sort()).toEqual([...TOOLS].sort());
  });

  it("2. every tool has a short title, a description within the budget, and an output schema", () => {
    for (const [name, t] of tools()) {
      expect(t.title?.trim(), `${name}: title`).toBeTruthy();
      expect(t.title!.length, `${name}: title length`).toBeLessThanOrEqual(MAX_TITLE);
      const d = t.description ?? "";
      expect(d.length, `${name}: description at least ${MIN_DESCRIPTION} characters`).toBeGreaterThanOrEqual(MIN_DESCRIPTION);
      expect(d.length, `${name}: description at most ${MAX_DESCRIPTION} characters`).toBeLessThanOrEqual(MAX_DESCRIPTION);
      expect(t.outputSchema, `${name}: outputSchema`).toBeDefined();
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
    // It says who confirms, so a client doesn't wait for the invited person.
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
    const named = SERVER_INSTRUCTIONS.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
    expect(named.length).toBeGreaterThan(0);
    for (const name of named) expect(TOOLS, `instructions name ${name}, which isn't a tool`).toContain(name);
  });

  it("10. the four screen tools can be told apart: each opens with its own screen and sends the model to the right neighbour", () => {
    // The model picks a screen from these descriptions alone, so an edit that
    // drops a hand-off fails here.
    const about = (name: string) => tools().find(([n]) => n === name)![1].description!;
    const expected: Array<[tool: string, opens: string, handOffs: string[]]> = [
      ["list_stock", "Opens the stock table:", ["review_reorders", "get_stock_dashboard"]],
      ["review_reorders", "Opens the reorder form:", ["list_stock", "get_purchase_order", "create_purchase_order"]],
      ["get_purchase_order", "Opens the card of ONE purchase order", ["list_purchase_orders", "review_reorders", "approve_purchase_order"]],
      ["get_stock_dashboard", "Opens the dashboard:", ["list_stock", "review_reorders"]],
    ];
    expect(expected.map(([t]) => t).sort()).toEqual(Object.keys(SCREENS).sort());
    for (const [tool, opens, handOffs] of expected) {
      expect(about(tool).startsWith(opens), `${tool} starts with "${opens}"`).toBe(true);
      for (const other of handOffs) expect(about(tool), `${tool} should name ${other}`).toContain(other);
    }
    // No example request is claimed by two of them.
    const examples = expected.flatMap(([t]) => about(t).match(/"[^"]+"/g) ?? []);
    expect(examples.length).toBeGreaterThanOrEqual(8);
    expect(new Set(examples).size).toBe(examples.length);
  });
});
