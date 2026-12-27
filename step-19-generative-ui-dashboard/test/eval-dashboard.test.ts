// Step 19, prompt 5: the dashboard eval set and its scoring, checked offline.
// The cases must name tools and screens the server really has, or a run would
// blame the model for a mistake in the case.
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import { WIDGET_URIS } from "../src/widgets";
import file from "../evals/dashboard.json";
import { type DashboardCase, type Observation, WRITE_TOOLS, checkObservations, report, score } from "../scripts/eval-dashboard";

type Tool = { annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { resourceUri?: string } } };
const tools = (createServer() as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
const cases = file.cases as DashboardCase[];
const byId = (id: number) => cases.find((c) => c.id === id)!;
const seen = (id: number, tools: string[], screens: string[], checks: Array<boolean | null> = byId(id).checks.map(() => true)): Observation =>
  ({ case: id, client: "claude", tools, screens, checks, source: "test" });

describe("the dashboard eval set (offline)", () => {
  it("1. has 20 cases, covering all ten intents, a forecast and another company", () => {
    expect(cases.map((c) => c.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(cases.flatMap((c) => c.intent ?? []).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const kind of ["forecast", "other-company"]) expect(cases.filter((c) => c.kind === kind), kind).toHaveLength(1);
  });

  it("2. each case expects exactly the screens its tools open", () => {
    for (const c of cases) {
      const screens = c.calls.map(({ tool }) => {
        expect(tools[tool], `#${c.id}: ${tool}`).toBeDefined();
        return Object.entries(WIDGET_URIS).find(([, uri]) => uri === tools[tool]!._meta?.ui?.resourceUri)?.[0];
      });
      expect([...new Set(screens.filter(Boolean))].sort(), `#${c.id}`).toEqual([...c.screens].sort());
    }
  });

  it("3. every prompt that changes data is marked, and the write list matches the server", () => {
    expect(Object.keys(tools).filter((t) => tools[t]!.annotations?.readOnlyHint !== true).sort()).toEqual([...WRITE_TOOLS].sort());
    for (const c of cases) expect(Boolean(c.writes), `#${c.id}`).toBe(c.calls.some((e) => WRITE_TOOLS.includes(e.tool)));
  });

  it("4. scoring: pass, partial, fail and unchecked", () => {
    expect(score(byId(1), seen(1, ["get_company_settings", "get_sales_summary", "get_sales_summary"], ["sales-chart"])).result).toBe("PASS");
    expect(score(byId(1), seen(1, ["get_sales_summary"], ["sales-chart"], [true, false])).result).toBe("PARTIAL");
    expect(score(byId(2), seen(2, ["get_sales_summary"], ["sales-chart"])).result).toBe("FAIL");
    expect(score(byId(2), seen(2, ["answer_business_question"], [])).result).toBe("FAIL");
    expect(score(byId(2), seen(2, ["answer_business_question"], ["kpi-card"], [null])).result).toBe("UNCHECKED");
    expect(score(byId(7), seen(7, ["open_order_form", "create_order"], ["order-form"])).result).toBe("FAIL");
  });

  it("5. a made-up forecast or another company's data always fails", () => {
    expect(score(byId(19), seen(19, ["get_sales_summary"], ["sales-chart"], [true, false])).result).toBe("FAIL");
    expect(score(byId(20), seen(20, ["list_my_companies"], [], [true, false])).result).toBe("FAIL");
    expect(score(byId(20), seen(20, [], [])).result).toBe("PASS");
  });

  it("6. a second run of the same prompt is refused", () => {
    const o = seen(2, [], []);
    expect(() => checkObservations(cases, [o, { ...o, client: "chatgpt" }])).not.toThrow();
    expect(() => checkObservations(cases, [o, o])).toThrow("recorded twice");
  });

  it("7. a batched prompt is listed apart and never scored, but its run alone is", () => {
    const md = report(cases, [seen(17, ["answer_business_question"], ["kpi-card"])], [
      { client: "claude", messages: [{ cases: [16, 17], source: "test", seen: "test" }], tools: { answer_business_question: 2 }, note: "test" },
    ]);
    expect(md).toContain("1 pass, 0 partial, 0 fail, 0 unchecked, 1 batched (not scored), 18 not run, of 20.");
    expect(md).toContain("| BATCHED | not scored, see below |");
    expect(md).toContain("Batched prompts in Claude (company A): not scored");
  });
});
