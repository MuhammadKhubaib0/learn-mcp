// The query check: every tool's SQL must filter on the company ITSELF, not
// lean on row-level security. Live, on the test database.
//
// Why a second check next to the data matrix: the matrix runs as the connector,
// so row-level security hides other companies' rows from every query. A tool
// query that forgot `org_id = $1` therefore still gives correct answers there,
// and the matrix passes. The bug is real all the same: the company filter is
// meant to be the FIRST guard and the policy the second (book lesson 19.9), and
// one missing filter plus one policy mistake (or a role with BYPASSRLS, like
// our owner) would leak.
//
// How: run each tool's real query functions (the same code the tools call)
// as the OWNER, which has BYPASSRLS, so row-level security is OFF for these
// queries. Two companies have data: A (the demo copy) and Bravo. Acting as
// Bravo, any query that doesn't filter on the company itself picks up A's
// rows, and this test sees them ("Madina", 141 orders, SO-0142...).

import { env } from "cloudflare:workers";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMPARISONS, compareDesigns } from "../src/compare";
import { createOrder } from "../src/create-order";
import type { Query } from "../src/db";
import { InputError } from "../src/errors";
import { listOrders } from "../src/orders";
import { QUESTIONS, answerQuestion } from "../src/questions";
import { describeSchema } from "../src/schema-info";
import { GROUP_BY, getSalesSummary } from "../src/summary";
import { TEST_MODEL, testEmbed } from "../src/embed-core";
import { findProducts, searchPolicy } from "../src/search";
import { deletePolicies, embedProducts, loadPolicy } from "./search-fixtures";
import { BRAVO, copyDemoInto, deleteCompany, ownerLive, seedBravo } from "./owner-db";

const A = `qc-a-${crypto.randomUUID().slice(0, 8)}`; // demo copy
const B = `qc-b-${crypto.randomUUID().slice(0, 8)}`; // Bravo
const A_MARKERS = ["Madina", "Gulshan", "Faisal Kiryana"];

// Runs `work` as the owner, acting for `org`, then ALWAYS rolls back, so even
// create_order leaves nothing behind.
async function asBypassingOwner<T>(org: string, work: (q: Query) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('app.tenant_id', $1, true)", [org]);
    const query: Query = async (sql, params = []) => (await c.query(sql, params)).rows;
    return await work(query);
  } finally {
    await c.query("rollback").catch(() => {});
    await c.end().catch(() => {});
  }
}

describe.skipIf(!ownerLive)("query check: every tool query filters on the company itself (live, as an RLS-bypassing role)", () => {
  beforeAll(async () => {
    await copyDemoInto(A);
    await seedBravo(B);
    // Step 08: A has a discount rule and searchable products; Bravo has one rule
    // and one described product. Same tables, same database.
    await loadPolicy(env.MIGRATION_DATABASE_URL, A, "discounts", "Discount policy", ["A sales rep may give a new customer a discount of up to 10% on their first order."]);
    await embedProducts(env.MIGRATION_DATABASE_URL, A);
    await loadPolicy(env.MIGRATION_DATABASE_URL, B, "bravo-rebates", "Bravo rebates", ["Bravo buyers get a rebate of 35%."]);
    await embedProducts(env.MIGRATION_DATABASE_URL, B, { P001: "Bravo saffron in a gift tin" });
  }, 90_000);

  afterAll(async () => {
    await deletePolicies(env.MIGRATION_DATABASE_URL, A);
    await deletePolicies(env.MIGRATION_DATABASE_URL, B);
    await deleteCompany(A);
    await deleteCompany(B);
  }, 60_000);

  it("runs as a role that really bypasses row-level security (otherwise this check proves nothing)", async () => {
    const [me] = await asBypassingOwner(B, (q) =>
      q<{ bypass: boolean; orders_all_companies: number }>(
        "select (select rolbypassrls from pg_roles where rolname = current_user) as bypass, (select count(*)::int from orders) as orders_all_companies"));
    expect(me!.bypass).toBe(true);
    // It sees more than Bravo's one order: the policies are not filtering.
    expect(me!.orders_all_companies).toBeGreaterThan(1);
  });

  it("answer_business_question: all ten questions see only Bravo", { timeout: 60_000 }, async () => {
    await asBypassingOwner(B, async (q) => {
      for (const question of QUESTIONS) {
        const answer = await answerQuestion(q, question, { orgId: B, from: null, to: null, limit: 50 });
        expect(answer.data_range.orders, question).toBe(1);
        for (const m of A_MARKERS) expect(JSON.stringify(answer), question).not.toContain(m);
      }
    });
  });

  it("compare_designs: all five comparisons see only Bravo", { timeout: 60_000 }, async () => {
    await asBypassingOwner(B, async (q) => {
      for (const question of COMPARISONS) {
        const c = await compareDesigns(q, question, B);
        for (const m of A_MARKERS) expect(JSON.stringify(c), question).not.toContain(m);
      }
    });
  });

  it("describe_schema: Bravo's row counts, not everyone's", { timeout: 30_000 }, async () => {
    const tables = await asBypassingOwner(B, (q) => describeSchema(q, B));
    const count = (t: string) => tables.find((x) => x.table === t)!.rows_for_your_company;
    expect([count("public.orders"), count("public.order_items"), count("public.customers"), count("staging.flat_sales")]).toEqual([1, 1, 1, 1]);
  });

  it("list_orders: Bravo's one order, with and without filters", { timeout: 30_000 }, async () => {
    await asBypassingOwner(B, async (q) => {
      for (const filters of [
        { from: null, to: null, customerId: null, productId: null },
        { from: null, to: null, customerId: "C001", productId: null },
        { from: null, to: null, customerId: null, productId: "P001" },
      ]) {
        const page = await listOrders(q, { orgId: B, userId: "qc-user" }, filters, 50, null);
        expect(page.page.total_matching, JSON.stringify(filters)).toBe(1);
        expect(page.orders.map((o) => o.customer)).toEqual([BRAVO.customer]);
        expect(page.data_range.orders).toBe(1);
      }
    });
  });

  it("get_sales_summary: every grouping sees only Bravo", { timeout: 30_000 }, async () => {
    await asBypassingOwner(B, async (q) => {
      for (const groupBy of GROUP_BY) {
        const s = await getSalesSummary(q, B, groupBy, { from: null, to: null }, 50);
        expect(s.totals.orders, groupBy).toBe(1);
        for (const m of A_MARKERS) expect(JSON.stringify(s), groupBy).not.toContain(m);
      }
    });
  });

  it("create_order: finds only Bravo's customers and products, and numbers from Bravo's orders", { timeout: 30_000 }, async () => {
    await asBypassingOwner(B, async (q) => {
      // C005 and P007 exist only in A: a lookup without the company would find them.
      await expect(createOrder(q, { orgId: B, userId: "qc-user", customerId: "C005", items: [{ product_id: "P001", quantity: 1 }], orderDate: null, idempotencyKey: null, requestId: crypto.randomUUID() }))
        .rejects.toThrow(InputError);
      await expect(createOrder(q, { orgId: B, userId: "qc-user", customerId: "C001", items: [{ product_id: "P007", quantity: 1 }], orderDate: null, idempotencyKey: null, requestId: crypto.randomUUID() }))
        .rejects.toThrow(/No product P007/);
    });
    // Separate transaction: the failed ones above aborted theirs.
    await asBypassingOwner(B, async (q) => {
      const made = await createOrder(q, { orgId: B, userId: "qc-user", customerId: "C001", items: [{ product_id: "P001", quantity: 1 }], orderDate: null, idempotencyKey: null, requestId: crypto.randomUUID() });
      // Next after Bravo's SO-0001, not after A's SO-0141; Bravo's own price.
      expect(made.order).toMatchObject({ order_id: "SO-0002", customer: BRAVO.customer, lines: [{ product: BRAVO.product, unit_price_cents: 500000 }] });
    });
  });

  it("search_sales_policy and find_products: A's exact words find only Bravo's rows", { timeout: 30_000 }, async () => {
    // A question made of A's rule, and a product search for A's detergent.
    const [rule, product] = testEmbed([
      "Discount policy: A sales rep may give a new customer a discount of up to 10% on their first order.",
      "Laundry Detergent 2kg",
    ]);
    await asBypassingOwner(B, async (q) => {
      const policy = await searchPolicy(q, { orgId: B, userId: "qc-user" }, { model: TEST_MODEL, vector: rule! });
      expect(policy.passages_searched).toBe(1);
      expect(policy.passages.every((p) => p.document_id === "bravo-rebates")).toBe(true);
      const products = await findProducts(q, { orgId: B, userId: "qc-user" }, { model: TEST_MODEL, vector: product! }, 10, "Laundry Detergent 2kg P007");
      expect(products.products_searched).toBe(1);
      // By words, "P007" is A's detergent but Bravo has no P007: nothing of A's may come back.
      for (const m of [...A_MARKERS, "Laundry", "Detergent", "P007"]) expect(JSON.stringify([policy, products])).not.toContain(m);
    });
  });
});
