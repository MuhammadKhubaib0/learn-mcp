// The transactional outbox (step 15): events are written in the SAME
// transaction as the change that caused them, then published after the commit.
//
// Plan (why it looks like this):
// 1. recordOrderEvents runs inside createOrder's transaction, after the order
//    and its lines are inserted. If anything later rolls the order back, its
//    events go too: nothing is ever announced that isn't in the database.
// 2. order.created gets dedupe_key = the order ID, so the same order can't have
//    two order.created rows (the unique index in migration 0017 refuses one).
// 3. sales.threshold_reached: with the company's monthly_sales_threshold set,
//    the month's total (the order's month, from order_date) is summed in the
//    same transaction. At or over the threshold, one row is inserted with
//    dedupe_key = the month and "on conflict do nothing": the first order to
//    reach it writes the event, every later one finds it there. Two orders
//    committing at the same moment can't both win, because the database
//    decides. (createOrder's per-company advisory lock already serialises
//    orders, but the unique index doesn't depend on that.)
// 4. Each row carries the tenant envelope's parts: org_id (row-level security
//    checks it on insert), created_by and request_id.
// 5. Publishing is a separate step (publishEvents), after the commit, and may
//    fail without losing anything: expectEvents, called BEFORE the write, left
//    a pending mark on the company's CompanyEvents object, whose alarm finds
//    any unpublished row about two minutes later (src/company-events.ts).

import { env } from "cloudflare:workers";
import type { Query } from "./db";
import { type EventName, checkEventData } from "./events";
import type { TenantEnvelope } from "./tenant";
import { span } from "./observe";

export type OrderForEvent = {
  order_id: string;
  order_date: string;
  customer: string;
  total_cents: number;
};

async function insertEvent(query: Query, who: TenantEnvelope, name: EventName, dedupeKey: string, data: unknown): Promise<string | null> {
  const checked = checkEventData(name, data);
  const rows = await query<{ event_id: string }>(
    `insert into event_outbox (org_id, event_id, name, dedupe_key, data, created_by, request_id)
     values ($1, gen_random_uuid(), $2, $3, $4::jsonb, $5, $6)
     on conflict (org_id, name, dedupe_key) do nothing
     returning event_id::text as event_id`,
    [who.orgId, name, dedupeKey, JSON.stringify(checked), who.userId, who.requestId],
  );
  return rows[0]?.event_id ?? null;
}

/**
 * One transaction's memory of the company's monthly threshold, so a batch of
 * orders (an import) reads the setting once, not once per order. Pass the same
 * object for every order in the transaction; leave it out for a single order.
 */
export type EventSettingsCache = { thresholdCents?: number | null };

/**
 * Writes this new order's events in the caller's transaction. Returns the IDs
 * of the events it wrote (order.created, plus sales.threshold_reached when this
 * order is the first to reach the month's threshold).
 */
export async function recordOrderEvents(query: Query, who: TenantEnvelope, order: OrderForEvent, cache: EventSettingsCache = {}): Promise<string[]> {
  const ids: string[] = [];
  const created = await insertEvent(query, who, "order.created", order.order_id, {
    order_id: order.order_id,
    order_date: order.order_date,
    total_rupees: order.total_cents / 100,
    customer_name: order.customer.slice(0, 200),
  });
  if (created) ids.push(created);

  if (cache.thresholdCents === undefined) {
    const [settings] = await query<{ threshold: string | null }>(
      "select monthly_sales_threshold_cents::text as threshold from company_settings where org_id = $1",
      [who.orgId],
    );
    cache.thresholdCents = settings?.threshold ? Number(settings.threshold) : null;
  }
  if (cache.thresholdCents === null) return ids; // off (no settings, or null)
  const threshold = cache.thresholdCents;
  const month = order.order_date.slice(0, 7);
  const [total] = await query<{ cents: string }>(
    `select coalesce(sum(i.quantity::bigint * i.unit_price_cents), 0)::text as cents
     from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
     where o.org_id = $1 and o.order_date >= ($2 || '-01')::date and o.order_date < (($2 || '-01')::date + interval '1 month')`,
    [who.orgId, month],
  );
  const cents = Number(total!.cents);
  if (cents >= threshold) {
    const reached = await insertEvent(query, who, "sales.threshold_reached", month, {
      month,
      total_rupees: cents / 100,
      threshold_rupees: threshold / 100,
    });
    if (reached) ids.push(reached);
  }
  return ids;
}

/**
 * Before a write that can make events: mark the company as pending, so its
 * CompanyEvents alarm checks the outbox later even if the publish after the
 * commit never happens (a failed send, or the Worker stopping in between).
 * A failure here is logged; the publish after the commit still runs.
 */
export async function expectEvents(orgId: string): Promise<void> {
  try {
    const { companyEvents } = await import("./company-events");
    await companyEvents(orgId).expectEvents(orgId);
  } catch (error) {
    console.error(JSON.stringify({ event: "event_pending_mark_failed", orgId, message: error instanceof Error ? error.message.slice(0, 200) : "failed" }));
  }
}

/** What the events queue carries: which events to publish, for which company, started by whom. */
export type PublishMessage = { kind: "publish"; envelope: TenantEnvelope; eventIds: string[] };

/**
 * After the commit: hands the new events to the events queue. A failure here
 * loses nothing (the rows stay unpublished, and the company's pending mark
 * has its CompanyEvents alarm send them), so it is logged, never thrown at the user.
 */
export async function publishEvents(envelope: TenantEnvelope, eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return;
  try {
    const message: PublishMessage = { kind: "publish", envelope, eventIds };
    await span("queue.send", { orgId: envelope.orgId, requestId: envelope.requestId, kind: "event_publish", messages: 1 }, () => env.EVENTS.send(message));
  } catch (error) {
    console.error(JSON.stringify({
      event: "event_publish_failed", orgId: envelope.orgId, requestId: envelope.requestId, count: eventIds.length,
      message: error instanceof Error ? error.message.slice(0, 200) : "send failed",
    }));
  }
}
