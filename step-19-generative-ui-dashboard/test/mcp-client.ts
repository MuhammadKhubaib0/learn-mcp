// Tiny MCP client helpers for tests. They call the Worker in-process, the same
// way a real client would over HTTP, in both protocol eras the server accepts.
// /mcp needs an access token from step 04 on, so every call carries one: by
// default the test file's own signed-in user (test/oauth.ts), or a token the
// test passes in to act as someone else.

import { AsyncLocalStorage } from "node:async_hooks";
import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { defaultConnection } from "./oauth";

export const MODERN_VERSION = "2026-07-28";
export const LEGACY_VERSION = "2025-11-25";

const BASE_HEADERS = {
  // A real HTTP client always sends Host; this in-process fetch doesn't, and the
  // handler's DNS-rebinding protection rejects requests without one.
  host: "localhost",
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

// Anything that answers a Request: the real Worker by default, or a test's own
// handler (test/bad-tool.test.ts uses one for a throwaway server).
export type Fetch = (request: Request) => Promise<Response>;
const workerFetch: Fetch = (request) => exports.default!.fetch(request);

// The token to send: the one a test chose with asUser(), or the default user's.
// Each asUser() call keeps its token in its own async context, not a shared
// variable. A shared one leaked between overlapping calls: a timed-out attempt
// still running in the background put back a stale token, and the retry's call
// went out as another user (step 18, NOTES.md; test/mcp-client.test.ts).
const tokenScope = new AsyncLocalStorage<string>();
export function asUser<T>(token: string, run: () => Promise<T>): Promise<T> {
  return tokenScope.run(token, run);
}

export async function bearer(): Promise<Record<string, string>> {
  return { authorization: `Bearer ${tokenScope.getStore() ?? (await defaultConnection()).accessToken}` };
}

async function post(headers: Record<string, string>, body: unknown, fetch: Fetch = workerFetch): Promise<unknown> {
  const response = await fetch(new Request("http://localhost/mcp", {
    method: "POST",
    headers: { ...BASE_HEADERS, ...(await bearer()), ...headers },
    body: JSON.stringify(body),
  }));
  const text = await response.text();
  // Include the body in the failure message, so a rejection explains itself.
  expect(response.status, text).toBe(200);
  // The server may answer with plain JSON or a one-event SSE stream; accept both.
  const json = text.trimStart().startsWith("{")
    ? text
    : (text.split("\n").find((line) => line.startsWith("data:"))?.slice(5) ?? "");
  // Tests check the shape with toMatchObject, so callers don't need a type here.
  return JSON.parse(json);
}

// 2026-07-28: no handshake; every request carries a _meta envelope and
// Mcp-Method (plus Mcp-Name for tools/call) headers.
export function modernCall(id: number, method: string, params: Record<string, unknown> = {}, fetch?: Fetch) {
  return post(
    {
      "mcp-protocol-version": MODERN_VERSION,
      "mcp-method": method,
      // Mcp-Name repeats the target from the body: the tool or prompt name, or
      // the resource URI for resources/read. The server rejects a mismatch.
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      ...(typeof params.uri === "string" ? { "mcp-name": params.uri } : {}),
      // Tasks (step 14): tasks/get, tasks/update and tasks/cancel name the task.
      ...(typeof params.taskId === "string" ? { "mcp-name": params.taskId } : {}),
    },
    {
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    },
    fetch,
  );
}

// The Tasks extension's per-request capability (step 14).
export const TASKS_CAPS = { extensions: { "io.modelcontextprotocol/tasks": {} } };

/**
 * A 2026-07-28 request with the client capabilities the test chooses (for
 * example TASKS_CAPS), answered as { status, body } WITHOUT asserting 200, so a
 * test can check an error answer exactly. Same headers as modernCall.
 */
export async function modernRaw(
  id: number, method: string, params: Record<string, unknown> = {}, clientCapabilities: Record<string, unknown> = {},
): Promise<{ status: number; body: { result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } } }> {
  const name = typeof params.name === "string" ? params.name : typeof params.taskId === "string" ? params.taskId : undefined;
  const response = await workerFetch(new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      ...BASE_HEADERS, ...(await bearer()),
      "mcp-protocol-version": MODERN_VERSION, "mcp-method": method, ...(name ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id, method,
      params: { ...params, _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.0" },
        "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
      } },
    }),
  }));
  const text = await response.text();
  const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((line) => line.startsWith("data:"))?.slice(5) ?? "");
  return { status: response.status, body: JSON.parse(json) };
}

// 2025 era: what older clients send, starting with an initialize handshake.
export function legacyInitialize(id: number) {
  return post(
    {},
    {
      jsonrpc: "2.0",
      id,
      method: "initialize",
      params: {
        protocolVersion: LEGACY_VERSION,
        capabilities: {},
        clientInfo: { name: "vitest-legacy", version: "0.0.0" },
      },
    },
  );
}

export function legacyCall(id: number, method: string, params: Record<string, unknown> = {}) {
  return post({ "mcp-protocol-version": LEGACY_VERSION }, { jsonrpc: "2.0", id, method, params });
}

// The parts of a tools/call result the tests read.
export interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  // Tests check its shape with toMatchObject, so the exact type isn't needed here.
  structuredContent?: Record<string, unknown>;
}

// Call one tool on a 2026-07-28 client and return its result.
export async function callTool(name: string, args: Record<string, unknown> = {}, id = 1): Promise<ToolResult> {
  const body = (await modernCall(id, "tools/call", { name, arguments: args })) as { result?: ToolResult };
  // A JSON-RPC error has no result; fail with the whole body so the cause is visible.
  expect(body.result, JSON.stringify(body)).toBeDefined();
  return body.result!;
}

/**
 * Step 16: a tools/call for the confirmed tools (src/confirm.ts), done the way
 * a client without elicitation must: call, and when the answer asks for the
 * person's confirmation, call again with the confirmation_token it returned
 * (and confirm_text for the typed ones), as if the person had agreed. When no
 * confirmation is asked for (a role refusal, a bad input, nothing to delete),
 * the first answer is returned unchanged. Assertions stay the same as before.
 */
export async function callConfirmed(name: string, args: Record<string, unknown> = {}, id = 1): Promise<ToolResult> {
  const first = await callTool(name, args, id);
  const text = first.content?.[0]?.text ?? "";
  const token = text.match(/confirmation_token: (\S+)/)?.[1];
  if (!first.isError || !token) return first;
  const typed = text.match(/confirm_text set to what they type \((?:the email )?([^)\s]+)\)/)?.[1];
  return callTool(name, { ...args, confirmation_token: token, ...(typed ? { confirm_text: typed } : {}) }, id + 1);
}
