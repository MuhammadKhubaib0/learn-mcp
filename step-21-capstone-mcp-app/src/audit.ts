// The audit log of tool calls (migration 0001).
//
// Plan (why it looks like this):
// 1. One row per tool call, and per accepted invitation: company, user, client,
//    request, the action, the outcome, an optional non-personal subject ID, and
//    how long it took. NEVER arguments, results, names, emails or secrets: there
//    is no field to put them in.
// 2. Written AFTER the response, with waitUntil, so no call gets slower. The cost
//    of this choice: if Neon is unreachable at that moment the row is lost (the
//    tool_call log line is still written). A failed write is logged, never retried.
// 3. Written as stockroom_auditor (SET LOCAL ROLE), which may only insert rows and
//    delete rows older than 90 days. Row-level security keeps each row to the
//    caller's own company.
// 4. Retention: 90 days. Each write also deletes that company's rows past it, so
//    no timer is needed; a company that stops calling keeps its last rows until
//    its next call. A restrictive policy makes deleting a recent row impossible,
//    even by a bug.

import { waitUntil } from "cloudflare:workers";
import type { Query } from "./db";
import { inTenantTransaction } from "./db";

export const AUDITOR_ROLE = "stockroom_auditor";
export const AUDIT_RETENTION_DAYS = 90;

export type AuditOutcome = "ok" | "refused" | "limited" | "error" | "threw" | "input_required" | "invalid_input";

export type AuditEntry = {
  orgId: string;
  userId: string;
  clientId?: string;
  requestId?: string;
  /** The tool name, or accept_invitation. */
  action: string;
  outcome: AuditOutcome;
  /** A non-personal ID of what was acted on (such as an invitation ID and its role). */
  subject?: string;
  ms?: number;
};

const SUBJECT = /^[A-Za-z0-9_.:-]{1,128}$/;
const ACTION = /^[a-z_/]{1,64}$/;

/** Lets a tool result say what it acted on. A Symbol key never reaches the model. */
const AUDIT_SUBJECT: unique symbol = Symbol("stockroom.auditSubject");
export function withAuditSubject<R extends object>(result: R, subject: string): R {
  return Object.assign(result, { [AUDIT_SUBJECT]: subject });
}
export function auditSubjectOf(result: unknown): string | undefined {
  return (result as { [AUDIT_SUBJECT]?: string } | null)?.[AUDIT_SUBJECT];
}

/** One transaction for the company, as the auditor role. */
function asAuditor<T>(orgId: string, work: (q: Query) => Promise<T>): Promise<T> {
  return inTenantTransaction(orgId, "write", async (q) => {
    await q(`set local role ${AUDITOR_ROLE}`);
    return work(q);
  });
}

/** Writes one row now, and clears the company's rows past 90 days. Exported for tests; tools use recordAudit. */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  if (!ACTION.test(entry.action)) return; // never store something that isn't a plain name
  const subject = entry.subject && SUBJECT.test(entry.subject) ? entry.subject : null;
  await asAuditor(entry.orgId, async (q) => {
    await q(`insert into audit_log (org_id, user_id, client_id, request_id, action, outcome, subject, ms)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [entry.orgId, entry.userId, entry.clientId?.slice(0, 128) ?? null, entry.requestId?.slice(0, 64) ?? null,
      entry.action, entry.outcome, subject, entry.ms === undefined ? null : Math.max(0, Math.round(entry.ms))]);
    await q("delete from audit_log where org_id = $1 and at < now() - make_interval(days => $2)", [entry.orgId, AUDIT_RETENTION_DAYS]);
  });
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

export type AuditRow = { at: string; user_id: string; client_id: string | null; action: string; outcome: string; subject: string | null; ms: number | null };

/** One page of the caller's company's log, newest first, for whole days on the company's clock (read as the connector: RLS keeps it to the company). */
export async function readAudit(
  query: Query,
  orgId: string,
  filter: { from: string; to: string; timeZone: string; action?: string; outcome?: string; userId?: string },
  limit: number,
  before?: { at: string; id: string },
): Promise<Array<AuditRow & { audit_id: string }>> {
  return query<AuditRow & { audit_id: string }>(
    `select audit_id::text as audit_id, to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
            user_id, client_id, action, outcome, subject, ms
     from audit_log
     where org_id = $1 and at >= ($2::date)::timestamp at time zone $10 and at < ($3::date + 1)::timestamp at time zone $10
       and ($4::text is null or action = $4) and ($5::text is null or outcome = $5) and ($6::text is null or user_id = $6)
       and ($7::timestamptz is null or (at, audit_id) < ($7::timestamptz, $8::uuid))
     order by at desc, audit_id desc limit $9`,
    [orgId, filter.from, filter.to, filter.action ?? null, filter.outcome ?? null, filter.userId ?? null, before?.at ?? null, before?.id ?? null, limit, filter.timeZone],
  );
}
