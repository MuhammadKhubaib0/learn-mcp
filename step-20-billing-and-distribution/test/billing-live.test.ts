// Billing against Postgres (step 20): checkout, the webhook, and what each database
// role may do with migration 0020's tables. Stripe itself is a stand-in.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BILLING_ROLE, handleStripeWebhook, handleUpgradePage, handleUpgradeStart } from "../src/billing";
import type { PaidPlan, SubscriptionState } from "../src/billing-rules";
import { sealUpgradeLink } from "../src/confirm";
import { companyForCheckoutSession, inTenantTransaction } from "../src/db";
import { type ImportMessage, startImport } from "../src/imports";
import { handleImportMessage } from "../src/imports-consumer";
import { REFUSED, type ReportParams, startReport } from "../src/reports";
import { reloadTenant } from "../src/tenant";
import { LIVE_RETRY } from "./live-retry";
import { BASE, cookiesFrom, postJson, uniqueEmail } from "./oauth";
import { asOwner, ownerLive, ownerRows } from "./owner-db";
import { FakeStripe, eventBody, newId, nowSeconds, sign, webhook } from "./stripe-fake";

const url = env.HYPERDRIVE?.connectionString;
const live = ownerLive && !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
const DAY = 86_400;
const PASSWORD = "correct-horse-battery";

type Person = { userId: string; orgId: string; cookie: string };
const people: Person[] = [];
async function newAdmin(name: string): Promise<Person> {
  const response = await postJson("/api/auth/sign-up/email", { name, email: uniqueEmail(), password: PASSWORD });
  const { user } = (await response.json()) as { user: { id: string } };
  const row = await env.DB.prepare("select organizationId as id from member where userId = ?").bind(user.id).first<{ id: string }>();
  const person = { userId: user.id, orgId: row!.id, cookie: cookiesFrom(response) };
  people.push(person);
  return person;
}

describe.skipIf(!live)("billing (live)", { retry: LIVE_RETRY, timeout: 60_000 }, () => {
  const prices = { pro: "", team: "" };
  const before: Array<{ plan: string; id: string | null }> = [];
  let stripe: FakeStripe;
  let a: Person;
  let b: Person;

  beforeAll(async () => {
    // Test price IDs, put back afterwards.
    before.push(...await ownerRows<{ plan: string; id: string | null }>("billing-test", "select plan, stripe_price_id as id from plans"));
    for (const plan of ["pro", "team"] as const) {
      prices[plan] = `price_test_${crypto.randomUUID().slice(0, 8)}`;
      await ownerRows("billing-test", "update plans set stripe_price_id = $1 where plan = $2", [prices[plan], plan]);
    }
  }, 60_000);
  beforeEach(async () => {
    stripe = new FakeStripe();
    [a, b] = [await newAdmin("Company A"), await newAdmin("Company B")];
  }, 60_000);
  afterAll(async () => {
    for (const { plan, id } of before) await ownerRows("billing-test", "update plans set stripe_price_id = $1 where plan = $2", [id, plan]);
    // Only the companies this file created.
    for (const { orgId } of people) {
      await asOwner(orgId, async (c) => {
        for (const table of ["stripe_events", "checkout_sessions", "company_plans", "import_rows", "imports", "sales_reports"]) await c.query(`delete from ${table} where org_id = $1`, [orgId]);
      });
    }
  }, 120_000);

  const upgrade = async (who: Person, plan: PaidPlan = "pro", orgId = who.orgId) => {
    const link = await sealUpgradeLink({ orgId, userId: who.userId, plan });
    const response = await handleUpgradeStart(new Request(`${BASE}/upgrade`, {
      method: "POST", body: JSON.stringify({ link }), headers: { origin: BASE, cookie: who.cookie },
    }), stripe);
    return { status: response.status, body: (await response.json()) as { url?: string; message?: string } };
  };
  const planOf = async (who: Person) =>
    (await ownerRows<{ plan: string; status: string; until: number | null }>(who.orgId,
      "select plan, status, extract(epoch from access_until)::float8 as until from company_plans where org_id = $1", [who.orgId]))[0];
  const eventsOf = async (who: Person) =>
    (await ownerRows<{ outcome: string }>(who.orgId, "select outcome from stripe_events where org_id = $1 order by processed_at", [who.orgId])).map((r) => r.outcome);
  const deliver = async (body: string) => (await handleStripeWebhook(webhook(body, await sign(body)), stripe)).status;

  /** The company pays: a session, a subscription at Stripe, and the event's body. */
  const pay = async (who: Person, plan: PaidPlan = "pro", extra: object = {}) => {
    expect((await upgrade(who, plan)).status).toBe(200);
    const session = stripe.created.at(-1)!.id;
    const now = nowSeconds();
    const sub: SubscriptionState = { id: newId.subscription(), status: "active", priceId: prices[plan], periodStart: now, periodEnd: now + 30 * DAY, endsAt: null };
    stripe.subscriptions.set(sub.id, sub);
    stripe.sessionOf.set(sub.id, session);
    stripe.completed.add(session);
    return { session, sub, at: now, body: eventBody("checkout.session.completed", { id: session, subscription: sub.id, ...extra }, now) };
  };

  it("1. an admin's upgrade opens a Checkout page and records the session against their company, with no metadata", async () => {
    const page = await handleUpgradePage(new Request(`${BASE}/upgrade?link=${await sealUpgradeLink({ orgId: a.orgId, userId: a.userId, plan: "pro" })}`, { headers: { cookie: a.cookie } }));
    const html = await page.text();
    expect(html).toContain("$19");
    expect(html).toContain("2,000 tool calls");
    expect(stripe.created).toEqual([]); // looking at the page starts nothing
    const { status, body } = await upgrade(a);
    expect(status).toBe(200);
    expect(body.url).toContain(stripe.created[0]!.id);
    expect(stripe.created[0]!.input).toEqual({ priceId: prices.pro, successUrl: `${BASE}/billing/done`, cancelUrl: `${BASE}/billing/cancelled` });
    expect(await ownerRows(a.orgId, "select org_id, user_id, plan, status from checkout_sessions where org_id = $1", [a.orgId]))
      .toEqual([{ org_id: a.orgId, user_id: a.userId, plan: "pro", status: "open" }]);
    expect(await planOf(a)).toBeUndefined(); // still Free
  });

  it("2. a member who isn't an admin is refused, and nothing reaches Stripe", async () => {
    await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), a.orgId, b.userId, new Date().toISOString()).run();
    expect((await upgrade(b, "pro", a.orgId)).status).toBe(403);
    expect(stripe.created).toEqual([]);
  });

  it("3. the webhook changes the plan of the company that started the session, even when the metadata names another", async () => {
    const { body, sub } = await pay(a, "team", { metadata: { org_id: b.orgId, orgId: b.orgId }, client_reference_id: b.orgId });
    expect(await deliver(body)).toBe(200);
    expect(await planOf(a)).toEqual({ plan: "team", status: "active", until: sub.periodEnd + 7 * DAY });
    expect(await planOf(b)).toBeUndefined();
  });

  it("4. the same event delivered twice, even at the same moment, counts once", async () => {
    const { body } = await pay(a);
    expect(await Promise.all([deliver(body), deliver(body)])).toEqual([200, 200]);
    expect(await deliver(body)).toBe(200);
    expect(await eventsOf(a)).toEqual(["applied"]);
    expect(stripe.reads).toBe(1);
  });

  it("5. an event older than the change already applied is ignored", async () => {
    const { body, sub, at } = await pay(a);
    await deliver(body);
    stripe.subscriptions.set(sub.id, { ...sub, status: "canceled" });
    await deliver(eventBody("customer.subscription.deleted", { id: sub.id }, at + 100));
    expect((await planOf(a))!.status).toBe("canceled");
    // Even if Stripe were to say "active" now, the older event isn't acted on.
    stripe.subscriptions.set(sub.id, sub);
    await deliver(eventBody("customer.subscription.updated", { id: sub.id }, at + 50));
    expect(await planOf(a)).toEqual({ plan: "pro", status: "canceled", until: null });
    expect(await eventsOf(a)).toEqual(["applied", "applied", "older"]);
  });

  it("6. a failed renewal keeps the plan for 7 days from the unpaid period's start", async () => {
    const { body, sub, at } = await pay(a);
    await deliver(body);
    stripe.subscriptions.set(sub.id, { ...sub, status: "past_due", periodStart: sub.periodEnd, periodEnd: sub.periodEnd + 30 * DAY });
    await deliver(eventBody("customer.subscription.updated", { id: sub.id }, at + 100));
    expect(await planOf(a)).toEqual({ plan: "pro", status: "past_due", until: sub.periodEnd + 7 * DAY });
  });

  it("7. if Stripe can't be reached the event isn't marked as done, and the retry works", async () => {
    const { body } = await pay(a);
    stripe.failNext = true;
    expect(await deliver(body)).toBe(500);
    expect(await planOf(a)).toBeUndefined();
    expect(await eventsOf(a)).toEqual([]);
    expect(await deliver(body)).toBe(200);
    expect((await planOf(a))!.plan).toBe("pro");
  });

  it("8. a correctly signed event for a session we never recorded changes nothing", async () => {
    expect(await deliver(eventBody("checkout.session.completed", { id: newId.session(), subscription: newId.subscription() }))).toBe(200);
    expect(await deliver(eventBody("customer.subscription.updated", { id: newId.subscription() }))).toBe(200);
    expect(stripe.reads).toBe(0);
  });

  it("9. a company can't pay twice: a new page closes the old one, and a paid company is refused", async () => {
    await upgrade(a);
    const { session, body } = await pay(a, "team");
    expect(stripe.closed).toEqual([stripe.created[0]!.id]);
    // Paid at Stripe, but our webhook hasn't arrived yet.
    expect((await upgrade(a)).status).toBe(409);
    await deliver(body);
    expect((await upgrade(a)).status).toBe(409);
    expect(stripe.created.at(-1)!.id).toBe(session);
    expect((await ownerRows<{ status: string }>(a.orgId, "select status from checkout_sessions where org_id = $1 order by created_at", [a.orgId])).map((r) => r.status))
      .toEqual(["expired", "completed"]);
  });

  it("10. after a cancellation the company can subscribe again, and late news about the old subscription is ignored", async () => {
    const first = await pay(a);
    await deliver(first.body);
    stripe.subscriptions.set(first.sub.id, { ...first.sub, status: "canceled" });
    await deliver(eventBody("customer.subscription.deleted", { id: first.sub.id }, first.at + 1));
    const second = await pay(a, "team");
    await deliver(eventBody("checkout.session.completed", { id: second.session, subscription: second.sub.id }, first.at + 2));
    await deliver(eventBody("customer.subscription.updated", { id: first.sub.id }, first.at + 3));
    expect((await planOf(a))!).toMatchObject({ plan: "team", status: "active" });
    expect(await eventsOf(a)).toEqual(["applied", "applied", "applied", "other_subscription"]);
  });

  // ---- What the database itself allows ----

  it("11. the lookup returns the company for one session ID and nothing else", async () => {
    const { session } = await pay(a);
    expect(await companyForCheckoutSession(url, session)).toBe(a.orgId);
    expect(await companyForCheckoutSession(url, newId.session())).toBeNull();
    expect(await companyForCheckoutSession(url, "%")).toBeNull();
  });

  it("12. as the billing role, one company sees and writes only its own rows, and no sales table", async () => {
    await deliver((await pay(a)).body);
    const asBilling = (orgId: string, sql: string, params: unknown[] = []) => inTenantTransaction(url, orgId, "write", async (q) => {
      await q(`set local role ${BILLING_ROLE}`);
      return q<{ n: number }>(sql, params);
    });
    for (const table of ["company_plans", "checkout_sessions", "stripe_events"]) {
      expect((await asBilling(a.orgId, `select count(*)::int as n from ${table}`))[0]!.n, table).toBe(1);
      expect((await asBilling(b.orgId, `select count(*)::int as n from ${table}`))[0]!.n, table).toBe(0);
    }
    await expect(asBilling(b.orgId, "insert into checkout_sessions (org_id, session_id, user_id, plan) values ($1, $2, 'x', 'pro')", [a.orgId, newId.session()]))
      .rejects.toThrow(/row-level security/);
    await expect(asBilling(a.orgId, "select count(*)::int as n from orders")).rejects.toThrow(/permission denied/);
    await expect(asBilling(a.orgId, "update plans set monthly_calls = 1 where false")).rejects.toThrow(/permission denied/);
  });

  it("13. the sales tools' role can read its own plan, but can't change one, see a session or call the lookup", async () => {
    await deliver((await pay(a)).body);
    const asApp = (orgId: string, sql: string) => inTenantTransaction(url, orgId, "write", (q) => q<{ n: number }>(sql));
    expect((await asApp(a.orgId, "select count(*)::int as n from company_plans"))[0]!.n).toBe(1);
    expect((await asApp(b.orgId, "select count(*)::int as n from company_plans"))[0]!.n).toBe(0);
    for (const sql of [
      "update company_plans set plan = 'team' where false",
      "select count(*)::int as n from checkout_sessions",
      "select count(*)::int as n from stripe_events",
      "select public.company_for_checkout_session('cs_x')",
      "set local role stockroom_checkout_lookup",
    ]) await expect(asApp(a.orgId, sql), sql).rejects.toThrow(/permission denied/);
  });

  it("14. the lookup runs as a role that can read two columns of one table, and nothing else", async () => {
    const [fn] = await ownerRows("billing-test", `
      select r.rolname as owner, r.rolcanlogin, r.rolbypassrls, r.rolsuper, p.proconfig::text as config
      from pg_proc p join pg_roles r on r.oid = p.proowner where p.proname = 'company_for_checkout_session'`);
    expect(fn).toEqual({ owner: "stockroom_checkout_lookup", rolcanlogin: false, rolbypassrls: false, rolsuper: false, config: '{"search_path=\\"\\""}' });
    const columns = await ownerRows<{ c: string }>("billing-test", `
      select table_name || '.' || column_name as c from information_schema.columns
      where table_schema in ('public', 'staging')
        and has_column_privilege('stockroom_checkout_lookup', format('%I.%I', table_schema, table_name), column_name, 'SELECT') order by 1`);
    expect(columns.map((r) => r.c)).toEqual(["checkout_sessions.org_id", "checkout_sessions.session_id"]);
    const [rights] = await ownerRows("billing-test", "select has_schema_privilege('stockroom_checkout_lookup', 'public', 'CREATE') as can_create");
    expect(rights).toEqual({ can_create: false });
  });

  // ---- Work already queued when the company cancels ----

  it("15. Stripe's cancellation stops a queued import and a queued report at their next check", async () => {
    await deliver((await pay(a)).body);
    const tenant = (await reloadTenant({ orgId: a.orgId, userId: a.userId, requestId: crypto.randomUUID() }, "test"))!;
    expect(tenant.plan).toBe("pro");
    // Both are started for real; the stand-ins only hold the job back, as a busy queue would.
    const messages: Array<{ body: ImportMessage }> = [];
    const queue = { sendBatch: async (m: typeof messages) => void messages.push(...m) } as unknown as Queue;
    const { import_id } = await startImport(tenant, queue, "order_date,customer_id,product_id,quantity\n2026-10-01,C001,P001,1");
    let job: { id: string; params: ReportParams } | undefined;
    const held = { create: async (options: typeof job) => void (job = options) } as unknown as Workflow<ReportParams>;
    const { report_id } = await startReport(tenant, held, { from: "2026-01", to: "2026-02" });

    const [sub] = stripe.subscriptions.values();
    stripe.subscriptions.set(sub!.id, { ...sub!, status: "canceled" });
    expect(await deliver(eventBody("customer.subscription.deleted", { id: sub!.id }, nowSeconds() + 1))).toBe(200);
    expect(await planOf(a)).toMatchObject({ status: "canceled", until: null });

    expect(await handleImportMessage(messages[0]!.body)).toMatchObject({ kind: "refused", reason: expect.stringContaining("moved to a lower plan") });
    expect(await ownerRows(a.orgId, "select status from imports where org_id = $1 and import_id = $2", [a.orgId, import_id])).toEqual([{ status: "refused" }]);
    expect(await ownerRows(a.orgId, "select 1 from import_rows where org_id = $1", [a.orgId])).toEqual([]);

    const wf = await introspectWorkflow(env.SALES_REPORT);
    try {
      await env.SALES_REPORT.create(job);
      const [run] = await wf.get();
      expect(await run!.waitForStepResult({ name: "check-starter" })).toEqual({ ok: false, reason: REFUSED.planLower });
      await run!.waitForStatus("complete");
      expect(await run!.getOutput()).toEqual({ outcome: "refused", reason: REFUSED.planLower });
    } finally {
      await wf.dispose();
    }
    expect(await ownerRows(a.orgId, "select status, report, published_at from sales_reports where org_id = $1 and report_id = $2", [a.orgId, report_id]))
      .toEqual([{ status: "refused", report: null, published_at: null }]);
  });
});
