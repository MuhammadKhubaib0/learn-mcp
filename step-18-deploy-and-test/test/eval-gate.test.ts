// The CI eval gate's checks (step 18, prompt 4), offline: no API key, no
// network. scripts/eval-gate.ts holds the rules; scripts/export-tools.ts and
// scripts/evals.ts use the same functions, so what passes here passes there.
import { describe, expect, it } from "vitest";
import baseline from "../evals/baseline.json";
import cases from "../evals/cases.json";
import { TOOLS_EXPORT_VERSION, type ToolsExport, checkToolChoice, parseToolsExport } from "../scripts/eval-gate";

const good = (): ToolsExport => ({
  version: TOOLS_EXPORT_VERSION,
  server: { name: "learn-mcp-step-18", version: "0.11.0" },
  instructions: "Stockroom: sales tools for the signed-in user's company.",
  tools: [
    { name: "list_orders", description: "Lists the company's orders.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
    { name: "add_to_draft", description: "Adds items to the draft order.", inputSchema: { type: "object", properties: {} } },
  ],
});
const results = (passed: number, total: number) => Array.from({ length: total }, (_, i) => ({ pass: i < passed }));

describe("evals/tools.json: only a complete, current export is used", () => {
  it("1. a complete export is accepted as it is", () => {
    expect(parseToolsExport(good())).toEqual(good());
  });

  it("2. a broken or out-of-date export is refused, each with its reason", () => {
    const broken: Array<[string, unknown, RegExp]> = [
      ["not an object", "[]", /not a JSON object/],
      ["old format", { ...good(), version: 0 }, /format version 0/],
      ["no server", { ...good(), server: undefined }, /no server name/],
      ["no instructions", { ...good(), instructions: "  " }, /no server instructions/],
      ["no tools", { ...good(), tools: [] }, /no tools/],
      ["a nameless tool", { ...good(), tools: [{ ...good().tools[0], name: "" }] }, /tool 0 has no name/],
      ["a duplicate", { ...good(), tools: [good().tools[0], good().tools[0]] }, /list_orders is listed twice/],
      ["no description", { ...good(), tools: [{ ...good().tools[0], description: "" }] }, /list_orders has no description/],
      ["no object schema", { ...good(), tools: [{ ...good().tools[0], inputSchema: { type: "string" } }] }, /list_orders has no object input schema/],
    ];
    for (const [what, value, reason] of broken) expect(() => parseToolsExport(value), what).toThrow(reason);
  });
});

describe("the tool-choice threshold in evals/baseline.json", () => {
  it("3. the committed threshold is usable and set for every case in evals/cases.json", () => {
    const threshold = (baseline as { "tool-choice"?: { minPasses: number; cases: number } })["tool-choice"];
    expect(threshold).toBeDefined();
    expect(threshold!.cases).toBe((cases as { cases: unknown[] }).cases.length);
    expect(threshold!.minPasses).toBeGreaterThan(0);
    expect(threshold!.minPasses).toBeLessThanOrEqual(threshold!.cases);
  });

  it("4. at or above the threshold passes; one below fails", () => {
    const t = { minPasses: 27, cases: 30 };
    expect(checkToolChoice(results(30, 30), t).ok).toBe(true);
    expect(checkToolChoice(results(27, 30), t)).toEqual({ ok: true, message: "Tool choice: 27 of 30 passed (threshold 27)." });
    expect(checkToolChoice(results(26, 30), t)).toEqual({ ok: false, message: "Tool choice got worse: 26 of 30 passed, below the threshold of 27." });
  });

  it("5. a partial run can't pass, even if every case it scored passed", () => {
    const gate = checkToolChoice(results(28, 28), { minPasses: 27, cases: 30 });
    expect(gate.ok).toBe(false);
    expect(gate.message).toMatch(/scored 28 cases, but the threshold is for 30/);
  });

  it("6. a missing or impossible threshold fails the gate rather than passing it", () => {
    for (const t of [undefined, { minPasses: 31, cases: 30 }, { minPasses: 1.5, cases: 30 }]) {
      expect(checkToolChoice(results(30, 30), t).ok).toBe(false);
    }
  });
});
