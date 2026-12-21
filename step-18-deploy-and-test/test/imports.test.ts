// Step 12: bulk order imports through a queue.
//
// Offline (no database, also in CI):
// 1. The CSV's shape is checked up front: header, row and size limits, blank rows.
// 2. A row's values are checked one by one; a bad value is a reason, not a crash.
// 3. The idempotency key fits migration 0007's format, and a message that isn't
//    ours is acked without writing anything.
//
// Live, on the dev branch (step-18-dev), as signed-in users:
// 4. End to end through /mcp: bulk_import_orders answers at once, the queue
//    consumer writes the good rows, and get_import_status reports the bad ones.
// 5. Only admins may import; a member is refused and nothing is recorded.
// 6. At-least-once delivery: the same message handled twice, even after its
//    row results were lost, gives no second order.
// 7. The dead-letter consumer marks rows with no result failed, so the import
//    finishes, and leaves rows that already have a result alone.
// 8. Authority at run time: the importer is REMOVED from the company after the
//    first batch, and the remaining batches are refused, not written.
// 9. The same when the importer is DEMOTED from admin to member.
// 10. get_import_status shows only imports the caller started: someone else's
//     import gets the same "not found" as an ID nobody has.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import worker from "../src/index";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, callConfirmed } from "./mcp-client";
import { type Connected, connect, signUpAndConnect } from "./oauth";
import { asOwner, copyDemoInto, deleteCompany, ownerLive, ownerRows } from "./owner-db";
import {
  IMPORTS_DLQ, IMPORTS_QUEUE, IMPORT_HEADER, MAX_CSV_CHARS, MAX_IMPORT_ROWS, ROWS_PER_MESSAGE,
  type ImportMessage, checkRow, importKey, parseImportCsv, startImport,
} from "../src/imports";
import { handleDeadImportMessage, handleImportMessage } from "../src/imports-consumer";
import { InputError } from "../src/errors";
import { reloadTenant } from "../src/tenant";

const PASSWORD = "correct-horse-battery"; // signUpAndConnect's default
const csvOf = (rows: string[]) => [IMPORT_HEADER, ...rows].join("\n");
const goodRow = (i: number) => `2026-10-${String((i % 28) + 1).padStart(2, "0")},C00${(i % 3) + 1},P00${(i % 5) + 1},${(i % 4) + 1}`;

describe("bulk import: the CSV and the message (offline)", () => {
  it("1. refuses a wrong header, no rows, too many rows, too many characters, a blank row and a too-long row", () => {
    const refused = (csv: string) => { try { parseImportCsv(csv); return ""; } catch (e) { expect(e).toBeInstanceOf(InputError); return (e as Error).message; } };
    expect(refused("date,customer,product,qty\n2026-11-01,C001,P001,1")).toContain(`exactly the header "${IMPORT_HEADER}"`);
    expect(refused(IMPORT_HEADER + "\n\n")).toContain("no rows");
    expect(refused(csvOf(Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => goodRow(i))))).toContain(`limit is ${MAX_IMPORT_ROWS}`);
    expect(refused(IMPORT_HEADER + "\n" + "x".repeat(MAX_CSV_CHARS))).toContain(`limit is ${MAX_CSV_CHARS}`);
    expect(refused(csvOf([goodRow(1), "", goodRow(2)]))).toContain("Row 2 is blank");
    expect(refused(csvOf([goodRow(1), "2026-11-01,C001,P001," + "9".repeat(250)]))).toContain("Row 2 is 2");
    // Accepted: a byte-order mark, Windows line ends, spaces round the header's commas, trailing blank lines.
    expect(parseImportCsv(`﻿order_date, customer_id ,product_id,quantity\r\n${goodRow(1)}\r\n\r\n`)).toEqual([
      { row: 1, cells: goodRow(1).split(",") },
    ]);
    expect(parseImportCsv(csvOf(Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => goodRow(i))))).toHaveLength(MAX_IMPORT_ROWS);
  });

  it("2. checks each row's values and gives a reason instead of failing the import", () => {
    expect(checkRow(["2026-10-01", "C001", "P002", "3"])).toEqual({ ok: true, orderDate: "2026-10-01", customerId: "C001", productId: "P002", quantity: 3 });
    expect(checkRow(["2026-10-01", "C001", "P002"])).toMatchObject({ ok: false, reason: expect.stringContaining("Expected 4 values") });
    expect(checkRow(["2026-02-30", "C001", "P002", "1"])).toMatchObject({ ok: false, reason: expect.stringContaining("real date") });
    expect(checkRow(["2999-01-01", "C001", "P002", "1"])).toMatchObject({ ok: false, reason: "order_date is in the future." });
    expect(checkRow(["2026-10-01", "C 001", "P002", "1"])).toMatchObject({ ok: false, reason: expect.stringContaining("customer_id") });
    expect(checkRow(["2026-10-01", "C001", "'P002'", "1"])).toMatchObject({ ok: false, reason: expect.stringContaining("product_id") });
    for (const q of ["0", "-1", "1.5", "10001", "two"]) {
      expect(checkRow(["2026-10-01", "C001", "P002", q]), q).toMatchObject({ ok: false, reason: expect.stringContaining("quantity") });
    }
  });

  it("3. the order key fits migration 0007, and a message that isn't ours is acked without writing", async () => {
    const key = importKey(crypto.randomUUID(), MAX_IMPORT_ROWS);
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    // A forged or malformed body (here: an extra field naming another company)
    // fails the strict message schema before anything is looked up.
    const batch = createMessageBatch(IMPORTS_QUEUE, [
      { id: "m1", timestamp: Date.now(), attempts: 1, body: { not: "an import" } },
      { id: "m2", timestamp: Date.now(), attempts: 1, body: { envelope: { orgId: "a", userId: "b", requestId: "c" }, importId: crypto.randomUUID(), batch: 1, rows: [{ row: 1, cells: [] }], orgId: "other" } },
    ]);
    const ctx = createExecutionContext();
    await worker.queue!(batch as MessageBatch<unknown>, env, ctx);
    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks.sort()).toEqual(["m1", "m2"]);
    expect(result.retryMessages).toEqual([]);
  });
});

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");

describe.skipIf(!live)("bulk import through the queue (live, step-18-dev)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let a: Connected; // an admin of company A (demo data)
  let member: Connected; // a member (not an admin) of company A
  const extra: Connected[] = []; // one company each for the removal and demotion tests

  const orderCount = async (orgId: string) =>
    (await ownerRows<{ n: number }>(orgId, "select count(*)::int as n from orders where org_id = $1", [orgId]))[0]!.n;
  const importRow = async (orgId: string, importId: string) =>
    (await ownerRows<{ status: string; refused_reason: string | null }>(orgId, "select status, refused_reason from imports where org_id = $1 and import_id = $2", [orgId, importId]))[0];
  const rowResults = async (orgId: string, importId: string) =>
    ownerRows<{ row_number: number; status: string; order_id: string | null; reason: string | null }>(
      orgId, "select row_number, status, order_id, reason from import_rows where org_id = $1 and import_id = $2 order by row_number", [orgId, importId]);

  // The importer's tenant context as the consumer would rebuild it, and a
  // stand-in queue that keeps the messages, so a test hands them to the
  // consumer one at a time and changes the company in between.
  const tenantOf = async (c: Connected) => (await reloadTenant({ orgId: c.orgId, userId: c.userId, requestId: crypto.randomUUID() }, "test"))!;
  const captured = () => {
    const sent: Array<{ body: ImportMessage }> = [];
    return { sent, queue: { sendBatch: async (m: Array<{ body: ImportMessage }>) => { sent.push(...m); } } as unknown as Queue };
  };

  const cleanUp = async (orgId: string) => {
    await asOwner(orgId, async (c) => {
      await c.query("delete from import_rows where org_id = $1", [orgId]);
      await c.query("delete from imports where org_id = $1", [orgId]);
    });
    await deleteCompany(orgId);
  };

  beforeAll(async () => {
    a = await signUpAndConnect("Import Admin A");
    await copyDemoInto(a.orgId);
    member = await signUpAndConnect("Import Member");
    await env.DB.prepare(
      `insert into member (id, organizationId, userId, role, createdAt)
       select ?, ?, ?, 'member', createdAt from member where userId = ? limit 1`,
    ).bind(crypto.randomUUID(), a.orgId, member.userId, member.userId).run();
    member = { ...(await connect(member.email, PASSWORD, a.orgId)), userId: member.userId, orgId: a.orgId, email: member.email };
    expect((await tenantOf(a)).role).toBe("admin");
  }, 240_000);

  afterAll(async () => {
    for (const c of [a, ...extra]) if (c) await cleanUp(c.orgId);
    if (member) await deleteCompany((await env.DB.prepare("select organizationId as o from member where userId = ? and organizationId <> ?").bind(member.userId, a.orgId).first<{ o: string }>())!.o);
  }, 180_000);

  it("4. end to end: answers at once, writes the good rows in the background, reports the bad ones", async () => {
    const before = await orderCount(a.orgId);
    const csv = csvOf([
      "2026-10-01,C001,P001,2",
      "2026-10-02,C002,P002,1",
      "2026-10-03,C001,P9998,1", // no such product
      "2999-01-01,C001,P001,1", // a date in the future
      "2026-10-04,C003,P003,5",
    ]);
    const started = await asUser(a.accessToken, () => callConfirmed("bulk_import_orders", { csv }));
    expect(started.isError, started.content[0]?.text).toBeFalsy();
    const { import_id, rows, batches, status } = started.structuredContent as { import_id: string; rows: number; batches: number; status: string };
    expect({ rows, batches, status }).toEqual({ rows: 5, batches: 1, status: "queued" });

    // The queue delivers to this same Worker's queue() handler in the background.
    let s: { finished: boolean; status: string; done: number; failed: number; pending: number; failed_rows: Array<{ row: number; reason: string }> } | undefined;
    for (let i = 0; i < 40 && !s?.finished; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const result = await asUser(a.accessToken, () => callTool("get_import_status", { import_id }));
      expect(result.isError, result.content[0]?.text).toBeFalsy();
      s = result.structuredContent as typeof s;
    }
    expect(s).toMatchObject({ finished: true, status: "done", done: 3, failed: 2, pending: 0 });
    expect(s!.failed_rows).toEqual([
      { row: 3, reason: "No product P9998 in your company." },
      { row: 4, reason: "order_date is in the future." },
    ]);
    expect(await orderCount(a.orgId)).toBe(before + 3);
    const orders = await ownerRows<{ created_by: string; idempotency_key: string; order_date: string }>(
      a.orgId, "select created_by, idempotency_key, order_date::text from orders where org_id = $1 and idempotency_key like $2 order by idempotency_key", [a.orgId, importKey(import_id, 0).replace(/0$/, "%")]);
    expect(orders.map((o) => o.idempotency_key).sort()).toEqual([1, 2, 5].map((r) => importKey(import_id, r)).sort());
    expect(new Set(orders.map((o) => o.created_by))).toEqual(new Set([a.userId]));

    // With no ID, the caller's latest import.
    const latest = await asUser(a.accessToken, () => callTool("get_import_status"));
    expect((latest.structuredContent as { import_id: string }).import_id).toBe(import_id);
  });

  it("5. a member can't import, and nothing is recorded", async () => {
    const result = await asUser(member.accessToken, () => callConfirmed("bulk_import_orders", { csv: csvOf([goodRow(1)]) }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("only company admins can import orders");
    expect(await ownerRows(a.orgId, "select 1 from imports where org_id = $1 and created_by = $2", [a.orgId, member.userId])).toEqual([]);
  });

  it("6. the same message twice, even after its results were lost, gives no second order", async () => {
    const before = await orderCount(a.orgId);
    const q = captured();
    const started = await startImport(await tenantOf(a), q.queue, csvOf([1, 2, 3, 4].map(goodRow)));
    expect(q.sent).toHaveLength(1);
    const body = q.sent[0]!.body;
    expect(body.envelope).toEqual({ orgId: a.orgId, userId: a.userId, requestId: expect.any(String) });

    expect(await handleImportMessage(body)).toMatchObject({ kind: "written", done: 4, failed: 0, skipped: 0, finished: true });
    expect(await handleImportMessage(body)).toMatchObject({ kind: "written", done: 0, skipped: 4 });
    // Worst case: the order was saved but its row result was not (they are in one
    // transaction, so this can't happen by itself; here it is forced). The order's
    // idempotency key still returns the same order.
    const first = await rowResults(a.orgId, started.import_id);
    await asOwner(a.orgId, (c) => c.query("delete from import_rows where org_id = $1 and import_id = $2", [a.orgId, started.import_id]));
    expect(await handleImportMessage(body)).toMatchObject({ kind: "written", done: 4, skipped: 0 });
    expect(await rowResults(a.orgId, started.import_id)).toEqual(first.map((r) => ({ ...r })));
    expect(await orderCount(a.orgId)).toBe(before + 4);
  });

  it("7. the dead-letter consumer marks rows with no result failed, so the import finishes", async () => {
    const q = captured();
    const started = await startImport(await tenantOf(a), q.queue, csvOf(Array.from({ length: ROWS_PER_MESSAGE + 2 }, (_, i) => goodRow(i))));
    expect(q.sent).toHaveLength(2);
    // Batch 1 is written; batch 2 ran out of retries and arrives on the DLQ,
    // here through the Worker's own queue() handler.
    await handleImportMessage(q.sent[0]!.body);
    const batch = createMessageBatch(IMPORTS_DLQ, [{ id: "d1", timestamp: Date.now(), attempts: 1, body: q.sent[1]!.body }]);
    const ctx = createExecutionContext();
    await worker.queue!(batch as MessageBatch<unknown>, env, ctx);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["d1"]);

    expect(await importRow(a.orgId, started.import_id)).toEqual({ status: "done", refused_reason: null });
    const results = await rowResults(a.orgId, started.import_id);
    expect(results.filter((r) => r.status === "done")).toHaveLength(ROWS_PER_MESSAGE);
    expect(results.filter((r) => r.status === "failed").map((r) => r.row_number)).toEqual([ROWS_PER_MESSAGE + 1, ROWS_PER_MESSAGE + 2]);
    // Batch 1 again on the DLQ (a duplicate): its rows keep their results.
    expect(await handleDeadImportMessage(q.sent[0]!.body)).toMatchObject({ kind: "written", failed: 0, skipped: ROWS_PER_MESSAGE });
    // 240 s, not the block's 120 s: batch 1 writes 50 orders one by one (about
    // 12 round trips each) before the DLQ part starts, and this test timed out
    // at 120 s once in step 12 and on step 13's first runs (passed on retry).
  }, 240_000);

  // 8 and 9: authority is checked before EVERY batch, not just when the import started.
  for (const change of ["removed", "demoted"] as const) {
    it(`${change === "removed" ? 8 : 9}. the importer is ${change} after batch 1: batches 2 and 3 are refused, not written`, async () => {
      const c = await signUpAndConnect(`Import ${change}`);
      extra.push(c);
      await copyDemoInto(c.orgId);
      const before = await orderCount(c.orgId);
      const q = captured();
      const started = await startImport(await tenantOf(c), q.queue, csvOf(Array.from({ length: 2 * ROWS_PER_MESSAGE + 20 }, (_, i) => goodRow(i))));
      expect(q.sent.map((m) => m.body.rows.length)).toEqual([ROWS_PER_MESSAGE, ROWS_PER_MESSAGE, 20]);

      expect(await handleImportMessage(q.sent[0]!.body)).toMatchObject({ kind: "written", done: ROWS_PER_MESSAGE });

      if (change === "removed") {
        await env.DB.prepare("delete from member where userId = ? and organizationId = ?").bind(c.userId, c.orgId).run();
      } else {
        await env.DB.prepare("update member set role = 'member' where userId = ? and organizationId = ?").bind(c.userId, c.orgId).run();
      }
      const reason = change === "removed"
        ? "The person who started this import is no longer a member of the company, so the remaining rows were not imported."
        : "The person who started this import is no longer an admin of the company, so the remaining rows were not imported.";
      expect(await handleImportMessage(q.sent[1]!.body)).toEqual({ kind: "refused", reason });
      expect(await handleImportMessage(q.sent[2]!.body)).toEqual({ kind: "refused", reason });

      expect(await importRow(c.orgId, started.import_id)).toEqual({ status: "refused", refused_reason: reason });
      expect(await rowResults(c.orgId, started.import_id)).toHaveLength(ROWS_PER_MESSAGE);
      expect(await orderCount(c.orgId)).toBe(before + ROWS_PER_MESSAGE);
      // 240 s, like test 7: batch 1 writes 50 orders one by one in one
      // transaction (about 13 round trips each), which took 172 s locally in
      // step 15 at about 244 ms per round trip, over the block's 120 s.
    }, 240_000);
  }

  // Step 16: the dead-letter consumer re-checks authority too, before marking anything.
  for (const change of ["removed", "demoted"] as const) {
    it(`${change === "removed" ? "9b" : "9c"}. dead letters: the importer is ${change} first, so the dead message is refused and no row is marked`, async () => {
      const c = await signUpAndConnect(`DLQ ${change}`);
      extra.push(c);
      const q = captured();
      const started = await startImport(await tenantOf(c), q.queue, csvOf([goodRow(1), goodRow(2)]));
      if (change === "removed") {
        await env.DB.prepare("delete from member where userId = ? and organizationId = ?").bind(c.userId, c.orgId).run();
      } else {
        await env.DB.prepare("update member set role = 'member' where userId = ? and organizationId = ?").bind(c.userId, c.orgId).run();
      }
      const reason = change === "removed"
        ? "The person who started this import is no longer a member of the company, so the remaining rows were not imported."
        : "The person who started this import is no longer an admin of the company, so the remaining rows were not imported.";
      expect(await handleDeadImportMessage(q.sent[0]!.body)).toEqual({ kind: "refused", reason });
      expect(await importRow(c.orgId, started.import_id)).toEqual({ status: "refused", refused_reason: reason });
      expect(await rowResults(c.orgId, started.import_id)).toHaveLength(0);
    });
  }

  it("10. get_import_status: someone else's import gets the same 'not found' as an ID nobody has", async () => {
    const q = captured();
    const theirs = await startImport(await tenantOf(a), q.queue, csvOf([goodRow(1)]));
    const nobody = crypto.randomUUID();
    const asMember = async (id: string) => (await asUser(member.accessToken, () => callTool("get_import_status", { import_id: id }))).content[0]!.text;
    const seenTheirs = await asMember(theirs.import_id);
    const seenNobody = await asMember(nobody);
    expect(seenTheirs.replace(theirs.import_id, "<id>")).toBe(seenNobody.replace(nobody, "<id>"));
    expect(seenTheirs).toContain("No import");
    // And with no ID, a member who started nothing sees no import at all.
    expect((await asUser(member.accessToken, () => callTool("get_import_status"))).content[0]!.text).toContain("haven't started any imports");
  });
});
