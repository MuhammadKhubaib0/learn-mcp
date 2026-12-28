// Test-only: put a company on a plan directly, as the database owner. The real
// way in, Stripe's webhook, is tested in billing-live.test.ts.
import { exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { type CompanyUsage, usageMonth } from "../src/company-usage";
import type { PaidPlan } from "../src/billing-rules";
import { tenantObjectName } from "../src/tenant";
import { ownerRows } from "./owner-db";

/** `accessUntil` in the past means the paid time has run out. */
export async function setPlan(orgId: string, plan: PaidPlan | "free", accessUntil = new Date(Date.now() + 86_400_000)): Promise<void> {
  await ownerRows(orgId, "delete from company_plans where org_id = $1", [orgId]);
  if (plan === "free") return;
  await ownerRows(orgId,
    "insert into company_plans (org_id, plan, status, stripe_subscription_id, access_until, last_event_created) values ($1, $2, 'active', $3, $4, 1)",
    [orgId, plan, `sub_test${crypto.randomUUID().replaceAll("-", "")}`, accessUntil]);
}

const counter = (orgId: string) => exports.CompanyUsage.getByName(tenantObjectName({ orgId, userId: "test" }, "company"));
export const usedBy = async (orgId: string) => (await counter(orgId).read(orgId)).used;
/** Sets this month's count, so a test can start just below a limit. */
export const setUsed = (orgId: string, calls: number) =>
  runInDurableObject(counter(orgId), (_i: CompanyUsage, state) => {
    state.storage.sql.exec("insert into usage (month, calls) values (?, ?) on conflict (month) do update set calls = excluded.calls", usageMonth(Date.now()), calls);
  });
