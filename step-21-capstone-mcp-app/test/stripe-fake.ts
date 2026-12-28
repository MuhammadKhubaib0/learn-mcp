// A stand-in for Stripe (step 20): remembers what it was asked, and answers from
// what the test sets. Events are signed here with plain HMAC-SHA256, following
// Stripe's documented scheme, not with Stripe's library, so the server's check is
// compared with an independent signature.
import { env } from "cloudflare:workers";
import type { SubscriptionState } from "../src/billing-rules";
import type { StripeApi } from "../src/stripe";
import { BASE } from "./oauth";

export const nowSeconds = () => Math.floor(Date.now() / 1000);
const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
export const newId = { session: () => id("cs_test"), subscription: () => id("sub"), event: () => id("evt") };

export class FakeStripe implements StripeApi {
  created: Array<{ id: string; input: object }> = [];
  closed: string[] = [];
  completed = new Set<string>();
  subscriptions = new Map<string, SubscriptionState>();
  sessionOf = new Map<string, string>();
  reads = 0;
  failNext = false;

  async createCheckout(input: { priceId: string; successUrl: string; cancelUrl: string }) {
    const session = newId.session();
    this.created.push({ id: session, input });
    return { id: session, url: `https://checkout.stripe.test/${session}` };
  }
  async closeCheckout(session: string) {
    if (this.completed.has(session)) return "completed" as const;
    this.closed.push(session);
    return "closed" as const;
  }
  async sessionForSubscription(subscription: string) {
    return this.sessionOf.get(subscription) ?? null;
  }
  async subscription(subscription: string) {
    this.reads += 1;
    if (this.failNext) {
      this.failNext = false;
      throw new Error("Stripe is down");
    }
    return this.subscriptions.get(subscription)!;
  }
}

export async function sign(body: string, at = nowSeconds(), secret: string = env.STRIPE_WEBHOOK_SECRET): Promise<string> {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const key = await crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(`${at}.${body}`)));
  return `t=${at},v1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const eventBody = (type: string, object: object, created = nowSeconds(), eventId = newId.event()) =>
  JSON.stringify({ id: eventId, object: "event", type, created, livemode: false, data: { object } });

export const webhook = (body: string, signature?: string) =>
  new Request(`${BASE}/stripe/webhook`, { method: "POST", body, headers: { "content-type": "application/json", ...(signature && { "stripe-signature": signature }) } });
