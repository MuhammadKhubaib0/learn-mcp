// Billing with no database (step 20): the plan rules, Stripe's signature, and who
// may open an upgrade link. test/billing-live.test.ts has the parts that need Postgres.
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleStripeWebhook, handleUpgradeStart } from "../src/billing";
import { type SubscriptionState, accessUntil, planInForce, stillAtStripe } from "../src/billing-rules";
import { openUpgradeLink, sealUpgradeLink } from "../src/confirm";
import { realStripe, requireTestKey } from "../src/stripe";
import { BASE, call, cookiesFrom, postJson, uniqueEmail } from "./oauth";
import { FakeStripe, eventBody, nowSeconds, sign, webhook } from "./stripe-fake";

const DAY = 86_400;
const sub = (over: Partial<SubscriptionState> = {}): SubscriptionState =>
  ({ id: "sub_1", status: "active", priceId: "price_1", periodStart: 1_000 * DAY, periodEnd: 1_030 * DAY, endsAt: null, ...over });

afterEach(() => vi.restoreAllMocks());

describe("how long a plan lasts", () => {
  it("1. a paid plan lasts to the end of the period plus 7 days; a cancelled one ends exactly when the period does", () => {
    expect(accessUntil(sub())).toBe(1_037 * DAY);
    expect(accessUntil(sub({ endsAt: 1_030 * DAY }))).toBe(1_030 * DAY);
  });
  it("2. a failed renewal gets 7 days from the start of the unpaid period, not from its end", () => {
    expect(accessUntil(sub({ status: "past_due" }))).toBe(1_007 * DAY);
  });
  it("3. every other status gives no access, including a word we don't know", () => {
    for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused", "something_new"]) {
      expect(accessUntil(sub({ status })), status).toBeNull();
    }
  });
  it("4. no row, no access or a past date means Free", () => {
    const now = new Date("2026-12-28T00:00:00Z");
    expect(planInForce(undefined, now)).toBe("free");
    expect(planInForce({ plan: "pro", accessUntil: null }, now)).toBe("free");
    expect(planInForce({ plan: "pro", accessUntil: now }, now)).toBe("free");
    expect(planInForce({ plan: "team", accessUntil: new Date(now.getTime() + 1) }, now)).toBe("team");
  });
  it("5. a second subscription can be sold only once Stripe has finished with the first", () => {
    expect(["active", "past_due", "unpaid", "paused", "something_new"].every(stillAtStripe)).toBe(true);
    expect(["canceled", "incomplete_expired"].some(stillAtStripe)).toBe(false);
  });
});

describe("Stripe's signature", () => {
  const body = eventBody("invoice.paid", { id: "in_1" });
  const send = async (signature?: string, text = body) => (await handleStripeWebhook(webhook(text, signature), new FakeStripe())).status;

  it("6. a correctly signed event is accepted, including one signed by Stripe's own library", async () => {
    expect(await send(await sign(body))).toBe(200);
    // Made once with stripe 23.4.0's webhooks.generateTestHeaderString and the test secret.
    const theirs = {
      body: '{"id":"evt_ref","object":"event","type":"invoice.paid","created":1798416000,"data":{"object":{"id":"in_1"}}}',
      header: "t=1798416000,v1=853a296ab42bba6196d57e8e96abf61f41c2d2f00dc73a51a9eaa1e1c465c2dc",
    };
    vi.useFakeTimers({ now: 1798416000 * 1000, toFake: ["Date"] });
    try { expect(await send(theirs.header, theirs.body)).toBe(200); } finally { vi.useRealTimers(); }
    // While a secret is being replaced, Stripe sends two signatures: one good one is enough.
    const [time, good] = (await sign(body)).split(",");
    expect(await send(`${time},v1=${"0".repeat(64)},${good}`)).toBe(200);
  });
  it("7. refused with 400: no signature, a wrong one, another secret, a changed body, and one over 5 minutes old", async () => {
    expect(await send()).toBe(400);
    expect(await send("t=1,v1=00")).toBe(400);
    expect(await send(await sign(body, nowSeconds(), "whsec_someone-else"))).toBe(400);
    expect(await send(await sign(body), body.replace("in_1", "in_2"))).toBe(400);
    expect(await send(await sign(body, nowSeconds() - 6 * 60))).toBe(400);
  });
  it("8. the deployed route checks it too", async () => {
    expect((await call("/stripe/webhook", { method: "POST", body })).status).toBe(400);
    expect((await call("/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": await sign(body) } })).status).toBe(200);
  });
  it("9. an oversized body is refused before it is checked", async () => {
    const big = new Request(`${BASE}/stripe/webhook`, { method: "POST", body: "x", headers: { "content-length": "300000" } });
    expect((await handleStripeWebhook(big, new FakeStripe())).status).toBe(413);
  });
  it("10. the logs hold the event's ID and type, never its contents, the signature or a key", async () => {
    const lines: string[] = [];
    for (const level of ["log", "error", "warn"] as const) vi.spyOn(console, level).mockImplementation((...parts) => void lines.push(parts.join(" ")));
    const failing = new FakeStripe();
    failing.sessionForSubscription = async () => { throw new Error(`Invalid API Key provided: ${env.STRIPE_SECRET_KEY}`); };
    const private_ = eventBody("customer.subscription.updated", { id: "sub_private", customer_email: "buyer@private.example" });
    const signature = await sign(private_);
    expect((await handleStripeWebhook(webhook(private_, signature), failing)).status).toBe(500);
    await send("t=1,v1=00");
    const all = lines.join("\n");
    expect(all).toContain("customer.subscription.updated");
    expect(all).toContain("bad_signature");
    for (const secret of ["buyer@private.example", signature, env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET]) expect(all).not.toContain(secret);
  });
  it("11. a live key is refused, and so is a missing one", () => {
    expect(requireTestKey("sk_test_x")).toBe("sk_test_x");
    for (const key of ["sk_" + "live_x", "", undefined]) expect(() => requireTestKey(key)).toThrow(/test-mode/);
  });
});

describe("the upgrade link", () => {
  const signUp = async () => {
    const response = await postJson("/api/auth/sign-up/email", { name: "Billing Tester", email: uniqueEmail(), password: "correct-horse-battery" });
    return { cookie: cookiesFrom(response), userId: ((await response.json()) as { user: { id: string } }).user.id };
  };
  const start = async (link: string, headers: Record<string, string>) => {
    const stripe = new FakeStripe();
    const response = await handleUpgradeStart(new Request(`${BASE}/upgrade`, { method: "POST", body: JSON.stringify({ link }), headers }), stripe);
    return { status: response.status, created: stripe.created.length };
  };

  it("12. it opens only as it was sealed: not changed, not made up", async () => {
    const asked = { orgId: "org-a", userId: "user-a", plan: "pro" as const };
    const link = await sealUpgradeLink(asked);
    expect(await openUpgradeLink(link)).toEqual(asked);
    const [head, , mac] = link.split(".");
    const forged = btoa(JSON.stringify({ ...asked, orgId: "org-b", exp: nowSeconds() + 600 })).replace(/=+$/, "");
    expect(await openUpgradeLink(`${head}.${forged}.${mac}`)).toBeNull();
    expect(await openUpgradeLink("nonsense")).toBeNull();
  });
  it("13. it stops working after 30 minutes", async () => {
    const link = await sealUpgradeLink({ orgId: "org-a", userId: "user-a", plan: "pro" });
    vi.useFakeTimers({ now: Date.now() + 31 * 60_000, toFake: ["Date"] });
    try { expect(await openUpgradeLink(link)).toBeNull(); } finally { vi.useRealTimers(); }
  });
  it("14. nobody signed in gets the sign-in form, and a bad link is refused; neither starts a payment, and the link stays out of the logs", async () => {
    const link = await sealUpgradeLink({ orgId: "org-a", userId: "user-a", plan: "pro" });
    const printed: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation((...args) => void printed.push(args.join(" ")));
    const page = await call(`/upgrade?link=${link}`);
    // Three ways into a log: our own lines, the Referer of the page's next request,
    // and the address Cloudflare records (only its setting can be checked here).
    expect(printed.join("\n")).not.toContain(link);
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    // @ts-expect-error import.meta.glob is provided by Vite at build time
    const [config] = Object.values(import.meta.glob("../cloudflare.config.ts", { query: "?raw", import: "default", eager: true })) as [string];
    expect(config).toMatch(/observability: \{[^}]*^\s*redactQueryString: true,/m);
    expect(page.status).toBe(401);
    expect(await page.text()).toContain("Sign in");
    expect((await call("/upgrade?link=nonsense")).status).toBe(400);
    expect(await start(link, { origin: BASE })).toEqual({ status: 401, created: 0 });
  });
  it("15. someone else's link is refused, even when signed in", async () => {
    const me = await signUp();
    const link = await sealUpgradeLink({ orgId: "org-a", userId: "somebody-else", plan: "pro" });
    expect(await start(link, { origin: BASE, cookie: me.cookie })).toEqual({ status: 403, created: 0 });
  });
  it("16. a company the person isn't in is refused", async () => {
    const me = await signUp();
    const link = await sealUpgradeLink({ orgId: "not-my-company", userId: me.userId, plan: "pro" });
    expect(await start(link, { origin: BASE, cookie: me.cookie })).toEqual({ status: 403, created: 0 });
  });
  it("17. another site can't start a payment with the person's cookie", async () => {
    const me = await signUp();
    const link = await sealUpgradeLink({ orgId: "org-a", userId: me.userId, plan: "pro" });
    for (const headers of [{ cookie: me.cookie }, { cookie: me.cookie, origin: "https://evil.example" }] as Array<Record<string, string>>) {
      expect(await start(link, headers)).toEqual({ status: 403, created: 0 });
    }
  });
  it("18. the pages Stripe sends people back to need no sign-in and promise nothing", async () => {
    expect(await (await call("/billing/done")).text()).toContain("when Stripe confirms");
    expect(await (await call("/billing/cancelled")).text()).toContain("Nothing was charged");
  });
});

describe("what we send to Stripe", () => {
  const answers = (...bodies: Array<{ status?: number; body: object }>) => {
    const sent: Array<{ method: string; url: string; form: Record<string, string>; headers: Headers }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      sent.push({ method: request.method, url: request.url, form: Object.fromEntries(new URLSearchParams(await request.text())), headers: request.headers });
      const next = bodies.shift()!;
      return Response.json(next.body, { status: next.status ?? 200 });
    });
    return sent;
  };
  const session = (status: string) => ({ id: "cs_test_1", url: "https://checkout.stripe.com/c/1", status });

  it("19. a Checkout session: one monthly plan, our two pages, one hour, and no metadata", async () => {
    const sent = answers({ body: session("open") });
    expect(await realStripe.createCheckout({ priceId: "price_1", successUrl: "https://a.example/ok", cancelUrl: "https://a.example/no" }))
      .toEqual({ id: "cs_test_1", url: "https://checkout.stripe.com/c/1" });
    const { expires_at, ...form } = sent[0]!.form;
    expect(sent[0]!.method + " " + sent[0]!.url).toBe("POST https://api.stripe.com/v1/checkout/sessions");
    expect(sent[0]!.headers.get("authorization")).toBe(`Bearer ${env.STRIPE_SECRET_KEY}`);
    expect(form).toEqual({ mode: "subscription", "line_items[0][price]": "price_1", "line_items[0][quantity]": "1", success_url: "https://a.example/ok", cancel_url: "https://a.example/no" });
    expect(Math.abs(Number(expires_at) - nowSeconds() - 3600)).toBeLessThan(5);
  });
  it("20. closing a page: an open one is expired, a paid one is reported and left alone", async () => {
    const sent = answers({ body: session("open") }, { body: session("expired") }, { body: session("complete") });
    expect(await realStripe.closeCheckout("cs_test_1")).toBe("closed");
    expect(await realStripe.closeCheckout("cs_test_1")).toBe("completed");
    expect(sent.map((s) => `${s.method} ${s.url.split("/v1/")[1]}`)).toEqual([
      "GET checkout/sessions/cs_test_1", "POST checkout/sessions/cs_test_1/expire", "GET checkout/sessions/cs_test_1"]);
  });
  it("21. a subscription's state is read from its item, and a cancellation from either field", async () => {
    const answer = (over: object) => ({ body: { id: "sub_1", status: "active", cancel_at: null, cancel_at_period_end: false, items: { data: [{ current_period_start: 10, current_period_end: 20, price: { id: "price_1" } }] }, ...over } });
    answers(answer({}), answer({ cancel_at_period_end: true }), answer({ cancel_at: 15 }), { body: { data: [session("complete")] } }, { body: { data: [] } });
    expect(await realStripe.subscription("sub_1")).toEqual({ id: "sub_1", status: "active", priceId: "price_1", periodStart: 10, periodEnd: 20, endsAt: null });
    expect((await realStripe.subscription("sub_1")).endsAt).toBe(20);
    expect((await realStripe.subscription("sub_1")).endsAt).toBe(15);
    expect(await realStripe.sessionForSubscription("sub_1")).toBe("cs_test_1");
    expect(await realStripe.sessionForSubscription("sub_1")).toBeNull();
  });
  it("22. Stripe's error text never gets into our error, because it can quote a key", async () => {
    answers({ status: 401, body: { error: { type: "invalid_request_error", code: "api_key_expired", message: `Expired API Key provided: ${env.STRIPE_SECRET_KEY}` } } });
    const error = await realStripe.subscription("sub_1").catch((e: unknown) => e);
    expect(error).toMatchObject({ type: "invalid_request_error", code: "api_key_expired" });
    expect(String(error)).not.toContain(env.STRIPE_SECRET_KEY);
  });
});
