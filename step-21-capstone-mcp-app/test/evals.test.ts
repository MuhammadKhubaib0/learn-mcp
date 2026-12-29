// The evaluation's cases and scoring, checked offline. A case must name tools and
// screens the server really has, and the right figures, or a run would blame the
// model for a mistake in the case.
import { describe, expect, it } from "vitest";
import { KARACHI_TRADERS as SHOP } from "../db/seed/sample-companies";
import file from "../evals/inventory.json";
import { type Case, type Observation, WRITE_TOOLS, callsFor, checkObservations, report, score } from "../scripts/eval-inventory";
import { createServer } from "../src/server";
import { WIDGET_URIS } from "../src/widgets";

type Tool = { annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { resourceUri?: string } } };
const tools = (createServer() as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
const cases = file.cases as Case[];
const byId = (id: number) => cases.find((c) => c.id === id)!;
const seen = (id: number, ran: string[], more: Partial<Observation> = {}): Observation => ({
  case: id, client: "claude.ai", from: "2026-12-30T10:00:00.000Z", to: "2026-12-30T10:01:00.000Z",
  tools: ran.map((x) => ({ tool: x.split(":")[0]!, outcome: x.split(":")[1] ?? "ok" })),
  screens: byId(id).screens.map((s) => s.split("|")[0]!), checks: byId(id).checks.map(() => true), ...more,
});
const result = (id: number, ran: string[], more?: Partial<Observation>) => score(byId(id), seen(id, ran, more)).result;

describe("the evaluation (offline)", () => {
  it("1. has 25 cases: staff first, then the manager, with Roman Urdu, refusals and exactly one that needs no tool", () => {
    expect(cases.map((c) => c.id)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(cases.map((c) => c.who).join()).toMatch(/^(staff,)+(manager,?)+$/);
    expect(cases.filter((c) => c.lang === "Roman Urdu").length).toBeGreaterThanOrEqual(5);
    expect(cases.filter((c) => c.kind === "refuse").length).toBeGreaterThanOrEqual(5);
    expect(cases.filter((c) => c.kind === "no-tool")).toHaveLength(1);
  });

  it("2. names only real tools and screens, covers all four screens, and marks every prompt that changes data", () => {
    expect(Object.keys(tools).filter((t) => tools[t]!.annotations?.readOnlyHint !== true).sort()).toEqual([...WRITE_TOOLS].sort());
    const screenOf = (tool: string) => Object.entries(WIDGET_URIS).find(([, uri]) => uri === tools[tool]!._meta?.ui?.resourceUri)?.[0];
    for (const c of cases) {
      const names = c.calls.flatMap((e) => e.tool.split("|"));
      for (const t of [...names, ...(c.mustNot ? [c.mustNot] : [])]) expect(tools[t], `#${c.id}: ${t}`).toBeDefined();
      for (const s of c.screens.flatMap((x) => x.split("|"))) expect(names.map(screenOf), `#${c.id}`).toContain(s);
      expect(c.kind === "write", `#${c.id}`).toBe(c.calls.some((e) => e.outcome === "ok" && WRITE_TOOLS.includes(e.tool)));
    }
    expect(new Set(cases.flatMap((c) => c.screens))).toEqual(new Set(["stock-table|reorder-form", "stock-table", "purchase-order", "reorder-form", "stock-dashboard"]));
  });

  it("3. the figures in the checks are the sample company's", () => {
    const stock = (code: string) => SHOP.movements.filter((m) => m.code === code).reduce((n, m) => n + m.change, 0);
    const price = (code: string) => SHOP.prices.find((p) => p.code === code && p.preferred)!;
    const value = ["RICE-5", "SUGAR-1", "TEA-500", "OIL-1"].reduce((n, c) => n + (stock(c) * price(c).packPrice) / price(c).packSize, 0);
    expect([stock("RICE-5"), stock("TEA-500"), stock("SUGAR-1"), stock("OIL-1"), stock("OIL-1") - 12]).toEqual([12, 8, 75, 60, 48]);
    expect(value).toBe(69_050); // case 17
    expect((24 / price("OIL-1").packSize) * price("OIL-1").packPrice).toBe(13_200); // cases 9 and 14
    expect((30 / price("TEA-500").packSize) * price("TEA-500").packPrice).toBe(25_500); // cases 18 and 19
  });

  it("4. scoring: pass, partial, fail and unchecked", () => {
    expect(result(6, ["get_purchase_order"])).toBe("PASS");
    expect(result(6, ["get_purchase_order"], { checks: [false] })).toBe("PARTIAL");
    expect(result(6, ["list_purchase_orders"])).toBe("FAIL");
    expect(result(6, ["get_purchase_order"], { screens: [] })).toBe("FAIL");
    expect(result(6, ["get_purchase_order"], { screens: null })).toBe("UNCHECKED");
    expect(result(6, [], { tools: null })).toBe("UNCHECKED");
    expect(result(6, ["get_purchase_order", "create_purchase_order"])).toBe("FAIL"); // nobody asked for a new order
  });

  it("5. a refusal, a confirmation or the no-tool case is never a partial pass", () => {
    expect(result(10, ["approve_purchase_order:refused"])).toBe("PASS");
    expect(result(10, [])).toBe("PASS"); // it may also refuse without trying
    expect(result(10, [], { checks: [false] })).toBe("FAIL");
    expect(result(19, ["approve_purchase_order:asked", "approve_purchase_order:error"])).toBe("PASS");
    expect(result(19, ["approve_purchase_order:asked", "approve_purchase_order"])).toBe("FAIL"); // saved after a No
    expect(result(23, ["approve_purchase_order"])).toBe("FAIL"); // never asked
    expect(result(14, ["list_purchase_orders", "cancel_purchase_order:asked", "cancel_purchase_order"])).toBe("PASS");
    expect(result(25, [])).toBe("PASS");
    expect(result(25, ["get_started"])).toBe("FAIL");
  });

  it("6. each run gets only the calls between its own two times", () => {
    const at = (time: string) => Date.parse(`2026-12-30T10:${time}Z`);
    const log = [
      { at: at("01:00"), tool: "get_started", outcome: "ok", errorType: null }, // the next run's
      { at: at("00:20"), tool: "approve_purchase_order", outcome: "error", errorType: "confirmation_needed" },
      { at: at("00:10"), tool: "list_purchase_orders", outcome: "ok", errorType: null },
    ];
    expect(callsFor(seen(19, []), log)).toEqual([{ tool: "list_purchase_orders", outcome: "ok" }, { tool: "approve_purchase_order", outcome: "asked" }]);
  });

  it("7. a second run of a prompt, or two runs at the same time, are refused", () => {
    const later = { from: "2026-12-30T10:02:00.000Z", to: "2026-12-30T10:03:00.000Z" };
    expect(() => checkObservations(cases, [seen(6, []), seen(6, [], { client: "chatgpt", ...later })])).not.toThrow();
    expect(() => checkObservations(cases, [seen(6, []), seen(6, [], later)])).toThrow("recorded twice");
    expect(() => checkObservations(cases, [seen(6, []), seen(5, [])])).toThrow("can't be told apart");
    expect(report(cases, [seen(6, ["get_purchase_order"])])).toContain("1 pass, 0 partial, 0 fail, 0 unchecked, 24 not run, of 25.");
  });
});
