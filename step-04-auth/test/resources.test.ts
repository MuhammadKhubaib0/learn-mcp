// Notes as resources, through the real /mcp endpoint.
//
// Why: resources are what the app or user attaches, so these tests check what a
// client sees: the note://{id} template, a fresh note in resources/list, its
// text from resources/read, the spec's -32602 for a missing note, tool results
// that link to the resource, and how list-changed notifications are wired.

import { exports } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it, vi } from "vitest";
import { toAuthInfo } from "../src/identity";
import { createServer } from "../src/server";
import { type Fetch, MODERN_VERSION, type ToolResult, bearer, callTool, modernCall, savedNoteId } from "./mcp-client";

type RpcBody = { result?: Record<string, unknown>; error?: { code: number; message: string } };

async function rpc(method: string, params: Record<string, unknown> = {}): Promise<RpcBody> {
  return (await modernCall(1, method, params)) as RpcBody;
}

async function createTestNote(account: string, body = "Wants a price list on Friday.") {
  return savedNoteId(await callTool("create_note", { account, body, kind: "follow_up" }));
}

describe("note resources", () => {
  it("publish one template, note://{id}", async () => {
    const { result } = await rpc("resources/templates/list");
    expect(result!.resourceTemplates).toEqual([
      expect.objectContaining({ uriTemplate: "note://{id}", name: "note", mimeType: "text/plain" }),
    ]);
  });

  it("list a new note with a readable title, its preview and its date", async () => {
    const id = await createTestNote("Resource List Co");
    const { result } = await rpc("resources/list");
    const resources = result!.resources as Record<string, unknown>[];
    const listed = resources.find((r) => r.uri === `note://${id}`);
    expect(listed).toMatchObject({
      name: id,
      title: expect.stringMatching(/^Resource List Co · follow_up · \d{4}-\d{2}-\d{2}$/),
      description: "Wants a price list on Friday.",
      mimeType: "text/plain",
      annotations: { lastModified: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
    });
  });

  it("return the full note text from resources/read", async () => {
    const id = await createTestNote("Resource Read Co", "Called Ali. Price list by Friday, email only.");
    const { result } = await rpc("resources/read", { uri: `note://${id}` });
    expect(result!.contents).toEqual([
      {
        uri: `note://${id}`,
        mimeType: "text/plain",
        text: expect.stringContaining("Account: Resource Read Co"),
      },
    ]);
    const text = (result!.contents as { text: string }[])[0]!.text;
    expect(text).toContain("Kind: follow_up");
    expect(text.endsWith("Called Ali. Price list by Friday, email only.")).toBe(true);
  });

  it("answer -32602 with a next step for a missing or malformed note, never empty contents", async () => {
    const missing = await rpc("resources/read", { uri: "note://n_000000000_00000000" });
    expect(missing.result).toBeUndefined();
    expect(missing.error).toMatchObject({ code: -32602, message: expect.stringContaining("may have been deleted") });

    const malformed = await rpc("resources/read", { uri: "note://not-a-note" });
    expect(malformed.error).toMatchObject({ code: -32602, message: expect.stringContaining("resources/list") });
  });

  it("disappear from the list once the note is deleted", async () => {
    const id = await createTestNote("Resource Delete Co");
    await callTool("delete_note", { id });
    const { result } = await rpc("resources/list");
    expect((result!.resources as { uri: string }[]).map((r) => r.uri)).not.toContain(`note://${id}`);
  });
});

describe("tool results link to the note resource", () => {
  it("create_note and get_note include a resource_link to note://{id}", async () => {
    const created = await callTool("create_note", { account: "Link Co", body: "Linked." });
    const id = savedNoteId(created);
    const link = { type: "resource_link", uri: `note://${id}`, name: id, mimeType: "text/plain" };
    expect(created.content).toContainEqual(expect.objectContaining(link));

    const read = await callTool("get_note", { id });
    expect(read.content).toContainEqual(expect.objectContaining(link));
  });
});

// What we can prove about list-changed notifications on Workers:
// - a client CAN open a subscriptions/listen stream and gets it acknowledged;
// - create_note and delete_note call onNotesChanged exactly when the list really
//   changed (checked with a spy on a throwaway server).
// What we can't: delivery from a create_note request into another request's
// listen stream. The Workers runtime blocks I/O across requests (see index.ts),
// so that needs a shared bus in a Durable Object (step 11).
describe("resources list-changed notification", () => {
  async function openListenStream() {
    const response = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        host: "localhost",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MODERN_VERSION,
        "mcp-method": "subscriptions/listen",
        ...(await bearer()),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "subscriptions/listen",
        params: {
          notifications: { resourcesListChanged: true },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
            "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    expect(response.status).toBe(200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let seen = "";
    // Read the stream until `method` shows up, or give up after a few seconds.
    async function waitFor(method: string): Promise<string> {
      const deadline = Date.now() + 5_000;
      while (!seen.includes(method) && Date.now() < deadline) {
        const { value, done } = await Promise.race([
          reader.read(),
          new Promise<{ value: undefined; done: true }>((r) => setTimeout(() => r({ value: undefined, done: true }), 1_000)),
        ]);
        if (value) seen += value;
        if (done && !value && Date.now() >= deadline) break;
      }
      return seen;
    }
    return { waitFor, close: () => reader.cancel() };
  }

  it("lets a client open a listen stream for resource list changes", async () => {
    const stream = await openListenStream();
    try {
      expect(await stream.waitFor("notifications/subscriptions/acknowledged")).toContain(
        "notifications/subscriptions/acknowledged",
      );
    } finally {
      await stream.close();
    }
  });

  it("calls onNotesChanged after a real create or delete, and never after a failed one", async () => {
    const onNotesChanged = vi.fn();
    const spyHandler = createMcpHandler(() => createServer({ onNotesChanged }));
    // This throwaway server isn't behind requireMcpAuth, so hand it a caller
    // the same way src/index.ts does: a verified identity as this request's authInfo.
    const caller = { userId: "spy-user", orgId: "spy-org", role: "admin" as const, clientId: "spy-client" };
    const authInfo = toAuthInfo(caller, "spy-token", {}, "http://localhost:8787/mcp");
    const spyFetch: Fetch = (request) => spyHandler.fetch(request, { authInfo });
    const call = async (name: string, args: Record<string, unknown>) =>
      ((await modernCall(1, "tools/call", { name, arguments: args }, spyFetch)) as { result: ToolResult }).result;

    const id = savedNoteId(await call("create_note", { account: "Spy Co", body: "Counted." }));
    expect(onNotesChanged).toHaveBeenCalledTimes(1);

    await call("create_note", { account: "Spy Co", body: "   " }); // rejected by the schema
    await call("get_note", { id }); // a read changes nothing
    await call("delete_note", { id: "n_000000000_00000000" }); // nothing to delete
    expect(onNotesChanged).toHaveBeenCalledTimes(1);

    await call("delete_note", { id });
    expect(onNotesChanged).toHaveBeenCalledTimes(2);
  });
});
