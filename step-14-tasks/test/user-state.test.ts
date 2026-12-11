// Step 11: the UserState Durable Object on its own, in the Workers runtime
// (Miniflare, SQLite-backed as declared in wrangler.jsonc "exports"). No
// database and no network: these run anywhere.
//
// What they prove:
// 1. The same user ID in two companies reaches two DIFFERENT objects, and a
//    draft in one is never seen from the other.
// 2. The owner check: an object refuses a call for another company or user,
//    whether the call reached it by the wrong name or carries the wrong owner.
// 3. The draft rules: quantities are SET, lines keep their order, the line
//    limit refuses without changing anything, and clearing by draft ID clears
//    only that draft.
// 4. The rate limit (README prompt 5): 21 truly simultaneous calls get exactly
//    20 slots; the window slides; a refused call isn't counted.
// 5. The clean-up alarm (README prompt 6): a draft untouched for 24 hours is
//    cleared and empty storage is deleted (tables and alarm too); a recent
//    draft is kept; a read stores nothing; the object works again afterwards.
// Every test uses its own random IDs, so no two tests ever share an object.
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
import { DRAFT_MAX_LINES, DRAFT_TTL_MS, type UserState, WRITE_LIMIT, WRITE_WINDOW_MS, userState } from "../src/user-state";

const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 16);

// The error a refused call to the object ends with. A plain try/catch: with
// expect(...).rejects, an RPC promise leaves Vitest an "unhandled rejection".
// (workerd still logs the refusal as an uncaught exception inside the object,
// which is what we want a failed owner check to do in production too.)
async function refusal(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return (error as Error).message;
  }
  return "(not refused)";
}

describe("UserState: one object per person per company (step 11)", () => {
  it("the same user ID in two companies gets two different objects, and their drafts never mix", async () => {
    const userId = id();
    const inA = { orgId: id(), userId };
    const inB = { orgId: id(), userId };

    // Different names give different object IDs.
    const idA = env.USER_STATE.idFromName(tenantObjectName(inA));
    const idB = env.USER_STATE.idFromName(tenantObjectName(inB));
    expect(tenantObjectName(inA)).toBe(`org:${inA.orgId}:user:${userId}`);
    expect(idA.equals(idB)).toBe(false);

    // A draft added in company A is not there in company B.
    const added = await userState(env, inA).addToDraft({ customerId: "C001", items: [{ product_id: "P001", quantity: 2 }] });
    expect(added.ok).toBe(true);
    expect(await userState(env, inB).getDraft()).toBeNull();
    expect((await userState(env, inA).getDraft())?.lines).toEqual([{ product_id: "P001", quantity: 2 }]);

    // And B's own draft doesn't touch A's.
    await userState(env, inB).addToDraft({ items: [{ product_id: "P002", quantity: 9 }] });
    const a = await userState(env, inA).getDraft();
    const b = await userState(env, inB).getDraft();
    expect(a?.lines).toEqual([{ product_id: "P001", quantity: 2 }]);
    expect(b?.lines).toEqual([{ product_id: "P002", quantity: 9 }]);
    expect(b?.customer_id).toBeNull();
    expect(a?.draft_id).not.toBe(b?.draft_id);

    // Each object recorded its own owner, and nothing else.
    for (const [who, objectId] of [[inA, idA], [inB, idB]] as const) {
      const owners = await runInDurableObject(env.USER_STATE.get(objectId), (_instance: UserState, state) =>
        state.storage.sql.exec<{ org_id: string; user_id: string }>("select org_id, user_id from owner").toArray());
      expect(owners).toEqual([{ org_id: who.orgId, user_id: who.userId }]);
    }
  });

  it("refuses a call carrying another company or user than the object's name", async () => {
    const me = { orgId: id(), userId: id() };
    const stub = env.USER_STATE.getByName(tenantObjectName(me));
    // Reached by my name, but the call says it is for someone else: refused,
    // and nothing is recorded or changed.
    expect(await refusal(stub.getDraft({ orgId: id(), userId: me.userId }))).toMatch(/owner check failed/);
    expect(await refusal(stub.addToDraft({ orgId: me.orgId, userId: id() }, { customerId: "C001" }))).toMatch(/owner check failed/);
    expect(await stub.getDraft(me)).toBeNull();
  });

  it("refuses a different owner even if the name check can't run (an object reached by ID)", async () => {
    const me = { orgId: id(), userId: id() };
    const objectId = env.USER_STATE.newUniqueId(); // no name: only the stored owner protects it
    const stub = env.USER_STATE.get(objectId);
    await stub.addToDraft(me, { customerId: "C001" });
    expect(await refusal(stub.getDraft({ orgId: id(), userId: me.userId }))).toMatch(/different company or user/);
    expect((await stub.getDraft(me))?.customer_id).toBe("C001");
  });

  it("sets quantities, keeps line order, and refuses past the line limit without changing anything", async () => {
    const me = { orgId: id(), userId: id() };
    const state = userState(env, me);
    await state.addToDraft({ items: [{ product_id: "P003", quantity: 1 }, { product_id: "P001", quantity: 1 }] });
    const again = await state.addToDraft({ customerId: "C007", items: [{ product_id: "P003", quantity: 5 }, { product_id: "P002", quantity: 2 }] });
    expect(again.ok && again.draft.lines).toEqual([
      { product_id: "P003", quantity: 5 }, // SET, not added
      { product_id: "P001", quantity: 1 },
      { product_id: "P002", quantity: 2 },
    ]);
    expect(again.ok && again.draft.customer_id).toBe("C007");

    const many = Array.from({ length: DRAFT_MAX_LINES - 2 }, (_, i) => ({ product_id: `P${String(100 + i)}`, quantity: 1 }));
    const tooMany = await state.addToDraft({ items: many });
    expect(tooMany).toEqual({ ok: false, message: expect.stringContaining(`at most ${DRAFT_MAX_LINES} products`) });
    expect((await state.getDraft())?.lines).toHaveLength(3); // unchanged
  });

  it("clears by draft ID only the draft it names", async () => {
    const me = { orgId: id(), userId: id() };
    const state = userState(env, me);
    const first = await state.addToDraft({ customerId: "C001" });
    const firstId = first.ok ? first.draft.draft_id : "";
    expect(await state.clearDraft("some-other-draft-id")).toBe(false);
    expect(await state.getDraft()).not.toBeNull();
    expect(await state.clearDraft(firstId)).toBe(true);
    expect(await state.getDraft()).toBeNull();
    // A new draft gets a new ID, so a late clear for the old one leaves it alone.
    const second = await state.addToDraft({ customerId: "C002" });
    expect(second.ok && second.draft.draft_id).not.toBe(firstId);
    expect(await state.clearDraft(firstId)).toBe(false);
    expect((await state.getDraft())?.customer_id).toBe("C002");
  });
});

describe("UserState: the write rate limit (step 11, README prompt 5)", () => {
  it("21 truly simultaneous calls: exactly 20 get a slot and 1 is refused with a wait", async () => {
    const me = { orgId: id(), userId: id() };
    const stub = env.USER_STATE.getByName(tenantObjectName(me));
    // All 21 RPC calls are sent before any answer comes back (Promise.all), so
    // they reach the object together; it takes them one at a time.
    const results = await Promise.all(Array.from({ length: WRITE_LIMIT + 1 }, () => stub.takeWriteSlot(me)));
    const allowed = results.filter((r) => r.ok);
    const refused = results.filter((r) => !r.ok);
    expect(allowed).toHaveLength(WRITE_LIMIT);
    expect(refused).toHaveLength(1);
    const wait = (refused[0] as { retryAfterSeconds: number }).retryAfterSeconds;
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(WRITE_WINDOW_MS / 1000);
    // Each allowed call saw the count the one before it left: remaining 19..0, once each.
    expect(allowed.map((r) => (r as { remaining: number }).remaining).sort((x, y) => x - y)).toEqual(Array.from({ length: WRITE_LIMIT }, (_, i) => i));
  });

  it("the window slides: the 21st call waits until the oldest is a minute old, and refusals aren't counted", async () => {
    const me = { orgId: id(), userId: id() };
    const stub = env.USER_STATE.getByName(tenantObjectName(me));
    const t = 1_900_000_000_000;
    for (let i = 0; i < WRITE_LIMIT; i++) expect((await stub.takeWriteSlot(me, t + i * 1000)).ok).toBe(true); // 20 calls over 19 s
    expect(await stub.takeWriteSlot(me, t + 30_000)).toEqual({ ok: false, retryAfterSeconds: 30 });
    expect(await stub.takeWriteSlot(me, t + 59_999)).toEqual({ ok: false, retryAfterSeconds: 1 });
    // At exactly one minute the first call leaves the window: one slot, and only one.
    expect(await stub.takeWriteSlot(me, t + 60_000)).toEqual({ ok: true, remaining: 0 });
    expect(await stub.takeWriteSlot(me, t + 60_500)).toEqual({ ok: false, retryAfterSeconds: 1 });
    // The two refusals above were not recorded: only 20 calls are stored.
    const stored = await runInDurableObject(stub, (_i: UserState, state) =>
      state.storage.sql.exec<{ n: number }>("select count(*) as n from write_calls").one().n);
    expect(stored).toBe(WRITE_LIMIT);
  });

  it("one person's limit is theirs alone: the same user in another company, and another user, are not limited", async () => {
    const me = { orgId: id(), userId: id() };
    const stub = env.USER_STATE.getByName(tenantObjectName(me));
    await Promise.all(Array.from({ length: WRITE_LIMIT }, () => stub.takeWriteSlot(me)));
    expect((await stub.takeWriteSlot(me)).ok).toBe(false);
    expect((await userState(env, { orgId: id(), userId: me.userId }).takeWriteSlot()).ok).toBe(true);
    expect((await userState(env, { orgId: me.orgId, userId: id() }).takeWriteSlot()).ok).toBe(true);
  });
});

describe("UserState: the clean-up alarm (step 11, README prompt 6)", () => {
  // What is left in the object's storage: our tables (the runtime's own
  // _cf_ tables don't count) and whether an alarm is set.
  const storageOf = (stub: DurableObjectStub<UserState>) =>
    runInDurableObject(stub, async (_i: UserState, state) => ({
      tables: state.storage.sql.exec<{ name: string }>("select name from sqlite_master where type = 'table' and substr(name, 1, 4) <> '_cf_' order by name").toArray().map((r) => r.name),
      alarm: await state.storage.getAlarm(),
    }));

  it("a draft untouched for 24 hours is cleared by the alarm, and the empty object's storage is deleted", async () => {
    const me = { orgId: id(), userId: id() };
    const stub = env.USER_STATE.getByName(tenantObjectName(me));
    const made = await userState(env, me).addToDraft({ customerId: "C001", items: [{ product_id: "P001", quantity: 2 }] });
    const updated = Date.parse(made.ok ? made.draft.updated_at : "");
    // The alarm is set for 24 hours after the last change.
    expect((await storageOf(stub)).alarm).toBe(updated + DRAFT_TTL_MS);

    // Pretend the draft was last changed 24 hours and a minute ago, then let the alarm fire.
    await runInDurableObject(stub, (_i: UserState, state) => {
      state.storage.sql.exec("update draft set updated_at = ?", Date.now() - DRAFT_TTL_MS - 60_000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(await stub.getDraft(me)).toBeNull();
    expect(await storageOf(stub)).toEqual({ tables: [], alarm: null }); // everything deleted, alarm included

    // The next request starts the object again, empty, and it works.
    const again = await userState(env, me).addToDraft({ customerId: "C002" });
    expect(again.ok && again.draft.customer_id).toBe("C002");
    expect((await storageOf(stub)).tables).toEqual(["draft", "draft_lines", "owner", "write_calls"]);
  });

  it("a draft changed recently is kept, and the alarm is set again for 24 hours after that change", async () => {
    const me = { orgId: id(), userId: id() };
    const stub = env.USER_STATE.getByName(tenantObjectName(me));
    const made = await userState(env, me).addToDraft({ customerId: "C001" });
    const updated = Date.parse(made.ok ? made.draft.updated_at : "");
    expect(await runDurableObjectAlarm(stub)).toBe(true); // fired early, on purpose
    expect((await stub.getDraft(me))?.customer_id).toBe("C001");
    expect((await storageOf(stub)).alarm).toBe(updated + DRAFT_TTL_MS);
  });

  it("only rate-limit entries: the alarm deletes everything a minute after the last write call", async () => {
    const me = { orgId: id(), userId: id() };
    const stub = env.USER_STATE.getByName(tenantObjectName(me));
    const now = Date.now();
    await stub.takeWriteSlot(me, now);
    expect((await storageOf(stub)).alarm).toBe(now + WRITE_WINDOW_MS);
    await runInDurableObject(stub, (_i: UserState, state) => {
      state.storage.sql.exec("update write_calls set at_ms = ?", now - WRITE_WINDOW_MS - 1);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await storageOf(stub)).toEqual({ tables: [], alarm: null });
  });

  it("a read of an object that has nothing stores nothing (no tables, no alarm)", async () => {
    const me = { orgId: id(), userId: id() };
    const stub = env.USER_STATE.getByName(tenantObjectName(me));
    expect(await userState(env, me).getDraft()).toBeNull();
    expect(await storageOf(stub)).toEqual({ tables: [], alarm: null });
  });
});
