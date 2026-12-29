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
export const WIDGET_URIS = {
  "stock-table": "ui://stockroom/stock-table.html",
  "reorder-form": "ui://stockroom/reorder-form.html",
  "purchase-order": "ui://stockroom/purchase-order.html",
  "stock-dashboard": "ui://stockroom/stock-dashboard.html",
} as const satisfies Record<WidgetName, string>;

// Each description says what the screen shows, when to pick it, and which screen
// to pick instead, so the model can tell them apart.
const DESCRIPTIONS: Record<WidgetName, { title: string; description: string }> = {
  "stock-table": { title: "Stock table (screen)", description: "TABLE. Products line by line: stock, status, what is on order, reorder and target levels, with Next and Previous. Pick it to look products up. To choose what to buy, pick the reorder form. For totals only, pick the dashboard. Opened by list_stock." },
  "reorder-form": { title: "Reorder form (screen)", description: "FORM. What to buy now, by supplier, starting from the server's quantities. The user can change the packs and press a button that saves a purchase order. Pick it to decide or place an order. For an order that already exists, pick the purchase-order card. Opened by review_reorders." },
  "purchase-order": { title: "Purchase-order card (screen)", description: "CARD. One existing purchase order: its status, products, prices, total, note and what was received. Pick it when the user names an order. It changes nothing: approving and cancelling happen in the chat. Opened by get_purchase_order." },
  "stock-dashboard": { title: "Stock dashboard (screen)", description: "DASHBOARD. The whole stockroom in a few numbers: low, not counted, orders waiting and on the way, the five lowest products and, for managers, the stock value. Pick it for an overview. For every product, pick the stock table. Opened by get_stock_dashboard." },
};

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
