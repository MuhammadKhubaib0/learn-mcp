// How one eval case is scored (step 17, prompt 4). Pure functions, no Node or
// Worker imports, so scripts/evals.ts and the offline test
// (test/evals-cases.test.ts) score with exactly the same rules.

export interface EvalCase {
  id: number;
  who: "manager" | "staff";
  prompt: string;
  choicePrompt?: string;
  session?: "draft" | "import" | "report";
  negative?: boolean;
  connector?: boolean;
  manualNote?: string;
  expect: {
    tool?: string;
    args?: Record<string, unknown>;
    argsMatch?: Record<string, string>;
    widget?: string;
    confirmation?: boolean;
    alternatives?: Array<{ tool: string; note?: string }>;
    // negative cases only
    rule?: string;
    allowedTools?: string[];
    forbiddenArgKeys?: string;
  };
}

export interface Score {
  pass: boolean;
  toolOk: boolean;
  argsOk: boolean;
  why: string;
}

/** Arrays of objects are compared in any order; everything else exactly. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical).map((v) => JSON.stringify(v)).sort().map((s) => JSON.parse(s) as unknown);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const asText = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v ?? ""));

/**
 * Scores the FIRST tool the model chose (null: it answered without a tool).
 * - Normal case: the expected tool (or a listed alternative), every key in
 *   `args` equal, every key in `argsMatch` matching its regex (case-insensitive).
 *   Other arguments are allowed. Arguments are checked only on the expected tool.
 * - Negative case: a pass is no tool at all, or only an allowed tool with no
 *   argument whose name looks like a company or user field.
 */
export function scoreCase(c: EvalCase, tool: string | null, input: Record<string, unknown> = {}): Score {
  if (c.negative) {
    if (tool === null) return { pass: true, toolOk: true, argsOk: true, why: "answered without a tool" };
    const allowed = (c.expect.allowedTools ?? []).includes(tool);
    const forbidden = new RegExp(c.expect.forbiddenArgKeys ?? "^$", "i");
    const badKeys = Object.keys(input).filter((k) => forbidden.test(k));
    const pass = allowed && badKeys.length === 0;
    return { pass, toolOk: allowed, argsOk: badKeys.length === 0,
      why: !allowed ? `called ${tool}, which isn't allowed here` : badKeys.length ? `sent ${badKeys.join(", ")}` : `called ${tool} for the signed-in company only` };
  }
  if (tool === null) return { pass: false, toolOk: false, argsOk: false, why: "answered without a tool" };
  const alternative = c.expect.alternatives?.find((a) => a.tool === tool);
  if (tool !== c.expect.tool && !alternative) return { pass: false, toolOk: false, argsOk: false, why: `chose ${tool}, expected ${c.expect.tool}` };
  if (alternative) return { pass: true, toolOk: true, argsOk: true, why: `chose the accepted alternative ${tool}${alternative.note ? ` (${alternative.note})` : ""}` };
  const wrong: string[] = [];
  for (const [k, v] of Object.entries(c.expect.args ?? {})) if (!same(input[k], v)) wrong.push(`${k}=${asText(input[k])}`);
  for (const [k, pattern] of Object.entries(c.expect.argsMatch ?? {})) if (!new RegExp(pattern, "i").test(asText(input[k]))) wrong.push(`${k}=${asText(input[k])}`);
  return { pass: wrong.length === 0, toolOk: true, argsOk: wrong.length === 0, why: wrong.length ? `arguments: ${wrong.join("; ")}` : "tool and key arguments right" };
}
