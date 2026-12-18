// CompanyEvents: one Durable Object per COMPANY (step 15), holding that
// company's event subscriptions (webhooks) and which events each one has had.
//
// Plan (why it looks like this):
// 1. Per company, not per user (Khubaib's choice, README prompt 4): a
//    company-wide event such as sales.threshold_reached is fanned out from one
//    place. The cost: the object holds every member's subscriptions, so each
//    one records its OWNER, and delivery re-checks that owner's membership in
//    D1 right before every send (src/event-delivery.ts). A removed owner's
//    subscription is dropped there.
// 2. The name comes only from the verified company: tenantObjectName(t,
//    "company") -> "org:<orgId>". The same owner guard as UserState: the first
//    write records the company, and every call must name the same one (and
//    match the object's own name when the runtime gives it).
// 3. The client's whsec_ secret is stored here, with its subscription, and
//    nowhere else. It leaves the object only to sign a delivery inside this
//    Worker (beginDelivery). It is never logged and never returned by a tool
//    or an MCP method.
// 4. At most MAX_SUBSCRIPTIONS active subscriptions per company: a new one past
//    the limit is refused (ResourceExhausted); refreshing an existing one is
//    always allowed.
// 5. Deduplication: deliveries are recorded per (subscription, event). A queue
//    message delivered twice finds "delivered" and does nothing; one already
//    being sent (a 60 s lease) is skipped and retried later.
// 6. The alarm deletes expired subscriptions and old delivery records, and
//    deletes all storage when nothing is left, like UserState.
// 7. The safety net for events whose send to the queue failed after the
//    commit (this replaced a cron, see NOTES.md). Before a write that can make
//    events, expectEvents() marks the company as pending and sets the alarm for
//    PENDING_CHECK_MS later. Only then, and only for this company, does the
//    alarm look in Neon: it publishes events still unpublished after a minute,
//    and clears the mark once none is left. A company with no recent writes has
//    no mark and no alarm for it, so an idle server never wakes Neon.

import { DurableObject, exports } from "cloudflare:workers";
import { tenantObjectName } from "./tenant";

export const MAX_SUBSCRIPTIONS = 10;
/** Default and longest subscription lifetime granted; the client refreshes before it ends. */
export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
export const MIN_TTL_MS = 5 * 60 * 1000;
/** A secret replaced on refresh still signs (alongside the new one) for this long. */
export const OLD_SECRET_GRACE_MS = 60 * 60 * 1000;
/** How long one send may hold an (event, subscription) pair before another try may take it. */
export const DELIVERY_LEASE_MS = 60_000;
/** A successful challenge for the same owner and URL is reused for this long. */
export const VERIFIED_FOR_MS = 24 * 60 * 60 * 1000;
const KEEP_DELIVERIES_MS = 7 * 24 * 60 * 60 * 1000;
/** How long after a write the alarm checks the company's outbox (point 7). */
export const PENDING_CHECK_MS = 2 * 60 * 1000;

export type NewSubscription = {
  id: string;
  ownerUserId: string;
  name: string;
  argsJson: string;
  url: string;
  secret: string;
  refreshBeforeMs: number;
};

export type SubscribeResult = { ok: true; created: boolean } | { ok: false; limit: number };

export type DeliveryTicket =
  | { go: true; url: string; secrets: string[]; ownerUserId: string; name: string }
  | { go: false; why: "delivered" | "in_flight" | "gone" };

export class CompanyEvents extends DurableObject<Env> {
  private ready = false;

  private hasTables(): boolean {
    if (!this.ready) {
      this.ready = this.ctx.storage.sql.exec("select 1 from sqlite_master where type = 'table' and name = 'owner'").toArray().length > 0;
    }
    return this.ready;
  }

  private ensureTables(): void {
    if (this.hasTables()) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`create table if not exists owner (only integer primary key check (only = 1), org_id text not null)`);
    sql.exec(`create table if not exists subscriptions (
        id             text primary key,
        owner_user_id  text not null,
        name           text not null,
        args_json      text not null,
        url            text not null,
        secret         text not null,
        old_secret     text,
        old_secret_until integer,
        refresh_before integer not null,
        created_at     integer not null,
        last_error     text)`);
    sql.exec(`create table if not exists deliveries (
        subscription_id text not null,
        event_id        text not null,
        state           text not null check (state in ('sending', 'delivered', 'failed')),
        at_ms           integer not null,
        primary key (subscription_id, event_id))`);
    sql.exec(`create table if not exists verified (owner_user_id text not null, url text not null, at_ms integer not null, primary key (owner_user_id, url))`);
    sql.exec(`create table if not exists pending (only integer primary key check (only = 1), check_at integer not null)`);
    this.ready = true;
  }

  /** The owner guard (plan point 2). Throws on a mismatch: a naming bug, never the user's fault. */
  private checkCompany(orgId: string, write: boolean): boolean {
    const expected = tenantObjectName({ orgId, userId: "company" }, "company");
    const name = this.ctx.id.name;
    if (name !== undefined && name !== expected) {
      throw new Error(`CompanyEvents owner check failed: this object is "${name}", the call is for "${expected}".`);
    }
    if (!write && !this.hasTables()) return false;
    this.ensureTables();
    const row = this.ctx.storage.sql.exec<{ org_id: string }>("select org_id from owner").toArray()[0];
    if (!row) {
      if (write) this.ctx.storage.sql.exec("insert into owner (only, org_id) values (1, ?)", orgId);
    } else if (row.org_id !== orgId) {
      throw new Error("CompanyEvents owner check failed: the call is for a different company than this object's.");
    }
    return true;
  }

  private activeCount(now: number): number {
    return this.ctx.storage.sql.exec<{ n: number }>("select count(*) as n from subscriptions where refresh_before > ?", now).toArray()[0]!.n;
  }

  /** Adds a subscription, or refreshes it (same id): new secret, new expiry. */
  async subscribe(orgId: string, sub: NewSubscription): Promise<SubscribeResult> {
    this.checkCompany(orgId, true);
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const existing = sql.exec<{ secret: string; refresh_before: number }>("select secret, refresh_before from subscriptions where id = ?", sub.id).toArray()[0];
    if (!existing || existing.refresh_before <= now) {
      if (this.activeCount(now) >= MAX_SUBSCRIPTIONS) return { ok: false, limit: MAX_SUBSCRIPTIONS };
    }
    if (existing) {
      const rotated = existing.secret !== sub.secret;
      sql.exec(
        `update subscriptions set secret = ?, refresh_before = ?, last_error = null,
           old_secret = case when ? then secret else old_secret end,
           old_secret_until = case when ? then ? else old_secret_until end
         where id = ?`,
        sub.secret, sub.refreshBeforeMs, rotated ? 1 : 0, rotated ? 1 : 0, now + OLD_SECRET_GRACE_MS, sub.id,
      );
    } else {
      sql.exec(
        `insert into subscriptions (id, owner_user_id, name, args_json, url, secret, refresh_before, created_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)`,
        sub.id, sub.ownerUserId, sub.name, sub.argsJson, sub.url, sub.secret, sub.refreshBeforeMs, now,
      );
    }
    await this.scheduleAlarm();
    return { ok: true, created: !existing };
  }

  /**
   * Point 7: a write that can make events is about to run for this company.
   * Keeps the earliest check time, so a burst of orders sets one check.
   */
  async expectEvents(orgId: string): Promise<void> {
    this.checkCompany(orgId, true);
    const at = Date.now() + PENDING_CHECK_MS;
    this.ctx.storage.sql.exec("insert into pending (only, check_at) values (1, ?) on conflict (only) do nothing", at);
    await this.scheduleAlarm();
  }

  /** Is a check pending? (For tests.) */
  pendingCheckAt(orgId: string): number | null {
    if (!this.checkCompany(orgId, false)) return null;
    return this.ctx.storage.sql.exec<{ check_at: number }>("select check_at from pending").toArray()[0]?.check_at ?? null;
  }

  /** Was this owner's URL verified recently? (Plan: the challenge isn't repeated on every refresh.) */
  wasVerified(orgId: string, ownerUserId: string, url: string): boolean {
    if (!this.checkCompany(orgId, false)) return false;
    const row = this.ctx.storage.sql.exec<{ at_ms: number }>("select at_ms from verified where owner_user_id = ? and url = ?", ownerUserId, url).toArray()[0];
    return !!row && Date.now() - row.at_ms < VERIFIED_FOR_MS;
  }

  markVerified(orgId: string, ownerUserId: string, url: string): void {
    this.checkCompany(orgId, true);
    this.ctx.storage.sql.exec("insert or replace into verified (owner_user_id, url, at_ms) values (?, ?, ?)", ownerUserId, url, Date.now());
  }

  /** Removes one subscription. False if there was none (the method answers NotFound). */
  unsubscribe(orgId: string, id: string): boolean {
    if (!this.checkCompany(orgId, false)) return false;
    const before = this.ctx.storage.sql.exec("select 1 from subscriptions where id = ?", id).toArray().length;
    this.ctx.storage.sql.exec("delete from subscriptions where id = ?", id);
    this.ctx.storage.sql.exec("delete from deliveries where subscription_id = ?", id);
    return before > 0;
  }

  /** The active subscriptions for one event name: IDs only (no URL or secret leaves here for a fan-out). */
  subscriptionsFor(orgId: string, name: string): string[] {
    if (!this.checkCompany(orgId, false)) return [];
    return this.ctx.storage.sql
      .exec<{ id: string }>("select id from subscriptions where name = ? and refresh_before > ? order by created_at", name, Date.now())
      .toArray()
      .map((r) => r.id);
  }

  /** How many active subscriptions the company has (for tests and the limit message). */
  activeSubscriptions(orgId: string): number {
    if (!this.checkCompany(orgId, false)) return 0;
    return this.activeCount(Date.now());
  }

  /**
   * Takes the (subscription, event) pair for one send, or says why not: already
   * delivered, being sent by another try right now, or the subscription is gone.
   */
  beginDelivery(orgId: string, subscriptionId: string, eventId: string): DeliveryTicket {
    if (!this.checkCompany(orgId, false)) return { go: false, why: "gone" };
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const sub = sql.exec<{ url: string; secret: string; old_secret: string | null; old_secret_until: number | null; owner_user_id: string; name: string; refresh_before: number }>(
      "select url, secret, old_secret, old_secret_until, owner_user_id, name, refresh_before from subscriptions where id = ?", subscriptionId).toArray()[0];
    if (!sub || sub.refresh_before <= now) return { go: false, why: "gone" };
    const prior = sql.exec<{ state: string; at_ms: number }>("select state, at_ms from deliveries where subscription_id = ? and event_id = ?", subscriptionId, eventId).toArray()[0];
    if (prior?.state === "delivered" || prior?.state === "failed") return { go: false, why: "delivered" };
    if (prior?.state === "sending" && now - prior.at_ms < DELIVERY_LEASE_MS) return { go: false, why: "in_flight" };
    sql.exec("insert or replace into deliveries (subscription_id, event_id, state, at_ms) values (?, ?, 'sending', ?)", subscriptionId, eventId, now);
    const secrets = [sub.secret];
    if (sub.old_secret && sub.old_secret_until && sub.old_secret_until > now) secrets.push(sub.old_secret);
    return { go: true, url: sub.url, secrets, ownerUserId: sub.owner_user_id, name: sub.name };
  }

  /** Records how a send ended. "retry" frees the pair for the next attempt. */
  finishDelivery(orgId: string, subscriptionId: string, eventId: string, outcome: "delivered" | "failed" | "retry", lastError?: string): void {
    if (!this.checkCompany(orgId, false)) return;
    const sql = this.ctx.storage.sql;
    if (outcome === "retry") {
      sql.exec("delete from deliveries where subscription_id = ? and event_id = ? and state = 'sending'", subscriptionId, eventId);
    } else {
      sql.exec("update deliveries set state = ?, at_ms = ? where subscription_id = ? and event_id = ?", outcome, Date.now(), subscriptionId, eventId);
    }
    if (lastError) sql.exec("update subscriptions set last_error = ? where id = ?", lastError.slice(0, 40), subscriptionId);
  }

  /** Ends a subscription the server can no longer serve (owner removed, endpoint gone). */
  dropSubscription(orgId: string, subscriptionId: string, why: string): void {
    if (!this.checkCompany(orgId, false)) return;
    this.ctx.storage.sql.exec("delete from subscriptions where id = ?", subscriptionId);
    this.ctx.storage.sql.exec("delete from deliveries where subscription_id = ?", subscriptionId);
    console.log(JSON.stringify({ event: "event_subscription_dropped", orgId, subscriptionId, why }));
  }

  private async scheduleAlarm(): Promise<void> {
    const next = this.ctx.storage.sql.exec<{ t: number | null }>(
      "select min(t) as t from (select min(refresh_before) as t from subscriptions union all select min(check_at) from pending)").toArray()[0]?.t;
    const at = Math.min(next ?? Date.now() + KEEP_DELIVERIES_MS, Date.now() + KEEP_DELIVERIES_MS);
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  override async alarm(): Promise<void> {
    await this.runAlarm();
  }

  /**
   * The alarm's work. It returns what it did with Neon, so the idle test can
   * check that a company with no pending mark never touches the database
   * (step 17: this replaced a module-level counter; ARCHITECTURE.md rule 5).
   * checkedDatabase is true whenever the safety net was run, even if Neon
   * couldn't be reached; stillUnpublished is what sweepCompany returned.
   */
  async runAlarm(): Promise<{ checkedDatabase: boolean; stillUnpublished: number | null }> {
    const result = { checkedDatabase: false, stillUnpublished: null as number | null };
    if (!this.hasTables()) return result;
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    // Point 7: Neon is looked at only when this company has a pending mark that is due.
    const due = sql.exec<{ check_at: number }>("select check_at from pending where check_at <= ?", now).toArray()[0];
    if (due) {
      sql.exec("delete from pending");
      const orgId = sql.exec<{ org_id: string }>("select org_id from owner").toArray()[0]!.org_id;
      let again = false;
      result.checkedDatabase = true;
      try {
        const { sweepCompany } = await import("./event-delivery");
        result.stillUnpublished = (await sweepCompany(orgId)).stillUnpublished;
        again = result.stillUnpublished > 0;
      } catch {
        again = true; // Neon unreachable: look again later, never lose the mark
      }
      // Step 16: the audit log's retention clean-up, at most once a day, and only
      // here: when this company was active, so it never wakes Neon by itself.
      sql.exec("create table if not exists audit_purge (only integer primary key check (only = 1), at_ms integer not null)");
      const lastPurge = sql.exec<{ at_ms: number }>("select at_ms from audit_purge").toArray()[0]?.at_ms ?? 0;
      if (now - lastPurge >= 86_400_000) {
        try {
          const { purgeOldAudit } = await import("./audit");
          const removed = await purgeOldAudit(orgId);
          sql.exec("insert into audit_purge (only, at_ms) values (1, ?) on conflict (only) do update set at_ms = excluded.at_ms", now);
          console.log(JSON.stringify({ event: "audit_purged", orgId, identity: "service.audit-retention", removed }));
        } catch (error) {
          console.error(JSON.stringify({ event: "audit_purge_failed", orgId, message: error instanceof Error ? error.message.slice(0, 160) : "failed" }));
        }
      }
      if (again) sql.exec("insert into pending (only, check_at) values (1, ?) on conflict (only) do nothing", Date.now() + PENDING_CHECK_MS);
    }
    const expired = sql.exec<{ id: string }>("select id from subscriptions where refresh_before <= ?", now).toArray();
    for (const { id } of expired) sql.exec("delete from deliveries where subscription_id = ?", id);
    sql.exec("delete from subscriptions where refresh_before <= ?", now);
    sql.exec("delete from deliveries where at_ms < ?", now - KEEP_DELIVERIES_MS);
    sql.exec("delete from verified where at_ms < ?", now - VERIFIED_FOR_MS);
    const left = sql.exec<{ n: number }>("select (select count(*) from subscriptions) + (select count(*) from deliveries) + (select count(*) from pending) as n").toArray()[0]!.n;
    if (left === 0) {
      await this.ctx.storage.deleteAll();
      this.ready = false;
      return result;
    }
    await this.scheduleAlarm();
    return result;
  }
}

/** The company's object, named only from the verified company. */
export function companyEvents(orgId: string) {
  return exports.CompanyEvents.getByName(tenantObjectName({ orgId, userId: "company" }, "company"));
}
