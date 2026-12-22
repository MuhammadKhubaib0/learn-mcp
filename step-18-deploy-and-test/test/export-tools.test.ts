// What a client sees from THIS build, for the CI eval gate (step 18, prompt 4).
// Offline: no database, no sign-in, no network.
//
// It connects an MCP client to createServer() in memory and asks tools/list,
// so the export is the real wire answer (JSON Schema inputs, annotations),
// not a copy kept by hand. The test runs inside the Workers runtime, which
// can't write files, so it hands the export to Vitest as task meta;
// scripts/export-tools.ts runs this file and writes evals/tools.json from it.
// In test:offline it also checks the export is complete and usable.
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { TOOLS_EXPORT_VERSION, type ToolsExport, parseToolsExport } from "../scripts/eval-gate";
import { SERVER_INSTRUCTIONS, createServer } from "../src/server";

export const EXPORT_META_KEY = "toolsExport";

async function exportTools(): Promise<ToolsExport> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  const client = new Client({ name: "stockroom-tools-export", version: "1.0.0" });
  await client.connect(clientSide);
  try {
    const { tools } = await client.listTools();
    const server = client.getServerVersion();
    return {
      version: TOOLS_EXPORT_VERSION,
      server: { name: server?.name ?? "", version: server?.version ?? "" },
      instructions: client.getInstructions() ?? "",
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        inputSchema: t.inputSchema as Record<string, unknown>,
        ...(t.annotations ? { annotations: t.annotations } : {}),
      })),
    };
  } finally {
    await client.close();
  }
}

describe("the tools export for the CI eval gate (offline)", () => {
  it("exports every tool the server lists, with the server instructions, in a usable form", async ({ task }) => {
    const exported = await exportTools();
    // The same checks the gate runs on evals/tools.json.
    expect(() => parseToolsExport(exported)).not.toThrow();
    expect(exported.tools).toHaveLength(30);
    expect(exported.instructions).toBe(SERVER_INSTRUCTIONS);
    expect(exported.server.name).toBe("learn-mcp-step-18");
    // Real wire answers: JSON Schema with properties, and the annotations.
    const listOrders = exported.tools.find((t) => t.name === "list_orders")!;
    expect(listOrders.inputSchema).toMatchObject({ type: "object", properties: expect.any(Object) });
    expect(listOrders.annotations?.readOnlyHint).toBe(true);
    // Hand it to scripts/export-tools.ts (the runtime can't write files).
    (task.meta as Record<string, unknown>)[EXPORT_META_KEY] = exported;
  });
});
