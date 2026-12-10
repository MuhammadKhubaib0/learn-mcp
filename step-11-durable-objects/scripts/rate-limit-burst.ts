// Proves the write rate limit on the DEPLOYED server (step 11, README prompt 7).
//
// Why this script exists: Claude and ChatGPT run "parallel" tool calls one
// after another, 3 to 5 seconds apart, so at most about 15 land in any minute
// and the limit (20 a minute) never triggers from a chat. This sends 21 write
// calls at the SAME moment, as one signed-in person, and shows what comes back.
//
// What it does:
// 1. Starts a callback server on 127.0.0.1 (a loopback callback, which the
//    server allows: isTrustedRedirectUri in src/auth-options.ts), registers a
//    public OAuth client and opens the sign-in page in your browser. YOU sign
//    in and click Allow: this script never sees a password.
// 2. Exchanges the code for an access token, kept in memory only: never
//    printed, never written to disk.
// 3. Calls whoami (a read, not counted), then sends 21 add_to_draft calls at
//    once that set one product's quantity (default P003 to 25), so the draft
//    ends exactly as it was. Then calls view_draft (a read).
// 4. Prints each call's outcome, the rate-limit message exactly as the tool
//    returned it, and when each request was sent and answered.
//
// Run it from this step folder (nothing else needed, no env file):
//   node scripts/rate-limit-burst.ts
//   node scripts/rate-limit-burst.ts --product P003 --quantity 25 --calls 21
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => (args.includes(name) ? args[args.indexOf(name) + 1] ?? fallback : fallback);
const BASE = arg("--base", "https://learn-mcp-step-11.khubaibmuhammad464.workers.dev");
const PRODUCT = arg("--product", "P003");
const QUANTITY = Number(arg("--quantity", "25"));
const CALLS = Number(arg("--calls", "21"));
const RESOURCE = `${BASE}/mcp`;
const PROTOCOL = "2026-07-28";

if (!/^P\d{3,6}$/.test(PRODUCT) || !Number.isInteger(QUANTITY) || QUANTITY < 1 || !Number.isInteger(CALLS) || CALLS < 1 || CALLS > 50) {
  console.error("Usage: node scripts/rate-limit-burst.ts [--product P003] [--quantity 25] [--calls 21]");
  process.exit(1);
}

const b64url = (buf: Buffer) => buf.toString("base64url");

// 1. A one-shot callback server on a free loopback port.
const { port, code: codePromise } = await new Promise<{ port: number; code: Promise<string> }>((resolve) => {
  let deliver: (code: string) => void;
  let fail: (error: Error) => void;
  const code = new Promise<string>((ok, no) => { deliver = ok; fail = no; });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") { res.writeHead(404).end(); return; }
    const got = url.searchParams.get("code");
    const error = url.searchParams.get("error");
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
      .end(got ? "Signed in. You can close this tab and go back to the terminal." : `Sign-in failed: ${error ?? "no code"}`);
    server.close();
    if (got) deliver(got); else fail(new Error(`Sign-in failed: ${error ?? "no code"}`));
  });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    resolve({ port: typeof address === "object" && address ? address.port : 0, code });
  });
});
const REDIRECT = `http://127.0.0.1:${port}/callback`;

const register = await fetch(`${BASE}/api/auth/oauth2/register`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    client_name: "Stockroom rate-limit check",
    // A local program, not a website: Better Auth lets "native" clients (RFC 8252)
    // use an http loopback callback; "web" clients (the default) need https.
    application_type: "native",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none", // a public client: PKCE, no secret
    grant_types: ["authorization_code", "refresh_token"], // as Claude registers; the refresh token is ignored
    response_types: ["code"],
  }),
});
if (!register.ok) throw new Error(`Client registration failed: ${register.status} ${await register.text()}`);
const { client_id } = (await register.json()) as { client_id: string };

const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(16));
const authorize = `${BASE}/api/auth/oauth2/authorize?${new URLSearchParams({
  response_type: "code", client_id, redirect_uri: REDIRECT, scope: "openid offline_access",
  state, code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
})}`;
console.log("Opening the sign-in page in your browser. Sign in as the company to test, then click Allow.");
console.log(`If it doesn't open, paste this into your browser:\n${authorize}\n`);
// Windows: hand the URL to the default browser without a shell parsing the "&"s.
if (process.platform === "win32") spawn("rundll32", ["url.dll,FileProtocolHandler", authorize], { stdio: "ignore", detached: true }).unref();
else spawn(process.platform === "darwin" ? "open" : "xdg-open", [authorize], { stdio: "ignore", detached: true }).unref();

const code = await codePromise;

// 2. The token, in memory only.
const tokenResponse = await fetch(`${BASE}/api/auth/oauth2/token`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource: RESOURCE }),
});
const tokenBody = (await tokenResponse.json()) as { access_token?: string; error?: string };
if (!tokenResponse.ok || !tokenBody.access_token) throw new Error(`Token exchange failed: ${tokenResponse.status} ${tokenBody.error ?? ""}`);
const token = tokenBody.access_token;

interface ToolResult { isError?: boolean; content?: Array<{ type: string; text: string }>; structuredContent?: Record<string, unknown> }

// One tools/call, as a 2026-07-28 client sends it (the same shape as test/mcp-client.ts).
async function callTool(id: number, name: string, args: Record<string, unknown> = {}) {
  const sent = Date.now();
  const response = await fetch(RESOURCE, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL,
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id, method: "tools/call",
      params: { name, arguments: args, _meta: {
        "io.modelcontextprotocol/protocolVersion": PROTOCOL,
        "io.modelcontextprotocol/clientInfo": { name: "rate-limit-burst", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      } },
    }),
  });
  const text = await response.text();
  const answered = Date.now();
  const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "{}");
  const body = JSON.parse(json || "{}") as { result?: ToolResult; error?: { message: string } };
  return { id, status: response.status, sent, answered, result: body.result, error: body.error?.message };
}

const time = (ms: number) => new Date(ms).toISOString().slice(11, 23);

// 3. Who this token speaks for (a read: no slot taken).
const who = await callTool(1, "whoami");
const me = who.result?.structuredContent as { orgId?: string; company?: string; tier?: string } | undefined;
if (who.status !== 200 || !me?.orgId) throw new Error(`whoami failed: ${who.status} ${who.error ?? JSON.stringify(who.result)}`);
console.log(`Signed in for company ${me.orgId} (${me.company}, ${me.tier} tier).\n`);

console.log(`Sending ${CALLS} add_to_draft calls at once (${PRODUCT} to ${QUANTITY})...`);
const burst = await Promise.all(Array.from({ length: CALLS }, (_, i) =>
  callTool(100 + i, "add_to_draft", { items: [{ product_id: PRODUCT, quantity: QUANTITY }] })));

const sentSpread = Math.max(...burst.map((b) => b.sent)) - Math.min(...burst.map((b) => b.sent));
console.log(`All ${CALLS} requests were sent within ${sentSpread} ms of each other.\n`);
for (const b of burst.sort((x, y) => x.answered - y.answered)) {
  const text = b.result?.content?.[0]?.text ?? b.error ?? "";
  const outcome = b.status !== 200 ? `HTTP ${b.status}` : b.result?.isError ? (text.startsWith("Rate limit") ? "LIMITED" : "error") : "ok";
  console.log(`call ${String(b.id - 99).padStart(2)}  sent ${time(b.sent)}  answered ${time(b.answered)}  ${outcome}`);
}
const ok = burst.filter((b) => b.status === 200 && !b.result?.isError).length;
const limited = burst.filter((b) => b.result?.isError && b.result.content?.[0]?.text.startsWith("Rate limit"));
const other = burst.length - ok - limited.length;
console.log(`\nResult: ${ok} ok, ${limited.length} limited, ${other} other.`);
for (const l of limited) {
  console.log(`\nThe rate-limit result, exactly as the tool returned it (call ${l.id - 99}):`);
  console.log(JSON.stringify(l.result, null, 2));
  const wait = /retry_after_seconds: (\d+)/.exec(l.result!.content![0]!.text)?.[1];
  console.log(`retry_after_seconds: ${wait}`);
}
for (const b of burst.filter((x) => x.status !== 200 || (x.result?.isError && !x.result.content?.[0]?.text.startsWith("Rate limit")))) {
  console.log(`\nOther result (call ${b.id - 99}, HTTP ${b.status}): ${b.result?.content?.[0]?.text ?? b.error}`);
}

// 4. A read still works at the limit.
const view = await callTool(200, "view_draft");
const draft = (view.result?.structuredContent as { draft?: { lines: Array<{ product_id: string; quantity: number }> } | null } | undefined)?.draft;
console.log(`\nview_draft right after the burst: ${view.status === 200 && !view.result?.isError ? "ok" : `failed (${view.status})`}` +
  (draft ? `, ${PRODUCT} is ${draft.lines.find((l) => l.product_id === PRODUCT)?.quantity ?? "not in the draft"}` : ", no draft"));
