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
  "kpi-card": "ui://stockroom/kpi-card.html",
  "orders-table": "ui://stockroom/orders-table.html",
  "sales-chart": "ui://stockroom/sales-chart.html",
  "order-form": "ui://stockroom/order-form.html",
  "task-status": "ui://stockroom/task-status.html",
} as const satisfies Record<WidgetName, string>;

// Each description says what the screen shows, when to pick it, and which screen
// to pick instead, so the model can tell the five library widgets apart.
const DESCRIPTIONS: Record<WidgetName, { title: string; description: string }> = {
  hello: { title: "Who am I (screen)", description: "Shows the signed-in user, their company, role and tier. Not a dashboard widget. Opened by whoami." },
  "kpi-card": { title: "KPI card (screen)", description: "Shows one or a few headline numbers in a row, with a short table under them when it helps. Pick it when the answer is a single figure, a status, or a short list with its count, such as the average order value, what is in a draft, or which customers have stopped ordering. For a comparison over months, products or customers, pick the sales chart. For a full list of orders, pick the orders table." },
  "orders-table": { title: "Orders table (screen)", description: "TABLE. One page of the company's individual orders (order, date, customer, city, lines, units, total), with Next and Previous buttons that ask list_orders for the next page. Pick it when the user wants to see the orders themselves; for totals or trends pick the sales chart. Opened by list_orders." },
  "sales-chart": { title: "Sales chart (screen)", description: "CHART. A period's revenue, orders and average order, and a bar chart of revenue by month, product or customer, with a table view. Pick it to compare months, products or customers; for the individual orders pick the orders table. Display only. Opened by get_sales_summary." },
  "order-form": { title: "New order form (screen)", description: "FORM. Pick a customer, add products and quantities, see list prices and an estimated total, then press Create order, which calls create_order. Pick it when the user wants to enter a new order and choose the items themselves; it shows no sales figures. Opened by open_order_form." },
  "task-status": { title: "Sales report status (screen)", description: "REPORT. Where a sales report stands (being built, waiting for its size to be confirmed or for approval, published, or ended with a reason), then the finished report: revenue, orders, revenue by month and the top products and customers. Pick it for a report run that was started; for a quick look at sales pick the sales chart. Display only. Opened by get_report_status and generate_sales_report." },
};

export function registerWidgets(server: McpServer): void {
  for (const name of Object.keys(WIDGET_URIS) as WidgetName[]) {
    const uri = WIDGET_URIS[name];
    registerAppResource(server, DESCRIPTIONS[name].title, uri, { description: DESCRIPTIONS[name].description }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: WIDGET_HTML[name] }],
    }));
  }
}
