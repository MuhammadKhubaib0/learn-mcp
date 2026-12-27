// Sets up Stripe in TEST mode for this server (step 20): one monthly price per paid
// plan, and the webhook endpoint. Runs on YOUR computer, before the first deploy.
//
//   npm run stripe:setup            shows what it would do, changes nothing
//   npm run stripe:setup -- --yes   does it
//
// Plan (why it looks like this):
// 1. Names and prices come from the plans table (migration 0020), so what a company
//    is charged and what the server tells it can't differ.
// 2. Safe to run again: it finds prices by lookup key and the endpoint by address,
//    and creates only what's missing. A new sandbox just needs one more run.
// 3. It writes each Stripe price ID into the plans table, as the owner, in the
//    shared database: the webhook uses it to know which plan was bought.
// 4. Stripe shows a webhook's signing secret only once, when it's created. The
//    script saves it straight to .dev.vars.stripe (git-ignored) and never prints it.
// 5. It refuses a live key, and deletes nothing.

import { appendFile } from "node:fs/promises";
import pg from "pg";
import Stripe from "stripe";
import { HANDLED_EVENTS } from "../src/billing-rules.ts";

const SECRET_FILE = ".dev.vars.stripe";
const ENDPOINT = "https://learn-mcp-step-20.khubaib-mcp.workers.dev/stripe/webhook";
const apply = process.argv.includes("--yes");

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!/^(sk|rk|rkcs)_test_/.test(key) || key.includes("replace-me")) fail(`STRIPE_SECRET_KEY in ${SECRET_FILE} is missing or isn't a test-mode key.`);
const databaseUrl = process.env.MIGRATION_DATABASE_URL ?? "";
if (!/^postgres(ql)?:\/\//.test(databaseUrl)) fail("MIGRATION_DATABASE_URL is missing: it should come from .dev.vars.step-20.");

const stripe = new Stripe(key);
const db = new pg.Client({ connectionString: databaseUrl });
db.on("error", () => {});

try {
  await db.connect();
  console.log(`Neon endpoint ${new URL(databaseUrl).hostname.split(".")[0]}, Stripe test mode${apply ? "" : " (only showing: add --yes to do it)"}`);
  const { rows: plans } = await db.query<{ plan: string; name: string; cents: number; price_id: string | null }>(
    "select plan, name, monthly_price_cents as cents, stripe_price_id as price_id from plans where plan <> 'free' order by monthly_price_cents");

  for (const plan of plans) {
    const lookupKey = `stockroom_${plan.plan}_monthly`;
    const { data: [found] } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
    if (found && (found.unit_amount !== plan.cents || found.currency !== "usd" || found.recurring?.interval !== "month")) {
      fail(`The Stripe price ${lookupKey} doesn't match the plans table. Archive it in the Stripe dashboard, then run this again.`);
    }
    console.log(`${plan.name}: $${plan.cents / 100} a month, ${found ? "already in Stripe" : "to create"}`);
    if (!apply) continue;
    const price = found ?? await stripe.prices.create({
      currency: "usd",
      unit_amount: plan.cents,
      recurring: { interval: "month" },
      lookup_key: lookupKey,
      product_data: { name: `Stockroom ${plan.name}` },
    });
    if (price.id !== plan.price_id) await db.query("update plans set stripe_price_id = $1 where plan = $2", [price.id, plan.plan]);
  }

  const { data: endpoints } = await stripe.webhookEndpoints.list({ limit: 100 });
  const existing = endpoints.some((e) => e.url === ENDPOINT);
  console.log(`Webhook ${ENDPOINT}: ${existing ? "already in Stripe" : "to create"}`);
  if (existing && !process.env.STRIPE_WEBHOOK_SECRET) {
    console.log(`Its signing secret isn't in ${SECRET_FILE}. Copy it from the Stripe dashboard (Developers, Webhooks) when you set the Worker's secret.`);
  }
  if (apply && !existing) {
    const created = await stripe.webhookEndpoints.create({
      url: ENDPOINT,
      enabled_events: [...HANDLED_EVENTS],
      // The version this library was written for, so events look the way our code expects.
      api_version: Stripe.API_VERSION,
    });
    if (!created.secret) fail("Stripe created the webhook but returned no signing secret.");
    await appendFile(SECRET_FILE, `\nSTRIPE_WEBHOOK_SECRET=${created.secret}\n`);
    console.log(`Created. Its signing secret is saved in ${SECRET_FILE} (not shown).`);
  }
  console.log(apply ? "Done." : "Nothing was changed.");
} catch (error) {
  // Stripe's messages can quote part of a key, so only the type and code are shown.
  const { type, code } = error as { type?: string; code?: string };
  fail(`Stopped: ${type ?? (error instanceof Error ? error.name : "error")}${code ? ` (${code})` : ""}. It's safe to run again.`);
} finally {
  await db.end().catch(() => {});
}
