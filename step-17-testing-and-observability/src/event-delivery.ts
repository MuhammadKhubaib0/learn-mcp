// Getting events to clients (step 15): the events queue consumer, the safety
// net that catches unpublished events, events/poll and list_recent_events.
//
// Plan (why it looks like this):
// 1. "publish" messages (sent after a commit, or by the safety net): read the events
//    from that company's outbox, find the company's subscriptions for each
//    event name in its CompanyEvents object, send one "deliver" message per
//    (event, subscription), then mark the events published. Publishing is a
//    company fact, not an action of the person who caused it, so it runs as the
//    service for that company; every DELIVERY re-checks the subscription's
//    owner (point 2).
// 2. "deliver" messages: take the (subscription, event) pair in CompanyEvents
//    (a duplicate message finds it delivered and stops), re-check that the
//    subscription's owner is STILL a member of the company in D1 (removed:
//    drop the subscription, send nothing), re-check the callback URL, then one
//    signed POST. 2xx: delivered. 410: the receiver says it's gone, so the
//    subscription is dropped. 413: never retried. Anything else: the message is
//    retried (3 times, then the dead-letter queue records it).
// 3. Every message carries the tenant envelope (orgId, userId, requestId). The
//    company in it chooses the database and the CompanyEvents object; the
//    outbox read runs under that company's row-level security, so a message
//    naming one company can't touch another's rows.
// 4. The safety net (sweepCompany) runs as the service identity
//    "service.event-publisher", for ONE company, under that company's own
//    tenant, and only when that company's CompanyEvents object has a pending
//    mark (set just before a write that can make events). It sends any event
//    still unpublished after a minute. Row-level security stays forced; nothing
//    reads across companies, and an idle company never touches Neon. (An
//    every-minute cron did this at first; it would have kept Neon awake.)
// 5. events/poll returns only events older than the HORIZON: the start of the
//    oldest other open transaction of the connector role in that database (and
//    at least a few seconds ago). An event is stamped inside its transaction, so
//    an earlier-stamped event that commits later belongs to a transaction that
//    is still open, which holds the horizon back. A cursor can never move past
//    an event that becomes visible later. (NOTES.md has the failed first plan.)

import { env } from "cloudflare:workers";
import { z } from "zod";
import { companyEvents } from "./company-events";
import { type Query, inTenantTransaction } from "./db";
import { type EventName, type EventOccurrence, isEventName } from "./events";
import { publishEvents } from "./outbox";
import { errorTypeOf, logJob, span } from "./observe";
import { databaseUrlFor, routeFor } from "./router";
import { TenantEnvelopeSchema, type TenantEnvelope, reloadTenant } from "./tenant";
import { MAX_BODY_BYTES, checkCallbackUrl, parseWhsec, postSigned, reasonOf } from "./webhooks";

export const EVENTS_QUEUE = "learn-mcp-step-17-events";
export const EVENTS_DLQ = "learn-mcp-step-17-events-dlq";
export const SERVICE_USER = "service.event-publisher";
export const RETRY_DELAY_SECONDS = 30;
/** An event still unpublished after this long is sent by the safety net (sweepCompany). */
export const SWEEP_AFTER_SECONDS = 60;
/** The safety margin under the poll horizon. */
export const POLL_MARGIN_SECONDS = 2;
/**
 * The horizon never waits for a transaction older than this, and is never
 * more than this far in the past. stockroom_app is shared by every company on
 * a database, so pg_stat_activity shows other companies' transactions too:
 * without a bound, one company's long transaction would hold back every
 * company's polls (a noisy neighbour), and the horizon in A's cursor would
 * follow B's activity (a timing side channel: no data, but a signal). The
 * price: an event whose own transaction runs longer than this before it
 * commits can be passed by a poll cursor (it still reaches list_recent_events
 * and webhooks). NOTES.md records both sides.
 */
export const POLL_HORIZON_MAX_LAG_SECONDS = 30;
export const POLL_NEXT_MS = 30_000;
export const POLL_MAX_EVENTS = 100;

const Uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const PublishSchema = z.strictObject({ kind: z.literal("publish"), envelope: TenantEnvelopeSchema, eventIds: z.array(Uuid).min(1).max(100) });
const DeliverSchema = z.strictObject({ kind: z.literal("deliver"), envelope: TenantEnvelopeSchema, subscriptionId: z.string().regex(/^[0-9a-f]{64}$/), eventId: Uuid });
const MessageSchema = z.discriminatedUnion("kind", [PublishSchema, DeliverSchema]);
type DeliverMessage = z.infer<typeof DeliverSchema>;

/** The service's envelope for a company (the safety net, and publishing). */
export function serviceEnvelope(orgId: string, requestId: string = crypto.randomUUID()): TenantEnvelope {
  return { orgId, userId: SERVICE_USER, requestId };
}

/** One transaction in a company's own database, as the service (no person). */
async function asCompany<T>(orgId: string, mode: "read" | "write", work: (query: Query) => Promise<T>): Promise<T> {
  const route = await routeFor(orgId);
  return inTenantTransaction(databaseUrlFor(route), orgId, mode, work);
}

/** The least-privilege database role for work no person is behind (migration 0018). */
export const PUBLISHER_ROLE = "stockroom_publisher";

/**
 * Step 16: asCompany, but switched to stockroom_publisher for the whole
 * transaction (SET LOCAL ROLE, which ends with the transaction). That role can
 * only read event_outbox and set published_at, so a bug here can't write an
 * order or any other table: Postgres refuses it. Row-level security still
 * applies, to the company set for the transaction. Used by the safety net and
 * the publish step.
 */
export function asPublisher<T>(orgId: string, mode: "read" | "write", work: (query: Query) => Promise<T>): Promise<T> {
  return asCompany(orgId, mode, async (query) => {
    await query(`set local role ${PUBLISHER_ROLE}`);
    return work(query);
  });
}

type OutboxRow = { event_id: string; name: string; data: Record<string, unknown>; occurred_at: string };
const OCCURRED = `to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

// ---- The queue consumer -----------------------------------------------------------

export type EventOutcome =
  | { kind: "ignored" }
  | { kind: "published"; events: number; deliveries: number }
  | { kind: "delivered" | "skipped" | "dropped" | "failed"; why?: string };

async function handlePublish(msg: z.infer<typeof PublishSchema>): Promise<EventOutcome> {
  const { orgId } = msg.envelope;
  const rows = await asPublisher(orgId, "read", (q) =>
    q<OutboxRow>(`select event_id::text as event_id, name, data, ${OCCURRED} as occurred_at
                  from event_outbox where org_id = $1 and event_id = any($2::uuid[])`, [orgId, msg.eventIds]));
  const company = companyEvents(orgId);
  const deliveries: DeliverMessage[] = [];
  for (const row of rows) {
    for (const subscriptionId of await company.subscriptionsFor(orgId, row.name)) {
      deliveries.push({ kind: "deliver", envelope: msg.envelope, subscriptionId, eventId: row.event_id });
    }
  }
  for (let i = 0; i < deliveries.length; i += 100) {
    const chunk = deliveries.slice(i, i + 100);
    await span("queue.send", { orgId: msg.envelope.orgId, requestId: msg.envelope.requestId, kind: "event_deliver", messages: chunk.length }, () => env.EVENTS.sendBatch(chunk.map((body) => ({ body }))));
  }
  // Only after the fan-out is queued: a crash before this line re-publishes,
  // and CompanyEvents skips pairs already delivered.
  if (rows.length > 0) {
    await asPublisher(orgId, "write", (q) =>
      q("update event_outbox set published_at = now() where org_id = $1 and event_id = any($2::uuid[]) and published_at is null", [orgId, rows.map((r) => r.event_id)]));
  }
  return { kind: "published", events: rows.length, deliveries: deliveries.length };
}

async function handleDeliver(msg: DeliverMessage): Promise<EventOutcome> {
  const { orgId, requestId } = msg.envelope;
  const company = companyEvents(orgId);
  const ticket = await company.beginDelivery(orgId, msg.subscriptionId, msg.eventId);
  if (!ticket.go) return { kind: "skipped", why: ticket.why };

  // The owner's right to this company's events, NOW (AGENTS.md: authority at run time).
  const owner = await reloadTenant({ orgId, userId: ticket.ownerUserId, requestId }, "events");
  if (!owner) {
    await company.dropSubscription(orgId, msg.subscriptionId, "owner_no_longer_a_member");
    return { kind: "dropped", why: "owner_no_longer_a_member" };
  }

  const [row] = await asCompany(orgId, "read", (q) =>
    q<OutboxRow>(`select event_id::text as event_id, name, data, ${OCCURRED} as occurred_at
                  from event_outbox where org_id = $1 and event_id = $2::uuid`, [orgId, msg.eventId]));
  if (!row || row.name !== ticket.name) {
    await company.finishDelivery(orgId, msg.subscriptionId, msg.eventId, "failed");
    return { kind: "failed", why: "no_such_event" };
  }

  const url = await checkCallbackUrl(ticket.url);
  if (!url.ok) {
    await company.dropSubscription(orgId, msg.subscriptionId, "callback_url_no_longer_allowed");
    return { kind: "dropped", why: "callback_url_no_longer_allowed" };
  }
  const keys = ticket.secrets.map(parseWhsec).filter((k): k is Uint8Array => k !== null);
  const occurrence: EventOccurrence = { eventId: row.event_id, name: row.name as EventName, timestamp: row.occurred_at, data: row.data, cursor: null };
  const body = JSON.stringify(occurrence);
  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES || keys.length === 0) {
    await company.finishDelivery(orgId, msg.subscriptionId, msg.eventId, "failed", "too_large");
    return { kind: "failed", why: "too_large" };
  }
  // webhook-id is the eventId, kept on every retry (ChatGPT's page and the spec).
  const result = await postSigned(ticket.url, keys, row.event_id, msg.subscriptionId, body);
  if (result.kind === "ok") {
    await company.finishDelivery(orgId, msg.subscriptionId, msg.eventId, "delivered");
    return { kind: "delivered" };
  }
  if (result.kind === "http" && result.status === 410) {
    await company.dropSubscription(orgId, msg.subscriptionId, "receiver_said_gone");
    return { kind: "dropped", why: "receiver_said_gone" };
  }
  if (result.kind === "http" && result.status === 413) {
    await company.finishDelivery(orgId, msg.subscriptionId, msg.eventId, "failed", "http_4xx");
    return { kind: "failed", why: "payload_too_large" };
  }
  await company.finishDelivery(orgId, msg.subscriptionId, msg.eventId, "retry", reasonOf(result));
  throw new Error(`delivery_retry:${reasonOf(result)}`);
}

/** A message that used up its retries: recorded on the subscription, never retried again. */
async function handleDead(body: unknown): Promise<EventOutcome> {
  const parsed = DeliverSchema.safeParse(body);
  if (!parsed.success) return { kind: "ignored" };
  const { orgId } = parsed.data.envelope;
  await companyEvents(orgId).finishDelivery(orgId, parsed.data.subscriptionId, parsed.data.eventId, "failed", "gave_up");
  return { kind: "failed", why: "gave_up_after_retries" };
}

export async function handleEventMessage(body: unknown, dead: boolean): Promise<EventOutcome> {
  if (dead) return handleDead(body);
  const parsed = MessageSchema.safeParse(body);
  if (!parsed.success) return { kind: "ignored" }; // not ours: acked and logged, never acted on
  return parsed.data.kind === "publish" ? handlePublish(parsed.data) : handleDeliver(parsed.data);
}

export async function consumeEvents(batch: MessageBatch<unknown>): Promise<void> {
  const dead = batch.queue === EVENTS_DLQ;
  for (const message of batch.messages) {
    const started = Date.now();
    const body = message.body as { kind?: unknown; envelope?: { orgId?: unknown; userId?: unknown; requestId?: unknown }; subscriptionId?: unknown; eventId?: unknown };
    const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : undefined);
    const ids = { orgId: text(body?.envelope?.orgId), userId: text(body?.envelope?.userId), requestId: text(body?.envelope?.requestId),
      message: text(body?.kind), subscriptionId: text(body?.subscriptionId), eventId: text(body?.eventId) };
    const kind = dead ? "event_dead_letter" : "event_message";
    try {
      // Step 17: one span and one job line per message (IDs and outcomes only).
      const outcome = await span(`queue.${kind}`, { orgId: ids.orgId, requestId: ids.requestId, kind: ids.message ?? kind, attempt: message.attempts },
        () => handleEventMessage(message.body, dead));
      message.ack();
      const { kind: result, ...rest } = outcome as { kind: string } & Record<string, string | number | boolean | null | undefined>;
      logJob({ kind, ...ids, outcome: result === "ignored" ? "ignored" : result === "failed" ? "failed" : "ok", result, ...rest, attempts: message.attempts, ms: Date.now() - started });
    } catch (error) {
      message.retry({ delaySeconds: RETRY_DELAY_SECONDS });
      logJob({ kind, ...ids, outcome: "retry", errorType: errorTypeOf(error), attempts: message.attempts, ms: Date.now() - started });
    }
  }
}

// ---- The safety net: one company, only when it has a pending mark ---------------

/** How many times the safety net has looked in Neon, in this isolate. The idle test reads it. */
export const sweepStats = { databaseChecks: 0 };

/**
 * Publishes one company's events still unpublished after SWEEP_AFTER_SECONDS,
 * under that company's own tenant. Returns how many were unpublished when it
 * looked, INCLUDING the ones it just re-sent: those count until the consumer
 * marks them published, so the caller keeps its pending mark and looks again,
 * and an event whose re-send also fails is never forgotten.
 */
export async function sweepCompany(orgId: string): Promise<{ published: number; stillUnpublished: number }> {
  return span("outbox.sweep", { orgId, kind: "event_sweep" }, () => sweepOnce(orgId), (r) => ({ rows: r.stillUnpublished, messages: r.published }));
}
async function sweepOnce(orgId: string): Promise<{ published: number; stillUnpublished: number }> {
  const started = Date.now();
  sweepStats.databaseChecks++;
  const rows = await asPublisher(orgId, "read", (q) =>
    q<{ event_id: string; due: boolean }>(`select event_id::text as event_id, occurred_at < now() - make_interval(secs => $2) as due
                                         from event_outbox where org_id = $1 and published_at is null
                                         order by occurred_at limit 200`, [orgId, SWEEP_AFTER_SECONDS]));
  const due = rows.filter((r) => r.due).map((r) => r.event_id).slice(0, 100);
  if (due.length > 0) await publishEvents(serviceEnvelope(orgId), due);
  const stillUnpublished = rows.length;
  logJob({ kind: "event_sweep", orgId, identity: SERVICE_USER, outcome: "ok", published: due.length, stillUnpublished, ms: Date.now() - started });
  return { published: due.length, stillUnpublished };
}

// ---- events/poll ----------------------------------------------------------------

const CursorSchema = z.strictObject({ v: z.literal(1), o: z.string(), n: z.string(), t: z.string(), e: Uuid });
type Cursor = z.infer<typeof CursorSchema>;

export function encodeCursor(c: Cursor): string {
  return btoa(JSON.stringify(c)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** The cursor, or null if it isn't one of ours for this company and event. */
export function decodeCursor(raw: string, orgId: string, name: string): Cursor | null {
  try {
    const json = atob(raw.replaceAll("-", "+").replaceAll("_", "/"));
    const c = CursorSchema.parse(JSON.parse(json));
    return c.o === orgId && c.n === name && !Number.isNaN(Date.parse(c.t)) ? c : null;
  } catch {
    return null;
  }
}

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

export type PollResult = {
  events: EventOccurrence[];
  cursor: string;
  truncated: boolean;
  hasMore: boolean;
  nextPollMs: number;
};

/**
 * One poll, in the caller's company (a read transaction under row-level
 * security). `cursor` null starts from now. Only events before the horizon
 * (plan point 5) are returned.
 */
export async function pollEvents(
  query: Query,
  orgId: string,
  name: EventName,
  cursor: Cursor | null,
  maxEvents: number,
  maxAgeMs: number | null,
  maxLagSeconds: number = POLL_HORIZON_MAX_LAG_SECONDS,
): Promise<PollResult> {
  // The horizon: now minus the margin, held back by the oldest other open
  // transaction, but only one younger than maxLagSeconds, and never further
  // back than now minus maxLagSeconds (see POLL_HORIZON_MAX_LAG_SECONDS).
  const [h] = await query<{ horizon: string; now: string }>(
    `select to_char(greatest(now() - make_interval(secs => $2),
                             least(now() - make_interval(secs => $1),
                                   coalesce((select min(xact_start) from pg_stat_activity
                                             where usename = current_user and datname = current_database()
                                               and pid <> pg_backend_pid() and xact_start is not null
                                               and xact_start > now() - make_interval(secs => $2)), now())))
                    at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as horizon,
            to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as now`,
    [POLL_MARGIN_SECONDS, maxLagSeconds],
  );
  const horizon = h!.horizon;
  let truncated = false;
  let from: { t: string; e: string } = cursor ? { t: cursor.t, e: cursor.e } : { t: horizon, e: ZERO_UUID };
  if (maxAgeMs !== null) {
    const floor = new Date(Date.parse(h!.now) - maxAgeMs).toISOString();
    if (Date.parse(from.t) < Date.parse(floor)) {
      from = { t: floor, e: ZERO_UUID };
      truncated = true;
    }
  }
  const limit = Math.max(1, Math.min(maxEvents, POLL_MAX_EVENTS));
  const rows = await query<OutboxRow>(
    `select event_id::text as event_id, name, data, ${OCCURRED} as occurred_at
     from event_outbox
     where org_id = $1 and name = $2
       and (occurred_at, event_id) > ($3::timestamptz, $4::uuid)
       and occurred_at < $5::timestamptz
     order by occurred_at, event_id
     limit $6`,
    [orgId, name, from.t, from.e, horizon, limit + 1],
  );
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  // More to send: continue right after the last event returned. Nothing more:
  // every event before the horizon is already visible and returned, so the
  // cursor moves up to the horizon (never backwards).
  const atHorizon = { t: horizon, e: ZERO_UUID };
  const nextCursor = hasMore ? { t: last!.occurred_at, e: last!.event_id }
    : Date.parse(horizon) > Date.parse(from.t) ? atHorizon : from;
  return {
    events: page.map((r) => ({ eventId: r.event_id, name: r.name as EventName, timestamp: r.occurred_at, data: r.data })),
    cursor: encodeCursor({ v: 1, o: orgId, n: name, ...nextCursor }),
    truncated,
    hasMore,
    nextPollMs: hasMore ? 0 : POLL_NEXT_MS,
  };
}

// ---- list_recent_events ------------------------------------------------------------

export type RecentEvent = { event_id: string; name: EventName; timestamp: string; data: Record<string, unknown> };

/** The newest committed events of the caller's company, newest first. No horizon: there is no cursor. */
export async function listRecentEvents(query: Query, orgId: string, name: EventName | null, limit: number): Promise<RecentEvent[]> {
  const rows = await query<OutboxRow>(
    `select event_id::text as event_id, name, data, ${OCCURRED} as occurred_at
     from event_outbox where org_id = $1 and ($2::text is null or name = $2)
     order by occurred_at desc, event_id desc limit $3`,
    [orgId, name, limit],
  );
  return rows.filter((r) => isEventName(r.name)).map((r) => ({ event_id: r.event_id, name: r.name as EventName, timestamp: r.occurred_at, data: r.data }));
}
