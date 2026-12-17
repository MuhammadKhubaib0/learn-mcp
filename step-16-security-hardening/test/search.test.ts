// search_sales_policy and find_products through /mcp, with real tokens.
//
// Why these tests:
// - Cite or abstain: a policy question returns the rule with its document and
//   line; an off-topic question returns no passages and abstained: true.
// - One company's search never returns another company's passage, even when
//   both companies' passages sit in the SAME table and the question uses the
//   other company's exact words (README prompt 5).
// - The model can't widen a search: no company field, strict inputs.
//
// Embeddings come from the deterministic test embedder (EMBEDDINGS = "test"),
// so these tests need no network for the model. The live part writes to your
// DEV branch only and deletes its rows afterwards.

import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { TEST_MODEL } from "../src/embed-core";
import { asUser, callTool } from "./mcp-client";
import { type Connected, connect, postJson, signUpAndConnect, uniqueEmail } from "./oauth";
import { copyDemoInto, deleteCompany } from "./owner-db";
import { deletePolicies, embedProducts, loadPolicy } from "./search-fixtures";

const live = !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE && /^postgres(ql)?:\/\//.test(env.MIGRATION_DATABASE_URL ?? "");
const shared = () => env.MIGRATION_DATABASE_URL;

const DISCOUNTS = [
  "A sales rep may give a new customer a discount of up to 10% on their first order.",
  "Repeat customers who have ordered in the last 90 days may get up to 7% off any order.",
  "Any discount above 10% needs written approval from the Head of Sales before the order is confirmed.",
];
const RETURNS = [
  "Customers may return unopened goods within 14 days of delivery for a full refund.",
  "Opened food products can't be returned unless they are damaged or past their expiry date.",
];
// Company B's rule, in the same shared table. Every word says "Bravo".
const BRAVO_RULE = "Bravo Only buyers of saffron get a rebate of 40% from the Bravo Only fund.";

/** A new user, added straight to the company as a member, connected with every scope. */
async function freshMember(company: Connected): Promise<string> {
  const email = uniqueEmail(); const password = "correct-horse-member";
  await postJson("/api/auth/sign-up/email", { name: "Search Member", email, password });
  const { id: userId } = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!;
  await env.DB.prepare("delete from member where userId = ?").bind(userId).run();
  await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), company.orgId, userId, new Date().toISOString()).run();
  return (await connect(email, password)).accessToken;
}

describe("search inputs are strict (no database needed)", { retry: LIVE_RETRY }, () => {
  it("refuses a company field, a too-short question and a too-large limit", async () => {
    const me = await signUpAndConnect();
    await asUser(me.accessToken, async () => {
      const withOrg = await callTool("search_sales_policy", { question: "What discount can I give?", org_id: "someone-else" });
      expect(withOrg.isError).toBe(true);
      expect(withOrg.content[0]!.text).toContain("Unknown field(s): org_id");
      const short = await callTool("search_sales_policy", { question: "a" });
      expect(short.isError).toBe(true);
      expect(short.content[0]!.text).toContain("too short");
      const many = await callTool("find_products", { query: "rice", limit: 500 });
      expect(many.isError).toBe(true);
      expect(many.content[0]!.text).toContain("at most 10");
    });
  });
});

describe.skipIf(!live)("search by meaning (live, test embedder)", { retry: LIVE_RETRY }, () => {
  let a: Connected; // has the demo products and policies
  let b: Connected; // another SHARED company: same tables, its own passage
  let empty: Connected; // no policies at all

  // Step 16: searches are limited to 10 a minute per user (src/user-state.ts
  // READ_LIMITS). So each test searches as its OWN new member of the company,
  // made once per test and company: the limit never decides a test here, and
  // limits.test.ts keeps proving the limit itself.
  let perTest = new Map<Connected, Promise<string>>();
  beforeEach(() => { perTest = new Map(); });
  const token = (company: Connected): Promise<string> => {
    let t = perTest.get(company);
    if (!t) { t = freshMember(company); perTest.set(company, t); }
    return t;
  };

  beforeAll(async () => {
    a = await signUpAndConnect("Search Alpha");
    b = await signUpAndConnect("Search Bravo");
    empty = await signUpAndConnect("Search Empty");
    await copyDemoInto(a.orgId);
    await embedProducts(shared(), a.orgId);
    await loadPolicy(shared(), a.orgId, "discounts", "Discount policy", DISCOUNTS);
    await loadPolicy(shared(), a.orgId, "returns", "Returns policy", RETURNS);
    await loadPolicy(shared(), b.orgId, "rebates", "Bravo Only rebates", [BRAVO_RULE]);
  }, 120_000);

  afterAll(async () => {
    for (const c of [a, b, empty]) {
      if (!c) continue;
      await deletePolicies(shared(), c.orgId);
      await deleteCompany(c.orgId);
    }
  }, 120_000);

  it("cites the rule that answers, with document and line", async () => {
    const result = await asUser(await token(a), () => callTool("search_sales_policy", { question: "How much discount can I give a new customer?" }));
    expect(result.isError, JSON.stringify(result)).toBeFalsy();
    const s = result.structuredContent as { abstained: boolean; passages: Array<{ document_id: string; line: number; citation: string }>; model: string };
    expect(s.abstained).toBe(false);
    expect(s.model).toBe(TEST_MODEL);
    expect(s.passages.length).toBeGreaterThan(0);
    expect(s.passages.length).toBeLessThanOrEqual(3);
    expect(s.passages[0]).toMatchObject({ document_id: "discounts", line: 4, citation: "Discount policy (discounts, line 4)" });
    expect(result.content[0]!.text).toContain("(discounts, line 4)");
    expect(result.content[0]!.text).toContain("cite");
  });

  it("finds the returns rule for a returns question", async () => {
    const result = await asUser(await token(a), () => callTool("search_sales_policy", { question: "Can a customer return opened food products?" }));
    const s = result.structuredContent as { passages: Array<{ document_id: string; line: number }> };
    expect(s.passages[0]).toMatchObject({ document_id: "returns", line: 5 });
  });

  it("abstains on a question the policies don't answer", async () => {
    const result = await asUser(await token(a), () => callTool("search_sales_policy", { question: "What is the capital of France?" }));
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(result.content[0]!.text).toMatch(/^Abstained: .*don't cover it/);
  });

  it("abstains when the company has no policies loaded", async () => {
    const result = await asUser(await token(empty), () => callTool("search_sales_policy", { question: "How much discount can I give a new customer?" }));
    expect(result.structuredContent).toMatchObject({ abstained: true, passages: [], passages_searched: 0 });
    expect(result.content[0]!.text).toContain("no policy documents loaded");
  });

  it("one company's search never returns another company's passage, even with its exact words", async () => {
    const question = "What rebate do Bravo Only buyers of saffron get from the Bravo Only fund?";
    // B finds its own rule: the question really does match it.
    const asB = await asUser(await token(b), () => callTool("search_sales_policy", { question }));
    expect(asB.structuredContent).toMatchObject({ abstained: false, passages: [{ document_id: "rebates", line: 4 }] });
    // A, in the same table, gets nothing of B's.
    const asA = await asUser(await token(a), () => callTool("search_sales_policy", { question }));
    expect(asA.isError).toBeFalsy();
    const text = JSON.stringify(asA);
    expect(text).not.toContain("rebates");
    expect(text).not.toContain("40%");
    expect((asA.structuredContent as { passages: unknown[] }).passages.every((p) => !JSON.stringify(p).includes("Bravo"))).toBe(true);
    // A's count is A's own rules only (3 + 2), never B's.
    expect(asA.structuredContent).toMatchObject({ passages_searched: 5 });
  });

  it("find_products finds a product by meaning and names its ID", async () => {
    const result = await asUser(await token(a), () => callTool("find_products", { query: "laundry detergent powder for washing clothes", limit: 3 }));
    expect(result.isError, JSON.stringify(result)).toBeFalsy();
    const s = result.structuredContent as { abstained: boolean; products: Array<{ name: string; product_id: string }>; products_searched: number };
    expect(s.abstained).toBe(false);
    expect(s.products[0]!.name).toBe("Laundry Detergent 2kg");
    expect(s.products.length).toBeLessThanOrEqual(3);
    expect(s.products_searched).toBe(14);
    expect(result.content[0]!.text).toContain(s.products[0]!.product_id);
  });

  it("find_products finds a product code by words (hybrid search)", async () => {
    for (const query of ["P007", "Do we stock P007?"]) {
      const result = await asUser(await token(a), () => callTool("find_products", { query }));
      expect(result.isError, JSON.stringify(result)).toBeFalsy();
      const s = result.structuredContent as { abstained: boolean; products: Array<{ product_id: string; matched_by: string[] }> };
      expect(s.abstained, query).toBe(false);
      expect(s.products[0], query).toMatchObject({ product_id: "P007", matched_by: expect.arrayContaining(["words"]) });
    }
    // A code no product has finds nothing.
    const none = await asUser(await token(a), () => callTool("find_products", { query: "P999" }));
    expect(none.structuredContent).toMatchObject({ abstained: true, products: [] });
  });

  it("find_products abstains when nothing in the catalogue is close", async () => {
    const result = await asUser(await token(a), () => callTool("find_products", { query: "vaccine refrigerator" }));
    expect(result.structuredContent).toMatchObject({ abstained: true, products: [] });
    expect(result.content[0]!.text).toMatch(/^Abstained:/);
  });

  it("B, with no products, finds none of A's", async () => {
    const result = await asUser(await token(b), () => callTool("find_products", { query: "laundry detergent" }));
    expect(result.structuredContent).toMatchObject({ abstained: true, products: [], products_searched: 0 });
  });
});
