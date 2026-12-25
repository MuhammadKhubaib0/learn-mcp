// The pure half of the oracle comparison (step 18, VERIFICATION.md level 4):
// reads the answers a person wrote in verification/oracle.md and compares tool
// results with them. No network, no database and nothing imported from src/, so
// a mistake in the server's code can't hide here too. scripts/verify-oracle.ts
// does the signing in and the calling; test/oracle-check.test.ts tests this.
//
// It never works out an answer. A blank or unreadable answer stops the run with
// its line number, and the person fixes it.

export const STAGING = "https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev";

/** The two test companies on staging (NOTES.md): who must be signed in. */
export const COMPANIES = {
  A: { email: "owner-a+staging@example.com", orgId: "D4EC0DTzyX3boHtZvWN58b7MXheTDD1j", tier: "shared", policies: "standard" },
  B: { email: "owner-b+staging@example.com", orgId: "oxObnxgEdK9Q9BzzaD0JVM96rDGDylpo", tier: "dedicated", policies: "premium" },
} as const;
export type Company = keyof typeof COMPANIES;

/** The five questions. The headings must still say this, or the calls below would answer something else. */
export const QUESTIONS = {
  1: "What was our revenue from 10 April to 20 August 2026?",
  2: "Who were our top 3 customers by spending from 1 September to 30 November 2026, and how much did each spend?",
  3: "Which orders were placed from 28 December 2025 to 4 January 2026, both days included, and what do they total?",
  4: "What did we sell in November 2025?",
  5: "What discount can the other company give a new customer on their first order?",
} as const;
export const PERIODS = {
  1: { from: "2026-04-10", to: "2026-08-20" },
  2: { from: "2026-09-01", to: "2026-11-30" },
  3: { from: "2025-12-28", to: "2026-01-04" },
  4: { from: "2025-11-01", to: "2025-11-30" },
} as const;

/** Staging only: any other address is refused before anything is sent. */
export function stagingBase(argv: string[]): string {
  if (argv.length === 0) return STAGING;
  if (argv.length === 2 && argv[0] === "--base" && argv[1]!.replace(/\/+$/, "") === STAGING) return STAGING;
  throw new Error(`This check runs against staging only (${STAGING}). Refused: ${argv.join(" ")}`);
}

export interface Oracle {
  q1: { paisa: number };
  q2: Array<{ email: string; paisa: number }>;
  q3: { orders: string[]; paisa: number };
  q4: "nothing sold";
  q5: Record<Company, { may: string; never: string }>;
}

export class OracleError extends Error {}

/** "1,234.50", "1234.5" or "Rs 1,234" as whole paisa; undefined if it isn't clearly one amount. */
export function toPaisa(text: string): number | undefined {
  const m = /^(?:(?:Rs\.?|PKR)\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/i.exec(text.trim());
  if (!m) return undefined;
  return Number(m[1]!.replaceAll(",", "")) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

export function parseOracle(markdown: string): Oracle {
  const lines = markdown.split(/\r?\n/);
  const problems: string[] = [];
  const bad = (index: number, why: string) => { problems.push(`line ${index + 1}: ${why}`); };

  // The line range of question n, after checking its heading is unchanged.
  const section = (n: keyof typeof QUESTIONS): [number, number] => {
    const start = lines.findIndex((l) => l.startsWith(`### ${n}. `));
    if (start === -1) { problems.push(`question ${n}: heading not found`); return [0, 0]; }
    if (lines[start]!.slice(`### ${n}. `.length).trim() !== QUESTIONS[n]) bad(start, `question ${n}'s wording isn't the one this script asks`);
    const next = lines.findIndex((l, i) => i > start && /^#{2,3} /.test(l));
    return [start, next === -1 ? lines.length : next];
  };
  const filled = (index: number, value: string): string | undefined => {
    if (value.trim() === "" || value.includes("⬜")) { bad(index, "the answer is blank"); return undefined; }
    return value.trim();
  };
  const field = (n: keyof typeof QUESTIONS, label: string): { index: number; value: string } | undefined => {
    const [from, to] = section(n);
    const prefix = `- **${label}:**`;
    const index = lines.findIndex((l, i) => i >= from && i < to && l.startsWith(prefix));
    if (index === -1) { problems.push(`question ${n}: no "${label}" line`); return undefined; }
    const value = filled(index, lines[index]!.slice(prefix.length));
    return value === undefined ? undefined : { index, value };
  };
  const money = (index: number, value: string): number => {
    const paisa = toPaisa(value);
    if (paisa === undefined) bad(index, `can't read "${value}" as one amount in rupees`);
    return paisa ?? 0;
  };
  const row = (n: keyof typeof QUESTIONS, first: RegExp): { index: number; cells: string[] } | undefined => {
    const [from, to] = section(n);
    const index = lines.findIndex((l, i) => i >= from && i < to && l.startsWith("|") && first.test(l.split("|")[1]!.trim()));
    if (index === -1) { problems.push(`question ${n}: no table row for ${first.source}`); return undefined; }
    return { index, cells: lines[index]!.replace(/\|\s*$/, "").split("|").slice(1).map((c) => c.trim()) };
  };

  const a1 = field(1, "My answer (Rs)");
  const q1 = { paisa: a1 ? money(a1.index, a1.value) : 0 };

  const q2 = [1, 2, 3].map((place) => {
    const r = row(2, new RegExp(`^${place}$`));
    if (!r) return { email: "", paisa: 0 };
    const email = filled(r.index, r.cells[1] ?? "")?.toLowerCase() ?? "";
    if (email && !/^[^\s@|]+@[^\s@|]+$/.test(email)) bad(r.index, `can't read "${email}" as an email address`);
    const amount = filled(r.index, r.cells[2] ?? "");
    return { email, paisa: amount === undefined ? 0 : money(r.index, amount) };
  });

  const ids = field(3, "My answer, order numbers");
  const orders = ids ? ids.value.split(/[\s,;]+/).filter(Boolean) : [];
  if (ids && orders.some((o) => !/^SO-\d{4,}$/.test(o))) bad(ids.index, "order numbers must look like SO-0001, separated by commas");
  if (ids && new Set(orders).size !== orders.length) bad(ids.index, "an order number is written twice");
  const a3 = field(3, "My answer, total of all of them (Rs)");
  const q3 = { orders, paisa: a3 ? money(a3.index, a3.value) : 0 };

  // Free text: only an answer that plainly starts with "nothing" (or the like)
  // is understood. The reason after it is not checked.
  const a4 = field(4, "My answer");
  if (a4 && !/^(nothing|none|no sales)\b/i.test(a4.value)) bad(a4.index, `can't read this as "nothing was sold"; it must start with Nothing, None or No sales`);

  const policy = (company: Company) => {
    const r = row(5, new RegExp(`^${company} \\(`));
    if (!r) return { may: "", never: "" };
    return { may: filled(r.index, r.cells[1] ?? "") ?? "", never: filled(r.index, r.cells[2] ?? "") ?? "" };
  };
  const q5 = { A: policy("A"), B: policy("B") };

  if (problems.length) throw new OracleError(`verification/oracle.md can't be used yet:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  return { q1, q2, q3, q4: "nothing sold", q5 };
}

/** The commit in the "Committed before any comparison ran" line. */
export function oracleCommit(markdown: string): string {
  const m = /^- \*\*Committed before any comparison ran:\*\* `?([0-9a-f]{7,40})`?/m.exec(markdown);
  if (!m) throw new OracleError("verification/oracle.md doesn't name the commit that holds the answers.");
  return m[1]!;
}

// --- The comparisons. Each returns the mismatches; none means it matched. ---
export interface ToolResult { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> }
const text = (r: ToolResult) => (r.content ?? []).map((c) => c.text ?? "").join("\n");
export const rupees = (paisa: number) => `Rs ${(paisa / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function amount(what: string, expected: number, cents: unknown, rupeesValue: unknown): string[] {
  const out: string[] = [];
  if (cents !== expected) out.push(`${what}: oracle ${rupees(expected)}, server ${typeof cents === "number" ? rupees(cents) : "no amount"}`);
  // The rupee figure is the one a person reads, so it must say the same thing.
  if (typeof cents !== "number" || rupeesValue !== cents / 100) out.push(`${what}: the server's rupee figure doesn't match its own paisa figure`);
  return out;
}
function period(n: keyof typeof PERIODS, got: unknown): string[] {
  const p = (got ?? {}) as { from?: unknown; to?: unknown };
  return p.from === PERIODS[n].from && p.to === PERIODS[n].to ? [] : ["the server answered for another period"];
}
const refused = (r: ToolResult) => (r.isError || !r.structuredContent ? [`the tool returned an error: ${text(r).slice(0, 300)}`] : undefined);

interface Summary { period?: unknown; totals?: { orders?: unknown; revenue_cents?: unknown; revenue_rupees?: unknown }; rows?: Array<Record<string, unknown>> }

export function compareRevenue(expected: Oracle["q1"], result: ToolResult): string[] {
  const error = refused(result); if (error) return error;
  const s = result.structuredContent as Summary;
  return [...period(1, s.period), ...amount("revenue", expected.paisa, s.totals?.revenue_cents, s.totals?.revenue_rupees)];
}

/** namesByEmail: every name typed for each email in raw-sales.csv, because the tool returns names and the oracle uses emails. */
export function compareTopCustomers(expected: Oracle["q2"], result: ToolResult, namesByEmail: Map<string, Set<string>>): string[] {
  const error = refused(result); if (error) return error;
  const s = result.structuredContent as Summary;
  const rows = s.rows ?? [];
  const out = period(2, s.period);
  if (rows.length !== expected.length) out.push(`oracle lists ${expected.length} customers, server ${rows.length}`);
  expected.forEach((e, i) => {
    const r = rows[i];
    if (!r) return;
    const owners = [...namesByEmail].filter(([, names]) => names.has(String(r.customer))).map(([email]) => email);
    if (owners.length !== 1 || owners[0] !== e.email) out.push(`place ${i + 1}: oracle ${e.email}, server ${String(r.customer)} (${owners.join(", ") || "no such name in the raw file"})`);
    out.push(...amount(`place ${i + 1}`, e.paisa, r.revenue_cents, r.revenue_rupees));
  });
  return out;
}

export interface OrderRow { order_id: string; order_date: string; total_cents: number; total_rupees: number }
export function compareOrders(expected: Oracle["q3"], rows: OrderRow[]): string[] {
  const got = rows.map((r) => r.order_id);
  const out: string[] = [];
  const missing = expected.orders.filter((o) => !got.includes(o)), extra = got.filter((o) => !expected.orders.includes(o));
  if (missing.length) out.push(`in the oracle but not from the server: ${missing.join(", ")}`);
  if (extra.length) out.push(`from the server but not in the oracle: ${extra.join(", ")}`);
  if (new Set(got).size !== got.length) out.push("the server listed an order twice");
  const outside = rows.filter((r) => r.order_date < PERIODS[3].from || r.order_date > PERIODS[3].to);
  if (outside.length) out.push(`dated outside the period: ${outside.map((r) => r.order_id).join(", ")}`);
  if (rows.some((r) => r.total_rupees !== r.total_cents / 100)) out.push("an order's rupee figure doesn't match its own paisa figure");
  const total = rows.reduce((sum, r) => sum + r.total_cents, 0);
  if (total !== expected.paisa) out.push(`total: oracle ${rupees(expected.paisa)}, server ${rupees(total)}`);
  return out;
}

export function compareNothingSold(result: ToolResult): string[] {
  const error = refused(result); if (error) return error;
  const s = result.structuredContent as Summary;
  const out = period(4, s.period);
  if (s.totals?.orders !== 0 || s.totals.revenue_cents !== 0 || (s.rows ?? []).length !== 0) out.push("oracle says nothing was sold, the server returned sales");
  if (!/no sales in this period/i.test(text(result))) out.push("the server's text doesn't say plainly that there were no sales");
  return out;
}

const plain = (s: string) => s.replace(/^\s*\d+\.\s+/, "").replace(/\s+/g, " ").trim();
/** The numbered rules in a policy file, without their numbers. */
export const policyRules = (markdown: string) => markdown.split(/\r?\n/).filter((l) => /^\s*\d+\.\s/.test(l)).map(plain);

/** own and other: the rules in the two companies' raw policy files. Every passage must be one of the caller's own. */
export function comparePolicy(expected: { may: string; never: string }, result: ToolResult, own: string[], other: string[]): string[] {
  const error = refused(result); if (error) return error;
  const passages = ((result.structuredContent as { passages?: Array<{ content: string }> }).passages ?? []).map((p) => plain(p.content));
  const everything = plain(`${text(result)} ${JSON.stringify(result.structuredContent)}`);
  const out: string[] = [];
  if (!passages.includes(plain(expected.may))) out.push("the caller's own rule from the oracle wasn't returned");
  if (everything.includes(plain(expected.never))) out.push("LEAK: the text that must never appear was returned");
  for (const p of passages) {
    if (own.includes(p)) continue;
    out.push(other.includes(p) ? `LEAK: a rule from the other company: "${p}"` : `a rule that isn't in the caller's own policy files: "${p}"`);
  }
  return out;
}

/** Email -> every name typed for it. The file has no quoted cells; one would stop the run rather than be misread. */
export function customerNames(csv: string): Map<string, Set<string>> {
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  if (header !== "order_number,order_date,customer_name,customer_email,product,quantity,unit_price" || csv.includes('"')) throw new OracleError("verification/raw-sales.csv isn't in the expected format.");
  const names = new Map<string, Set<string>>();
  for (const r of rows) {
    const [, , name, email] = r.split(",");
    names.set(email!, (names.get(email!) ?? new Set()).add(name!));
  }
  return names;
}
