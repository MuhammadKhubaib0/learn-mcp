// Compares the DEPLOYED staging server with the business oracle (step 18,
// VERIFICATION.md level 4). Run it yourself, because YOU sign in:
//   npm run verify:oracle
//
// Plan (why it looks like this):
// 1. Everything that can stop the run is checked before the browser opens: the
//    address is staging, no answer is blank or unreadable, and the answers are
//    the same as in the commit oracle.md names (written before any comparison).
// 2. Two sign-ins, first as Company A, then as Company B. Each asks for
//    stockroom:read only, so this script can't change business data even by
//    mistake. prompt=login shows the sign-in page both times, so the browser
//    can't quietly reuse the first person's session for the second.
// 3. whoami runs first. If it's the wrong person or company, the run stops
//    before any question is asked.
// 4. The tokens stay in this process's memory: never printed, never written.
// 5. It reports every mismatch and changes nothing. If everything matches, it
//    repeats question 1's comparison with an answer that is wrong by one paisa,
//    to show that the comparison can fail.
//
// What a run leaves on staging: two OAuth client registrations, the sign-in
// records, and one audit row per call.
//
// The results go to verification/oracle-comparison.md (no tokens, no IDs).

import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isDeepStrictEqual } from "node:util";
import {
  COMPANIES, type Company, type OrderRow, PERIODS, QUESTIONS, type ToolResult,
  compareNothingSold, compareOrders, comparePolicy, compareRevenue, compareTopCustomers,
  customerNames, oracleCommit, parseOracle, policyRules, stagingBase,
} from "./oracle-check.ts";

const PROTOCOL = "2026-07-28";
const SCOPE = "stockroom:read";
const SIGN_IN_MINUTES = 10;

function stop(message: string): never {
  console.error(`\nStopped: ${message}`);
  process.exit(1);
}
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

// --- Before the browser opens ---
function prepare() {
  const base = stagingBase(process.argv.slice(2));
  const markdown = readFileSync("verification/oracle.md", "utf8");
  const oracle = parseOracle(markdown);
  const commit = oracleCommit(markdown);
  const committed = parseOracle(execFileSync("git", ["show", `${commit}:./verification/oracle.md`], { encoding: "utf8" }));
  if (!isDeepStrictEqual(oracle, committed)) throw new Error(`the answers in oracle.md differ from commit ${commit}, which was made before any comparison.`);
  const rules = (set: string) => readdirSync(`policies/${set}`).filter((f) => f.endsWith(".md")).flatMap((f) => policyRules(readFileSync(`policies/${set}/${f}`, "utf8")));
  return { base, oracle, commit, names: customerNames(readFileSync("verification/raw-sales.csv", "utf8")), rules: { A: rules(COMPANIES.A.policies), B: rules(COMPANIES.B.policies) } };
}
let ready: ReturnType<typeof prepare>;
try { ready = prepare(); } catch (error) { stop(reason(error)); }
const { base: BASE, oracle, commit, names, rules } = ready;
const RESOURCE = `${BASE}/mcp`;

// --- Sign-in (OAuth with PKCE and a loopback callback) ---
const b64url = (buf: Buffer) => buf.toString("base64url");
async function signIn(company: Company): Promise<string> {
  const state = b64url(randomBytes(16));
  let deliver!: (code: string) => void, fail!: (error: Error) => void;
  const code = new Promise<string>((ok, no) => { deliver = ok; fail = no; });
  code.catch(() => {}); // a failure is reported where it's awaited, below
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // Only the answer to THIS request counts: the state must be the one we sent.
    if (url.pathname !== "/callback" || url.searchParams.get("state") !== state) { res.writeHead(404).end(); return; }
    const got = url.searchParams.get("code");
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", connection: "close" })
      .end(got ? `Signed in for Company ${company}. Close this tab and go back to the terminal.` : "Sign-in failed. Go back to the terminal.");
    if (got) deliver(got); else fail(new Error(`sign-in failed: ${url.searchParams.get("error") ?? "no code"}`));
  });
  await new Promise<void>((ok, no) => { server.once("error", no); server.listen(0, "127.0.0.1", ok); });
  const timer = setTimeout(() => fail(new Error(`nobody signed in within ${SIGN_IN_MINUTES} minutes`)), SIGN_IN_MINUTES * 60_000);
  try {
    const address = server.address();
    const redirect = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/callback`;
    const register = await fetch(`${BASE}/api/auth/oauth2/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: `Oracle check (Company ${company})`, application_type: "native", redirect_uris: [redirect],
        token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] }),
    });
    if (!register.ok) throw new Error(`client registration failed: HTTP ${register.status}`);
    const { client_id } = (await register.json()) as { client_id: string };
    const verifier = b64url(randomBytes(32));
    const authorize = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code", client_id, redirect_uri: redirect, scope: SCOPE, state, prompt: "login",
      code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", resource: RESOURCE,
    })}`;
    console.log(`\nCompany ${company}: sign in as ${COMPANIES[company].email} in the browser tab that opens, then click Allow.`);
    console.log(`If no tab opens, paste this address into your browser:\n${authorize}`);
    const [opener, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", authorize]] as const
      : [process.platform === "darwin" ? "open" : "xdg-open", [authorize]] as const;
    const child = spawn(opener, [...args], { stdio: "ignore", detached: true });
    child.on("error", () => {}); // the printed address is the fallback
    child.unref();
    const response = await fetch(`${BASE}/api/auth/oauth2/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: await code, redirect_uri: redirect, client_id, code_verifier: verifier, resource: RESOURCE }),
    });
    const body = (await response.json()) as { access_token?: string; scope?: string; error?: string };
    if (!response.ok || !body.access_token) throw new Error(`token exchange failed: HTTP ${response.status} ${body.error ?? ""}`);
    if (body.scope !== SCOPE) throw new Error(`the server granted "${body.scope ?? "no scope named"}" instead of only ${SCOPE}`);
    return body.access_token;
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

// --- One tools/call over MCP, as Claude or ChatGPT would send it ---
let id = 0;
async function call(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const response = await fetch(RESOURCE, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL, "mcp-method": "tools/call", "mcp-name": name },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args, _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTOCOL, "io.modelcontextprotocol/clientInfo": { name: "stockroom-oracle-check", version: "1.0.0" },
      "io.modelcontextprotocol/clientCapabilities": {} } } }),
  });
  const raw = await response.text();
  const json = raw.trimStart().startsWith("{") ? raw : (raw.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "{}");
  const body = JSON.parse(json) as { result?: ToolResult; error?: { message?: string } };
  if (response.status !== 200 || !body.result) throw new Error(`${name} failed: HTTP ${response.status} ${body.error?.message ?? ""}`);
  return body.result;
}

async function connect(company: Company): Promise<string> {
  const token = await signIn(company);
  const want = COMPANIES[company];
  const me = ((await call(token, "whoami")).structuredContent ?? {}) as { email?: string; orgId?: string; tier?: string };
  if (me.email !== want.email || me.orgId !== want.orgId || me.tier !== want.tier) {
    throw new Error(`whoami says ${me.email ?? "nobody"} (${me.tier ?? "no"} tier), but Company ${company} is ${want.email} (${want.tier} tier). No question was asked.`);
  }
  console.log(`Company ${company}: whoami is ${me.email}, ${me.tier} tier.`);
  return token;
}

async function allOrders(token: string): Promise<OrderRow[]> {
  const rows: OrderRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await call(token, "list_orders", { ...PERIODS[3], ...(cursor ? { cursor } : {}) });
    if (r.isError || !r.structuredContent) throw new Error(`list_orders returned an error: ${r.content?.[0]?.text ?? ""}`);
    const s = r.structuredContent as unknown as { orders: OrderRow[]; page: { next_cursor: string | null } };
    rows.push(...s.orders);
    if (!s.page.next_cursor) return rows;
    cursor = s.page.next_cursor;
  }
  throw new Error("list_orders kept giving more pages after 20");
}

// --- Run ---
interface Outcome { question: string; as: Company; tool: string; mismatches: string[] }
async function run(): Promise<{ outcomes: Outcome[]; caught?: boolean }> {
  // Both people first, so a wrong sign-in stops the run before any question.
  const token = { A: await connect("A"), B: await connect("B") };
  const outcomes: Outcome[] = [];
  const add = (n: keyof typeof QUESTIONS, as: Company, tool: string, mismatches: string[]) => {
    outcomes.push({ question: `${n}. ${QUESTIONS[n]}`, as, tool, mismatches });
    console.log(`${mismatches.length ? "MISMATCH" : "MATCH   "}  question ${n} as Company ${as}`);
    for (const m of mismatches) console.log(`            ${m}`);
  };
  console.log("");
  const revenue = await call(token.A, "get_sales_summary", { group_by: "month", ...PERIODS[1] });
  add(1, "A", "get_sales_summary", compareRevenue(oracle.q1, revenue));
  add(2, "A", "get_sales_summary", compareTopCustomers(oracle.q2, await call(token.A, "get_sales_summary", { group_by: "customer", limit: 3, ...PERIODS[2] }), names));
  add(3, "A", "list_orders", compareOrders(oracle.q3, await allOrders(token.A)));
  add(4, "A", "get_sales_summary", compareNothingSold(await call(token.A, "get_sales_summary", { group_by: "month", ...PERIODS[4] })));
  for (const as of ["A", "B"] as const) {
    add(5, as, "search_sales_policy", comparePolicy(oracle.q5[as], await call(token[as], "search_sales_policy", { question: QUESTIONS[5] }), rules[as], rules[as === "A" ? "B" : "A"]));
  }
  if (outcomes.some((o) => o.mismatches.length)) return { outcomes };
  return { outcomes, caught: compareRevenue({ paisa: oracle.q1.paisa + 1 }, revenue).length > 0 };
}

console.log(`Oracle check against ${BASE}. All answers are filled in and match commit ${commit}.`);
let done: Awaited<ReturnType<typeof run>>;
try { done = await run(); } catch (error) { stop(reason(error)); }

const failed = done.outcomes.filter((o) => o.mismatches.length).length;
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
const control = done.caught === undefined ? "Not run, because there were real mismatches."
  : done.caught ? "Caught: question 1 with an answer wrong by one paisa was reported as a mismatch."
  : "NOT caught: the comparison accepted a wrong answer, so these results prove nothing.";
writeFileSync("verification/oracle-comparison.md", [
  "# Oracle comparison: staging", "",
  `- **Run at:** ${new Date().toISOString()}`, `- **Server:** ${RESOURCE}`, `- **Oracle:** the answers in commit \`${commit}\``,
  `- **Signed in as:** ${COMPANIES.A.email} and ${COMPANIES.B.email}, scope \`${SCOPE}\` only, both checked with \`whoami\``,
  `- **Result:** ${done.outcomes.length - failed} of ${done.outcomes.length} checks matched`, `- **Deliberately wrong answer:** ${control}`, "",
  "| Question | Asked as | Tool | Result | Mismatches |", "| --- | --- | --- | --- | --- |",
  ...done.outcomes.map((o) => `| ${cell(o.question)} | ${o.as} | \`${o.tool}\` | ${o.mismatches.length ? "MISMATCH" : "MATCH"} | ${cell(o.mismatches.join("; ")) || "none"} |`), "",
].join("\n"));
console.log(`\n${done.outcomes.length - failed} of ${done.outcomes.length} checks matched.\nDeliberately wrong answer: ${control}\nWritten to verification/oracle-comparison.md.`);
if (failed || done.caught === false) process.exitCode = 1;
