// The plan limit (step 20): counting a company's tool calls, and what the
// model is told when there are none left. withTenant (src/server.ts) calls this
// for every tool; the rules for what counts are in src/billing-rules.ts.
import { LARGE_REPORT_CALLS, type PlanId, UNCOUNTED_TOOLS } from "./billing-rules";
import { upgradeLink } from "./billing";
import { type Taken, companyUsage, resetsAt, usageMonth } from "./company-usage";
import type { ErrorType } from "./observe";
import type { TenantContext } from "./tenant";

export const PLAN_NAMES: Record<PlanId, string> = { free: "Free", pro: "Pro", team: "Team" };

/** Calls that end like this did no work for the company, so they are given back. */
const GIVEN_BACK: ReadonlySet<ErrorType> = new Set<ErrorType>([
  "confirmation_needed", // the question; its answer is the call that counts
  "plan_limit",
  "internal", "database_unreachable", "timeout", "database_error", // our own failures
]);
export const isGivenBack = (errorType: ErrorType | null) => errorType !== null && GIVEN_BACK.has(errorType);

/** Counts `calls` against the company's plan if they fit. `always`: count them past the limit too. */
export function takeCalls(tenant: TenantContext, calls: number, always = false): Promise<Taken> {
  return companyUsage(tenant).take(calls, tenant.monthlyCalls, always);
}

export const calls = (n: number) => `${n.toLocaleString("en-US")} tool call${n === 1 ? "" : "s"}`;
/** "1 January 2027 at 00:00 UTC". */
export function resetText(month: string): string {
  const day = resetsAt(month).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return `${day} at 00:00 UTC`;
}

/**
 * What a call over the limit answers: nothing was done, when the count starts
 * again, and what this person can do now. Only an admin gets an upgrade link,
 * and only from Free, because moving between paid plans isn't self-service.
 */
export async function planLimitMessage(tenant: TenantContext, used: number, needed = 1): Promise<string> {
  const limit = tenant.monthlyCalls;
  const left = Math.max(0, limit - used);
  const problem = left < needed && needed > 1
    ? `this needs ${calls(needed)}, and your company has ${left.toLocaleString("en-US")} left of the ${limit.toLocaleString("en-US")} a month in its ${PLAN_NAMES[tenant.plan]} plan`
    : `your company has used the ${calls(limit)} a month in its ${PLAN_NAMES[tenant.plan]} plan`;
  const next = tenant.role !== "admin"
    ? "To go on sooner, ask one of your company's admins to upgrade the plan."
    : tenant.plan === "free"
      ? `To go on now, the user can upgrade to Pro on this page: ${await upgradeLink(tenant, "pro")}\nIt opens outside the chat, works for 30 minutes and only for this user. For the Team plan, use upgrade_plan.`
      : "Changing a paid plan isn't possible from here yet. Contact Stockroom for a higher limit.";
  return `Plan limit: ${problem}. Nothing was done. The count starts again on ${resetText(usageMonth(Date.now()))}. ${next}\n` +
    `These still work: ${[...UNCOUNTED_TOOLS].join(", ")} and remove_member.` +
    (needed > 1 && left > 0 ? ` A report of less than a year uses 1 call instead of ${LARGE_REPORT_CALLS}.` : "");
}
