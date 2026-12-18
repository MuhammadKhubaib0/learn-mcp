// The audit log of tool calls (step 16, risk R13 in SECURITY.md; migration 0019).
//
// Plan (why it looks like this):
// 1. One row per tool call, task method and events method: company, user,
//    client, request, the action, the outcome, an optional non-personal subject
//    ID, and how long it took. NEVER arguments, results, names, emails or
//    secrets: there is no field to put them in.
// 2. Written AFTER the response, with waitUntil, so no call gets slower. No
//    queue: Queues' free plan allows 10,000 operations a day and a message costs
//    3, so a row per call would use it up. The cost of this choice: if Neon is
//    unreachable at that moment the row is lost (the tool_call log line is still
//    written). A failed write is logged, never retried.
// 3. Written as stockroom_auditor (SET LOCAL ROLE, like the publisher in 0018),
//    which may only insert rows and delete rows older than 90 days. Row-level
//    security keeps each row to the caller's own company.
// 4. Retention: 90 days. purgeOldAudit runs from the per-company CompanyEvents
//    alarm, at most once a day per company, only when that company is active.
//    A restrictive policy makes deleting a recent row impossible, even by a bug.

import { waitUntil } from "cloudflare:workers";
import type { Query } from "./db";
import { inTenantTransaction } from "./db";
import { databaseUrlFor, routeFor } from "./router";

export const AUDITOR_ROLE = "stockroom_auditor";
export const AUDIT_RETENTION_DAYS = 90;

export type AuditOutcome = "ok" | "refused" | "limited" | "error" | "threw" | "not_found" | "input_required";

export type AuditEntry = {
  orgId: string;
  userId: string;
  clientId?: string;
  requestId?: string;
  /** The tool or method name, e.g. remove_member or tasks/update. */
  action: string;
  outcome: AuditOutcome;
  /** A non-personal ID of what was acted on (an order, import, report or document ID, or a user ID). */
  subject?: string;
  ms?: number;
};

const SUBJECT = /^[A-Za-z0-9_.:-]{1,128}$/;
const ACTION = /^[a-z_/]{1,64}$/;

/** One transaction in the company's own database, as the auditor role. */
async function asAuditor<T>(orgId: string, work: (q: Query) => Promise<T>): Promise<T> {
  const route = await routeFor(orgId);
  return inTenantTransaction(databaseUrlFor(route), orgId, "write", async (q) => {
    await q(`set local role ${AUDITOR_ROLE}`);
    return work(q);
  });
}

/** Writes one row now. Exported for tests; tools use recordAudit. */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  if (!ACTION.test(entry.action)) return; // never store something that isn't a plain name
  const subject = entry.subject && SUBJECT.test(entry.subject) ? entry.subject : null;
  await asAuditor(entry.orgId, (q) =>
    q(`insert into audit_log (org_id, user_id, client_id, request_id, action, outcome, subject, ms)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [entry.orgId, entry.userId, entry.clientId?.slice(0, 128) ?? null, entry.requestId?.slice(0, 64) ?? null,
      entry.action, entry.outcome, subject, entry.ms === undefined ? null : Math.max(0, Math.round(entry.ms))]));
}

/** After the response: one audit row. A failure is logged with IDs only. */
export function recordAudit(entry: AuditEntry): void {
  const done = writeAudit(entry).catch((error) => {
    console.error(JSON.stringify({
      event: "audit_write_failed", orgId: entry.orgId, requestId: entry.requestId, action: entry.action,
      message: error instanceof Error ? error.message.slice(0, 160) : "failed",
    }));
  });
  try {
    waitUntil(done);
  } catch {
    // Outside a request (a unit test with no request context): the promise still runs.
  }
}

/** Deletes this company's rows older than the retention period. Returns how many. */
export async function purgeOldAudit(orgId: string): Promise<number> {
  const rows = await asAuditor(orgId, (q) =>
    q<{ n: number }>(`with gone as (delete from audit_log where org_id = $1 and at < now() - make_interval(days => $2) returning 1)
                      select count(*)::int as n from gone`, [orgId, AUDIT_RETENTION_DAYS]));
  return rows[0]?.n ?? 0;
}

export type AuditRow = { at: string; user_id: string; client_id: string | null; action: string; outcome: string; subject: string | null; ms: number | null };

/** One page of the caller's company's log, newest first (read as the connector: RLS keeps it to the company). */
export async function readAudit(
  query: Query,
  orgId: string,
  filter: { from: string; to: string; action?: string; outcome?: string; userId?: string },
  limit: number,
  before?: { at: string; id: string },
): Promise<Array<AuditRow & { audit_id: string }>> {
  return query<AuditRow & { audit_id: string }>(
    `select audit_id::text as audit_id, to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
            user_id, client_id, action, outcome, subject, ms
     from audit_log
     where org_id = $1 and at >= $2::timestamptz and at < $3::timestamptz
       and ($4::text is null or action = $4) and ($5::text is null or outcome = $5) and ($6::text is null or user_id = $6)
       and ($7::timestamptz is null or (at, audit_id) < ($7::timestamptz, $8::uuid))
     order by at desc, audit_id desc limit $9`,
    [orgId, filter.from, filter.to, filter.action ?? null, filter.outcome ?? null, filter.userId ?? null, before?.at ?? null, before?.id ?? null, limit],
  );
}
