// Billing (step 20): starting a payment, and changing a company's plan when
// Stripe says it was paid.
//
// Plan (why it looks like this):
// 1. Payment happens outside the chat. A sealed link opens /upgrade, where the
//    same person must be signed in and still be an admin of that company. Only
//    then does the server create a Checkout session and send them to Stripe.
// 2. The session ID is recorded against the company BEFORE anyone gets Stripe's
//    address, so a payment without a recorded company can't happen.
// 3. Only a webhook with Stripe's signature changes a plan. The success page
//    changes nothing.
// 4. The webhook learns the company from our own record of the session, through
//    one narrow lookup (src/db.ts, migration 0020). Stripe metadata is never read.
// 5. An event only says "look again". The plan is set from the subscription as
//    Stripe has it now, because events can arrive twice or in the wrong order.
//    Each is processed once, and one older than the last applied is ignored.
// 6. One company's events are handled one at a time (an advisory lock), so two
//    at once can't overwrite each other.
// 7. Billing tables live in the shared database for every company, on either tier.

import { env } from "cloudflare:workers";
import { auth } from "./auth";
import { HANDLED_EVENTS, type PaidPlan, type PlanId, accessUntil, planInForce, stillAtStripe } from "./billing-rules";
import { openUpgradeLink, sealUpgradeLink } from "./confirm";
import { type Mode, type Query, companyForCheckoutSession, inTenantTransaction } from "./db";
import { type UpgradeView, upgradePage } from "./pages";
import { SHARED_ROUTE, databaseUrlFor } from "./router";
import { type StripeApi, realStripe, stripeErrorForLog, verifiedEvent } from "./stripe";
import { type TenantContext, reloadTenant } from "./tenant";

const BASE = env.BETTER_AUTH_URL;
const MAX_WEBHOOK_BYTES = 256 * 1024;
export const BILLING_ROLE = "stockroom_billing";

/** One transaction for ONE company, as the only role that may write billing tables. */
function asBilling<T>(orgId: string, mode: Mode, work: (query: Query) => Promise<T>): Promise<T> {
  return inTenantTransaction(databaseUrlFor(SHARED_ROUTE), orgId, mode, async (query) => {
    await query(`set local role ${BILLING_ROLE}`);
    return work(query);
  });
}

type PlanRow = { plan: PaidPlan; status: string; subscription: string; access_until: Date | null; last_event: string };
async function companyPlan(query: Query, orgId: string): Promise<PlanRow | undefined> {
  const [row] = await query<PlanRow>(
    `select plan, status, stripe_subscription_id as subscription, access_until, last_event_created::text as last_event
     from company_plans where org_id = $1`, [orgId]);
  return row;
}

// ---- Starting a payment -------------------------------------------------------------

/** The link an admin opens to pay for a plan. It works only for that person and company, for 30 minutes. */
export async function upgradeLink(tenant: TenantContext, plan: PaidPlan): Promise<string> {
  return `${BASE}/upgrade?link=${await sealUpgradeLink({ orgId: tenant.orgId, userId: tenant.userId, plan })}`;
}

export type PlanOffer = { plan: PlanId; name: string; monthly_price_usd: number; monthly_calls: number };
/** Every plan and its price, and whether this company already has a subscription that Stripe could charge. */
export function planOffers(tenant: TenantContext): Promise<{ plans: PlanOffer[]; subscribed: boolean }> {
  return asBilling(tenant.orgId, "read", async (query) => {
    const plans = await query<PlanOffer>(
      "select plan, name, monthly_price_cents / 100.0::float8 as monthly_price_usd, monthly_calls from plans order by monthly_price_cents");
    const current = await companyPlan(query, tenant.orgId);
    return { plans, subscribed: current !== undefined && stillAtStripe(current.status) };
  });
}

type Refusal = { ok: false; status: number; message: string; signIn?: boolean };
const refuse = (status: number, message: string, signIn = false): Refusal => ({ ok: false, status, message, signIn });

/** Who is asking, checked now: a valid link, the same person signed in here, still an admin. */
async function authorize(request: Request, link: string): Promise<{ ok: true; tenant: TenantContext; plan: PaidPlan } | Refusal> {
  const asked = await openUpgradeLink(link);
  if (!asked) return refuse(400, "This upgrade link isn't valid or has expired. Ask for a new one in the chat.");
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return refuse(401, "Sign in to continue.", true);
  if (session.user.id !== asked.userId) return refuse(403, "This link was made for a different account. Sign in with the account you use in the chat.", true);
  const tenant = await reloadTenant({ orgId: asked.orgId, userId: asked.userId, requestId: crypto.randomUUID() }, "upgrade-page");
  if (tenant?.role !== "admin") return refuse(403, "Only an admin of this company can change its plan.");
  return { ok: true, tenant, plan: asked.plan };
}

/** GET /upgrade: shows what will be bought. It creates nothing. */
export async function handleUpgradePage(request: Request): Promise<Response> {
  const allowed = await authorize(request, new URL(request.url).searchParams.get("link") ?? "");
  if (!allowed.ok) return upgradePage(allowed.signIn ? { kind: "sign-in", message: allowed.message } : { kind: "refused", message: allowed.message }, allowed.status);
  const { tenant, plan } = allowed;
  const view = await asBilling(tenant.orgId, "read", async (query): Promise<UpgradeView> => {
    const [offer] = await query<{ name: string; cents: number; calls: number }>(
      "select name, monthly_price_cents as cents, monthly_calls as calls from plans where plan = $1", [plan]);
    const row = await companyPlan(query, tenant.orgId);
    return { kind: "offer", ...offer!, current: planInForce(row && { plan: row.plan, accessUntil: row.access_until }) };
  });
  return upgradePage(view, 200);
}

/** POST /upgrade, from that page's button: creates the Checkout session and answers with its address. */
export async function handleUpgradeStart(request: Request, stripe: StripeApi = realStripe): Promise<Response> {
  const answer = (status: number, body: object) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  // Only our own page may start a payment, never a form on another site.
  if (request.headers.get("origin") !== new URL(BASE).origin) return answer(403, { message: "Open the upgrade link again." });
  const body = (await request.json().catch(() => null)) as { link?: unknown } | null;
  const allowed = await authorize(request, typeof body?.link === "string" ? body.link : "");
  if (!allowed.ok) return answer(allowed.status, { message: allowed.message });
  try {
    const started = await startCheckout(allowed.tenant, allowed.plan, stripe);
    return started.ok ? answer(200, { url: started.url }) : answer(started.status, { message: started.message });
  } catch (error) {
    console.error(JSON.stringify({ event: "checkout_failed", orgId: allowed.tenant.orgId, requestId: allowed.tenant.requestId, ...stripeErrorForLog(error) }));
    return answer(502, { message: "The payment page couldn't be opened just now. Nothing was charged. Try again in a minute." });
  }
}

async function startCheckout(tenant: TenantContext, plan: PaidPlan, stripe: StripeApi): Promise<{ ok: true; url: string } | Refusal> {
  const { orgId, userId } = tenant;
  const { current, priceId, open } = await asBilling(orgId, "read", async (query) => ({
    current: await companyPlan(query, orgId),
    priceId: (await query<{ id: string | null }>("select stripe_price_id as id from plans where plan = $1", [plan]))[0]?.id,
    open: await query<{ id: string }>("select session_id as id from checkout_sessions where org_id = $1 and status = 'open'", [orgId]),
  }));
  if (current && stillAtStripe(current.status)) return refuse(409, "Your company already has a paid plan. Ask the Stockroom team to change it, so you don't pay twice.");
  if (!priceId) return refuse(503, "Upgrades aren't set up yet. Nothing was charged.");

  // An earlier page of this company must stop being payable before a new one opens.
  for (const { id } of open) {
    if ((await stripe.closeCheckout(id)) === "completed") {
      return refuse(409, "A payment for your company has just been made. Your plan changes when Stripe confirms it, usually within a minute.");
    }
    await asBilling(orgId, "write", (query) =>
      query("update checkout_sessions set status = 'expired' where org_id = $1 and session_id = $2 and status = 'open'", [orgId, id]));
  }

  const session = await stripe.createCheckout({ priceId, successUrl: `${BASE}/billing/done`, cancelUrl: `${BASE}/billing/cancelled` });
  try {
    await asBilling(orgId, "write", (query) =>
      query("insert into checkout_sessions (org_id, session_id, user_id, plan) values ($1, $2, $3, $4)", [orgId, session.id, userId, plan]));
  } catch (error) {
    // Not recorded, so nobody gets its address, and we close it too.
    await stripe.closeCheckout(session.id).catch(() => {});
    if ((error as { code?: unknown }).code === "23505") return refuse(409, "Another admin has just opened a payment page for your company. Try again in a minute.");
    throw error;
  }
  console.log(JSON.stringify({ event: "checkout_started", orgId, userId, requestId: tenant.requestId, plan }));
  return { ok: true, url: session.url };
}

// ---- Stripe's webhook ------------------------------------------------------------------

type Outcome = "applied" | "older" | "other_subscription";
type Incoming = { id: string; type: string; created: number; sessionId: string; subscriptionId: string };

/** POST /stripe/webhook. 200 = done or not ours; 400 = not from Stripe; 500 = Stripe should send it again. */
export async function handleStripeWebhook(request: Request, stripe: StripeApi = realStripe): Promise<Response> {
  const log = (outcome: string, fields: object = {}) => console.log(JSON.stringify({ event: "stripe_webhook", outcome, ...fields }));
  let ids: { eventId?: string; type?: string } = {};
  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_WEBHOOK_BYTES) return new Response("Too large\n", { status: 413 });
    const event = await verifiedEvent(await request.text(), request.headers.get("stripe-signature"));
    if (!event) {
      log("bad_signature");
      return new Response("Bad signature\n", { status: 400 });
    }
    ids = { eventId: event.id, type: event.type };
    const done = (outcome: string, orgId?: string) => {
      log(outcome, { ...ids, orgId });
      return Response.json({ received: true });
    };
    if (!(HANDLED_EVENTS as readonly string[]).includes(event.type)) return done("not_handled");

    // Two IDs are all we take from the event: the session's and the subscription's.
    const { id, subscription } = event.data.object;
    if (!id) return done("not_ours");
    const isCheckout = event.type === "checkout.session.completed";
    const subscriptionId = isCheckout ? (typeof subscription === "string" ? subscription : null) : id;
    const sessionId = isCheckout ? id : await stripe.sessionForSubscription(id);
    if (!sessionId || !subscriptionId) return done("not_ours");
    const orgId = await companyForCheckoutSession(databaseUrlFor(SHARED_ROUTE), sessionId);
    if (!orgId) return done("not_ours");

    // From here on everything runs as this one company.
    const incoming = { id: event.id, type: event.type, created: event.created, sessionId, subscriptionId };
    return done(await asBilling(orgId, "write", (query) => applyEvent(query, orgId, incoming, stripe)), orgId);
  } catch (error) {
    // The transaction was rolled back, so when Stripe sends it again it starts afresh.
    console.error(JSON.stringify({ event: "stripe_webhook", outcome: "failed", ...ids, ...stripeErrorForLog(error) }));
    return new Response("Try again later\n", { status: 500 });
  }
}

async function applyEvent(query: Query, orgId: string, event: Incoming, stripe: StripeApi): Promise<Outcome | "duplicate"> {
  await query("select pg_advisory_xact_lock(hashtextextended('billing:' || $1, 0))", [orgId]);
  const seen = await query("select 1 from stripe_events where org_id = $1 and event_id = $2", [orgId, event.id]);
  if (seen.length > 0) return "duplicate";
  // A subscription exists, so this session was paid and is no longer open.
  await query("update checkout_sessions set status = 'completed' where org_id = $1 and session_id = $2 and status <> 'completed'", [orgId, event.sessionId]);
  const outcome = await updatePlan(query, orgId, event, stripe);
  await query("insert into stripe_events (org_id, event_id, type, event_created, outcome) values ($1, $2, $3, $4, $5)", [orgId, event.id, event.type, event.created, outcome]);
  return outcome;
}

async function updatePlan(query: Query, orgId: string, event: Incoming, stripe: StripeApi): Promise<Outcome> {
  const current = await companyPlan(query, orgId);
  if (current && event.created < Number(current.last_event)) return "older";
  // Read inside the lock: whoever holds it last has the newest state.
  const sub = await stripe.subscription(event.subscriptionId);
  // News about another subscription only matters if it replaces one that has ended.
  if (current && current.subscription !== sub.id && (stillAtStripe(current.status) || !stillAtStripe(sub.status))) return "other_subscription";
  const [bought] = await query<{ plan: PlanId }>("select plan from plans where stripe_price_id = $1", [sub.priceId]);
  // Not guessed: Stripe keeps retrying, so fixing the plans table fixes this event too.
  if (!bought) throw new Error("A Stripe price isn't in the plans table.");
  await query(
    `insert into company_plans (org_id, plan, status, stripe_subscription_id, access_until, last_event_created)
     values ($1, $2, $3, $4, to_timestamp($5::float8), $6)
     on conflict (org_id) do update set plan = excluded.plan, status = excluded.status, stripe_subscription_id = excluded.stripe_subscription_id,
       access_until = excluded.access_until, last_event_created = excluded.last_event_created, updated_at = now()`,
    [orgId, bought.plan, sub.status, sub.id, accessUntil(sub), event.created]);
  return "applied";
}
