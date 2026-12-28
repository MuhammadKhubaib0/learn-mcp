// Step 16, prompt 6 (risk R11): limits on expensive reads, polling and sign-in.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";
import { LIMITED_READS } from "../src/server";
import { READ_LIMITS, userState } from "../src/user-state";

const who = () => ({ orgId: `org-${crypto.randomUUID().slice(0, 8)}`, userId: `u-${crypto.randomUUID().slice(0, 8)}` });

describe("read limits in UserState (no database)", () => {
  it("1. only the expensive reads and polling are limited, never a write or a cheap read", () => {
    const tools = (createServer() as unknown as { _registeredTools: Record<string, { annotations?: { readOnlyHint?: boolean } }> })._registeredTools;
    for (const name of Object.keys(LIMITED_READS).filter((n) => !n.includes("/"))) {
      expect(tools[name], name).toBeDefined();
      expect(tools[name]!.annotations?.readOnlyHint, name).toBe(true);
    }
    for (const cheap of ["whoami", "view_draft", "list_orders", "list_company_members", "get_company_settings"]) expect(LIMITED_READS[cheap], cheap).toBeUndefined();
    expect(LIMITED_READS).toMatchObject({ search_sales_policy: "search", find_products: "search", "events/poll": "poll", "tasks/get": "poll", get_my_plan: "poll" });
  });

  it("2. simultaneous searches get exactly the per-minute limit, then a wait", async () => {
    const t = who();
    const [{ limit }] = READ_LIMITS.search;
    const results = await Promise.all(Array.from({ length: limit + 3 }, () => userState(t).takeReadSlot("search")));
    expect(results.filter((r) => r.ok)).toHaveLength(limit);
    const refused = results.filter((r) => !r.ok) as Array<{ ok: false; retryAfterSeconds: number }>;
    expect(refused).toHaveLength(3);
    for (const r of refused) expect(r.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("3. the buckets are separate: a full search bucket doesn't block polling or writes, and another user is untouched", async () => {
    const t = who();
    for (let i = 0; i < READ_LIMITS.search[0].limit; i++) expect((await userState(t).takeReadSlot("search")).ok).toBe(true);
    expect((await userState(t).takeReadSlot("search")).ok).toBe(false);
    expect((await userState(t).takeReadSlot("poll")).ok).toBe(true);
    expect((await userState(t).takeWriteSlot()).ok).toBe(true);
    expect((await userState(who()).takeReadSlot("search")).ok).toBe(true);
  });

  it("4. polling: about one call every 5 seconds (12 a minute)", async () => {
    const t = who();
    const results = await Promise.all(Array.from({ length: 14 }, () => userState(t).takeReadSlot("poll")));
    expect(results.filter((r) => r.ok)).toHaveLength(12);
  });
});

describe("per-IP limits on sign-in (local simulation of Cloudflare's rate limiting)", () => {
  const post = (path: string, ip: string | null) => exports.default!.fetch(new Request(`http://localhost:8787${path}`, {
    method: "POST",
    headers: { host: "localhost:8787", "content-type": "application/json", ...(ip ? { "cf-connecting-ip": ip } : {}) },
    body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-123" }),
  }));

  // The local limiter starts a new count at each clock minute (Miniflare aligns its
  // windows to the clock), so tries on both sides of :00 are counted apart. The 12
  // tries take 1 to 2 seconds; wait for the next minute if fewer than 20 are left.
  const roomInThisMinute = async () => {
    const left = 60_000 - (Date.now() % 60_000);
    if (left < 20_000) await new Promise((resolve) => setTimeout(resolve, left + 100));
  };

  it("5. sign-in from one IP is refused with 429 after 10 tries in a minute; another IP still gets through", { timeout: 60_000 }, async () => {
    await roomInThisMinute();
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await post("/api/auth/sign-in/email", ip)).status);
    expect(statuses.slice(0, 10).every((s) => s !== 429)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    const other = await post("/api/auth/sign-in/email", "198.51.100.7");
    expect(other.status).not.toBe(429);
  });

  it("6. client registration is limited to 5 a minute per IP, and the 429 says when to retry", async () => {
    const ip = `192.0.2.${Math.floor(Math.random() * 200) + 1}`;
    let last: Response | undefined;
    for (let i = 0; i < 6; i++) last = await post("/api/auth/oauth2/register", ip);
    expect(last!.status).toBe(429);
    expect(last!.headers.get("retry-after")).toBe("60");
    expect(await last!.text()).not.toContain(ip);
  });
});
