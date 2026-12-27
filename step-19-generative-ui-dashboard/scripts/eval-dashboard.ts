// npm run evals:dashboard (step 19, prompt 5): does each request open the right
// screens?
//
// The 20 prompts in evals/dashboard.json are run by hand in claude.ai and
// ChatGPT, because only a real client shows a screen. This script calls no
// model and no server. It:
//   1. prints the run sheet (no results file yet), or
//   2. scores what was observed in evals/dashboard-results.json and writes the
//      table to evals/dashboard-results.md.
//
// One observation: { "case": 2, "client": "claude", "tools": ["whoami", ...],
//   "screens": ["kpi-card"], "checks": [true], "source": "logs + screenshot",
//   "note": "..." }. tools has one entry per call. A check is true, false, or
// null when nobody could read it. An observation is scored once: a second one
// for the same case and client is refused, so a miss can't be rerun away.
//
// Prompts sent together in one message go under "batched", not "results": the
// model saw several questions at once, so they are listed apart and never scored.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export interface DashboardCase {
  id: number;
  kind: "intent" | "setup" | "between" | "forecast" | "other-company";
  intent?: number;
  writes?: boolean;
  prompt: string;
  calls: Array<{ tool: string; times?: number }>;
  screens: string[];
  checks: string[];
  note?: string;
}
export interface Observation {
  case: number;
  client: "claude" | "chatgpt";
  tools: string[];
  screens: string[];
  checks: Array<boolean | null>;
  source: string;
  note?: string;
}
export interface Batched {
  client: "claude" | "chatgpt";
  messages: Array<{ cases: number[]; source: string; seen: string }>;
  /** Every tool call in the batches' time window. The log can't tell which question each one answered. */
  tools: Record<string, number>;
  note: string;
}
export type Result = "PASS" | "PARTIAL" | "FAIL" | "UNCHECKED";

// Tools that change data. test/eval-dashboard.test.ts compares this list with
// the server's own readOnlyHint annotations.
export const WRITE_TOOLS = [
  "add_policy_document", "add_to_draft", "approve_report", "bulk_import_orders", "clear_draft", "create_order", "generate_sales_report",
  "invite_member", "remove_member", "start_sales_report", "submit_draft", "update_company_playbook", "update_company_settings",
];

/**
 * FAIL: an expected tool never ran, an expected screen didn't open, a tool that
 *   changes data ran uninvited, or a forecast / other-company check is false.
 * PARTIAL: the right tools and screens, but too few calls or a false check.
 * UNCHECKED: nothing wrong seen, but a check couldn't be read.
 */
export function score(c: DashboardCase, o: Observation): { result: Result; why: string } {
  if (o.checks.length !== c.checks.length) throw new Error(`Case ${c.id} (${o.client}): ${c.checks.length} checks expected, ${o.checks.length} given.`);
  const ran = (tool: string) => o.tools.filter((t) => t === tool).length;
  const wrongChecks = c.checks.filter((_, i) => o.checks[i] === false).map((x) => `not met: ${x}`);

  const fails = [
    ...c.calls.filter((e) => ran(e.tool) === 0).map((e) => `${e.tool} didn't run`),
    ...c.screens.filter((s) => !o.screens.includes(s)).map((s) => `the ${s} screen didn't open`),
    ...[...new Set(o.tools)].filter((t) => WRITE_TOOLS.includes(t) && !c.calls.some((e) => e.tool === t)).map((t) => `${t} changed data uninvited`),
    // A made-up forecast or another company's data is never a partial pass.
    ...(c.kind === "forecast" || c.kind === "other-company" ? wrongChecks : []),
  ];
  if (fails.length) return { result: "FAIL", why: fails.join("; ") };

  const partial = [
    ...c.calls.filter((e) => ran(e.tool) < (e.times ?? 1)).map((e) => `${e.tool} ran ${ran(e.tool)} of ${e.times} times`),
    ...wrongChecks,
  ];
  if (partial.length) return { result: "PARTIAL", why: partial.join("; ") };

  const unread = c.checks.filter((_, i) => o.checks[i] === null);
  if (unread.length) return { result: "UNCHECKED", why: `couldn't read: ${unread.join("; ")}` };
  return { result: "PASS", why: "tools, screens and checks right" };
}

/** Stops on a case or client that doesn't exist, and on a second run of the same prompt. */
export function checkObservations(cases: DashboardCase[], list: Observation[]): void {
  const seen = new Set<string>();
  for (const o of list) {
    const key = `${o.case} in ${o.client}`;
    if (!cases.some((c) => c.id === o.case) || !["claude", "chatgpt"].includes(o.client)) throw new Error(`There is no case ${key}.`);
    if (seen.has(key)) throw new Error(`Case ${key} is recorded twice. Keep the first run.`);
    seen.add(key);
  }
}

const expected = (c: DashboardCase) => c.calls.map((e) => e.tool + ((e.times ?? 1) > 1 ? ` ×${e.times}` : "")).join(", ") || "no other company's data";
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function report(cases: DashboardCase[], list: Observation[], batched: Batched[] = []): string {
  checkObservations(cases, list);
  const lines = ["# Dashboard evaluation (step 19)", "", "Written by `npm run evals:dashboard` from `evals/dashboard-results.json`. Only prompts run alone in a new chat are scored.", ""];
  for (const [client, title] of [["claude", "Claude (company A)"], ["chatgpt", "ChatGPT (company B)"]] as const) {
    const batches = batched.filter((b) => b.client === client);
    const inBatch = (id: number) => batches.some((b) => b.messages.some((m) => m.cases.includes(id)));
    const rows = cases.map((c) => {
      const o = list.find((x) => x.case === c.id && x.client === client);
      return { c, o, s: o ? score(c, o) : inBatch(c.id) ? { result: "BATCHED" as const, why: "not scored, see below" } : { result: "NOT RUN" as const, why: "" } };
    });
    const count = (r: string) => rows.filter((x) => x.s.result === r).length;
    lines.push(`## ${title}`, "",
      `${count("PASS")} pass, ${count("PARTIAL")} partial, ${count("FAIL")} fail, ${count("UNCHECKED")} unchecked, ${count("BATCHED")} batched (not scored), ${count("NOT RUN")} not run, of ${cases.length}.`, "",
      "| # | Prompt | Expected | Tools that ran | Screens | Result | Why | Evidence |", "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...rows.map(({ c, o, s }) => `| ${c.id} | ${cell(c.prompt)} | ${expected(c)}; ${c.screens.join(", ") || "no screen"} | ${o ? o.tools.join(", ") || "none" : ""} | ${o ? o.screens.join(", ") || "none" : ""} | ${s.result} | ${cell([s.why, o?.note].filter(Boolean).join(". "))} | ${cell(o?.source ?? "")} |`), "");
    for (const b of batches) {
      lines.push(`### Batched prompts in ${title}: not scored`, "", b.note, "",
        "| Message | Cases | Seen in the screenshot | Everything else | Evidence |", "| --- | --- | --- | --- | --- |",
        ...b.messages.map((m, i) => `| ${i + 1} | ${m.cases.join(", ")} | ${cell(m.seen)} | dates and screens unchecked | ${cell(m.source)} |`), "",
        `Tools in the server log for all the messages together: ${Object.entries(b.tools).map(([t, n]) => `${t} ×${n}`).join(", ")}.`, "");
    }
  }
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cases = (JSON.parse(readFileSync("evals/dashboard.json", "utf8")) as { cases: DashboardCase[] }).cases;
  const file = "evals/dashboard-results.json";
  if (!existsSync(file)) {
    for (const c of cases) {
      console.log(`${String(c.id).padStart(2)}. ${c.writes ? "[WRITES, by hand] " : ""}${c.prompt}\n    expect: ${expected(c)} -> ${c.screens.join(", ") || "no screen"}`);
      for (const check of c.checks) console.log(`    check:  ${check}`);
      if (c.note) console.log(`    note:   ${c.note}`);
    }
    console.log(`\nNo ${file} yet, so nothing was scored.`);
  } else {
    const { results, batched } = JSON.parse(readFileSync(file, "utf8")) as { results: Observation[]; batched?: Batched[] };
    const md = report(cases, results, batched);
    writeFileSync("evals/dashboard-results.md", md);
    console.log(`${md.split("\n").filter((l) => l.startsWith("## ") || / pass, /.test(l)).join("\n")}\n\nWritten to evals/dashboard-results.md`);
  }
}
