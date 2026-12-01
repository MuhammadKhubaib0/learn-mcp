// Tiny MCP client helpers for tests. They call the Worker in-process, the same
// way a real client would over HTTP, in both protocol eras the server accepts.

import { exports } from "cloudflare:workers";
import { expect } from "vitest";

export const MODERN_VERSION = "2026-07-28";
export const LEGACY_VERSION = "2025-11-25";

const BASE_HEADERS = {
  // A real HTTP client always sends Host; this in-process fetch doesn't, and the
  // handler's DNS-rebinding protection rejects requests without one.
  host: "localhost",
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

async function post(headers: Record<string, string>, body: unknown): Promise<unknown> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: { ...BASE_HEADERS, ...headers },
    body: JSON.stringify(body),
  });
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
export function modernCall(id: number, method: string, params: Record<string, unknown> = {}) {
  return post(
    {
      "mcp-protocol-version": MODERN_VERSION,
      "mcp-method": method,
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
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
  );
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

export const greeting = (name: string) => `Hello, ${name}! Welcome to Stockroom's MCP server.`;
