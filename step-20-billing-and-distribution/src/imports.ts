// Bulk order imports in the background (step 12): the producer side used by
// bulk_import_orders, the CSV checks and message shape both sides share, and
// the status read used by get_import_status. The queue consumer and the
// dead-letter consumer are in imports-consumer.ts (step 17: tool code and
// background code live in separate files, so ARCHITECTURE.md's database rule
// can be checked per file).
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
import { forTenant, type Query } from "./db";
import { PLANS } from "./billing-rules";
import { InputError } from "./errors";
import { todayUtc } from "./create-order";
import { type TenantContext, TenantEnvelopeSchema, envelopeFor } from "./tenant";
import { span } from "./observe";

export const IMPORT_HEADER = "order_date,customer_id,product_id,quantity";
export const MAX_IMPORT_ROWS = 500;
export const MAX_CSV_CHARS = 64_000;
export const MAX_ROW_CHARS = 200;
export const ROWS_PER_MESSAGE = 50;
export const MAX_QUANTITY = 10_000;
export const FAILED_ROWS_SHOWN = 10;
export const FAILURE_REASONS_SHOWN = 5;

// The same names as src/queue-names.ts and cloudflare.config.ts.
export const IMPORTS_QUEUE = "learn-mcp-step-20-order-imports";
export const IMPORTS_DLQ = "learn-mcp-step-20-order-imports-dlq";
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
  /** Step 20: the company's plan when the import was started. A lower plan later stops it. */
  plan: z.enum(PLANS),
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
    messages.push({ body: { envelope, importId, plan: tenant.plan, batch: messages.length + 1, rows: rows.slice(i, i + ROWS_PER_MESSAGE) } });
  }
  await forTenant(tenant, "write", async (query, t) => {
    await query(
      "insert into imports (org_id, import_id, created_by, total_rows) values ($1, $2, $3, $4)",
      [t.orgId, importId, t.userId, rows.length],
    );
    // Sent BEFORE commit: a failed send throws, and the insert above is rolled back.
    await span("queue.send", { orgId: t.orgId, userId: t.userId, requestId: tenant.requestId, kind: "import", messages: messages.length }, () => queue.sendBatch(messages));
  });
  return { import_id: importId, rows: rows.length, batches: messages.length };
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
