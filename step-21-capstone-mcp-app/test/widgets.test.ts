// The MCP Apps screens, as the server serves them: each is one self-contained
// page with the MCP Apps type, the same for every company and with nobody's data
// in it. And each tool still answers in text, for apps that can't show screens.
import { beforeAll, describe, expect, it } from "vitest";
import { KARACHI_TRADERS } from "../db/seed/sample-companies";
import { WIDGET_URIS } from "../src/widgets";
import { as, live, newCompany, ok, textOf } from "./company";
import { LIVE_RETRY } from "./live-retry";
import { asUser, modernCall } from "./mcp-client";
import { signUpAndConnect } from "./oauth";

const URIS = Object.values(WIDGET_URIS);
const MCP_APP_MIME = "text/html;profile=mcp-app";
// Anything loaded from another origin: the sandbox would block it.
const EXTERNAL = /<(script|link|img|iframe)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i;
interface ReadResult { result: { contents: Array<{ uri: string; mimeType: string; text: string }> } }

describe("the screens as resources", () => {
  it("1. lists the four screens, each with its own description", async () => {
    const listed = (await modernCall(1, "resources/list")) as { result: { resources: Array<{ uri: string; mimeType?: string; description?: string }> } };
    const screens = listed.result.resources.filter((r) => r.uri.startsWith("ui://"));
    expect(screens.map((r) => r.uri).sort()).toEqual([...URIS].sort());
    for (const r of screens) expect(r.mimeType, r.uri).toBe(MCP_APP_MIME);
    expect(new Set(screens.map((r) => r.description?.split(".")[0]))).toEqual(new Set(["TABLE", "FORM", "CARD", "DASHBOARD"]));
  });

  it("2. each is one self-contained page, the same for two companies, with none of their data", async () => {
    const [a, b] = [await signUpAndConnect("Screen A"), await signUpAndConnect("Screen B")];
    for (const uri of URIS) {
      const read = async (token: string) => ((await asUser(token, () => modernCall(1, "resources/read", { uri }))) as ReadResult).result.contents[0]!;
      const [pageA, pageB] = [await read(a.accessToken), await read(b.accessToken)];
      expect(pageA).toMatchObject({ uri, mimeType: MCP_APP_MIME });
      expect(pageA.text).toMatch(/^<!doctype html>/i);
      expect(pageA.text, uri).not.toMatch(EXTERNAL);
      expect(pageA.text === pageB.text, uri).toBe(true);
      for (const secret of [a.orgId, a.email, a.accessToken]) expect(pageA.text.includes(secret), uri).toBe(false);
    }
  }, 60_000);
});

describe.skipIf(!live)("without screens (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let c: Awaited<ReturnType<typeof newCompany>>;
  beforeAll(async () => { c = await newCompany("Text only", KARACHI_TRADERS); }, 120_000);

  it("3. each tool's text alone answers the question, and 'not counted yet' is never a zero", async () => {
    const stock = await as(c.staff, "list_stock");
    expect(textOf(stock)).toContain("RICE-5 Basmati Rice 5 kg: 12 bag (LOW, reorder at 20), 10 on order");
    expect(textOf(stock)).toContain("SALT-800 Salt 800 g: not counted yet");
    expect(ok(stock)).toMatchObject({ status_filter: null });
    expect(ok(await as(c.staff, "list_stock", { status: "low" }))).toMatchObject({ status_filter: "low", total: 2 });

    expect(textOf(await as(c.staff, "review_reorders"))).toMatch(/Indus Grains[^]*order 36 bag \(3 × pack of 12\), PKR 54,000[^]*Not counted yet, so nothing is suggested: SALT-800/);
    expect(textOf(await as(c.staff, "get_purchase_order", { number: "PO-0001" }))).toMatch(/PO-0001 to Indus Grains: approved[^]*24 bag[^]*received 14[^]*Total: PKR 36,000/);
    expect(textOf(await as(c.manager, "get_stock_dashboard"))).toMatch(/2 low[^]*Stock value: PKR 69,050[^]*1 product\(s\) not counted yet aren't in it/);
  });

  it("4. the server leaves the value out for staff, so the screen has nothing to hide", async () => {
    const staff = await as(c.staff, "get_stock_dashboard");
    expect(ok(staff)).toMatchObject({ stock_value: null });
    expect(JSON.stringify(staff)).not.toMatch(/PKR|69,?050|"value"|"total"/);
  });
});
