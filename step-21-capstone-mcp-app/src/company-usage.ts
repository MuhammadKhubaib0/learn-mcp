// CompanyUsage: one Durable Object per COMPANY, counting its tool calls this
// month (step 20). The plan's limit is checked and the call counted in one step.
//
// Plan (why it looks like this):
// 1. One object per company, named org:<orgId> by tenantObjectName from the
//    verified token, so everyone in a company shares one count and no input can
//    choose another company's.
// 2. take() checks and counts in synchronous SQL with no await in between, so
//    twenty calls arriving together can't pass a limit with one place left.
// 3. The limit comes in with the call: it was read with the company's plan for
//    this same request (src/router.ts). An upgrade therefore works on the next
//    call, and the calls already used stay counted.
// 4. A month is a UTC month. A new month is a new row that starts at 0; there is
//    no reset job that could fail.
// 5. giveBack() returns calls that did no work (our own failure, or a question
//    the user hasn't answered yet). It names the month they were taken in, so one
//    taken at 23:59 on the last day never lowers the new month's count.
import { DurableObject, exports } from "cloudflare:workers";
import { type HasTenant, tenantObjectName } from "./tenant";

/** "2026-12": the UTC month a moment falls in. */
export const usageMonth = (now: number) => new Date(now).toISOString().slice(0, 7);

/** When the count starts again: 00:00 UTC on the 1st of the next month. */
export function resetsAt(month: string): Date {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, m, 1)); // m is 1 to 12, and Date.UTC counts months from 0
}

export interface Usage { month: string; used: number }
export type Taken = Usage & { ok: boolean };

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("create table if not exists usage (month text primary key, calls integer not null check (calls >= 0))");
  }

  /** This object must be the caller's company's. A mismatch is a bug in our naming, so it throws. */
  private checkCompany(orgId: string): void {
    const expected = tenantObjectName({ orgId, userId: "company" }, "company");
    if (this.ctx.id.name !== expected) throw new Error(`CompanyUsage check failed: this object is "${this.ctx.id.name}", the call is for "${expected}".`);
  }

  private used(month: string): number {
    return this.ctx.storage.sql.exec<{ calls: number }>("select calls from usage where month = ?", month).toArray()[0]?.calls ?? 0;
  }

  /**
   * Counts `calls` if they all fit in the limit, or counts nothing. `always`
   * counts them past the limit too, for the tools that must keep working.
   */
  take(orgId: string, calls: number, limit: number, always = false, now = Date.now()): Taken {
    this.checkCompany(orgId);
    const month = usageMonth(now);
    const used = this.used(month);
    if (!always && used + calls > limit) return { ok: false, month, used };
    const sql = this.ctx.storage.sql;
    sql.exec("insert into usage (month, calls) values (?, ?) on conflict (month) do update set calls = calls + excluded.calls", month, calls);
    // Keep last month too, for a call given back just after midnight.
    if (used === 0) sql.exec("delete from usage where month < ?", usageMonth(now - 32 * 86_400_000));
    return { ok: true, month, used: used + calls };
  }

  giveBack(orgId: string, month: string, calls: number): void {
    this.checkCompany(orgId);
    this.ctx.storage.sql.exec("update usage set calls = max(0, calls - ?) where month = ?", calls, month);
  }

  read(orgId: string, now = Date.now()): Usage {
    this.checkCompany(orgId);
    const month = usageMonth(now);
    return { month, used: this.used(month) };
  }
}

/** The caller's company's counter. The name is ONLY tenantObjectName of the verified company. */
export function companyUsage(tenant: HasTenant) {
  const { orgId } = tenant;
  const stub = exports.CompanyUsage.getByName(tenantObjectName(tenant, "company"));
  return {
    take: (calls: number, limit: number, always = false) => stub.take(orgId, calls, limit, always),
    giveBack: (month: string, calls: number) => stub.giveBack(orgId, month, calls),
    read: () => stub.read(orgId),
  };
}
