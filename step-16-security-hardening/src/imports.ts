// Bulk order imports in the background (step 12): the producer side used by
// bulk_import_orders, the queue consumer, the dead-letter consumer, and the
// status read used by get_import_status.
//
// Plan (why it looks like this):
// 1. A CSV row is ONE single-line order: order_date, customer_id, product_id,
//    quantity. The header and the size limits (500 rows, 64,000 characters,
//    200 characters a row, no blank rows) are checked up front, because the
//    CSV travels inside the tool call and so through the model's context. A
//    bad VALUE in a row is not refused up front: the row is recorded as failed
//    with a reason, and the other rows still import.
// 2. The import row and the queue messages are made in ONE transaction: the
//    messages are sent before COMMIT, so if the send fails nothing is recorded.
//    (If COMMIT failed after a send, the consumer finds no import and drops the
//    messages without writing anything.)
// 3. Every message carries the tenant envelope from the verified token
//    (envelopeFor), never anything from the CSV or the tool input.
// 4. Before EVERY message, the consumer re-checks in the databases that the
//    person who started the import is still a member of that company AND still
//    an admin (reloadTenant). If not, the import is marked refused with a
//    reason, and nothing more is written.
// 5. Delivery is at least once, so every write is safe to repeat:
//    - the order's idempotency key is "imp_<import>_r<row>" (unique per company,
//      migration 0007), so a repeat returns the same order;
//    - each row's result is keyed by (company, import, row), and a row that
//      already has a result is skipped.
// 6. Each row runs in its own SAVEPOINT, so a row the database refuses (an
//    unknown product) is rolled back alone and recorded as failed. Anything
//    else (Neon unreachable, a timeout) rolls back the whole message, which is
//    retried; after the last retry the dead-letter consumer marks its rows
//    failed, so the import still finishes.
// 7. Logs carry IDs and counts only, never CSV values.
import { z } from "zod";
import { DatabaseError, forTenant, inTenantTransaction, type Query } from "./db";
import { InputError, safeErrorForLog } from "./errors";
import { createOrder, todayUtc } from "./create-order";
import { databaseUrlFor, routeFor } from "./router";
import { type TenantContext, TenantEnvelopeSchema, envelopeFor, reloadTenant } from "./tenant";
import { type EventSettingsCache, expectEvents, publishEvents } from "./outbox";

export const IMPORT_HEADER = "order_date,customer_id,product_id,quantity";
export const MAX_IMPORT_ROWS = 500;
export const MAX_CSV_CHARS = 64_000;
export const MAX_ROW_CHARS = 200;
export const ROWS_PER_MESSAGE = 50;
export const MAX_QUANTITY = 10_000;
export const FAILED_ROWS_SHOWN = 10;
export const FAILURE_REASONS_SHOWN = 5;

export const IMPORTS_QUEUE = "learn-mcp-step-16-order-imports";
export const IMPORTS_DLQ = "learn-mcp-step-16-order-imports-dlq";
export const RETRY_DELAY_SECONDS = 30;

// ---- The CSV, checked up front ------------------------------------------------

export interface CsvRow {
  row: number; // 1 = the first row after the header
  cells: string[];
}

/** Splits and checks the CSV's shape. Throws InputError with a fix the model can act on. */
export function parseImportCsv(csv: string): CsvRow[] {
  if (csv.length > MAX_CSV_CHARS) {
    throw new InputError(`The CSV is ${csv.length} characters; the limit is ${MAX_CSV_CHARS}. Split it into smaller imports. Nothing was imported.`);
  }
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  const header = (lines.shift() ?? "").trim().toLowerCase().replace(/\s*,\s*/g, ",");
  if (header !== IMPORT_HEADER) {
    throw new InputError(`The first line must be exactly the header "${IMPORT_HEADER}" (one order line per row). Nothing was imported.`);
  }
  if (lines.length === 0) throw new InputError("The CSV has a header but no rows. Nothing was imported.");
  if (lines.length > MAX_IMPORT_ROWS) {
    throw new InputError(`The CSV has ${lines.length} rows; the limit is ${MAX_IMPORT_ROWS} per import. Split it into smaller imports. Nothing was imported.`);
  }
  return lines.map((line, i) => {
    const row = i + 1;
    if (line.trim() === "") throw new InputError(`Row ${row} is blank. Remove blank rows and try again. Nothing was imported.`);
    if (line.length > MAX_ROW_CHARS) {
      throw new InputError(`Row ${row} is ${line.length} characters long; the limit is ${MAX_ROW_CHARS}. Nothing was imported.`);
    }
    return { row, cells: line.split(",").map((c) => c.trim()) };
  });
}

// ---- One row's values, checked by the consumer ----------------------------------

const ID = /^[A-Za-z0-9_-]{1,32}$/;

/** A row's order, or the reason it can't be one (recorded as a failed row). */
export function checkRow(cells: string[]): { ok: true; orderDate: string; customerId: string; productId: string; quantity: number } | { ok: false; reason: string } {
  if (cells.length !== 4) return { ok: false, reason: `Expected 4 values (${IMPORT_HEADER}), found ${cells.length}.` };
  const [orderDate, customerId, productId, quantity] = cells as [string, string, string, string];
  if (!z.iso.date().safeParse(orderDate).success) return { ok: false, reason: "order_date must be a real date written as YYYY-MM-DD." };
  if (orderDate > todayUtc()) return { ok: false, reason: "order_date is in the future." };
  if (!ID.test(customerId)) return { ok: false, reason: "customer_id must be an ID such as C001." };
  if (!ID.test(productId)) return { ok: false, reason: "product_id must be an ID such as P001." };
  if (!/^\d{1,5}$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > MAX_QUANTITY) {
    return { ok: false, reason: `quantity must be a whole number from 1 to ${MAX_QUANTITY}.` };
  }
  return { ok: true, orderDate, customerId, productId, quantity: Number(quantity) };
}

// ---- The message ----------------------------------------------------------------

export const ImportMessageSchema = z.strictObject({
  envelope: TenantEnvelopeSchema,
  importId: z.uuid(),
  batch: z.number().int().min(1).max(MAX_IMPORT_ROWS / ROWS_PER_MESSAGE),
  rows: z
    .array(z.strictObject({
      row: z.number().int().min(1).max(MAX_IMPORT_ROWS),
      cells: z.array(z.string().max(MAX_ROW_CHARS)).max(20),
    }))
    .min(1)
    .max(ROWS_PER_MESSAGE),
});
export type ImportMessage = z.infer<typeof ImportMessageSchema>;

/** The order's idempotency key: one per (import, row), and it fits migration 0007's format. */
export function importKey(importId: string, row: number): string {
  return `imp_${importId.replaceAll("-", "")}_r${row}`;
}

// ---- The producer (bulk_import_orders) ----------------------------------------

export interface StartedImport {
  import_id: string;
  rows: number;
  batches: number;
}

/**
 * Records the import and queues its rows, in one transaction for the caller's
 * company. The caller must already be checked as an admin.
 */
export async function startImport(tenant: TenantContext, queue: Queue, csv: string): Promise<StartedImport> {
  const rows = parseImportCsv(csv);
  const importId = crypto.randomUUID();
  const envelope = envelopeFor(tenant);
  const messages: Array<{ body: ImportMessage }> = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) {
    messages.push({ body: { envelope, importId, batch: messages.length + 1, rows: rows.slice(i, i + ROWS_PER_MESSAGE) } });
  }
  await forTenant(tenant, "write", async (query, t) => {
    await query(
      "insert into imports (org_id, import_id, created_by, total_rows) values ($1, $2, $3, $4)",
      [t.orgId, importId, t.userId, rows.length],
    );
    // Sent BEFORE commit: a failed send throws, and the insert above is rolled back.
    await queue.sendBatch(messages);
  });
  return { import_id: importId, rows: rows.length, batches: messages.length };
}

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

async function markRefused(orgId: string, importId: string, reason: string): Promise<void> {
  await forImportCompany(orgId, (query) =>
    query(
      `update imports set status = 'refused', refused_reason = $3, updated_at = now(), finished_at = now()
       where org_id = $1 and import_id = $2 and status in ('queued', 'running')`,
      [orgId, importId, reason],
    ));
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

/** One message from the import queue. Throws only for a passing problem (retry it). */
export async function handleImportMessage(body: unknown): Promise<MessageOutcome> {
  const parsed = ImportMessageSchema.safeParse(body);
  if (!parsed.success) return { kind: "no_import" }; // not ours to write: dropped, logged by the caller
  const { envelope, importId, rows } = parsed.data;

  // (4) Authority NOW, not when the import started. A database problem throws: retry.
  const tenant = await reloadTenant(envelope, "queue");
  if (!tenant) {
    const reason = "The person who started this import is no longer a member of the company, so the remaining rows were not imported.";
    await markRefused(envelope.orgId, importId, reason);
    return { kind: "refused", reason };
  }
  if (tenant.role !== "admin") {
    const reason = "The person who started this import is no longer an admin of the company, so the remaining rows were not imported.";
    await markRefused(envelope.orgId, importId, reason);
    return { kind: "refused", reason };
  }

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
  const { envelope, importId, rows } = parsed.data;
  const tenant = await reloadTenant(envelope, "queue-dlq");
  if (!tenant || tenant.role !== "admin") {
    const reason = !tenant
      ? "The person who started this import is no longer a member of the company, so the remaining rows were not imported."
      : "The person who started this import is no longer an admin of the company, so the remaining rows were not imported.";
    await markRefused(envelope.orgId, importId, reason);
    return { kind: "refused", reason };
  }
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
    try {
      const outcome = dead ? await handleDeadImportMessage(message.body) : await handleImportMessage(message.body);
      message.ack();
      const { reason: _reason, ...counts } = outcome as MessageOutcome & { reason?: string };
      console.log(JSON.stringify({ event: dead ? "import_dead_letter" : "import_batch", ...ids, ...counts, attempts: message.attempts, ms: Date.now() - started }));
    } catch (error) {
      // A passing problem (Neon asleep or unreachable, a timeout): try this
      // message again later. Messages already acked in this batch stay done.
      message.retry({ delaySeconds: RETRY_DELAY_SECONDS });
      console.error(JSON.stringify({
        event: dead ? "import_dead_letter_retry" : "import_batch_retry", ...ids, attempts: message.attempts,
        ...safeErrorForLog(error), databaseError: error instanceof DatabaseError, ms: Date.now() - started,
      }));
    }
  }
}

// ---- Status (get_import_status) -------------------------------------------------

export interface ImportStatus {
  import_id: string;
  status: "queued" | "running" | "done" | "refused";
  finished: boolean;
  total_rows: number;
  done: number;
  failed: number;
  pending: number;
  refused_reason: string | null;
  created_at: string;
  failures_by_reason: Array<{ reason: string; rows: number }>;
  failed_rows: Array<{ row: number; reason: string }>;
  more_failed_rows: number;
}

/**
 * One of the CALLER's imports: the latest one, or the one named. Row-level
 * security keeps it to the caller's company, and created_by keeps it to
 * imports they started. Anything else is the same "not found".
 */
export async function getImportStatus(query: Query, orgId: string, userId: string, importId: string | null): Promise<ImportStatus> {
  const [imp] = await query<{ import_id: string; status: ImportStatus["status"]; total_rows: number; refused_reason: string | null; created_at: Date }>(
    `select import_id, status, total_rows, refused_reason, created_at from imports
     where org_id = $1 and created_by = $2 and ($3::uuid is null or import_id = $3::uuid)
     order by created_at desc limit 1`,
    [orgId, userId, importId],
  );
  if (!imp) {
    throw new InputError(
      importId
        ? `No import ${importId} found among the imports you started. Check the import_id that bulk_import_orders returned.`
        : "You haven't started any imports yet. Use bulk_import_orders to start one.",
    );
  }
  const counts = await query<{ status: string; n: number }>(
    "select status, count(*)::int as n from import_rows where org_id = $1 and import_id = $2 group by status",
    [orgId, imp.import_id],
  );
  const done = counts.find((c) => c.status === "done")?.n ?? 0;
  const failed = counts.find((c) => c.status === "failed")?.n ?? 0;
  const byReason = await query<{ reason: string; rows: number }>(
    `select reason, count(*)::int as rows from import_rows
     where org_id = $1 and import_id = $2 and status = 'failed'
     group by reason order by rows desc, reason limit ${FAILURE_REASONS_SHOWN}`,
    [orgId, imp.import_id],
  );
  const failedRows = await query<{ row: number; reason: string }>(
    `select row_number as row, reason from import_rows
     where org_id = $1 and import_id = $2 and status = 'failed'
     order by row_number limit ${FAILED_ROWS_SHOWN}`,
    [orgId, imp.import_id],
  );
  return {
    import_id: imp.import_id,
    status: imp.status,
    finished: imp.status === "done" || imp.status === "refused",
    total_rows: imp.total_rows,
    done,
    failed,
    pending: imp.total_rows - done - failed,
    refused_reason: imp.refused_reason,
    created_at: imp.created_at.toISOString(),
    failures_by_reason: byReason,
    failed_rows: failedRows,
    more_failed_rows: Math.max(0, failed - failedRows.length),
  };
}
