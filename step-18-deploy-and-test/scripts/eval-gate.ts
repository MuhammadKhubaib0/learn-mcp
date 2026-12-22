// The CI eval gate's two checks (step 18, prompt 4). Pure functions, no Node or
// Worker imports, so scripts/export-tools.ts, scripts/evals.ts and the offline
// test (test/eval-gate.test.ts) use exactly the same rules.
//
// Plan (why it looks like this):
// 1. evals/tools.json is what a client sees from THIS build: the tools/list
//    answer (names, descriptions, input schemas, annotations) and the server
//    instructions. The choice-only evals send exactly that to the model, so CI
//    needs no sign-in and no deployed server.
// 2. parseToolsExport refuses a file that is cut off or out of date: the wrong
//    format version, a tool without a name, description or object input
//    schema, a duplicate name, or no instructions. A broken export must fail
//    the gate, never score against half the tools.
// 3. checkToolChoice compares a run with the threshold in evals/baseline.json
//    ("tool-choice": { minPasses, cases }). It fails if fewer cases passed than
//    minPasses, or if the run didn't score every case the threshold was set for
//    (a run that errored halfway must not pass by having fewer cases).

export const TOOLS_EXPORT_VERSION = 1;

export interface ExportedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

export interface ToolsExport {
  version: number;
  server: { name: string; version: string };
  instructions: string;
  tools: ExportedTool[];
}

/** Checks an evals/tools.json the export wrote. Throws with a clear reason. */
export function parseToolsExport(value: unknown): ToolsExport {
  const fail = (why: string): never => {
    throw new Error(`evals/tools.json is not usable: ${why}. Run npm run evals:export-tools again.`);
  };
  if (!value || typeof value !== "object") fail("not a JSON object");
  const v = value as Partial<ToolsExport>;
  if (v.version !== TOOLS_EXPORT_VERSION) fail(`format version ${String(v.version)}, expected ${TOOLS_EXPORT_VERSION}`);
  if (!v.server || typeof v.server.name !== "string" || typeof v.server.version !== "string") fail("no server name and version");
  if (typeof v.instructions !== "string" || v.instructions.trim() === "") fail("no server instructions");
  if (!Array.isArray(v.tools) || v.tools.length === 0) fail("no tools");
  const seen = new Set<string>();
  for (const [i, t] of (v.tools as unknown[]).entries()) {
    const tool = t as Partial<ExportedTool>;
    if (typeof tool?.name !== "string" || tool.name === "") fail(`tool ${i} has no name`);
    if (seen.has(tool.name!)) fail(`tool ${tool.name} is listed twice`);
    seen.add(tool.name!);
    if (typeof tool.description !== "string" || tool.description.trim() === "") fail(`${tool.name} has no description`);
    const schema = tool.inputSchema as { type?: unknown } | undefined;
    if (!schema || typeof schema !== "object" || schema.type !== "object") fail(`${tool.name} has no object input schema`);
  }
  return v as ToolsExport;
}

export interface ToolChoiceThreshold {
  /** The fewest cases that must pass. */
  minPasses: number;
  /** How many cases the threshold was set for (evals/cases.json). */
  cases: number;
}

export interface GateResult {
  ok: boolean;
  message: string;
}

/** Compares a choice-only run with the threshold. */
export function checkToolChoice(results: Array<{ pass: boolean }>, threshold: ToolChoiceThreshold | undefined): GateResult {
  if (!threshold || !Number.isInteger(threshold.minPasses) || !Number.isInteger(threshold.cases) || threshold.minPasses > threshold.cases) {
    return { ok: false, message: 'evals/baseline.json has no usable "tool-choice" threshold ({ "minPasses": n, "cases": m }).' };
  }
  const passed = results.filter((r) => r.pass).length;
  if (results.length !== threshold.cases) {
    return { ok: false, message: `The run scored ${results.length} cases, but the threshold is for ${threshold.cases}: a partial run can't pass the gate.` };
  }
  if (passed < threshold.minPasses) {
    return { ok: false, message: `Tool choice got worse: ${passed} of ${results.length} passed, below the threshold of ${threshold.minPasses}.` };
  }
  return { ok: true, message: `Tool choice: ${passed} of ${results.length} passed (threshold ${threshold.minPasses}).` };
}
