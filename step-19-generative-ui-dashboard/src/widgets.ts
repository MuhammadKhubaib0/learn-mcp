// The MCP Apps screens (step 09), served as ui:// resources with the standard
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
import { WIDGET_HTML } from "./widgets.generated";

type WidgetName = keyof typeof WIDGET_HTML;

// One ui:// URI per screen. Tools link to these; the path is ours to choose.
export const WIDGET_URIS = {
  hello: "ui://stockroom/hello.html",
  "orders-table": "ui://stockroom/orders-table.html",
  "sales-chart": "ui://stockroom/sales-chart.html",
  "order-form": "ui://stockroom/order-form.html",
  "task-status": "ui://stockroom/task-status.html",
} as const satisfies Record<WidgetName, string>;

const DESCRIPTIONS: Record<WidgetName, { title: string; description: string }> = {
  hello: { title: "Who am I (screen)", description: "Shows the signed-in user, their company, role and tier. Opened by whoami." },
  "orders-table": { title: "Orders table (screen)", description: "One page of the company's individual orders as a table (order, date, customer, city, lines, units, total), with Next and Previous buttons that ask list_orders for the next page. Opened by list_orders." },
  "sales-chart": { title: "Sales chart (screen)", description: "A period's revenue, orders and average order, and a bar chart of revenue by month, product or customer, with a table view. Display only. Opened by get_sales_summary." },
  "order-form": { title: "New order form (screen)", description: "A new-order form: pick a customer, add products and quantities, see list prices and an estimated total, then press Create order, which calls create_order. Opened by open_order_form." },
  "task-status": { title: "Sales report status (screen)", description: "Where a sales report stands (being built, waiting for its size to be confirmed or for approval, published, or ended with a reason), then the finished report: revenue, orders, revenue by month and the top products and customers. Display only. Opened by get_report_status and generate_sales_report." },
};

export function registerWidgets(server: McpServer): void {
  for (const name of Object.keys(WIDGET_URIS) as WidgetName[]) {
    const uri = WIDGET_URIS[name];
    registerAppResource(server, DESCRIPTIONS[name].title, uri, { description: DESCRIPTIONS[name].description }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: WIDGET_HTML[name] }],
    }));
  }
}
