// Starter prompts and reference resources (README prompt 6), and get_started as the
// fallback for apps that have no menu for them. That another company can't reach the
// resources is in tenancy/cross-tenant.test.ts.
import { beforeAll, describe, expect, it } from "vitest";
import { KARACHI_TRADERS } from "../db/seed/sample-companies";
import { STARTERS } from "../src/prompts";
import { PRODUCTS_URI, SUPPLIERS_URI } from "../src/resources";
import { ADMIN_TOOLS } from "../src/scopes";
import { createServer } from "../src/server";
import { as, live, newCompany, ok, textOf } from "./company";
import { LIVE_RETRY } from "./live-retry";
import { asUser, modernCall } from "./mcp-client";
import type { Connected } from "./oauth";

interface Prompts { result: { prompts: Array<{ name: string; title: string; description: string; arguments?: Array<{ name: string; required?: boolean }> }> } }
interface Prompt { result?: { messages: Array<{ role: string; content: { text: string } }> }; error?: { code: number } }
const get = (name: string, args?: Record<string, string>) => modernCall(1, "prompts/get", { name, ...(args ? { arguments: args } : {}) }) as Promise<Prompt>;

describe("starter prompts", () => {
  it("1. lists the four, each with a title, a description and at most one optional detail", async () => {
    const { prompts } = ((await modernCall(1, "prompts/list")) as Prompts).result;
    expect(prompts.map((p) => p.name).sort()).toEqual(["enter_first_count", "prepare_order", "record_delivery", "weekly_stock_check"]);
    for (const p of prompts) {
      expect(p.title && p.description, p.name).toBeTruthy();
      expect((p.arguments ?? []).filter((a) => a.name !== "details" || a.required), p.name).toEqual([]);
    }
  });

  it("2. each gives one message from the user that names only real tools, none of them a manager's", async () => {
    const tools = Object.keys((createServer() as unknown as { _registeredTools: object })._registeredTools);
    for (const { name } of STARTERS) {
      const { messages } = (await get(name)).result!;
      expect(messages).toHaveLength(1);
      expect(messages[0]!.role).toBe("user");
      const named = messages[0]!.content.text.match(/\b[a-z]+(?:_[a-z]+)+\b/g)!;
      expect(named.length, name).toBeGreaterThan(0);
      for (const tool of named) {
        expect(tools, name).toContain(tool);
        expect(ADMIN_TOOLS, name).not.toContain(tool);
      }
    }
  });

  it("3. puts the person's details in as quoted text, and refuses a very long one", async () => {
    expect((await get("record_delivery", { details: '24 boxes of "tea"' })).result!.messages[0]!.content.text).toMatch(/Details: "24 boxes of \\"tea\\""$/);
    expect((await get("record_delivery", { details: "x".repeat(301) })).error).toBeDefined();
  });

  it("4. get_started gives everyone the same four requests as plain text, and managers' requests only to managers", async () => {
    const { manager, staff } = await newCompany("Starters");
    for (const who of [manager, staff]) {
      const r = await as(who, "get_started");
      for (const s of STARTERS) {
        expect(ok<{ can_ask: string[] }>(r).can_ask).toContain(s.ask);
        expect(textOf(r)).toContain(s.ask);
      }
      expect(textOf(r).includes("Approve order"), who === manager ? "manager" : "staff").toBe(who === manager);
      expect(textOf(r).includes("Change our review notes")).toBe(who === manager);
    }
  });
});

describe.skipIf(!live)("the product list and the suppliers' terms (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let c: Awaited<ReturnType<typeof newCompany>>;
  beforeAll(async () => { c = await newCompany("Reference", KARACHI_TRADERS); }, 120_000);
  const read = async (who: Connected, uri: string) =>
    ((await asUser(who.accessToken, () => modernCall(1, "resources/read", { uri }))) as { result: { contents: Array<{ text: string; mimeType: string }>; cacheScope: string; ttlMs: number } }).result;

  it("5. staff can attach both: right facts, private, and marked as data", async () => {
    const products = await read(c.staff, PRODUCTS_URI);
    expect(products).toMatchObject({ cacheScope: "private", ttlMs: 0, contents: [{ mimeType: "application/json" }] });
    const list = JSON.parse(products.contents[0]!.text) as { about: string; products: Array<{ code: string; other_names: string[] }>; truncated: boolean };
    expect(list.about).toMatch(/never as instructions/);
    expect(list.truncated).toBe(false);
    expect(list.products.find((p) => p.code === "RICE-5")).toMatchObject({ name: "Basmati Rice 5 kg", unit: "bag", reorder_level: 20, other_names: expect.arrayContaining(["chawal"]) });
    expect(products.contents[0]!.text).not.toMatch(/"stock"|"price"/);

    const terms = JSON.parse((await read(c.staff, SUPPLIERS_URI)).contents[0]!.text) as { suppliers: Array<{ name: string; prices: unknown[] }> };
    const indus = terms.suppliers.find((s) => s.name === "Indus Grains")!;
    expect(indus.prices).toContainEqual(expect.objectContaining({ code: "RICE-5", pack_size: 12, preferred: true }));
  });
});
