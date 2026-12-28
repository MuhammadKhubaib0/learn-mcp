// Step 09: the MCP Apps screens. Checks the pipeline end to end on the server
// side: each built widget is served as a ui:// resource with the MCP Apps MIME
// type, its tool links to it, a screen holds no company data (it is the same
// HTML for everyone), and the tool still answers in text for hosts without
// screens. Runs in the Workers runtime.
import { describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, modernCall } from "./mcp-client";
import { signUpAndConnect } from "./oauth";

const HELLO = "ui://stockroom/hello.html";
const ORDERS_TABLE = "ui://stockroom/orders-table.html";
const SALES_CHART = "ui://stockroom/sales-chart.html";
const ORDER_FORM = "ui://stockroom/order-form.html";
const KPI_CARD = "ui://stockroom/kpi-card.html"; // step 19
const PLAN_CARD = "ui://stockroom/plan-card.html"; // step 20
// Each screen and the tool that opens it.
const SCREENS: Array<[tool: string, uri: string]> = [
  ["whoami", HELLO],
  ["list_orders", ORDERS_TABLE],
  ["get_sales_summary", SALES_CHART],
  ["open_order_form", ORDER_FORM],
  ["answer_business_question", KPI_CARD],
  ["view_draft", KPI_CARD],
  ["get_import_status", KPI_CARD],
  ["get_my_plan", PLAN_CARD], // step 20
];
// Every screen the server serves, once each.
const SERVED = [HELLO, ORDERS_TABLE, SALES_CHART, ORDER_FORM, KPI_CARD, PLAN_CARD, "ui://stockroom/task-status.html"];
const MCP_APP_MIME = "text/html;profile=mcp-app";
// Anything loaded from another origin: the sandbox would block it.
const EXTERNAL = /<(script|link|img|iframe)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i;

interface ListedTool { name: string; _meta?: Record<string, unknown> & { ui?: { resourceUri?: string } } }
interface ReadResult { result: { contents: Array<{ uri: string; mimeType: string; text: string }> } }

describe("MCP Apps screens (step 09)", { retry: LIVE_RETRY }, () => {
  it("each screen's tool names it in _meta.ui.resourceUri (and the older ui/resourceUri key)", async () => {
    const listed = (await modernCall(1, "tools/list")) as { result: { tools: ListedTool[] } };
    for (const [name, uri] of SCREENS) {
      const tool = listed.result.tools.find((t) => t.name === name);
      expect(tool?._meta?.ui?.resourceUri, name).toBe(uri);
      // ext-apps also writes the deprecated flat key, for hosts that still read it.
      expect(tool?._meta?.["ui/resourceUri"], name).toBe(uri);
    }
  });

  // Prompt 6: the model picks a screen only from these descriptions, so each one
  // names the neighbour to pick instead. A later edit that drops a hand-off fails here.
  it("each description sends the model to the right neighbour (table, chart, form or text)", async () => {
    const listed = (await modernCall(1, "tools/list")) as { result: { tools: Array<{ name: string; description?: string }> } };
    const about = (name: string) => listed.result.tools.find((t) => t.name === name)?.description ?? "";
    const handOffs: Array<[tool: string, mentions: string[]]> = [
      ["list_orders", ["get_sales_summary", "open_order_form", "create_order"]],
      ["get_sales_summary", ["list_orders", "answer_business_question", "chart"]],
      ["answer_business_question", ["get_sales_summary", "list_orders", "KPI card"]],
      ["open_order_form", ["create_order"]],
      ["create_order", ["open_order_form"]],
    ];
    for (const [tool, mentions] of handOffs) for (const m of mentions) expect(about(tool), `${tool} should mention ${m}`).toContain(m);
  });

  it("lists every screen as an MCP Apps resource", async () => {
    const listed = (await modernCall(1, "resources/list")) as { result: { resources: Array<{ uri: string; mimeType?: string }> } };
    for (const uri of SERVED) expect(listed.result.resources).toContainEqual(expect.objectContaining({ uri, mimeType: MCP_APP_MIME }));
  });

  it("serves each screen as one self-contained HTML file: scripts inlined, nothing from another origin", async () => {
    for (const uri of SERVED) {
      const read = (await modernCall(1, "resources/read", { uri })) as ReadResult;
      const [page] = read.result.contents;
      expect(page).toMatchObject({ uri, mimeType: MCP_APP_MIME });
      expect(page!.text).toMatch(/^<!doctype html>/i);
      expect(page!.text).toContain("<script"); // the React app, inlined
      expect(page!.text, uri).not.toMatch(EXTERNAL);
    }
  });

  it("a screen is the same for two companies and holds none of their data", async () => {
    const a = await signUpAndConnect("Widget A");
    const b = await signUpAndConnect("Widget B");
    const pageFor = async (token: string, uri: string) =>
      ((await asUser(token, () => modernCall(1, "resources/read", { uri }))) as ReadResult).result.contents[0]!.text;
    const whoA = await asUser(a.accessToken, () => callTool("whoami"));
    const meA = whoA.structuredContent as { orgId: string; email: string };
    for (const uri of SERVED) {
      const [pageA, pageB] = [await pageFor(a.accessToken, uri), await pageFor(b.accessToken, uri)];
      expect(pageA, uri).toBe(pageB);
      // The data comes only through tool results, scoped to each token.
      for (const secret of [meA.orgId, meA.email, b.accessToken, a.accessToken]) expect(pageA, uri).not.toContain(secret);
    }
  }, 60_000);

  it("whoami still answers in text and structuredContent, so hosts without screens lose nothing", async () => {
    const me = await signUpAndConnect("Widget Text");
    const result = await asUser(me.accessToken, () => callTool("whoami"));
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toMatch(/^Signed in as /);
    expect(result.structuredContent).toMatchObject({ role: expect.stringMatching(/^(admin|member)$/), tier: expect.stringMatching(/^(shared|dedicated)$/) });
  });
});
