// The bulk-import queue consumers (step 12), moved out of imports.ts in step
// 17 without changing what they do: the background side of an import. They run
// with no token, so they open transactions for the envelope's company with
// inTenantTransaction (and re-check the person with reloadTenant before every
// message); the tool side, in imports.ts, uses forTenant only. The plan for
// both sides is at the top of imports.ts.
import { type PlanId, isLowerPlan } from "./billing-rules";
import { DatabaseError, forTenant, inTenantTransaction, type Query } from "./db";
import { InputError, safeErrorForLog } from "./errors";
import { createOrder } from "./create-order";
import { databaseUrlFor, routeFor } from "./router";
import { type TenantContext, envelopeFor, reloadTenant } from "./tenant";
import { type EventSettingsCache, expectEvents, publishEvents } from "./outbox";
import { errorTypeOf, logJob, span } from "./observe";
import { IMPORTS_DLQ, ImportMessageSchema, RETRY_DELAY_SECONDS, checkRow, importKey } from "./imports";


// ---- The consumers --------------------------------------------------------------

type MessageOutcome =
  | { kind: "written"; done: number; failed: number; skipped: number; finished: boolean }
  | { kind: "refused"; reason: string }
  | { kind: "already_refused" }
  | { kind: "no_import" };

/**
 * Writes as the import's COMPANY without acting for a person: used only to
 * record facts about an import (refused, rows given up on). Row-level security
 * still applies, set to the envelope's company. No order is ever written here.
 */
async function forImportCompany<T>(orgId: string, work: (query: Query) => Promise<T>): Promise<T> {
  const route = await routeFor(orgId);
  return inTenantTransaction(databaseUrlFor(route), orgId, "write", work);
}

async function refuseImport(orgId: string, importId: string, reason: string): Promise<MessageOutcome> {
  await forImportCompany(orgId, (query) =>
    query(
      `update imports set status = 'refused', refused_reason = $3, updated_at = now(), finished_at = now()
       where org_id = $1 and import_id = $2 and status in ('queued', 'running')`,
      [orgId, importId, reason],
    ));
  return { kind: "refused", reason };
}

/** If every row now has a result, the import is done. Call inside the import's transaction. */
async function finishIfComplete(query: Query, orgId: string, importId: string, totalRows: number): Promise<boolean> {
  const [{ n }] = (await query<{ n: number }>(
    "select count(*)::int as n from import_rows where org_id = $1 and import_id = $2",
    [orgId, importId],
  )) as [{ n: number }];
  if (n < totalRows) return false;
  await query(
    `update imports set status = 'done', updated_at = now(), finished_at = now()
     where org_id = $1 and import_id = $2 and status in ('queued', 'running')`,
    [orgId, importId],
  );
  return true;
}

async function recordRow(query: Query, orgId: string, importId: string, row: number, result: { orderId: string } | { reason: string }) {
  await query(
    `insert into import_rows (org_id, import_id, row_number, status, order_id, reason)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (org_id, import_id, row_number) do update
       set status = excluded.status, order_id = excluded.order_id, reason = excluded.reason, updated_at = now()`,
    "orderId" in result
      ? [orgId, importId, row, "done", result.orderId, null]
      : [orgId, importId, row, "failed", null, result.reason.slice(0, 300)],
  );
}

// "No product P9 in your company. Find product IDs with ... Nothing was saved."
// -> "No product P9 in your company." (the hint is for a chat, not a CSV row).
const firstSentence = (text: string) => (text.match(/^.*?\.(\s|$)/)?.[0] ?? text).trim();

/** Why this import must stop now, or null: the person's role, then (step 20) the company's plan. */
function stopReason(tenant: TenantContext, startedOn: PlanId): string | null {
  const rest = "so the remaining rows were not imported.";
  if (tenant.role !== "admin") return `The person who started this import is no longer an admin of the company, ${rest}`;
  if (isLowerPlan(tenant.plan, startedOn)) return `The company moved to a lower plan after this import was started, ${rest}`;
  return null;
}

/** One message from the import queue. Throws only for a passing problem (retry it). */
export async function handleImportMessage(body: unknown): Promise<MessageOutcome> {
  const parsed = ImportMessageSchema.safeParse(body);
  if (!parsed.success) return { kind: "no_import" }; // not ours to write: dropped, logged by the caller
  const { envelope, importId, plan, rows } = parsed.data;

  // (4) Authority NOW, not when the import started. A database problem throws: retry.
  const tenant = await reloadTenant(envelope, "queue");
  if (!tenant) return refuseImport(envelope.orgId, importId, "The person who started this import is no longer a member of the company, so the remaining rows were not imported.");
  const reason = stopReason(tenant, plan);
  if (reason) return refuseImport(envelope.orgId, importId, reason);

  // Step 15: the new orders' events, published once this batch's transaction has
  // committed. The pending mark (in case that publish never happens) is set just
  // before the batch writes its FIRST order: after the authority re-check above,
  // and never for a batch that writes nothing (a refused, finished or repeated one).
  const newEvents: string[] = [];
  let marked = false;
  const eventSettings: EventSettingsCache = {}; // the threshold, read once for the whole batch
  const outcome = await forTenant(tenant, "write", async (query, t): Promise<MessageOutcome> => {
    // The import must be this company's AND this person's. FOR UPDATE: messages
    // of one import take turns, so the "every row has a result" count is right.
    const [imp] = await query<{ status: string; total_rows: number }>(
      "select status, total_rows from imports where org_id = $1 and import_id = $2 and created_by = $3 for update",
      [t.orgId, importId, t.userId],
    );
    if (!imp) return { kind: "no_import" };
    if (imp.status === "refused") return { kind: "already_refused" };
    if (imp.status === "queued") {
      await query("update imports set status = 'running', updated_at = now() where org_id = $1 and import_id = $2", [t.orgId, importId]);
    }

    const seen = new Set(
      (await query<{ row_number: number }>(
        "select row_number from import_rows where org_id = $1 and import_id = $2 and row_number = any($3::int[])",
        [t.orgId, importId, rows.map((r) => r.row)],
      )).map((r) => r.row_number),
    );
    let done = 0, failed = 0, skipped = 0;
    for (const { row, cells } of rows) {
      if (seen.has(row)) { skipped++; continue; } // a repeated message: this row already has its result
      const check = checkRow(cells);
      if (!check.ok) {
        await recordRow(query, t.orgId, importId, row, { reason: check.reason });
        failed++;
        continue;
      }
      await query("savepoint import_row");
      try {
        if (!marked) {
          await expectEvents(t.orgId);
          marked = true;
        }
        const { order, eventIds } = await createOrder(query, {
          orgId: t.orgId,
          userId: t.userId,
          customerId: check.customerId,
          items: [{ product_id: check.productId, quantity: check.quantity }],
          orderDate: check.orderDate,
          idempotencyKey: importKey(importId, row),
          requestId: tenant.requestId,
          eventSettings,
        });
        newEvents.push(...eventIds);
        await query("release savepoint import_row");
        await recordRow(query, t.orgId, importId, row, { orderId: order.order_id });
        done++;
      } catch (error) {
        if (!(error instanceof InputError)) throw error; // passing problem: the whole message is retried
        await query("rollback to savepoint import_row");
        await recordRow(query, t.orgId, importId, row, { reason: firstSentence(error.message) });
        failed++;
      }
    }
    const finished = await finishIfComplete(query, t.orgId, importId, imp.total_rows);
    return { kind: "written", done, failed, skipped, finished };
  });
  await publishEvents(envelopeFor(tenant), newEvents);
  return outcome;
}

/**
 * One message that ran out of retries. Its rows that still have no result are
 * marked failed, so the import finishes instead of waiting forever. The
 * envelope is re-checked first, like any background work for a person.
 */
export async function handleDeadImportMessage(body: unknown): Promise<MessageOutcome> {
  const parsed = ImportMessageSchema.safeParse(body);
  if (!parsed.success) return { kind: "no_import" };
  const { envelope, importId, plan, rows } = parsed.data;
  const tenant = await reloadTenant(envelope, "queue-dlq");
  if (!tenant) return refuseImport(envelope.orgId, importId, "The person who started this import is no longer a member of the company, so the remaining rows were not imported.");
  const reason = stopReason(tenant, plan);
  if (reason) return refuseImport(envelope.orgId, importId, reason);
  return forImportCompany(envelope.orgId, async (query): Promise<MessageOutcome> => {
    const [imp] = await query<{ status: string; total_rows: number }>(
      "select status, total_rows from imports where org_id = $1 and import_id = $2 and created_by = $3 for update",
      [envelope.orgId, importId, envelope.userId],
    );
    if (!imp) return { kind: "no_import" };
    if (imp.status === "refused") return { kind: "already_refused" };
    let failed = 0;
    for (const { row } of rows) {
      const inserted = await query(
        `insert into import_rows (org_id, import_id, row_number, status, reason)
         values ($1, $2, $3, 'failed', $4)
         on conflict (org_id, import_id, row_number) do nothing
         returning row_number`,
        [envelope.orgId, importId, row, "Gave up after several tries: the database couldn't be reached. Import this row again later."],
      );
      failed += inserted.length;
    }
    const finished = await finishIfComplete(query, envelope.orgId, importId, imp.total_rows);
    return { kind: "written", done: 0, failed, skipped: rows.length - failed, finished };
  });
}

/** The Worker's queue() handler: both queues, one ack or retry per message. */
export async function consumeImports(batch: MessageBatch<unknown>): Promise<void> {
  const dead = batch.queue === IMPORTS_DLQ;
  for (const message of batch.messages) {
    const started = Date.now();
    const parsed = ImportMessageSchema.safeParse(message.body);
    const ids = parsed.success
      ? { orgId: parsed.data.envelope.orgId, userId: parsed.data.envelope.userId, requestId: parsed.data.envelope.requestId, importId: parsed.data.importId, batch: parsed.data.batch }
      : {};
    const kind = dead ? "import_dead_letter" : "import_batch";
    try {
      // Step 17: one span per message, and one job line with the same requestId
      // as the bulk_import_orders call that queued it.
      const outcome = await span(`queue.${kind}`, { orgId: ids.orgId, userId: ids.userId, requestId: ids.requestId, kind, batch: ids.batch, attempt: message.attempts },
        () => (dead ? handleDeadImportMessage(message.body) : handleImportMessage(message.body)));
      message.ack();
      // The reason is text for the person, so it stays out of the log line.
      const { kind: result, reason: _reason, ...counts } = outcome as MessageOutcome & { reason?: string };
      logJob({ kind, ...ids, outcome: result === "written" ? "ok" : result === "no_import" ? "ignored" : "refused", result, ...counts, attempts: message.attempts, ms: Date.now() - started });
    } catch (error) {
      // A passing problem (Neon asleep or unreachable, a timeout): try this
      // message again later. Messages already acked in this batch stay done.
      message.retry({ delaySeconds: RETRY_DELAY_SECONDS });
      logJob({ kind, ...ids, outcome: "retry", errorType: errorTypeOf(error), code: safeErrorForLog(error).code, databaseError: error instanceof DatabaseError, attempts: message.attempts, ms: Date.now() - started });
    }
  }
}
