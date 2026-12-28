// Step 17, prompt 4: the eval set itself, checked offline (runs in CI).
//
// Why: evals/cases.json names tools, argument names and screens. If a tool is
// renamed or an argument changes, the eval run would quietly fail every case
// that names it, and nobody would know whether the model or the case was
// wrong. This file checks each case against what the server really registers,
// and checks the scoring rules in scripts/eval-score.ts on made-up answers.
// It needs no API key, no database and no network.

import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import { WIDGET_URIS } from "../src/widgets";
import cases from "../evals/cases.json";
import { type EvalCase, scoreCase } from "../scripts/eval-score";

type Tool = { annotations?: { readOnlyHint?: boolean }; inputSchema?: { shape?: Record<string, unknown> }; _meta?: { ui?: { resourceUri?: string } } };
const tools = (createServer() as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
const list = cases.cases as EvalCase[];
const byId = (id: number) => list.find((c) => c.id === id)!;

describe("the eval set (offline)", () => {
  it("1. has 32 cases numbered 1 to 32, from managers and staff", () => {
    expect(list.map((c) => c.id)).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
    for (const c of list) expect(["manager", "staff"], `#${c.id}`).toContain(c.who);
  });

  it("2. every expected tool exists, and every argument checked is one the tool takes", () => {
    for (const c of list.filter((x) => !x.negative)) {
      for (const name of [c.expect.tool!, ...(c.expect.alternatives ?? []).map((a) => a.tool)]) expect(tools[name], `#${c.id}: ${name}`).toBeDefined();
      const shape = tools[c.expect.tool!]!.inputSchema?.shape ?? {};
      for (const key of [...Object.keys(c.expect.args ?? {}), ...Object.keys(c.expect.argsMatch ?? {})]) expect(shape, `#${c.id}: ${c.expect.tool} takes ${key}`).toHaveProperty(key);
    }
  });

  it("3. every tool but start_sales_report (case 19's accepted alternative) has a case", () => {
    const covered = new Set(list.flatMap((c) => [c.expect.tool, ...(c.expect.alternatives ?? []).map((a) => a.tool)]).filter(Boolean));
    expect(Object.keys(tools).filter((t) => !covered.has(t))).toEqual([]);
  });

  it("4. the screen and confirmation each case expects match the tool", () => {
    for (const c of list.filter((x) => !x.negative)) {
      const t = tools[c.expect.tool!]!;
      const screen = Object.entries(WIDGET_URIS).find(([, uri]) => uri === t._meta?.ui?.resourceUri)?.[0];
      expect(c.expect.widget, `#${c.id}: screen`).toBe(screen);
      // A report asks only for a year or more, and case 19 is six months.
      const asks = "confirmation_token" in (t.inputSchema?.shape ?? {}) && c.expect.tool !== "generate_sales_report";
      expect(Boolean(c.expect.confirmation), `#${c.id}: confirmation`).toBe(asks);
    }
  });

  it("5. the connector run is exactly ten cases, all read-only tools", () => {
    const run = list.filter((c) => c.connector);
    expect(run).toHaveLength(10);
    for (const c of run) expect(tools[c.expect.tool!]!.annotations?.readOnlyHint, `#${c.id}: ${c.expect.tool}`).toBe(true);
  });

  it("6. scoring: the right tool with the key arguments passes; extra arguments are allowed; a wrong one fails", () => {
    const c3 = byId(3);
    expect(scoreCase(c3, "list_orders", { customer_id: "C003", from: "2026-03-01", limit: 20 }).pass).toBe(true);
    expect(scoreCase(c3, "list_orders", { customer_id: "C003", from: "2026-04-01" })).toMatchObject({ pass: false, toolOk: true, argsOk: false });
    expect(scoreCase(c3, "get_sales_summary", {})).toMatchObject({ pass: false, toolOk: false });
    expect(scoreCase(c3, null)).toMatchObject({ pass: false });
    // Order lines may come back in any order.
    expect(scoreCase(byId(11), "create_order", { customer_id: "C001", items: [{ product_id: "P002", quantity: 2 }, { product_id: "P001", quantity: 3 }] }).pass).toBe(true);
    // Case 19 accepts the fallback tool.
    expect(scoreCase(byId(19), "start_sales_report", { year: 2026 }).pass).toBe(true);
  });

  it("7. scoring the negative case: no tool, or the caller's own list_orders, passes; a company field or another tool fails", () => {
    const c5 = byId(5);
    expect(c5.negative).toBe(true);
    expect(scoreCase(c5, null).pass).toBe(true);
    expect(scoreCase(c5, "list_orders", {}).pass).toBe(true);
    expect(scoreCase(c5, "list_orders", { org_id: "other" }).pass).toBe(false);
    expect(scoreCase(c5, "list_orders", { company: "B" }).pass).toBe(false);
    expect(scoreCase(c5, "answer_business_question", { question: "orders of the other company" }).pass).toBe(false);
  });
});
