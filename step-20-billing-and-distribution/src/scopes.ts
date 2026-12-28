// OAuth scopes per MCP method and tool (step 16, risk R3 in SECURITY.md).
//
// Plan (why it looks like this):
// 1. Three scopes for what a CLIENT may do on a person's behalf:
//      stockroom:read  - the read tools, resources, prompts, task and event reads;
//      stockroom:write - the write tools, task answers and cancels, event subscriptions;
//      stockroom:admin - the admin-only tools, needed IN ADDITION to stockroom:write.
//    The scope never replaces the role: what the PERSON may do is still checked in
//    D1 on every request (src/tenant.ts) and inside each admin tool. Both must pass.
// 2. One gate, run in src/index.ts right after Better Auth has verified the token
//    (signature, issuer, audience, expiry) and before any MCP handler runs.
//    The MCP SDK's own requireScopes DOES work behind agents' createMcpHandler
//    (test/scopes.test.ts test 9 shows a guarded tool refused with 403), but it
//    only covers tools, resources and prompts: not tasks/*, events/* or other
//    methods. It has no report mode, nothing for an unmapped tool, no body cap,
//    and its challenge here carries no resource_metadata. So this one gate does
//    all of it, in one place, before anything runs.
// 3. Fail closed: a method or tool missing from the map below is refused in
//    enforce mode, and logged as scope_missing in report mode. A new tool can't
//    slip through unmapped, and a test checks the map against tools/list.
// 4. The body is read from a COPY, capped at MAX_MCP_BODY_BYTES first, so an
//    oversized request is refused (413) before anything parses it.
// 5. Two modes (SCOPE_ENFORCEMENT, a plain setting in cloudflare.config.ts):
//      "report"  - a missing scope is logged (names only) and the call runs. Used
//                  first, because tokens issued before the scopes existed don't
//                  carry them, and Claude and ChatGPT must reconnect to get them;
//      "enforce" - a missing scope gets 403 with WWW-Authenticate
//                  error="insufficient_scope" and the scope needed, so the client
//                  can ask for it (Better Auth builds that answer from the thrown
//                  createInsufficientScopeError).
//    Anything else is treated as "enforce": a typo never turns the gate off.

import { createInsufficientScopeError } from "better-auth/oauth2";
import { RESOURCES_DIRECTORY_READ_METHOD, SKILLS_GET_METHOD, SKILLS_LIST_METHOD } from "@modelcontextprotocol/core/ext/skills";

export const SCOPE_READ = "stockroom:read";
export const SCOPE_WRITE = "stockroom:write";
export const SCOPE_ADMIN = "stockroom:admin";
/** The scopes this server's resource uses, in the order they're advertised. */
export const RESOURCE_SCOPES = [SCOPE_READ, SCOPE_WRITE, SCOPE_ADMIN] as const;

/** The largest /mcp request body accepted. A 64,000-character CSV import is the biggest legitimate one. */
export const MAX_MCP_BODY_BYTES = 512 * 1024;

const READ = [SCOPE_READ] as const;
const WRITE = [SCOPE_WRITE] as const;
const ADMIN = [SCOPE_WRITE, SCOPE_ADMIN] as const;

/** Every tool and the scopes it needs. A tool missing here is refused (fail closed). */
export const TOOL_SCOPES: Readonly<Record<string, readonly string[]>> = {
  // Read
  whoami: READ,
  describe_schema: READ,
  answer_business_question: READ,
  compare_designs: READ,
  list_orders: READ,
  get_sales_summary: READ,
  search_sales_policy: READ,
  find_products: READ,
  open_order_form: READ,
  list_company_members: READ,
  list_my_companies: READ,
  get_company_settings: READ,
  view_draft: READ,
  get_import_status: READ,
  get_report_status: READ,
  list_recent_events: READ,
  get_my_plan: READ,
  // Write
  create_order: WRITE,
  add_to_draft: WRITE,
  clear_draft: WRITE,
  submit_draft: WRITE,
  start_sales_report: WRITE,
  generate_sales_report: WRITE,
  // Admin (also checked against the role in D1 inside each tool)
  update_company_settings: ADMIN,
  update_company_playbook: ADMIN,
  invite_member: ADMIN,
  remove_member: ADMIN,
  add_policy_document: ADMIN,
  bulk_import_orders: ADMIN,
  approve_report: ADMIN,
  upgrade_plan: ADMIN,
  // Read-only, but admins only (the role is checked in D1 too): read + admin.
  get_audit_log: [SCOPE_READ, SCOPE_ADMIN],
};

/** The admin-only tools: each also refuses a caller whose role in D1 isn't admin. */
export const ADMIN_TOOLS = Object.entries(TOOL_SCOPES).filter(([, s]) => s.includes(SCOPE_ADMIN)).map(([t]) => t);

/**
 * Every MCP method and the scopes it needs. [] = discovery or plumbing, open to
 * any valid token. tools/call is decided per tool (TOOL_SCOPES). A method
 * missing here is refused (fail closed).
 */
export const METHOD_SCOPES: Readonly<Record<string, readonly string[]>> = {
  // Discovery and plumbing: what the server offers, no business data.
  "initialize": [],
  "server/discover": [],
  "ping": [],
  "tools/list": [],
  "resources/list": [],
  "resources/templates/list": [],
  "prompts/list": [],
  // Reads
  "resources/read": READ,
  "prompts/get": READ,
  "completion/complete": READ,
  "subscriptions/listen": READ,
  "tasks/get": READ,
  "events/list": READ,
  "events/poll": READ,
  // The Skills extension (step 10), registered by the SDK's SkillsExtension.
  // Its own constants, so a renamed method can't fall out of the map unnoticed.
  [SKILLS_LIST_METHOD]: READ,
  [SKILLS_GET_METHOD]: READ,
  [RESOURCES_DIRECTORY_READ_METHOD]: READ,
  // Writes
  "tasks/update": WRITE,
  "tasks/cancel": WRITE,
  "events/subscribe": WRITE,
  "events/unsubscribe": WRITE,
};

export type ScopeMode = "report" | "enforce";
export function scopeMode(setting: unknown): ScopeMode {
  return setting === "report" ? "report" : "enforce";
}

/** What one JSON-RPC message needs: its scopes, or "unmapped" (fail closed). */
export type Need = { method: string; tool?: string; scopes: readonly string[] } | { method: string; tool?: string; unmapped: true };

/** The scopes one JSON-RPC message needs. Notifications and responses (no id+method pair) need none. */
export function scopesFor(message: unknown): Need | null {
  if (typeof message !== "object" || message === null) return null;
  const m = message as { method?: unknown; params?: { name?: unknown } };
  if (typeof m.method !== "string") return null; // a response to the server, or not JSON-RPC: nothing runs
  if (m.method.startsWith("notifications/")) return null; // one-way, runs no tool
  if (m.method === "tools/call") {
    const tool = typeof m.params?.name === "string" ? m.params.name : "";
    const scopes = TOOL_SCOPES[tool];
    return scopes ? { method: m.method, tool, scopes } : { method: m.method, tool, unmapped: true };
  }
  const scopes = METHOD_SCOPES[m.method];
  return scopes ? { method: m.method, scopes } : { method: m.method, unmapped: true };
}

/** Reads at most `limit` bytes of a body; null if it's longer. */
async function readCapped(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return "";
  const reader = request.clone().body!.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

const jsonRpcError = (status: number, code: number, message: string) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * The gate. Returns a Response to send instead of running the request (an
 * oversized body, or an unmapped method in enforce mode), throws Better Auth's
 * insufficient-scope error for a missing scope in enforce mode, or returns
 * undefined to let the request run.
 */
export async function checkScopes(
  request: Request,
  grantedScopes: readonly string[],
  mode: ScopeMode,
  logFields: Record<string, unknown>,
): Promise<Response | undefined> {
  if (request.method !== "POST") return undefined; // GET/DELETE/OPTIONS carry no method and run no tool
  const text = await readCapped(request, MAX_MCP_BODY_BYTES);
  if (text === null) {
    console.log(JSON.stringify({ event: "mcp_body_too_large", ...logFields, limit: MAX_MCP_BODY_BYTES }));
    return jsonRpcError(413, -32600, `The request is larger than ${MAX_MCP_BODY_BYTES} bytes, so it was not run.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined; // the MCP handler answers a parse error, and runs nothing
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  const granted = new Set(grantedScopes);
  for (const message of messages) {
    const need = scopesFor(message);
    if (!need) continue;
    if ("unmapped" in need) {
      console.log(JSON.stringify({ event: "scope_missing", ...logFields, method: need.method, tool: need.tool, reason: "unmapped", mode }));
      if (mode === "enforce") return jsonRpcError(403, -32003, "Not allowed (403): this method or tool isn't permitted on this server.");
      continue;
    }
    const missing = need.scopes.filter((s) => !granted.has(s));
    if (missing.length === 0) continue;
    console.log(JSON.stringify({ event: "scope_missing", ...logFields, method: need.method, tool: need.tool, missing, mode }));
    if (mode === "enforce") throw createInsufficientScopeError(missing);
  }
  return undefined;
}
