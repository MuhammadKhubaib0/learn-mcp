// UserState: one Durable Object per signed-in person IN ONE COMPANY (step 11).
//
// Plan (why it looks like this):
// 1. The /mcp handler stays stateless (createMcpHandler builds a new McpServer
//    per request and keeps nothing). State that must outlive a request and be
//    exact (a draft order built over several messages, and the write-call
//    rate limit) lives here instead: one object per person, with its own SQLite
//    storage. Every request for the same name reaches the same object, and it
//    handles calls one at a time, so two calls can't both read a stale draft.
//    This is NOT the old McpAgent pattern (one object per MCP session, with the
//    server inside it): the object is keyed by the verified company and user,
//    holds application state only, and survives reconnects and other clients.
// 2. The name comes ONLY from the verified token: userState(tenant) builds
//    it with tenantObjectName(tenant) -> "org:<orgId>:user:<userId>". It takes a
//    TenantContext (made by src/tenant.ts from the token), never a string, so
//    no tool input can choose an object. The same person in two companies gets
//    two different objects.
// 3. A second guard, the owner check: the first call records the company and
//    user the object belongs to, and every later call must carry the same pair
//    (and, when the runtime gives the object its name, a name that matches).
//    A naming bug then fails loudly instead of silently sharing a draft.
// 4. SQLite-backed storage (wrangler.jsonc "exports": storage "sqlite"), the
//    only kind the Workers Free plan allows. Tables are created on the first
//    WRITE, not in the constructor: a read (view_draft) of an empty object then
//    stores nothing, and after the clean-up alarm deletes all storage (point 8)
//    the tables come back on the next write. Creating them is synchronous SQL,
//    so no other call can run before they exist.
// 5. The draft holds IDs and quantities only: never prices, names or other
//    company data. Prices are read from Neon when the draft is viewed or
//    submitted, and the order itself is written by create_order's own code.
// 6. Every method does its reads and writes as synchronous SQL with no await
//    in between, so each one runs as a single step: nothing else can run in the
//    middle of it. The only await is setting the alarm, after the step is done.
// 7. The rate limit (README prompt 5): at most WRITE_LIMIT write-tool calls in
//    any WRITE_WINDOW_MS (a sliding window: the times of recent calls are kept,
//    not a counter reset each minute, so 20 calls at 0:59 and 20 at 1:01 can't
//    both pass). Because the object takes one call at a time and the check plus
//    the insert are one synchronous step, 21 calls arriving together get
//    exactly 20 slots. A refused call is not recorded, so retrying early never
//    pushes the wait further out.
// 8. Clean-up (README prompt 6): one alarm, set for when the last thing stored
//    goes stale (the draft 24 hours after its last change, a write call a
//    minute after it). When it fires it clears an untouched draft, drops old
//    write calls, and if nothing is left, deletes ALL storage, so a person who
//    stops using the app costs nothing to keep.
//    What happens when no requests arrive: after about 10 seconds idle the
//    runtime evicts the object from memory (no CPU, no duration billed); its
//    SQLite storage and its alarm stay on disk. At the alarm time the runtime
//    starts a fresh instance (constructor, then alarm()) even though no request
//    came. After the final deleteAll there is no storage and no alarm: the
//    object no longer exists in any way that costs anything, and the next
//    request for the same name simply starts it again, empty.
import { DurableObject, exports } from "cloudflare:workers";
import { type HasTenant, tenantObjectName } from "./tenant";

/** Most lines a draft may hold: the same limit as create_order, so a draft can always be submitted. */
export const DRAFT_MAX_LINES = 20;
/** Write-tool calls allowed per person per company in any window (README prompt 5). */
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;

/**
 * Step 16 (risk R11): limits for the EXPENSIVE reads and for polling only.
 * Cheap reads (whoami, view_draft, list_orders...) are not limited: each check
 * is one Durable Object request, and the Workers Free plan allows 100,000 a
 * day, so limiting every read would spend that allowance on the cheap calls.
 * Each bucket has one or more sliding windows; a call must fit in all of them.
 */
export const READ_LIMITS = {
  // Each call embeds the question with Workers AI (10,000 free neurons a day).
  search: [{ limit: 10, windowMs: 60_000 }, { limit: 200, windowMs: 86_400_000 }],
  // Large SQL: grouping, comparisons over a whole year.
  heavy: [{ limit: 30, windowMs: 60_000 }],
  // Checking on a task, report, import or events: about one every 5 seconds.
  poll: [{ limit: 12, windowMs: 60_000 }],
} as const;
export type ReadBucket = keyof typeof READ_LIMITS;
const LONGEST_READ_WINDOW_MS = 86_400_000;
/** A draft nobody has changed for this long is cleared by the alarm (README prompt 6). */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export interface DraftOwner {
  orgId: string;
  userId: string;
}

export interface DraftLine {
  product_id: string;
  quantity: number;
}

export interface Draft {
  draft_id: string;
  customer_id: string | null;
  lines: DraftLine[];
  created_at: string; // ISO time
  updated_at: string;
}

/** What add_to_draft asks for: an optional customer, and lines whose quantity is SET (not added). */
export interface DraftChange {
  customerId?: string;
  items?: DraftLine[];
}

/**
 * addToDraft's answer. A refusal the person can fix (too many lines) comes back
 * as a value, not a thrown error: an error class doesn't survive the RPC call
 * from the Worker to the object, only its message would. Thrown errors are for
 * bugs and the owner check.
 */
export type DraftResult = { ok: true; draft: Draft } | { ok: false; message: string };

/** takeWriteSlot's answer: a slot, or how long until the oldest call in the window leaves it. */
export type WriteSlot = { ok: true; remaining: number } | { ok: false; retryAfterSeconds: number };

export class UserState extends DurableObject<Env> {
  /** True once the tables are known to exist in storage (reset when storage is deleted). */
  private ready = false;

  /** Whether the tables exist, without creating them (reads must store nothing). */
  private hasTables(): boolean {
    if (!this.ready) {
      this.ready = this.ctx.storage.sql.exec("select 1 from sqlite_master where type = 'table' and name = 'owner'").toArray().length > 0;
    }
    return this.ready;
  }

  /** Creates the tables on the first write (plan point 4). */
  private ensureTables(): void {
    if (this.hasTables()) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`create table if not exists owner (
        only    integer primary key check (only = 1),
        org_id  text not null,
        user_id text not null)`);
      sql.exec(`create table if not exists draft (
        only        integer primary key check (only = 1),
        draft_id    text not null,
        customer_id text,
        created_at  integer not null,
        updated_at  integer not null)`);
      sql.exec(`create table if not exists draft_lines (
        product_id text primary key,
        quantity   integer not null check (quantity > 0),
        position   integer not null)`);
    sql.exec(`create table if not exists write_calls (
        at_ms integer not null)`);
    this.ready = true;
  }

  /**
   * The owner check (plan point 3). Records the owner on the first call;
   * afterwards refuses any call for a different company or user. Throws: a
   * mismatch is a bug in our naming, never something the person can fix.
   */
  private checkOwner(owner: DraftOwner, write: boolean): void {
    const expected = tenantObjectName(owner);
    const name = this.ctx.id.name; // set when the object was reached by name (getByName)
    if (name !== undefined && name !== expected) {
      throw new Error(`UserState owner check failed: this object is "${name}", the call is for "${expected}".`);
    }
    // A read of an object with no storage yet: nothing to check, nothing to record.
    if (!write && !this.hasTables()) return;
    this.ensureTables();
    const row = this.ctx.storage.sql.exec<{ org_id: string; user_id: string }>("select org_id, user_id from owner").toArray()[0];
    if (!row) {
      if (!write) return;
      this.ctx.storage.sql.exec("insert into owner (only, org_id, user_id) values (1, ?, ?)", owner.orgId, owner.userId);
    } else if (row.org_id !== owner.orgId || row.user_id !== owner.userId) {
      throw new Error("UserState owner check failed: the call is for a different company or user than this object's owner.");
    }
  }

  private readDraft(): Draft | null {
    const sql = this.ctx.storage.sql;
    const head = sql.exec<{ draft_id: string; customer_id: string | null; created_at: number; updated_at: number }>(
      "select draft_id, customer_id, created_at, updated_at from draft").toArray()[0];
    if (!head) return null;
    const lines = sql.exec<{ product_id: string; quantity: number }>(
      "select product_id, quantity from draft_lines order by position").toArray();
    return {
      draft_id: head.draft_id,
      customer_id: head.customer_id,
      lines: lines.map((l) => ({ product_id: l.product_id, quantity: l.quantity })),
      created_at: new Date(head.created_at).toISOString(),
      updated_at: new Date(head.updated_at).toISOString(),
    };
  }

  /** The draft, or null when there is none. */
  getDraft(owner: DraftOwner): Draft | null {
    this.checkOwner(owner, false);
    return this.hasTables() ? this.readDraft() : null;
  }

  /**
   * Sets the customer and/or SETS each given line's quantity (a product already
   * in the draft gets the new quantity; a new product is added at the end).
   * Starts a draft (with a new random draft_id) when there is none. All or
   * nothing: too many lines changes nothing.
   */
  async addToDraft(owner: DraftOwner, change: DraftChange, now: number = Date.now()): Promise<DraftResult> {
    this.checkOwner(owner, true);
    const sql = this.ctx.storage.sql;
    const items = change.items ?? [];
    const existing = new Set(sql.exec<{ product_id: string }>("select product_id from draft_lines").toArray().map((r) => r.product_id));
    const added = new Set(items.map((i) => i.product_id).filter((id) => !existing.has(id)));
    if (existing.size + added.size > DRAFT_MAX_LINES) {
      return {
        ok: false,
        message: `A draft can hold at most ${DRAFT_MAX_LINES} products; it has ${existing.size} and this would add ${added.size}. Nothing was changed. Submit or clear the draft first.`,
      };
    }
    // One synchronous block: the reads above and the writes below can't be
    // interleaved with another call (plan point 6). transactionSync also makes
    // the writes all-or-nothing if one of them fails.
    this.ctx.storage.transactionSync(() => {
      const has = sql.exec("select 1 from draft").toArray().length > 0;
      if (!has) sql.exec("insert into draft (only, draft_id, customer_id, created_at, updated_at) values (1, ?, null, ?, ?)", crypto.randomUUID(), now, now);
      if (change.customerId) sql.exec("update draft set customer_id = ?", change.customerId);
      let position = sql.exec<{ p: number }>("select coalesce(max(position), 0) as p from draft_lines").one().p;
      for (const item of items) {
        if (existing.has(item.product_id)) sql.exec("update draft_lines set quantity = ? where product_id = ?", item.quantity, item.product_id);
        else sql.exec("insert into draft_lines (product_id, quantity, position) values (?, ?, ?)", item.product_id, item.quantity, ++position);
      }
      sql.exec("update draft set updated_at = ?", now);
    });
    const draft = this.readDraft()!;
    await this.scheduleCleanup(now); // the 24-hour clock starts again from this change
    return { ok: true, draft };
  }

  /**
   * Deletes the draft. With a draftId, only if the draft is still that one
   * (submit_draft clears only the draft it just turned into an order, never one
   * started since). Returns whether a draft was deleted.
   */
  async clearDraft(owner: DraftOwner, draftId?: string): Promise<boolean> {
    this.checkOwner(owner, true);
    const current = this.ctx.storage.sql.exec<{ draft_id: string }>("select draft_id from draft").toArray()[0];
    if (!current || (draftId !== undefined && current.draft_id !== draftId)) return false;
    this.deleteDraft();
    await this.scheduleCleanup(Date.now());
    return true;
  }

  private deleteDraft(): void {
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      sql.exec("delete from draft_lines");
      sql.exec("delete from draft");
    });
  }

  /**
   * The rate limit (plan point 7). Called at the start of every write tool.
   * Check and record are one synchronous step, so simultaneous calls can't all
   * see "19 so far": each one sees the count the one before it left.
   */
  async takeWriteSlot(owner: DraftOwner, now: number = Date.now()): Promise<WriteSlot> {
    this.checkOwner(owner, true);
    const sql = this.ctx.storage.sql;
    sql.exec("delete from write_calls where at_ms <= ?", now - WRITE_WINDOW_MS);
    const { n, oldest } = sql.exec<{ n: number; oldest: number | null }>("select count(*) as n, min(at_ms) as oldest from write_calls").one();
    if (n >= WRITE_LIMIT) {
      // The wait until the oldest call leaves the window, rounded up, at least 1 s.
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest! + WRITE_WINDOW_MS - now) / 1000)) };
    }
    sql.exec("insert into write_calls (at_ms) values (?)", now);
    await this.scheduleCleanup(now);
    return { ok: true, remaining: WRITE_LIMIT - n - 1 };
  }

  /**
   * Step 16: spends a confirmation's nonce (src/confirm.ts) exactly once. The
   * check and the record are one synchronous step, so two retries of the same
   * confirmation arriving together can't both pass. A spent nonce is kept until
   * the confirmation itself would have expired, then the alarm drops it.
   * Returns false if it was already spent.
   */
  async spendConfirmation(owner: DraftOwner, nonce: string, expiresAtMs: number, now: number = Date.now()): Promise<boolean> {
    this.checkOwner(owner, true);
    const sql = this.ctx.storage.sql;
    // Created here as well as in ensureTables: an object made before step 16
    // already has its tables, so ensureTables won't run again for it.
    sql.exec("create table if not exists spent_confirmations (nonce text primary key, expires_ms integer not null)");
    sql.exec("delete from spent_confirmations where expires_ms <= ?", now);
    if (sql.exec("select 1 from spent_confirmations where nonce = ?", nonce).toArray().length > 0) return false;
    sql.exec("insert into spent_confirmations (nonce, expires_ms) values (?, ?)", nonce, expiresAtMs);
    await this.scheduleCleanup(now);
    return true;
  }

  /** How many spent nonces this object still holds (none once the alarm has dropped the expired ones). */
  private spentCount(): number {
    const has = this.ctx.storage.sql.exec("select 1 from sqlite_master where type = 'table' and name = 'spent_confirmations'").toArray().length > 0;
    return has ? this.ctx.storage.sql.exec<{ n: number }>("select count(*) as n from spent_confirmations").one().n : 0;
  }

  /**
   * Step 16: one slot in a read bucket (READ_LIMITS), or how long to wait.
   * The same single synchronous step as takeWriteSlot, so simultaneous calls
   * can't all pass. A refused call isn't recorded.
   */
  async takeReadSlot(owner: DraftOwner, bucket: ReadBucket, now: number = Date.now()): Promise<WriteSlot> {
    this.checkOwner(owner, true);
    const sql = this.ctx.storage.sql;
    sql.exec("create table if not exists read_calls (bucket text not null, at_ms integer not null)");
    sql.exec("delete from read_calls where at_ms <= ?", now - LONGEST_READ_WINDOW_MS);
    let wait = 0;
    for (const { limit, windowMs } of READ_LIMITS[bucket]) {
      const { n, oldest } = sql.exec<{ n: number; oldest: number | null }>(
        "select count(*) as n, min(at_ms) as oldest from (select at_ms from read_calls where bucket = ? and at_ms > ? order by at_ms desc limit ?)",
        bucket, now - windowMs, limit).one();
      if (n >= limit) wait = Math.max(wait, Math.ceil((oldest! + windowMs - now) / 1000));
    }
    if (wait > 0) return { ok: false, retryAfterSeconds: Math.max(1, wait) };
    sql.exec("insert into read_calls (bucket, at_ms) values (?, ?)", bucket, now);
    await this.scheduleCleanup(now);
    return { ok: true, remaining: 0 };
  }

  private readCount(): number {
    const has = this.ctx.storage.sql.exec("select 1 from sqlite_master where type = 'table' and name = 'read_calls'").toArray().length > 0;
    return has ? this.ctx.storage.sql.exec<{ n: number }>("select count(*) as n from read_calls").one().n : 0;
  }

  /**
   * Sets the one alarm for when the last thing stored goes stale (plan point 8):
   * the draft DRAFT_TTL_MS after its last change, the newest write call
   * WRITE_WINDOW_MS after it. With neither, right away (only the owner is left).
   */
  private async scheduleCleanup(now: number): Promise<void> {
    const sql = this.ctx.storage.sql;
    const draft = sql.exec<{ updated_at: number }>("select updated_at from draft").toArray()[0];
    const { newest } = sql.exec<{ newest: number | null }>("select max(at_ms) as newest from write_calls").one();
    const spentUntil = this.spentCount() > 0
      ? sql.exec<{ t: number | null }>("select max(expires_ms) as t from spent_confirmations").one().t ?? 0
      : 0;
    const readsUntil = this.readCount() > 0
      ? (sql.exec<{ t: number | null }>("select max(at_ms) as t from read_calls").one().t ?? 0) + LONGEST_READ_WINDOW_MS
      : 0;
    const at = Math.max(draft ? draft.updated_at + DRAFT_TTL_MS : 0, newest !== null ? newest + WRITE_WINDOW_MS : 0, spentUntil, readsUntil, now);
    await this.ctx.storage.setAlarm(at);
  }

  /**
   * The clean-up alarm (plan point 8). Runs with no request behind it, so it
   * logs IDs only. Clears a draft untouched for DRAFT_TTL_MS, drops write calls
   * older than the window, and deletes all storage when nothing is left.
   */
  async alarm(): Promise<void> {
    if (!this.hasTables()) {
      await this.ctx.storage.deleteAll();
      return;
    }
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const owner = sql.exec<{ org_id: string; user_id: string }>("select org_id, user_id from owner").toArray()[0];
    const ids = { orgId: owner?.org_id, userId: owner?.user_id };
    sql.exec("delete from write_calls where at_ms <= ?", now - WRITE_WINDOW_MS);
    if (this.spentCount() > 0) sql.exec("delete from spent_confirmations where expires_ms <= ?", now);
    if (this.readCount() > 0) sql.exec("delete from read_calls where at_ms <= ?", now - LONGEST_READ_WINDOW_MS);
    const draft = sql.exec<{ draft_id: string; updated_at: number }>("select draft_id, updated_at from draft").toArray()[0];
    if (draft && draft.updated_at <= now - DRAFT_TTL_MS) {
      this.deleteDraft();
      console.log(JSON.stringify({ event: "draft_expired", ...ids, draftId: draft.draft_id, idleHours: Math.floor((now - draft.updated_at) / 3_600_000) }));
    }
    const left = sql.exec<{ n: number }>("select (select count(*) from draft) + (select count(*) from write_calls) as n").one().n + this.spentCount() + this.readCount();
    if (left === 0) {
      // Nothing worth keeping: delete everything, alarm included. The next
      // request starts the object again, empty (hasTables() is false).
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.ready = false;
      console.log(JSON.stringify({ event: "user_state_deleted", ...ids }));
    } else {
      await this.scheduleCleanup(now);
    }
  }
}

/** The pair the object checks, taken from the tenant context (the verified token). */
function ownerOf(tenant: HasTenant): DraftOwner {
  return { orgId: tenant.orgId, userId: tenant.userId };
}

/**
 * The signed-in person's UserState, named from the verified company and user
 * (plan point 2). The only way tools reach the object. It takes the tenant
 * context, never a name, and passes the owner on every call for the guard.
 */
export function userState(tenant: HasTenant) {
  const owner = ownerOf(tenant);
  // ctx.exports (step 14, cf): this Worker's own UserState class, typed, with no
  // binding in cloudflare.config.ts. The name is still ONLY tenantObjectName.
  const stub = exports.UserState.getByName(tenantObjectName(tenant));
  return {
    getDraft: () => stub.getDraft(owner),
    addToDraft: (change: DraftChange) => stub.addToDraft(owner, change),
    clearDraft: (draftId?: string) => stub.clearDraft(owner, draftId),
    takeWriteSlot: () => stub.takeWriteSlot(owner),
    spendConfirmation: (nonce: string, expiresAtMs: number) => stub.spendConfirmation(owner, nonce, expiresAtMs),
    takeReadSlot: (bucket: ReadBucket) => stub.takeReadSlot(owner, bucket),
  };
}
