// Step 16, prompt 6 (risk R12): no secret appears in code, logs, errors or tool results.
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, modernRaw } from "./mcp-client";
import { signUpAndConnect } from "./oauth";

const e = env as unknown as Record<string, string | undefined>;
const passwordOf = (u?: string) => { try { return u ? decodeURIComponent(new URL(u).password) : ""; } catch { return ""; } };
/** The real secret values this test environment holds. Any of them in output is a leak. */
const SECRETS = [
  e.BETTER_AUTH_SECRET, e.REQUEST_STATE_SECRET, e.STRIPE_SECRET_KEY, e.STRIPE_WEBHOOK_SECRET,
  passwordOf(e.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE), passwordOf(e.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE),
  passwordOf(e.MIGRATION_DATABASE_URL), passwordOf(e.ENTERPRISE_MIGRATION_DATABASE_URL),
].filter((s): s is string => typeof s === "string" && s.length >= 12);
/** Shapes of secrets, whatever their value. */
const PATTERNS = [
  // a connection string with a real-looking password (placeholders such as pw, none or PASSWORD aren't)
  /postgres(ql)?:\/\/[^:\s/]+:(?!(pw|none|PASSWORD|password)@)[^@\s]+@/i,
  /\bwhsec_[A-Za-z0-9+/=]{20,}/,             // a webhook secret
  /\b(sk|rk|rkcs)_(test|live)_[A-Za-z0-9]{16,}/, // a Stripe API key (step 20)
  /\bBearer\s+[A-Za-z0-9._-]{20,}/,          // an access token
  /(secret|password|api[_-]?key)["']?\s*[:=]\s*["']?[A-Za-z0-9+/_=-]{24,}/i, // a key=value secret
];
const leaksIn = (text: string, extra: string[] = []) => [
  ...[...SECRETS, ...extra].filter((s) => text.includes(s)).map((s) => `value ${s.slice(0, 4)}…`),
  ...PATTERNS.filter((p) => p.test(text)).map((p) => `pattern ${p.source.slice(0, 30)}`),
];

const live = /^postgres(ql)?:\/\//.test(e.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");

describe("secrets in the code (static)", () => {
  it("1. no file in src, test, scripts, db or the config holds a secret's value or shape (the Standard Webhooks spec's public example excepted)", () => {
    // @ts-expect-error import.meta.glob is provided by Vite at build time
    const files = import.meta.glob(["../src/**/*.ts", "../test/**/*.ts", "../scripts/**/*.ts", "../db/**/*.sql", "../*.ts", "../package.json"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThan(80);
    const PUBLIC_EXAMPLE = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    const found: string[] = [];
    for (const [file, text] of Object.entries(files)) {
      if (file.endsWith(".generated.ts")) continue;
      // vitest.config.ts holds the TEST-ONLY auth and sealing keys on purpose (never used anywhere real).
      const testOnly = file.endsWith("vitest.config.ts") ? [e.BETTER_AUTH_SECRET, e.REQUEST_STATE_SECRET, e.STRIPE_SECRET_KEY, e.STRIPE_WEBHOOK_SECRET] : [];
      let scanned = text.replaceAll(PUBLIC_EXAMPLE, "");
      for (const t of testOnly) if (t) scanned = scanned.replaceAll(t, "");
      for (const leak of leaksIn(scanned)) {
        // This test file and the test config name the patterns and test-only values, which aren't secrets.
        if (file.endsWith("secrets.test.ts") && leak.startsWith("pattern")) continue;
        found.push(`${file}: ${leak}`);
      }
    }
    expect(found).toEqual([]);
  });
});

describe.skipIf(!live)("secrets in logs, errors and tool results (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  afterEach(() => vi.restoreAllMocks());

  it("2. a session that uses every secret leaves none of them in any log line or response", async () => {
    const lines: string[] = [];
    for (const level of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
    }
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init); const u = new URL(req.url);
      if (u.hostname === "cloudflare-dns.com") return Response.json({ Status: 0, Answer: u.searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.216.34" }] : [] });
      if (u.hostname === "receiver.example.com") { const b = JSON.parse(await req.text()) as { challenge?: string }; return Response.json({ challenge: b.challenge }); }
      return realFetch(input, init);
    });
    const me = await signUpAndConnect("Secret Scan");                                     // BETTER_AUTH_SECRET (signing)
    const whsec = `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`;
    const responses: unknown[] = [];
    responses.push(await asUser(me.accessToken, () => callTool("whoami")));               // the connector password (Neon)
    const first = await asUser(me.accessToken, () => callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1 }));
    responses.push(first);                                                                // REQUEST_STATE_SECRET (sealing)
    const token = first.content[0]!.text.match(/confirmation_token: (\S+)/)?.[1];
    responses.push(await asUser(me.accessToken, () => callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1, confirmation_token: token ?? "x" })));
    responses.push(await asUser(me.accessToken, () => callTool("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1, confirmation_token: "v1.tampered.x" }))); // an error path
    responses.push((await asUser(me.accessToken, () => modernRaw(9, "events/subscribe", {                // a whsec_ secret
      name: "order.created", arguments: {}, cursor: null, delivery: { mode: "webhook", url: "https://receiver.example.com/h", secret: whsec },
    }))).body);
    responses.push(await asUser(me.accessToken, () => callTool("list_orders", { customer_id: "C999999" })));

    const output = [...lines, ...responses.map((r) => JSON.stringify(r))].join("\n");
    expect(lines.length).toBeGreaterThan(5);
    expect(leaksIn(output, [whsec.slice(6), me.accessToken])).toEqual([]);
  });
});
