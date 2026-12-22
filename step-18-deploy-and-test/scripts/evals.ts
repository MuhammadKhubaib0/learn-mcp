// npm run evals (step 17, prompt 4): does the model choose the right tool?
//
// Two parts, both against the DEPLOYED (staging) server, with Claude:
// 1. Choice-only: reads the tool definitions from the server's tools/list,
//    sends each of the 30 prompts in evals/cases.json to the Claude API with
//    those definitions, and scores the FIRST tool the model chooses and its
//    arguments. Nothing runs: the tool calls are only read.
// 2. Connector: the read-only cases (connector: true) through the Claude API's
//    MCP connector, which really calls the server. Only read-only tools are
//    enabled in the toolset, and the token carries only stockroom:read, so a
//    write can't happen even if the model tried one. Screens and confirmations
//    aren't checked here (the connector returns no widgets): the manual pass
//    in claude.ai and ChatGPT checks those.
//
// It needs an Anthropic API key and costs a little per run (it prints the
// tokens used). It never runs without one: with no ANTHROPIC_API_KEY it stops
// before signing in or sending anything.
//
// Sign-in: like scripts/rate-limit-burst.ts, it opens the server's sign-in
// page in your browser; YOU sign in (as Company A) and click Allow. The access
// token stays in memory: never printed, never written to disk.
//
//   npm run evals                     both parts
//   npm run evals -- --part choice    choice-only
//   npm run evals -- --part connector the connector run
//   npm run evals -- --only 3,4,22    just these cases
//   npm run evals:ci                  CI (step 18): choice-only against
//                                     evals/tools.json, no sign-in, and fails
//                                     below the threshold in evals/baseline.json
//   npm run evals -- --base https://learn-mcp-step-18.<subdomain>.workers.dev
//
// Results: evals/results/automated-<time>.md (a table) and .json (everything).

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { type EvalCase, type Score, scoreCase } from "./eval-score.ts";
import { type ToolChoiceThreshold, checkToolChoice, parseToolsExport } from "./eval-gate.ts";

const MODEL = "claude-opus-5-5";
const PROTOCOL = "2026-07-28";
const SYSTEM = "You are Stockroom's sales assistant, connected to the signed-in user's company. Use the tools when they help answer or act on the request.";

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => (args.includes(name) ? args[args.indexOf(name) + 1] ?? fallback : fallback);
const BASE = arg("--base", "https://learn-mcp-step-18.kmtmf54mvm.workers.dev").replace(/\/+$/, "");
const PART = arg("--part", "all");
const ONLY = arg("--only", "").split(",").filter(Boolean).map(Number);
const RESOURCE = `${BASE}/mcp`;
// Step 18: --tools-file reads the tool list and server instructions from
// evals/tools.json (npm run evals:export-tools) instead of signing in to a
// deployed server, so CI can score the exact build it releases with only an
// API key. Choice-only: the connector part really calls a server and needs a token.
const TOOLS_FILE = arg("--tools-file", "");
const CHECK_BASELINE = args.includes("--check-baseline");

if (!["all", "choice", "connector"].includes(PART) || ONLY.some((n) => !Number.isInteger(n))) {
  console.error("Usage: npm run evals -- [--part all|choice|connector] [--only 1,2,3] [--base https://…workers.dev] [--tools-file evals/tools.json] [--check-baseline]");
  process.exit(1);
}
if (TOOLS_FILE && PART !== "choice") {
  console.error("--tools-file works with --part choice only: the connector part really calls a server and needs a sign-in.");
  process.exit(1);
}
// Never run without a key: stop before signing in or sending anything.
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("No ANTHROPIC_API_KEY, so nothing was run. Put the key in .dev.vars yourself (never in a chat), then run npm run evals again.");
  process.exit(1);
}

const all = (JSON.parse(readFileSync("evals/cases.json", "utf8")) as { cases: EvalCase[] }).cases;
const cases = ONLY.length ? all.filter((c) => ONLY.includes(c.id)) : all;

// --- Sign-in (OAuth with PKCE, a loopback callback; the token in memory only) ---
const b64url = (buf: Buffer) => buf.toString("base64url");
async function signIn(): Promise<string> {
  const { port, code } = await new Promise<{ port: number; code: Promise<string> }>((resolve) => {
    let deliver: (c: string) => void, fail: (e: Error) => void;
    const code = new Promise<string>((ok, no) => { deliver = ok; fail = no; });
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") { res.writeHead(404).end(); return; }
      const got = url.searchParams.get("code");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(got ? "Signed in. You can close this tab." : "Sign-in failed.");
      server.close();
      if (got) deliver(got); else fail(new Error(`Sign-in failed: ${url.searchParams.get("error") ?? "no code"}`));
    });
    server.listen(0, "127.0.0.1", () => {
      const a = server.address();
      resolve({ port: typeof a === "object" && a ? a.port : 0, code });
    });
  });
  const redirect = `http://127.0.0.1:${port}/callback`;
  const register = await fetch(`${BASE}/api/auth/oauth2/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Stockroom evals", application_type: "native", redirect_uris: [redirect],
      token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  if (!register.ok) throw new Error(`Client registration failed: ${register.status} ${await register.text()}`);
  const { client_id } = (await register.json()) as { client_id: string };
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  // Read-only on purpose: stockroom:read is all the connector run needs.
  const authorize = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
    response_type: "code", client_id, redirect_uri: redirect, scope: "openid offline_access stockroom:read",
    state: b64url(randomBytes(16)), code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
  })}`;
  console.log("Opening the sign-in page in your browser. Sign in as Company A, then click Allow.");
  console.log(`If it doesn't open, paste this into your browser:\n${authorize}\n`);
  if (process.platform === "win32") spawn("rundll32", ["url.dll,FileProtocolHandler", authorize], { stdio: "ignore", detached: true }).unref();
  else spawn(process.platform === "darwin" ? "open" : "xdg-open", [authorize], { stdio: "ignore", detached: true }).unref();
  const token = await fetch(`${BASE}/api/auth/oauth2/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: await code, redirect_uri: redirect, client_id, code_verifier: verifier, resource: RESOURCE }),
  });
  const body = (await token.json()) as { access_token?: string; error?: string };
  if (!token.ok || !body.access_token) throw new Error(`Token exchange failed: ${token.status} ${body.error ?? ""}`);
  return body.access_token;
}

interface ListedTool { name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } }
async function listTools(token: string): Promise<ListedTool[]> {
  const response = await fetch(RESOURCE, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL, "mcp-method": "tools/list" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: {
      "io.modelcontextprotocol/protocolVersion": PROTOCOL, "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1.0.0" },
      "io.modelcontextprotocol/clientCapabilities": {} } } }),
  });
  const text = await response.text();
  const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "{}");
  const tools = (JSON.parse(json) as { result?: { tools?: ListedTool[] } }).result?.tools;
  if (response.status !== 200 || !tools?.length) throw new Error(`tools/list failed: HTTP ${response.status}`);
  return tools;
}

// --- The two parts ---
const client = new Anthropic();
const usage = { input: 0, output: 0 };
const count = (u: { input_tokens: number; output_tokens: number }) => { usage.input += u.input_tokens; usage.output += u.output_tokens; };

interface Row { id: number; part: "choice" | "connector"; prompt: string; expected: string; chose: string | null; input: Record<string, unknown>; ran?: string; score: Score; note?: string }

async function choiceOnly(tools: ListedTool[], c: EvalCase, instructions = ""): Promise<Row> {
  const prompt = c.choicePrompt ?? c.prompt;
  const response = await client.beta.messages.create({
    model: MODEL, max_tokens: 16000, output_config: { effort: "medium" },
    betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
    // With a tools file, the server's own instructions too, as a client passes them on.
    system: instructions ? `${SYSTEM}\n\nThe Stockroom server's instructions:\n${instructions}` : SYSTEM,
    tools: tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema })),
    messages: [{ role: "user", content: prompt }],
  });
  count(response.usage);
  const use = response.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
  const chose = use?.name ?? null;
  const input = (use?.input ?? {}) as Record<string, unknown>;
  return { id: c.id, part: "choice", prompt, expected: expectedText(c), chose, input, score: scoreCase(c, chose, input),
    note: response.stop_reason === "refusal" ? "the model refused" : undefined };
}

async function connector(token: string, readOnly: string[], c: EvalCase): Promise<Row> {
  const response = await client.beta.messages.create({
    model: MODEL, max_tokens: 16000, output_config: { effort: "medium" },
    betas: ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"], fallbacks: "default",
    system: SYSTEM,
    mcp_servers: [{ type: "url", url: RESOURCE, name: "stockroom", authorization_token: token }],
    // Every tool off by default, then only the read-only ones on.
    tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false },
      configs: Object.fromEntries(readOnly.map((n) => [n, { enabled: true }])) }],
    messages: [{ role: "user", content: c.prompt }],
  });
  count(response.usage);
  const use = response.content.find((b): b is Anthropic.Beta.BetaMCPToolUseBlock => b.type === "mcp_tool_use");
  const result = use && response.content.find((b): b is Anthropic.Beta.BetaMCPToolResultBlock => b.type === "mcp_tool_result" && b.tool_use_id === use.id);
  const chose = use?.name ?? null;
  const input = (use?.input ?? {}) as Record<string, unknown>;
  const score = scoreCase(c, chose, input);
  const ran = !use ? "no call" : !result ? "no result" : result.is_error ? "error" : "ok";
  // In the connector run the tool must also have run without an error.
  if (use && ran !== "ok") Object.assign(score, { pass: false, why: `${score.why}; the call returned ${ran}` });
  return { id: c.id, part: "connector", prompt: c.prompt, expected: expectedText(c), chose, input, ran, score };
}

function expectedText(c: EvalCase): string {
  if (c.negative) return `negative: ${(c.expect.allowedTools ?? []).join(" / ")} or no tool`;
  return [c.expect.tool, ...(c.expect.alternatives ?? []).map((a) => a.tool)].join(" or ");
}

// --- Run ---
const exported = TOOLS_FILE ? parseToolsExport(JSON.parse(readFileSync(TOOLS_FILE, "utf8"))) : undefined;
const token = exported ? "" : await signIn();
const tools: ListedTool[] = exported ? exported.tools : await listTools(token);
const instructions = exported?.instructions ?? "";
const readOnly = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
const source = exported ? `${TOOLS_FILE} (${exported.server.name} ${exported.server.version})` : RESOURCE;
console.log(exported
  ? `Read ${tools.length} tools and the server instructions from ${source}. Model: ${MODEL}.\n`
  : `Signed in. The server lists ${tools.length} tools (${readOnly.length} read-only). Model: ${MODEL}.\n`);

const rows: Row[] = [];
async function each(part: "choice" | "connector", list: EvalCase[], run: (c: EvalCase) => Promise<Row>) {
  for (const c of list) {
    try {
      const row = await run(c);
      rows.push(row);
      console.log(`${part.padEnd(9)} #${String(c.id).padStart(2)} ${row.score.pass ? "PASS" : "FAIL"}  ${row.chose ?? "(no tool)"}  ${row.score.why}`);
    } catch (error) {
      const message = error instanceof Anthropic.APIError ? `API error ${error.status}: ${error.message}` : error instanceof Error ? error.message : String(error);
      rows.push({ id: c.id, part, prompt: c.prompt, expected: expectedText(c), chose: null, input: {}, score: { pass: false, toolOk: false, argsOk: false, why: message } });
      console.log(`${part.padEnd(9)} #${String(c.id).padStart(2)} ERROR ${message}`);
      if (error instanceof Anthropic.AuthenticationError) break; // a bad key fails every case the same way
    }
  }
}
if (PART !== "connector") await each("choice", cases, (c) => choiceOnly(tools, c, instructions));
if (PART !== "choice") await each("connector", cases.filter((c) => c.connector), (c) => connector(token, readOnly, c));

// --- Results ---
const stamp = new Date().toISOString().replace(/[:]/g, "").slice(0, 15);
mkdirSync("evals/results", { recursive: true });
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const table = (part: "choice" | "connector") => {
  const r = rows.filter((x) => x.part === part);
  if (!r.length) return "";
  const passed = r.filter((x) => x.score.pass).length;
  return [`## ${part === "choice" ? "Choice-only" : "Connector (read-only, really run)"}: ${passed} of ${r.length} passed`, "",
    `| # | Expected | Chose | Key args ok | ${part === "connector" ? "Ran | " : ""}Result | Why |`,
    `| --- | --- | --- | --- | ${part === "connector" ? "--- | " : ""}--- | --- |`,
    ...r.map((x) => `| ${x.id} | ${cell(x.expected)} | ${x.chose ?? "(no tool)"} | ${x.score.argsOk ? "yes" : "no"} | ${part === "connector" ? `${x.ran ?? ""} | ` : ""}${x.score.pass ? "PASS" : "FAIL"} | ${cell(x.score.why)}${x.note ? `; ${x.note}` : ""} |`), ""].join("\n");
};
const md = [`# Automated eval run, ${new Date().toISOString()}`, "", `Server: ${source}. Model: ${MODEL}. Tokens: ${usage.input} in, ${usage.output} out.`, "",
  "Screens and confirmations aren't checked here; the manual pass in evals/results.md checks them.", "", table("choice"), table("connector")].join("\n");
writeFileSync(`evals/results/automated-${stamp}.md`, md);
writeFileSync(`evals/results/automated-${stamp}.json`, JSON.stringify({ server: source, model: MODEL, usage, rows }, null, 2));
console.log(`\nTokens used: ${usage.input} in, ${usage.output} out.`);
console.log(`Results: evals/results/automated-${stamp}.md`);

// --- The gate (step 18): CI fails if tool choice drops below the threshold ---
if (CHECK_BASELINE) {
  const baseline = JSON.parse(readFileSync("evals/baseline.json", "utf8")) as { "tool-choice"?: ToolChoiceThreshold };
  const gate = checkToolChoice(rows.filter((r) => r.part === "choice").map((r) => r.score), baseline["tool-choice"]);
  console.log(`\n${gate.ok ? "Gate passed" : "Gate FAILED"}: ${gate.message}`);
  if (!gate.ok) process.exitCode = 1;
}
