// The deliberately bad "save" tool, side by side with create_note.
//
// Why: bad-vs-good.md claims the bad design lets wrong calls through and leaves
// the model stuck. These tests prove each claim on real calls. The bad tool runs
// on a throwaway server built here, because the live server never registers it.

import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { describe, expect, it } from "vitest";
import { registerBadSaveTool } from "../src/bad-tool";
import { type Fetch, type ToolResult, callTool, modernCall } from "./mcp-client";

const badHandler = createMcpHandler(() => {
  const server = new McpServer({ name: "bad-design-demo", version: "0.0.0" });
  registerBadSaveTool(server);
  return server;
});
// The stateless handler never uses the execution context here, so a stub is enough.
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const badFetch: Fetch = (request) => badHandler(request, env, ctx);

async function callBad(args: Record<string, unknown>): Promise<ToolResult> {
  const body = (await modernCall(1, "tools/call", { name: "save", arguments: args }, badFetch)) as {
    result: ToolResult;
  };
  return body.result;
}

describe("the bad save tool", () => {
  it("tells the model nothing about when to use it or what it changes", async () => {
    const body = (await modernCall(1, "tools/list", {}, badFetch)) as {
      result: { tools: Record<string, unknown>[] };
    };
    const tool = body.result.tools[0]!;
    expect(tool.name).toBe("save");
    expect(tool.description).toBeUndefined();
    expect(tool.title).toBeUndefined();
    expect(tool.annotations).toBeUndefined();
  });

  it("accepts input the good tool rejects", async () => {
    // Empty text, and `info` holding an object the tool will silently ignore.
    expect((await callBad({ text: "" })).isError).toBeFalsy();
    expect((await callBad({ text: "Price list", info: { account: "Karachi Foods", due: "Friday" } })).isError).toBeFalsy();

    expect((await callTool("create_note", { account: "Karachi Foods", body: "" })).isError).toBe(true);
    expect(
      (await callTool("create_note", { account: "Karachi Foods", body: "Price list", info: { due: "Friday" } })).isError,
    ).toBe(true);
  });

  it("returns a bare ok, with no ID the model could use next", async () => {
    const bad = await callBad({ text: "Called Ali." });
    expect(bad.content).toEqual([{ type: "text", text: "ok" }]);
    expect(bad.structuredContent).toBeUndefined();

    const good = await callTool("create_note", { account: "Karachi Foods", body: "Called Ali." });
    expect(good.content[0]!.text).toMatch(/Saved note n_/);
    expect(good.structuredContent).toMatchObject({ note: { id: expect.stringMatching(/^n_/) } });
  });

  it("is not on the live server", async () => {
    const body = (await modernCall(1, "tools/list")) as { result: { tools: { name: string }[] } };
    expect(body.result.tools.map((t) => t.name)).not.toContain("save");
  });
});
