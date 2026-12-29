// Every date a person reads is the company's own (src/dates.ts). The bug this
// guards: an order made at 00:43 in Karachi said it was made the day before,
// because it is still yesterday in UTC.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { dayOf, localTime, minuteOf } from "../src/dates";
import { KARACHI_TRADERS } from "../db/seed/sample-companies";
import { as, key, live, newCompany, ok, refused, textOf, yes } from "./company";
import { LIVE_RETRY } from "./live-retry";
import { asOwner } from "./owner-db";

describe("a time on the company's clock", () => {
  it("1. just before and just after midnight in Karachi are different days", () => {
    expect(localTime("2026-12-29T18:59:59Z", "Asia/Karachi")).toBe("2026-12-29T23:59:59+05:00");
    expect(localTime("2026-12-29T19:00:00Z", "Asia/Karachi")).toBe("2026-12-30T00:00:00+05:00");
    expect(localTime("2026-12-29T19:43:00Z", "Asia/Karachi")).toBe("2026-12-30T00:43:00+05:00");
  });

  it("2. it is the same moment, in other zones too; an unknown zone stays in UTC and says so", () => {
    for (const zone of ["Asia/Karachi", "America/New_York", "Asia/Kolkata", "UTC"]) {
      expect(Date.parse(localTime("2026-07-01T02:00:00Z", zone)), zone).toBe(Date.parse("2026-07-01T02:00:00Z"));
    }
    expect(localTime("2026-07-01T02:00:00Z", "America/New_York")).toBe("2026-06-30T22:00:00-04:00");
    expect(localTime("2026-07-01T02:00:00Z", "Not/AZone")).toBe("2026-07-01T02:00:00Z");
    expect(minuteOf("2026-12-30T00:43:00+05:00")).toBe("2026-12-30 00:43");
  });
});

describe.skipIf(!live)("just after midnight in Karachi (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  // 19:43 UTC two days ago is 00:43 in Karachi yesterday.
  const utcDay = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  const at = `${utcDay}T19:43:00Z`;
  const karachiDay = new Date(Date.parse(at) + 5 * 3600_000).toISOString().slice(0, 10);
  let c: Awaited<ReturnType<typeof newCompany>>;
  let number: string;

  beforeAll(async () => {
    c = await newCompany("Midnight", KARACHI_TRADERS);
    const order = { supplier: "Indus Grains", lines: [{ product: "RICE-5", quantity: 12 }], idempotency_key: key() };
    number = ok<{ order: { number: string } }>(await as(c.manager, "create_purchase_order", order)).order.number;
    ok(await yes(c.manager, "approve_purchase_order", { number }));
    await asOwner(c.orgId, async (q) => {
      await q.query("update purchase_orders set created_at = $2, decided_at = case when decided_by is null then null else $2::timestamptz end where org_id = $1", [c.orgId, at]);
      await q.query("update stock_movements set recorded_at = $2 where org_id = $1", [c.orgId, at]);
      await q.query("insert into audit_log (org_id, user_id, action, outcome, at) values ($1, 'midnight-test', 'get_started', 'ok', $2)", [c.orgId, at]);
    });
    await env.DB.prepare("update member set createdAt = ? where organizationId = ?").bind(at, c.orgId).run();
  }, 120_000);

  it("3. an order: the card's data, its text and the list all say the Karachi day, and the row is still in UTC", async () => {
    const card = await as(c.staff, "get_purchase_order", { number });
    const order = ok<{ created_at: string; decided_at: string }>(card);
    expect(dayOf(order.created_at)).toBe(karachiDay);
    expect(dayOf(order.decided_at)).toBe(karachiDay);
    expect(textOf(card)).toContain(`on ${karachiDay}.`);
    expect(textOf(await as(c.staff, "list_purchase_orders"))).toContain(`on ${karachiDay}`);
    const [row] = await asOwner(c.orgId, async (q) => (await q.query<{ same: boolean }>("select created_at = $2::timestamptz as same from purchase_orders where org_id = $1", [c.orgId, at])).rows);
    expect(row!.same).toBe(true);
  });

  it("4. stock movements: the product's history and 'already counted' say the Karachi day", async () => {
    const product = await as(c.staff, "get_product", { product: "RICE-5" });
    expect(textOf(product)).toContain(`- ${karachiDay} opening`);
    expect(textOf(product)).not.toContain(utcDay);
    refused(await as(c.staff, "record_movement", { product: "RICE-5", type: "opening", quantity: 5, idempotency_key: key() }), new RegExp(`already counted: .* on ${karachiDay}\\.`));
  });

  it("5. people: joining dates and an invitation's end are on the company's clock", async () => {
    expect(textOf(await as(c.manager, "list_company_members"))).toContain(`joined ${karachiDay}`);
    const invited = await yes(c.manager, "invite_member", { email: `midnight-${key()}@example.com` });
    expect(ok<{ invitation: { expires_at: string } }>(invited).invitation.expires_at).toMatch(/\+05:00$/);
    expect(textOf(invited)).toMatch(/until \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(Asia\/Karachi time\)/);
  });

  it("6. the audit log: asking for the Karachi day finds the row, and the UTC day doesn't", async () => {
    const on = async (day: string) => ok<{ entries: Array<{ user_id: string; at: string }> }>(await as(c.manager, "get_audit_log", { from: day, to: day })).entries.filter((e) => e.user_id === "midnight-test");
    expect((await on(karachiDay)).map((e) => e.at)).toEqual([`${karachiDay}T00:43:00+05:00`]);
    expect(await on(utcDay)).toEqual([]);
  });
});
