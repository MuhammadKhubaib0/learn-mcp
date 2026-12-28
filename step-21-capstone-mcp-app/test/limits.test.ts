// Limits on tool calls per person, and on sign-in per network (risk R11).
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { asUser, callTool } from "./mcp-client";
import { signUpAndConnect } from "./oauth";

// The local limiter starts a new count at each clock minute (Miniflare aligns its
// windows to the clock), so tries on both sides of :00 are counted apart. Wait for
// the next minute if fewer than 20 seconds are left.
const roomInThisMinute = async () => {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 20_000) await new Promise((resolve) => setTimeout(resolve, left + 100));
};

describe("the per-person limit on tool calls (local simulation)", () => {
  it("1. the 61st call in a minute is refused and says when to retry; another person isn't affected", { timeout: 90_000 }, async () => {
    const [busy, other] = [await signUpAndConnect("Busy Person"), await signUpAndConnect("Other Person")];
    await roomInThisMinute();
    const results = await asUser(busy.accessToken, () => Promise.all(Array.from({ length: 61 }, () => callTool("get_started"))));
    const refused = results.filter((r) => r.isError);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.content[0]!.text).toMatch(/^Rate limit: .*This call did nothing.*retry_after_seconds: 60/);
    expect((await asUser(other.accessToken, () => callTool("get_started"))).isError).toBeFalsy();
  });
});

describe("per-IP limits on sign-in (local simulation of Cloudflare's rate limiting)", () => {
  const post = (path: string, ip: string | null) => exports.default!.fetch(new Request(`http://localhost:8787${path}`, {
    method: "POST",
    headers: { host: "localhost:8787", "content-type": "application/json", ...(ip ? { "cf-connecting-ip": ip } : {}) },
    body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-123" }),
  }));

  it("2. sign-in from one IP is refused with 429 after 10 tries in a minute; another IP still gets through", { timeout: 60_000 }, async () => {
    await roomInThisMinute();
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await post("/api/auth/sign-in/email", ip)).status);
    expect(statuses.slice(0, 10).every((s) => s !== 429)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    const other = await post("/api/auth/sign-in/email", "198.51.100.7");
    expect(other.status).not.toBe(429);
  });

  it("3. client registration is limited to 5 a minute per IP, and the 429 says when to retry", { timeout: 60_000 }, async () => {
    await roomInThisMinute();
    const ip = `192.0.2.${Math.floor(Math.random() * 200) + 1}`;
    let last: Response | undefined;
    for (let i = 0; i < 6; i++) last = await post("/api/auth/oauth2/register", ip);
    expect(last!.status).toBe(429);
    expect(last!.headers.get("retry-after")).toBe("60");
    expect(await last!.text()).not.toContain(ip);
  });
});
