// Connects a widget to its host with the STANDARD MCP Apps API only
// (@modelcontextprotocol/ext-apps), so the same widget works in Claude, ChatGPT
// and any other host that implements MCP Apps. No window.openai, nothing
// host-specific.
//
// What the widget gets, and from where:
// - The result of the tool that opened it (ontoolresult): a standard MCP
//   CallToolResult. We draw from structuredContent; the text summary next to it
//   is what a host WITHOUT widgets shows instead.
// - The host's theme and colours (useHostStyles), so it looks native in light
//   and dark mode.
// It never fetches anything itself: the sandbox blocks other origins, and all
// data comes through tool results, already scoped to the signed-in company.
import { useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";

type CallToolResult = Parameters<NonNullable<App["ontoolresult"]>>[0];

export type ToolResultState<T> =
  | { status: "connecting" } // waiting for the host
  | { status: "waiting" } // connected, the tool's result hasn't arrived yet
  | { status: "ready"; data: T; text: string }
  | { status: "error"; message: string }; // the tool failed, or the host connection did

export function useToolResult<T>(name: string): { app: App | null; state: ToolResultState<T> } {
  const [result, setResult] = useState<ToolResultState<T> | null>(null);
  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "0.10.0" },
    capabilities: {},
    // Handlers go on BEFORE the app connects, or the first result can be missed.
    onAppCreated: (created) => {
      created.ontoolresult = (r: CallToolResult) => setResult(fromResult<T>(r));
    },
  });
  useHostStyles(app, app?.getHostContext());

  if (error) return { app, state: { status: "error", message: `Couldn't connect to the chat app: ${error.message}` } };
  if (result) return { app, state: result };
  return { app, state: isConnected ? { status: "waiting" } : { status: "connecting" } };
}

function fromResult<T>(r: CallToolResult): ToolResultState<T> {
  const text = r.content?.find((c) => c.type === "text")?.text ?? "";
  // A failed tool keeps its plain message; the widget shows it, never a blank box.
  if (r.isError) return { status: "error", message: text || "The tool failed." };
  if (!r.structuredContent) return { status: "error", message: text || "The tool returned no data for this screen." };
  return { status: "ready", data: r.structuredContent as T, text };
}
