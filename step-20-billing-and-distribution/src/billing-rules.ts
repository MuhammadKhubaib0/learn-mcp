// The billing rules with no database, no Stripe and no Worker in them (step 20),
// so the tests and scripts/stripe-setup.ts can use the same ones as the server.

export const PAID_PLANS = ["pro", "team"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];
/** Every plan, lowest first. */
export const PLANS = ["free", ...PAID_PLANS] as const;
export type PlanId = (typeof PLANS)[number];

/** True when a company is now on a lower plan than when a piece of work began. */
export const isLowerPlan = (now: PlanId, before: PlanId) => PLANS.indexOf(now) < PLANS.indexOf(before);

// ---- What counts as a tool call (NOTES.md, prompt 2) ------------------------

/** Free to call, and they still work at the limit. */
export const UNCOUNTED_TOOLS: ReadonlySet<string> = new Set([
  "whoami", "get_my_plan", "upgrade_plan", "get_report_status", "get_import_status",
]);
/** Counted, but never stopped by the limit: taking someone's access away can't wait for a payment. */
export const NEVER_BLOCKED_TOOLS: ReadonlySet<string> = new Set(["remove_member"]);
/** A report this long or longer counts as LARGE_REPORT_CALLS, and asks first. */
export const LARGE_REPORT_MONTHS = 12;
export const LARGE_REPORT_CALLS = 20;

/** The Stripe events the webhook acts on. The setup script subscribes to exactly these. */
export const HANDLED_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
] as const;

/** A failed renewal keeps the plan this long, then the company is on Free. */
export const GRACE_DAYS = 7;
const GRACE_SECONDS = GRACE_DAYS * 24 * 60 * 60;

/** What we read from a Stripe subscription. Times are Stripe's: seconds since 1970. */
export interface SubscriptionState {
  id: string;
  status: string;
  priceId: string;
  periodStart: number;
  periodEnd: number;
  /** When it is set to end, if someone has cancelled it. */
  endsAt: number | null;
}

/**
 * Until when the company may use the plan, or null for not at all.
 * - Paid: to the end of the paid period plus the grace, so a renewal that is a
 *   little late doesn't cut anyone off. If it's cancelled, exactly to its end.
 * - Renewal failed (past_due): Stripe has already moved to the new, unpaid
 *   period, so the grace is counted from that period's START.
 * - Anything else (canceled, unpaid, incomplete, paused, or a word Stripe adds
 *   later): no access.
 */
export function accessUntil(sub: SubscriptionState): number | null {
  if (sub.status === "active" || sub.status === "trialing") {
    const withGrace = sub.periodEnd + GRACE_SECONDS;
    return sub.endsAt === null ? withGrace : Math.min(sub.endsAt, withGrace);
  }
  if (sub.status === "past_due") return sub.periodStart + GRACE_SECONDS;
  return null;
}

/** The plan a company has right now, from its company_plans row (none = Free). */
export function planInForce(row: { plan: PaidPlan; accessUntil: Date | null } | undefined, now = new Date()): PlanId {
  return row?.accessUntil && row.accessUntil > now ? row.plan : "free";
}

/** True while Stripe could still charge for this subscription, so a second one must not be sold. */
export function stillAtStripe(status: string): boolean {
  return status !== "canceled" && status !== "incomplete_expired";
}
