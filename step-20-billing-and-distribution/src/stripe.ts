// The only file that talks to Stripe, and the only one that reads its two secrets.
//
// Plan (why it looks like this):
// 1. StripeApi is the short list of things billing needs from Stripe. The tests
//    pass their own version, so no test reaches Stripe.
// 2. Test mode only: a live key is refused, so this bootcamp server can never
//    charge a real card.
// 3. The secrets are read when billing needs them, not at start-up: with a missing
//    Stripe key, upgrades fail but every sales tool still works.
// 4. Plain fetch and the built-in crypto, not Stripe's library: we need four small
//    requests and one signature check, and loading the library's 270 files made
//    Vitest's workers exit. A signature made by Stripe's own library is one of the
//    tests (billing.test.ts test 6), so our check is compared with theirs.
// 5. A key, a signature or a whole event is never logged. Stripe's own error
//    messages can quote part of a key, so StripeError keeps only the type and code.

import { env } from "cloudflare:workers";
import { z } from "zod";
import type { SubscriptionState } from "./billing-rules";

export interface StripeApi {
  /** Opens a Checkout page for one plan's price. */
  createCheckout(input: { priceId: string; successUrl: string; cancelUrl: string }): Promise<{ id: string; url: string }>;
  /** Makes sure a Checkout page can't be paid any more. "completed" = it already was. */
  closeCheckout(sessionId: string): Promise<"closed" | "completed">;
  /** The Checkout session a subscription came from, as Stripe recorded it. */
  sessionForSubscription(subscriptionId: string): Promise<string | null>;
  /** The subscription as it is NOW, not as an event described it. */
  subscription(subscriptionId: string): Promise<SubscriptionState>;
}

/** The API key: present, and a test-mode one. */
export function requireTestKey(key: string | undefined): string {
  if (!key || !/^(sk|rk|rkcs)_test_/.test(key)) {
    throw new Error("STRIPE_SECRET_KEY is missing or isn't a test-mode key. This server never uses a live key.");
  }
  return key;
}

// ---- The webhook's signature ----------------------------------------------------------

/** How old a signed event may be, so a copied one can't be sent again later. */
const MAX_AGE_SECONDS = 5 * 60;

// The few fields we read. Everything else in an event is ignored.
const EventSchema = z.object({
  id: z.string(),
  type: z.string(),
  created: z.number().int(),
  data: z.object({ object: z.object({ id: z.string().optional(), subscription: z.unknown().optional() }) }),
});
export type StripeEvent = z.infer<typeof EventSchema>;

/**
 * Checks Stripe's signature (https://docs.stripe.com/webhooks#verify-manually): an
 * HMAC-SHA256 of "<time>.<the exact body>", at most 5 minutes old. Returns the
 * event, or null if the signature is missing, wrong or too old. Throws only when
 * our own secret isn't set up.
 */
export async function verifiedEvent(body: string, header: string | null): Promise<StripeEvent | null> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret?.startsWith("whsec_")) throw new Error("STRIPE_WEBHOOK_SECRET is missing or isn't a webhook signing secret.");
  // "t=1700000000,v1=<hex>,v1=<hex>": more than one v1 while a secret is being replaced.
  const parts = (header ?? "").split(",").map((part) => part.trim().split("=") as [string, string?]);
  const time = parts.find(([name]) => name === "t")?.[1] ?? "";
  const signatures = parts.flatMap(([name, value]) => (name === "v1" && value && /^[0-9a-f]{64}$/.test(value) ? [value] : []));
  if (!/^\d{1,12}$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > MAX_AGE_SECONDS) return null;

  const bytes = (text: string) => new TextEncoder().encode(text);
  const key = await crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signed = bytes(`${time}.${body}`);
  for (const signature of signatures) {
    // verify() compares in constant time, so the answer's speed gives nothing away.
    if (await crypto.subtle.verify("HMAC", key, Uint8Array.from(signature.match(/../g)!, (hex) => parseInt(hex, 16)), signed)) {
      try {
        return EventSchema.parse(JSON.parse(body));
      } catch {
        return null;
      }
    }
  }
  return null;
}

// ---- Requests to Stripe -------------------------------------------------------------------

/** A refusal from Stripe, in a form that is safe to log. */
export class StripeError extends Error {
  constructor(readonly type: string, readonly code?: string) {
    super("Stripe refused a request.");
    this.name = "StripeError";
  }
}
const ErrorSchema = z.object({ error: z.object({ type: z.string(), code: z.string().optional() }) });

/** For log lines: Stripe's type and code, or the error's name. Never a message. */
export function stripeErrorForLog(error: unknown): { name: string; code?: string } {
  if (!(error instanceof Error)) return { name: "unknown" };
  const { code } = error as Error & { code?: unknown };
  return { name: error instanceof StripeError ? error.type : error.name, ...(typeof code === "string" && { code }) };
}

/** One request, checked with a schema. A form body makes it a POST. */
async function request<T>(schema: z.ZodType<T>, path: string, form?: Record<string, string>): Promise<T> {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: form ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${requireTestKey(env.STRIPE_SECRET_KEY)}`,
      // Fixed, so a newer default on the Stripe account can't change the answers' shape.
      "stripe-version": "2026-12-16.endive",
    },
    ...(form && { body: new URLSearchParams(form) }),
    signal: AbortSignal.timeout(8_000),
  });
  const answer: unknown = await response.json();
  if (!response.ok) {
    const { data } = ErrorSchema.safeParse(answer);
    throw new StripeError(data?.error.type ?? `http_${response.status}`, data?.error.code);
  }
  return schema.parse(answer);
}

const SessionSchema = z.object({ id: z.string(), url: z.string().nullable(), status: z.string().nullable() });
const SubscriptionSchema = z.object({
  id: z.string(),
  status: z.string(),
  cancel_at: z.number().nullable(),
  cancel_at_period_end: z.boolean(),
  items: z.object({
    data: z.array(z.object({ current_period_start: z.number(), current_period_end: z.number(), price: z.object({ id: z.string() }) })).min(1),
  }),
});
const sessionPath = (id: string) => `checkout/sessions/${encodeURIComponent(id)}`;

export const realStripe: StripeApi = {
  async createCheckout({ priceId, successUrl, cancelUrl }) {
    // No company or person in the metadata, on purpose: nothing would read it.
    const session = await request(SessionSchema, "checkout/sessions", {
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: successUrl,
      cancel_url: cancelUrl,
      // One hour, not Stripe's 24: a forgotten page shouldn't stay payable all day.
      expires_at: String(Math.floor(Date.now() / 1000) + 60 * 60),
    });
    if (!session.url) throw new Error("Stripe returned a Checkout session with no page.");
    return { id: session.id, url: session.url };
  },

  async closeCheckout(sessionId) {
    const session = await request(SessionSchema, sessionPath(sessionId));
    if (session.status === "complete") return "completed";
    if (session.status === "open") await request(SessionSchema, `${sessionPath(sessionId)}/expire`, {});
    return "closed";
  },

  async sessionForSubscription(subscriptionId) {
    const { data } = await request(z.object({ data: z.array(SessionSchema) }), `checkout/sessions?${new URLSearchParams({ subscription: subscriptionId, limit: "1" })}`);
    return data[0]?.id ?? null;
  },

  async subscription(subscriptionId) {
    const sub = await request(SubscriptionSchema, `subscriptions/${encodeURIComponent(subscriptionId)}`);
    const item = sub.items.data[0]!;
    return {
      id: sub.id,
      status: sub.status,
      priceId: item.price.id,
      periodStart: item.current_period_start,
      periodEnd: item.current_period_end,
      endsAt: sub.cancel_at ?? (sub.cancel_at_period_end ? item.current_period_end : null),
    };
  },
};
