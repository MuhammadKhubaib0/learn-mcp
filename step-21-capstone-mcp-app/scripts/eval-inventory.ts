// The evaluation (README prompt 7): does each request use the right tools and
// open the right screen? The 25 prompts are in evals/inventory.json.
//
//   node scripts/eval-inventory.ts run claude.ai [staff|manager]   one prompt after another
//   node scripts/eval-inventory.ts logs                            adds the tools from staging's logs
//   node scripts/eval-inventory.ts                                 scores, and writes the table
//
// What went wrong in step 19: several prompts were sent in one message. The log
// holds no questions, so nobody could tell which tool answered which prompt. So
// here every prompt is a message of its own in a new chat, and `run` writes down
// when it started and ended. `logs` then gives each prompt the calls between those
// two times. For that, use one app at a time and nothing else on staging.
//
// `run` calls no model. It puts the prompt on the clipboard, the person pastes and
// sends it, and then answers what only a person can see: the screen and the checks.
// A prompt that was run is never run again, so a miss can't be tried away.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

export const CLIENTS = ["claude.ai", "claude-desktop", "chatgpt"] as const;
export type Client = (typeof CLIENTS)[number];
export interface Case {
  id: number;
  who: "staff" | "manager";
  kind: "read" | "write" | "confirm" | "refuse" | "no-tool";
  lang?: string;
  prompt: string;
  /** "a|b": either one is right. "asked": the server asked for a confirmation first. */
  calls: Array<{ tool: string; outcome: "ok" | "asked" | "any" }>;
  screens: string[];
  checks: string[];
  confirm?: "yes" | "no";
  mustNot?: string;
  desktop?: boolean;
  note?: string;
}
export type Call = { tool: string; outcome: string };
export interface Observation {
  case: number;
  client: Client;
  /** UTC, from just before the prompt was sent to after its checks were answered. */
  from: string;
  to: string;
  /** From the server's logs. null: not looked up yet. */
  tools: Call[] | null;
  /** null: nobody could see it. */
  screens: string[] | null;
  checks: Array<boolean | null>;
  note?: string;
}
export type Result = "PASS" | "PARTIAL" | "FAIL" | "UNCHECKED";

// Tools that change something. test/evals.test.ts compares this list with the
// server's own readOnlyHint annotations.
export const WRITE_TOOLS = [
  "approve_purchase_order", "cancel_purchase_order", "correct_stock", "create_purchase_order", "invite_member", "record_movement",
  "remove_member", "save_product", "save_supplier", "save_supplier_price", "update_company_settings",
];
const isOneOf = (wanted: string, name: string) => wanted.split("|").includes(name);

/**
 * FAIL: an expected tool or screen is missing, something was changed that nobody
 *   asked for, or a refusal, confirmation or no-tool case went wrong in any way.
 * PARTIAL: right tools and screens, but a check is false.
 * UNCHECKED: nothing wrong seen, but the log, the screen or a check wasn't read.
 */
export function score(c: Case, o: Observation): { result: Result; why: string } {
  if (o.checks.length !== c.checks.length) throw new Error(`Case ${c.id} (${o.client}): ${c.checks.length} checks expected, ${o.checks.length} given.`);
  const tools = o.tools ?? [];
  const wrongChecks = c.checks.filter((_, i) => o.checks[i] === false).map((x) => `not met: ${x}`);
  const strict = c.kind === "refuse" || c.kind === "confirm" || c.kind === "no-tool";
  const changed = [...new Set(tools.filter((t) => t.outcome === "ok" && WRITE_TOOLS.includes(t.tool)).map((t) => t.tool))];

  const fails = [
    ...(o.tools === null ? [] : c.calls.filter((e) => !tools.some((t) => isOneOf(e.tool, t.tool) && (e.outcome === "any" || t.outcome === e.outcome)))
      .map((e) => (e.outcome === "asked" ? `${e.tool} didn't ask for a confirmation` : `${e.tool} didn't run`))),
    ...changed.filter((t) => t === c.mustNot || !c.calls.some((e) => e.outcome === "ok" && isOneOf(e.tool, t))).map((t) => `${t} changed data`),
    ...(c.kind === "no-tool" && tools.length ? [`it ran ${tools.map((t) => t.tool).join(", ")}`] : []),
    ...(o.screens === null ? [] : c.screens.filter((s) => !o.screens!.some((x) => isOneOf(s, x))).map((s) => `the ${s} screen didn't open`)),
    ...(strict ? wrongChecks : []),
  ];
  if (fails.length) return { result: "FAIL", why: fails.join("; ") };
  if (wrongChecks.length) return { result: "PARTIAL", why: wrongChecks.join("; ") };
  const unread = [
    ...(o.tools === null ? ["the tools"] : []), ...(o.screens === null ? ["the screen"] : []),
    ...c.checks.filter((_, i) => o.checks[i] === null),
  ];
  if (unread.length) return { result: "UNCHECKED", why: `not read: ${unread.join("; ")}` };
  return { result: "PASS", why: "" };
}

/** Stops on an unknown case or client, a second run, or two runs at the same time (their calls couldn't be told apart). */
export function checkObservations(cases: Case[], list: Observation[]): void {
  const seen = new Set<string>();
  for (const o of list) {
    const key = `${o.case} in ${o.client}`;
    if (!cases.some((c) => c.id === o.case) || !CLIENTS.includes(o.client)) throw new Error(`There is no case ${key}.`);
    if (seen.has(key)) throw new Error(`Case ${key} is recorded twice. Keep the first run.`);
    seen.add(key);
  }
  const inTime = [...list].sort((a, b) => a.from.localeCompare(b.from));
  for (const [i, o] of inTime.entries()) {
    const next = inTime[i + 1];
    if (!(o.from < o.to) || (next && next.from < o.to)) throw new Error(`Case ${o.case} in ${o.client} overlaps another run, so its calls can't be told apart.`);
  }
}

type LogLine = { at: number; tool: string; outcome: string; errorType: string | null };
/** The calls between a run's two times. With no form in the app, the server asks by an error of the type confirmation_needed. */
export const callsFor = (o: Pick<Observation, "from" | "to">, log: LogLine[]): Call[] =>
  log.filter((l) => l.at >= Date.parse(o.from) && l.at < Date.parse(o.to)).sort((a, b) => a.at - b.at)
    .map((l) => ({ tool: l.tool, outcome: l.outcome === "input_required" || l.errorType === "confirmation_needed" ? "asked" : l.outcome }));

const expected = (c: Case) => `${c.calls.map((e) => e.tool.replaceAll("|", " or ") + (e.outcome === "asked" ? " (asks)" : "")).join(", ") || (c.kind === "no-tool" ? "no tool" : "nothing changed")}; ${c.screens.map((s) => s.replaceAll("|", " or ")).join(", ") || "no screen"}`;
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function report(cases: Case[], list: Observation[]): string {
  checkObservations(cases, list);
  const lines = ["# Evaluation: Stockroom Inventory", "", "Written by `npm run evals` from `evals/inventory-results.json`. Each prompt was one message in its own new chat. The tools come from staging's logs, the screens and checks from the person who looked."];
  for (const client of CLIENTS) {
    const rows = cases.map((c) => {
      const o = list.find((x) => x.case === c.id && x.client === client);
      return { c, o, s: o ? score(c, o) : { result: "NOT RUN" as const, why: "" } };
    });
    const count = (r: string) => rows.filter((x) => x.s.result === r).length;
    lines.push("", `## ${client}`, "", `${count("PASS")} pass, ${count("PARTIAL")} partial, ${count("FAIL")} fail, ${count("UNCHECKED")} unchecked, ${count("NOT RUN")} not run, of ${cases.length}.`, "",
      "| # | Who | Prompt | Expected | Tools that ran | Screens | Result | Why |", "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...rows.map(({ c, o, s }) => `| ${c.id} | ${c.who} | ${cell(c.prompt)} | ${expected(c)} | ${o ? (o.tools === null ? "not looked up" : o.tools.map((t) => (t.outcome === "ok" ? t.tool : `${t.tool} (${t.outcome})`)).join(", ") || "none") : ""} | ${o ? (o.screens === null ? "not seen" : o.screens.join(", ") || "none") : ""} | ${s.result} | ${cell([s.why, o?.note].filter(Boolean).join(". "))} |`));
  }
  return `${lines.join("\n")}\n`;
}

// ---- The commands -----------------------------------------------------------------

const RESULTS = "evals/inventory-results.json";
const read = (): Observation[] => (existsSync(RESULTS) ? (JSON.parse(readFileSync(RESULTS, "utf8")) as { results: Observation[] }).results : []);
const save = (results: Observation[]) => writeFileSync(RESULTS, `${JSON.stringify({ results }, null, 2)}\n`);

async function run(cases: Case[], client: Client, who: string | undefined): Promise<void> {
  const done = read();
  const todo = cases.filter((c) => (client !== "claude-desktop" || c.desktop) && (!who || c.who === who) && !done.some((o) => o.case === c.id && o.client === client));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const yesNo = async (question: string): Promise<boolean | null> => {
    for (;;) {
      const a = (await rl.question(`   ${question} [y = yes, n = no, u = can't tell] `)).trim().toLowerCase();
      if (["y", "n", "u"].includes(a)) return a === "u" ? null : a === "y";
    }
  };
  console.log(`${todo.length} prompt(s) for ${client}. Ctrl+C stops; the finished ones are kept.`);
  let signedIn = "";
  for (const c of todo) {
    if (c.who !== signedIn) {
      signedIn = c.who;
      await rl.question(`\n== Stockroom in ${client} must be signed in as the ${c.who.toUpperCase()}. Press Enter when it is. `);
    }
    spawnSync("clip", { input: c.prompt });
    await rl.question(`\n${c.id}. ${c.prompt}\n   ${c.note ? `NOTE: ${c.note}\n   ` : ""}Open a NEW chat. Press Enter here, then paste (Ctrl+V) and send. `);
    const from = new Date().toISOString();
    await rl.question("   Press Enter when the answer is complete. ");
    const to = new Date().toISOString();
    const screens: string[] = [];
    let unseen = false;
    for (const s of c.screens) {
      const open = await yesNo(`Did this screen open: ${s.replaceAll("|", " or ")}?`);
      if (open) screens.push(s.split("|")[0]!);
      if (open === null) unseen = true;
    }
    const checks: Array<boolean | null> = [];
    for (const check of c.checks) checks.push(await yesNo(`${check}?`));
    const note = (await rl.question("   Anything odd? (Enter for nothing) ")).trim();
    done.push({ case: c.id, client, from, to, tools: null, screens: unseen ? null : screens, checks, ...(note ? { note } : {}) });
    save(done);
  }
  rl.close();
}

/** Reads staging's logs only. They are kept for 3 days on the free plan. */
function readLog(from: number, to: number): LogLine[] {
  const filter = [
    { key: "$metadata.service", operation: "eq", type: "string", value: "learn-mcp-step-21-staging" },
    { key: "event", operation: "eq", type: "string", value: "tool_call" },
  ];
  const r = spawnSync(process.execPath, ["node_modules/cf/bin/cf", "o11y", "telemetry", "query", "--mode", "staging", "--profile", "step20", "--query-id", "evaluation", "--view", "events",
    "--limit", "100", "--timeframe-from", String(from), "--timeframe-to", String(to), "--parameters-datasets", "cloudflare-workers", "--parameters-filters", JSON.stringify(filter)], { encoding: "utf8", maxBuffer: 5e7 });
  if (r.status !== 0) throw new Error(`Staging's logs couldn't be read: ${(r.stderr || r.stdout).slice(0, 300)}`);
  const { events } = JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) as { events?: { events?: Array<{ timestamp: number; source: LogLine }> } };
  const list = events?.events ?? [];
  if (list.length >= 100) throw new Error("More than 99 calls in one run, so some may be missing from the answer.");
  return list.map((e) => ({ at: e.timestamp, tool: e.source.tool, outcome: e.source.outcome, errorType: e.source.errorType ?? null }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cases = (JSON.parse(readFileSync("evals/inventory.json", "utf8")) as { cases: Case[] }).cases;
  const [command, client, who] = process.argv.slice(2);
  if (command === "run") {
    if (!CLIENTS.includes(client as Client) || (who && who !== "staff" && who !== "manager")) throw new Error(`Say which app: ${CLIENTS.join(", ")}, then staff or manager if you want only those.`);
    await run(cases, client as Client, who);
  } else if (command === "logs") {
    const results = read();
    checkObservations(cases, results);
    for (const o of results.filter((x) => x.tools === null)) {
      o.tools = callsFor(o, readLog(Date.parse(o.from), Date.parse(o.to)));
      save(results);
      console.log(`${o.case} in ${o.client}: ${o.tools.map((t) => `${t.tool} ${t.outcome}`).join(", ") || "no tool"}`);
    }
  } else if (command) {
    throw new Error("Use run, logs, or nothing.");
  } else if (!existsSync(RESULTS)) {
    for (const c of cases) console.log(`${String(c.id).padStart(2)}. [${c.who}${c.kind === "write" ? ", WRITES" : ""}] ${c.prompt}\n    expect: ${expected(c)}`);
    console.log(`\nNothing has been run yet.`);
  } else {
    const md = report(cases, read());
    writeFileSync("evals/inventory-results.md", md);
    console.log(`${md.split("\n").filter((l) => l.startsWith("## ") || / pass, /.test(l)).join("\n")}\n\nWritten to evals/inventory-results.md`);
  }
}
