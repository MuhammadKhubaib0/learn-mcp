// The MCP Apps screens served as ui:// resources with the standard
// @modelcontextprotocol/ext-apps server helpers, so Claude, ChatGPT and any
// other MCP Apps host can render them.
//
// 1. A screen is static HTML, the same for every company and user: built from
//    widgets/ by `npm run build:widgets` into src/widgets.generated.ts. It holds
//    NO business data, so serving it can't leak anything. All data reaches a
//    screen through tool results, which the tools scope to the token's company.
// 2. A tool names its screen in _meta.ui.resourceUri (registerAppTool in
//    src/server.ts). Hosts without MCP Apps ignore it and show the tool's text.
// 3. No CSP domains are declared: the host's default blocks every other origin,
//    and the screens need none (everything is inlined, data comes via tools).
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { WIDGET_HTML_GZ } from "./widgets.generated";

type WidgetName = keyof typeof WIDGET_HTML_GZ;

// One ui:// URI per screen. Tools link to these; the path is ours to choose.
// Empty until README prompt 5 builds the four screens.
export const WIDGET_URIS = {} as const satisfies Record<WidgetName, string>;

// Each description says what the screen shows, when to pick it, and which screen
// to pick instead, so the model can tell them apart.
const DESCRIPTIONS: Record<WidgetName, { title: string; description: string }> = {};

/** One widget's HTML, unzipped (scripts/build-widgets.ts says why it is stored gzipped). */
async function widgetHtml(name: WidgetName): Promise<string> {
  const zipped = Uint8Array.from(atob(WIDGET_HTML_GZ[name]), (c) => c.charCodeAt(0));
  return new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

export function registerWidgets(server: McpServer): void {
  for (const name of Object.keys(WIDGET_URIS) as WidgetName[]) {
    const uri = WIDGET_URIS[name];
    const { title, description }: { title: string; description: string } = DESCRIPTIONS[name];
    registerAppResource(server, title, uri, { description }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await widgetHtml(name) }],
    }));
  }
}
