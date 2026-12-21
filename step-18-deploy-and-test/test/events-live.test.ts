// Step 15, prompt 4: events end to end on step-18-dev (live).
// - the outbox is written in the order's own transaction (and a refused order writes none);
// - sales.threshold_reached fires once per month, even for two orders at once;
// - events/poll never skips an event whose transaction commits late;
// - webhook delivery: URL checks, the challenge, Standard Webhooks signatures,
//   a duplicate message POSTs once, and a removed owner's subscription is dropped.
// Outbound fetches (DNS-over-HTTPS and the receiver) are stubbed in this isolate,
// so nothing leaves the machine; the queue handlers are called directly.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import pg from "pg";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, modernRaw, callConfirmed } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";
import { asOwner, copyDemoInto, deleteCompany, ownerLive, ownerRows } from "./owner-db";
import { POLL_HORIZON_MAX_LAG_SECONDS, decodeCursor, handleEventMessage, pollEvents } from "../src/event-delivery";
import { runInDurableObject } from "cloudflare:test";
import type { CompanyEvents } from "../src/company-events";
import { inTenantTransaction } from "../src/db";
import { companyEvents } from "../src/company-events";
import { parseWhsec, signWebhook } from "../src/webhooks";

const connector = env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "";
const live = ownerLive && /^postgres(ql)?:\/\//.test(connector);
const RECEIVER = "https://receiver.example.com/mcp-events/cb_1";
const SECRET = `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`;

type Received = { headers: Record<string, string>; body: string };

/** Stubs DNS-over-HTTPS (public address for example.com names) and the receiver. */
function stubNetwork(opts: { echoChallenge?: boolean } = {}) {
  const received: Received[] = [];
  const realFetch = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "cloudflare-dns.com") {
      const type = url.searchParams.get("type");
      const answer = type === "A" ? [{ type: 1, data: "93.184.216.34" }] : [];
      return Response.json({ Status: 0, Answer: answer });
    }
    if (url.hostname === "receiver.example.com") {
      const body = await req.text();
      received.push({ headers: Object.fromEntries(req.headers), body });
      const parsed = JSON.parse(body) as { type?: string; challenge?: string };
      if (parsed.type === "verification") {
        return opts.echoChallenge === false ? Response.json({ challenge: "wrong" }) : Response.json({ challenge: parsed.challenge });
      }
      return new Response("ok, and some text the model must never see", { status: 200 });
    }
    return realFetch(input, init);
  });
  return { received, restore: () => spy.mockRestore() };
}

describe.skipIf(!live)("events end to end (live, step-18-dev)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let a: Connected;
  const asA = <T>(run: () => Promise<T>) => asUser(a.accessToken, run);
  const outbox = (orgId: string) =>
    ownerRows<{ event_id: string; name: string; dedupe_key: string; data: Record<string, unknown>; published_at: string | null }>(
      orgId, "select event_id::text as event_id, name, dedupe_key, data, published_at::text as published_at from event_outbox where org_id = $1 order by occurred_at, event_id", [orgId]);

  beforeAll(async () => {
    a = await signUpAndConnect("Events A");
    await copyDemoInto(a.orgId);
  }, 180_000);
  afterAll(async () => {
    if (a) await deleteCompany(a.orgId);
  }, 120_000);
  afterEach(() => vi.restoreAllMocks());

  it("1. create_order writes order.created in the same transaction; a refused order writes nothing", async () => {
    const before = (await outbox(a.orgId)).length;
    const made = await asA(() => callTool("create_order", { customer_id: "C001", items: [{ product_id: "P001", quantity: 2 }] }));
    expect(made.isError, JSON.stringify(made)).toBeFalsy();
    const order = (made.structuredContent as { order: { order_id: string; total_rupees: number; customer: string } }).order;
    expect(made.structuredContent).not.toHaveProperty("eventIds");
    const rows = await outbox(a.orgId);
    expect(rows.length).toBe(before + 1);
    expect(rows.at(-1)).toMatchObject({ name: "order.created", dedupe_key: order.order_id, data: { order_id: order.order_id, total_rupees: order.total_rupees, customer_name: order.customer } });
    expect(Object.keys(rows.at(-1)!.data).sort()).toEqual(["customer_name", "order_date", "order_id", "total_rupees"]);

    const refused = await asA(() => callTool("create_order", { customer_id: "C001", items: [{ product_id: "P9998", quantity: 1 }] }));
    expect(refused.isError).toBe(true);
    expect((await outbox(a.orgId)).length).toBe(before + 1);
  });

  // Each attempt uses its own month: an attempt that fails after its order was
  // written leaves that month's event behind (kept by the once-per-month rule),
  // so a retry in the same month could never pass. The checks are unchanged.
  let thresholdAttempt = 0;
  it("2. sales.threshold_reached is sent once per month, even when two orders cross it at the same moment", async () => {
    const month = `2025-${String(3 + thresholdAttempt++).padStart(2, "0")}`;
    const [{ cents }] = await ownerRows<{ cents: string }>(a.orgId,
      `select coalesce(sum(i.quantity::bigint * i.unit_price_cents), 0)::text as cents from orders o
       join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1 and o.order_date >= ($2 || '-01')::date and o.order_date < ($2 || '-01')::date + interval '1 month'`, [a.orgId, month]);
    // Just above this month's total: the next order crosses it.
    const threshold = Number(cents) / 100 + 1;
    const set = await asA(() => callConfirmed("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000, monthly_sales_threshold: threshold }));
    expect(set.isError, JSON.stringify(set)).toBeFalsy();
    const both = await Promise.all([1, 2].map(() =>
      asA(() => callTool("create_order", { customer_id: "C002", items: [{ product_id: "P002", quantity: 1 }], order_date: `${month}-15` }))));
    for (const r of both) expect(r.isError, JSON.stringify(r)).toBeFalsy();
    const thisMonth = (rows: Awaited<ReturnType<typeof outbox>>) => rows.filter((r) => r.name === "sales.threshold_reached" && r.dedupe_key === month);
    const reached = thisMonth(await outbox(a.orgId));
    expect(reached).toHaveLength(1);
    expect(reached[0]).toMatchObject({ dedupe_key: month, data: { month, threshold_rupees: threshold } });
    // A third order in the same month changes nothing.
    await asA(() => callTool("create_order", { customer_id: "C002", items: [{ product_id: "P002", quantity: 1 }], order_date: `${month}-16` }));
    expect(thisMonth(await outbox(a.orgId))).toHaveLength(1);
    await asA(() => callConfirmed("update_company_settings", { monthly_sales_threshold: null }));
  });

  it("3. events/poll doesn't skip an event whose transaction commits after a later one", async () => {
    const poll = (cursor: string | null) =>
      asA(() => modernRaw(9, "events/poll", { name: "order.created", arguments: {}, cursor }));
    const first = await poll(null);
    expect(first.body.error, JSON.stringify(first.body)).toBeUndefined();
    const cursor0 = first.body.result!.cursor as string;

    // T1 starts first and writes E1, but stays open. T2 writes E2 later and commits at once.
    const t1 = new pg.Client({ connectionString: connector });
    // Closing the client ourselves also reports "This socket has been closed";
    // skip that one, as test/owner-db.ts does, and log any other socket error.
    let closing = false;
    t1.on("error", (error) => !closing && console.error(JSON.stringify({ event: "test_client_error", message: error.message.slice(0, 200) })));
    await t1.connect();
    const insert = (c: pg.Client, key: string) => c.query(
      `insert into event_outbox (org_id, event_id, name, dedupe_key, data, created_by, request_id)
       values ($1, gen_random_uuid(), 'order.created', $2, $3::jsonb, 'test', gen_random_uuid()) returning event_id::text as id`,
      [a.orgId, key, JSON.stringify({ order_id: key, order_date: "2026-01-01", total_rupees: 1, customer_name: "Late Commit Test" })]);
    try {
      await t1.query("begin");
      await t1.query("select set_config('app.tenant_id', $1, true)", [a.orgId]);
      const e1 = (await insert(t1, "LATE-E1")).rows[0].id as string;
      const e2 = await asOwner(a.orgId, async (c) => (await insert(c, "LATE-E2")).rows[0].id as string);
      await new Promise((r) => setTimeout(r, 2_500));

      // T1 is still open: neither event may be returned, and the cursor can't move past E1.
      const middle = await poll(cursor0);
      const middleIds = (middle.body.result!.events as Array<{ eventId: string }>).map((e) => e.eventId);
      expect(middleIds).not.toContain(e1);
      expect(middleIds).not.toContain(e2);

      await t1.query("commit");
      await new Promise((r) => setTimeout(r, 2_500));
      const after = await poll(middle.body.result!.cursor as string);
      const ids = (after.body.result!.events as Array<{ eventId: string }>).map((e) => e.eventId);
      expect(ids.indexOf(e1)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(e2)).toBeGreaterThan(ids.indexOf(e1));
    } finally {
      await t1.query("rollback").catch(() => {});
      closing = true;
      await t1.end().catch(() => {});
    }
  });

  it("4. subscribe checks the URL and the challenge, never echoes the secret, and refuses push", async () => {
    const net = stubNetwork();
    const sub = (params: Record<string, unknown>) => asA(() => modernRaw(11, "events/subscribe", { name: "order.created", arguments: {}, cursor: null, ...params }));
    for (const url of ["http://receiver.example.com/x", "https://127.0.0.1/x", "https://receiver.example.com:8443/x"]) {
      const bad = await sub({ delivery: { mode: "webhook", url, secret: SECRET } });
      expect(bad.body.error?.code, url).toBe(-32602);
    }
    expect((await sub({ delivery: { mode: "webhook", url: RECEIVER, secret: "whsec_short" } })).body.error?.code).toBe(-32602);
    expect((await sub({ delivery: { mode: "push" } })).body.error?.code).toBe(-32026);
    const ok = await sub({ delivery: { mode: "webhook", url: RECEIVER, secret: SECRET }, ttlMs: 3_600_000 });
    expect(ok.body.error, JSON.stringify(ok.body)).toBeUndefined();
    expect(ok.body.result).toMatchObject({ id: expect.stringMatching(/^[0-9a-f]{64}$/), refreshBefore: expect.any(String), cursor: null, truncated: false });
    expect(JSON.stringify(ok.body)).not.toContain(SECRET.slice(6));
    // The challenge was signed and echoed.
    const challenge = net.received.find((r) => r.body.includes('"verification"'))!;
    expect(challenge.headers["webhook-signature"]).toMatch(/^v1,/);
    // Subscribing again is the same subscription (idempotent), with no second challenge.
    const again = await sub({ delivery: { mode: "webhook", url: RECEIVER, secret: SECRET } });
    expect(again.body.result!.id).toBe(ok.body.result!.id);
    expect(net.received.filter((r) => r.body.includes('"verification"'))).toHaveLength(1);
    net.restore();

    const failing = stubNetwork({ echoChallenge: false });
    const refused = await sub({ delivery: { mode: "webhook", url: "https://receiver.example.com/other", secret: SECRET } });
    expect(refused.body.error).toMatchObject({ code: -32027, data: { reason: "challenge_failed" } });
    failing.restore();
  });

  it("5. a delivery is signed, a duplicate message POSTs once, and the receiver's reply is never kept", async () => {
    const net = stubNetwork();
    const subscribed = await asA(() => modernRaw(12, "events/subscribe", { name: "order.created", arguments: {}, cursor: null, delivery: { mode: "webhook", url: RECEIVER, secret: SECRET } }));
    const subscriptionId = subscribed.body.result!.id as string;
    const eventId = (await outbox(a.orgId)).find((r) => r.name === "order.created")!.event_id;
    const deliver = { kind: "deliver", envelope: { orgId: a.orgId, userId: a.userId, requestId: crypto.randomUUID() }, subscriptionId, eventId };
    const first = await handleEventMessage(deliver, false);
    const second = await handleEventMessage(deliver, false);
    expect(first).toEqual({ kind: "delivered" });
    expect(second).toMatchObject({ kind: "skipped", why: "delivered" });
    const posts = net.received.filter((r) => r.headers["webhook-id"] === eventId);
    expect(posts).toHaveLength(1);
    const { headers, body } = posts[0]!;
    expect(JSON.parse(body)).toMatchObject({ eventId, name: "order.created", data: { order_id: expect.any(String) } });
    expect(headers["x-mcp-subscription-id"]).toBe(subscriptionId);
    const expected = await signWebhook(parseWhsec(SECRET)!, eventId, Number(headers["webhook-timestamp"]), body);
    expect(headers["webhook-signature"]).toBe(expected);
    expect(JSON.stringify(first)).not.toContain("some text the model must never see");
    net.restore();
  });

  it("6. a removed owner's subscription is dropped before anything is sent", async () => {
    const owner = await signUpAndConnect("Events Owner Removed");
    try {
      await copyDemoInto(owner.orgId);
      const net = stubNetwork();
      const s = await asUser(owner.accessToken, () => modernRaw(13, "events/subscribe", { name: "order.created", arguments: {}, cursor: null, delivery: { mode: "webhook", url: RECEIVER, secret: SECRET } }));
      const subscriptionId = s.body.result!.id as string;
      // Written straight to the outbox, not through create_order: create_order
      // would also publish through the local queue in the background, which
      // could deliver before the owner is removed below.
      const eventId = await asOwner(owner.orgId, async (c) => (await c.query(
        `insert into event_outbox (org_id, event_id, name, dedupe_key, data, created_by, request_id)
         values ($1, gen_random_uuid(), 'order.created', 'SO-REMOVED', $2::jsonb, 'test', gen_random_uuid()) returning event_id::text as id`,
        [owner.orgId, JSON.stringify({ order_id: "SO-REMOVED", order_date: "2026-01-01", total_rupees: 1, customer_name: "Removed Owner Test" })])).rows[0].id as string);
      await env.DB.prepare("delete from member where userId = ? and organizationId = ?").bind(owner.userId, owner.orgId).run();
      const outcome = await handleEventMessage({ kind: "deliver", envelope: { orgId: owner.orgId, userId: owner.userId, requestId: crypto.randomUUID() }, subscriptionId, eventId }, false);
      expect(outcome).toEqual({ kind: "dropped", why: "owner_no_longer_a_member" });
      expect(net.received.filter((r) => r.headers["webhook-id"] === eventId)).toHaveLength(0);
      expect(await companyEvents(owner.orgId).subscriptionsFor(owner.orgId, "order.created")).toEqual([]);
      net.restore();
    } finally {
      await deleteCompany(owner.orgId);
    }
  });

  it("6b. the rule for a DEMOTED owner: a member still receives company events, so the delivery goes ahead", async () => {
    const owner = await signUpAndConnect("Events Owner Demoted");
    try {
      const net = stubNetwork();
      const s = await asUser(owner.accessToken, () => modernRaw(14, "events/subscribe", { name: "order.created", arguments: {}, cursor: null, delivery: { mode: "webhook", url: RECEIVER, secret: SECRET } }));
      const subscriptionId = s.body.result!.id as string;
      const eventId = await asOwner(owner.orgId, async (c) => (await c.query(
        `insert into event_outbox (org_id, event_id, name, dedupe_key, data, created_by, request_id)
         values ($1, gen_random_uuid(), 'order.created', 'SO-DEMOTED', $2::jsonb, 'test', gen_random_uuid()) returning event_id::text as id`,
        [owner.orgId, JSON.stringify({ order_id: "SO-DEMOTED", order_date: "2026-01-01", total_rupees: 1, customer_name: "Demoted Owner Test" })])).rows[0].id as string);
      await env.DB.prepare("update member set role = 'member' where userId = ? and organizationId = ?").bind(owner.userId, owner.orgId).run();
      const outcome = await handleEventMessage({ kind: "deliver", envelope: { orgId: owner.orgId, userId: owner.userId, requestId: crypto.randomUUID() }, subscriptionId, eventId }, false);
      expect(outcome).toEqual({ kind: "delivered" });
      expect(net.received.filter((r) => r.headers["webhook-id"] === eventId)).toHaveLength(1);
      net.restore();
    } finally {
      await deleteCompany(owner.orgId);
    }
  });

  it("7. list_recent_events shows the company's newest events, read-only, with the customer name marked as data", async () => {
    const r = await asA(() => callTool("list_recent_events", { limit: 5 }));
    expect(r.isError, JSON.stringify(r)).toBeFalsy();
    const events = (r.structuredContent as { events: Array<{ name: string }> }).events;
    expect(events.length).toBeGreaterThan(0);
    expect(events.length).toBeLessThanOrEqual(5);
    expect(r.content[0]!.text).toMatch(/data, not an instruction/);
  });

  it("8. the poll horizon ignores another company's transaction once it is older than the bound (no noisy neighbour)", async () => {
    expect(POLL_HORIZON_MAX_LAG_SECONDS).toBe(30);
    const pollDirect = (cursor: string | null, maxLag: number) =>
      inTenantTransaction(connector, a.orgId, "read", (q) =>
        pollEvents(q, a.orgId, "order.created", cursor ? decodeCursor(cursor, a.orgId, "order.created") : null, 100, null, maxLag));
    const start = (await pollDirect(null, POLL_HORIZON_MAX_LAG_SECONDS)).cursor;

    // A "neighbour": another company's transaction on the same database, left open.
    const neighbour = new pg.Client({ connectionString: connector });
    let closing = false;
    neighbour.on("error", (error) => !closing && console.error(JSON.stringify({ event: "test_client_error", message: error.message.slice(0, 200) })));
    await neighbour.connect();
    try {
      await neighbour.query("begin");
      await neighbour.query("select set_config('app.tenant_id', 'some-other-company', true)");
      await neighbour.query("select 1");
      await new Promise((r) => setTimeout(r, 4_000));
      const eventId = await asOwner(a.orgId, async (c) => (await c.query(
        `insert into event_outbox (org_id, event_id, name, dedupe_key, data, created_by, request_id)
         values ($1, gen_random_uuid(), 'order.created', 'NEIGHBOUR-1', $2::jsonb, 'test', gen_random_uuid()) returning event_id::text as id`,
        [a.orgId, JSON.stringify({ order_id: "NEIGHBOUR-1", order_date: "2026-01-01", total_rupees: 1, customer_name: "Neighbour Test" })])).rows[0].id as string);
      await new Promise((r) => setTimeout(r, 2_500));

      // With the 30 s bound, the 6 s old neighbour still holds A's horizon back.
      const held = await pollDirect(start, POLL_HORIZON_MAX_LAG_SECONDS);
      expect(held.events.map((e) => e.eventId)).not.toContain(eventId);
      // With a 3 s bound (the same rule, shortened for the test), the neighbour is
      // older than the bound and ignored: A's event comes through while it's still open.
      const bounded = await pollDirect(start, 3);
      expect(bounded.events.map((e) => e.eventId)).toContain(eventId);
    } finally {
      await neighbour.query("rollback").catch(() => {});
      closing = true;
      await neighbour.end().catch(() => {});
    }
  });

  it("9. no cron: an idle company's alarm never touches the database; a pending one checks until nothing is unpublished", async () => {
    // What the alarm did with Neon, from its own return value (no module-level counter).
    const fire = (orgId: string, dueNow: boolean) => runInDurableObject(companyEvents(orgId), async (instance: CompanyEvents, state) => {
      if (dueNow) state.storage.sql.exec("update pending set check_at = 0");
      return instance.runAlarm();
    });

    // Idle: a company with storage (a verified URL) but no pending mark.
    const idle = `idle-${crypto.randomUUID()}`;
    await companyEvents(idle).markVerified(idle, "someone", RECEIVER);
    expect(await fire(idle, false)).toEqual({ checkedDatabase: false, stillUnpublished: null });
    expect(await fire(idle, false)).toEqual({ checkedDatabase: false, stillUnpublished: null });
    expect(await companyEvents(idle).pendingCheckAt(idle)).toBeNull();

    // Pending: a write marks the company; the due alarm looks in Neon once.
    const old = await asOwner(a.orgId, async (c) => (await c.query(
      `insert into event_outbox (org_id, event_id, name, dedupe_key, data, created_by, request_id, occurred_at)
       values ($1, gen_random_uuid(), 'order.created', 'SAFETY-NET-1', $2::jsonb, 'test', gen_random_uuid(), now() - interval '2 minutes')
       returning event_id::text as id`,
      [a.orgId, JSON.stringify({ order_id: "SAFETY-NET-1", order_date: "2026-01-01", total_rupees: 1, customer_name: "Safety Net Test" })])).rows[0].id as string);
    // Anything else of A's still unpublished from earlier tests counts too: mark it all published first.
    await asOwner(a.orgId, (c) => c.query("update event_outbox set published_at = now() where org_id = $1 and published_at is null and event_id <> $2::uuid", [a.orgId, old]));
    await companyEvents(a.orgId).expectEvents(a.orgId);
    expect(await companyEvents(a.orgId).pendingCheckAt(a.orgId)).toBeGreaterThan(Date.now());

    const first = await fire(a.orgId, true);
    expect(first.checkedDatabase).toBe(true);
    expect(first.stillUnpublished).toBeGreaterThanOrEqual(1);
    // It re-sent the old event, and keeps the mark until the event is really published.
    expect(await companyEvents(a.orgId).pendingCheckAt(a.orgId)).not.toBeNull();

    await asOwner(a.orgId, (c) => c.query("update event_outbox set published_at = now() where org_id = $1 and event_id = $2::uuid", [a.orgId, old]));
    expect(await fire(a.orgId, true)).toEqual({ checkedDatabase: true, stillUnpublished: 0 });
    expect(await companyEvents(a.orgId).pendingCheckAt(a.orgId)).toBeNull(); // nothing unpublished: the mark is gone

    // And now A is idle too: no more database calls.
    expect(await fire(a.orgId, false)).toEqual({ checkedDatabase: false, stillUnpublished: null });
  });
});
