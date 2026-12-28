// Prompt 5: each company's settings (Neon + KV cache), list_my_companies, the
// company picker, and admin-only invitations and removals.
//
// Why these tests:
// - Settings are per company: one company's cache entry or row must never
//   answer for another, the cache key is built by tenantKey, and a change
//   clears the cached copy so the next read sees it.
// - Only admins change things, and a member gets a 403-style refusal that
//   changes nothing.
// - An invitation is accepted only by a signed-in user whose VERIFIED email
//   matches it (the server sends no email, so this is the whole check).
// - A removed member loses access on their very next call.
// - Someone in two companies picks one while connecting; the token then
//   speaks for that company only, and the flow never loops on the picker.

import { env, exports } from "cloudflare:workers";
import { afterAll, describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { removeMember } from "../src/company-admin";
import { settingsKey } from "../src/settings";
import type { TenantContext } from "../src/tenant";
import { asUser, callTool, callConfirmed } from "./mcp-client";
import { type Connected, call, connect, cookiesFrom, postJson, signUpAndConnect, uniqueEmail } from "./oauth";
import { asOwner, ownerLive } from "./owner-db";

const isPg = (s: string | undefined) => /^postgres(ql)?:\/\//.test(s ?? "");
const sharedLive = ownerLive && isPg(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE);
const PASSWORD = "correct-horse-invited";

// A browser session (cookie) for an existing user, as the pages use.
async function browserSignIn(email: string, password = PASSWORD): Promise<string> {
  const response = await postJson("/api/auth/sign-in/email", { email, password });
  expect(response.status, await response.clone().text()).toBe(200);
  return cookiesFrom(response);
}

async function signUp(name: string, email = uniqueEmail(), verified = true): Promise<string> {
  const response = await postJson("/api/auth/sign-up/email", { name, email, password: PASSWORD });
  expect(response.status, await response.clone().text()).toBe(200);
  // Only an operator can do this (TENANCY.md): the server sends no email.
  if (verified) await env.DB.prepare("update user set emailVerified = 1 where email = ?").bind(email).run();
  return email;
}

const getInvitation = (id: string, cookie: string) =>
  call(`/api/auth/organization/get-invitation?id=${encodeURIComponent(id)}`, { headers: { cookie } });
const accept = (id: string, cookie: string) => postJson("/api/auth/organization/accept-invitation", { invitationId: id }, cookie);
const inviteId = (url: string) => new URL(url).searchParams.get("id")!;

describe("list_my_companies", { retry: LIVE_RETRY }, () => {
  it("lists the caller's one company as current, and says there is nothing to switch to", async () => {
    const me = await signUpAndConnect("One Company");
    const result = await asUser(me.accessToken, () => callTool("list_my_companies"));
    expect(result.structuredContent).toMatchObject({ companies: [{ companyId: me.orgId, role: "admin", current: true }] });
    expect(result.content[0]!.text).toMatch(/one company only/);
  });
});

describe("invite_member and accepting an invitation", { retry: LIVE_RETRY }, () => {
  it("refuses a member with a 403-style error, and saves nothing", async () => {
    const admin = await signUpAndConnect("Inviting Admin");
    await env.DB.prepare("update member set role = 'member' where userId = ? and organizationId = ?").bind(admin.userId, admin.orgId).run();
    const email = uniqueEmail();
    const result = await asUser(admin.accessToken, () => callTool("invite_member", { email }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/^Not allowed \(403\): only company admins can invite/);
    const rows = await env.DB.prepare("select count(*) as n from invitation where email = ?").bind(email).first<{ n: number }>();
    expect(rows!.n).toBe(0);
  });

  it("invites into the caller's company only, renews instead of piling up, and refuses an existing member", async () => {
    const admin = await signUpAndConnect("Renewing Admin");
    const email = uniqueEmail();
    const first = await asUser(admin.accessToken, () => callConfirmed("invite_member", { email: email.toUpperCase() }));
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toMatchObject({ invitation: { email, role: "member", renewed: false } });
    const again = await asUser(admin.accessToken, () => callConfirmed("invite_member", { email, role: "admin" }));
    expect(again.structuredContent).toMatchObject({ invitation: { email, role: "admin", renewed: true } });
    const urls = [first, again].map((r) => (r.structuredContent as { invitation: { accept_url: string } }).invitation.accept_url);
    expect(inviteId(urls[1]!)).toBe(inviteId(urls[0]!));
    const stored = await env.DB.prepare("select organizationId, role, status from invitation where email = ?").bind(email).all();
    expect(stored.results).toEqual([{ organizationId: admin.orgId, role: "admin", status: "pending" }]);

    const self = await asUser(admin.accessToken, () => callConfirmed("invite_member", { email: admin.email }));
    expect(self.isError).toBe(true);
    expect(self.content[0]!.text).toMatch(/already a member/);
  });

  it("accepts only for a signed-in user whose VERIFIED email matches; then they pick the company when connecting", async () => {
    const admin = await signUpAndConnect("Hiring Admin");
    const email = await signUp("New Hire", uniqueEmail(), false); // not verified yet
    const made = await asUser(admin.accessToken, () => callConfirmed("invite_member", { email }));
    const id = inviteId((made.structuredContent as { invitation: { accept_url: string } }).invitation.accept_url);

    // Not signed in: nothing to see.
    expect((await getInvitation(id, "")).status).toBe(401);

    // The right email, but not verified: refused, both looking and accepting.
    let cookie = await browserSignIn(email);
    expect((await getInvitation(id, cookie)).status).toBe(403);
    const unverified = await accept(id, cookie);
    expect(unverified.status).toBe(403);
    expect(await unverified.text()).toMatch(/verif/i);

    // A different person, verified: still refused (not the recipient).
    const stranger = await signUp("Stranger");
    const strangerTry = await accept(id, await browserSignIn(stranger));
    expect(strangerTry.status).toBe(403);
    expect(await strangerTry.text()).toMatch(/recipient/i);

    // Verified and matching: the invitation shows the company, and accepting works.
    await env.DB.prepare("update user set emailVerified = 1 where email = ?").bind(email).run();
    cookie = await browserSignIn(email);
    const seen = await getInvitation(id, cookie);
    expect(seen.status).toBe(200);
    expect(await seen.json()).toMatchObject({ organizationId: admin.orgId, role: "member" });
    const accepted = await accept(id, cookie);
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    // Used once: a second accept is refused.
    expect((await accept(id, cookie)).status).toBe(400);

    // Now in two companies (their own and the admin's): the picker shows, and
    // the token speaks for the company picked, and only that one.
    const hire = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!.id;
    const own = (await env.DB.prepare("select organizationId as id from member where userId = ? and organizationId <> ?").bind(hire, admin.orgId).first<{ id: string }>())!.id;
    const inAdmins = await connect(email, PASSWORD, admin.orgId);
    const who = await asUser(inAdmins.accessToken, () => callTool("whoami"));
    expect(who.structuredContent).toMatchObject({ orgId: admin.orgId, role: "member" });
    const mine = await asUser(inAdmins.accessToken, () => callTool("list_my_companies"));
    expect(mine.structuredContent).toMatchObject({ companies: expect.arrayContaining([
      expect.objectContaining({ companyId: admin.orgId, current: true }),
      expect.objectContaining({ companyId: own, current: false }),
    ]) });
    expect(mine.content[0]!.text).toMatch(/disconnect and reconnect/);

    const inOwn = await connect(email, PASSWORD, own);
    expect((await asUser(inOwn.accessToken, () => callTool("whoami"))).structuredContent).toMatchObject({ orgId: own, role: "admin" });
  }, 60_000);

  it("the picker can't choose a company the user isn't in", async () => {
    const other = await signUpAndConnect("Not Yours");
    const email = await signUp("Picky");
    const cookie = await browserSignIn(email);
    const response = await postJson("/api/auth/organization/set-active", { organizationId: other.orgId }, cookie);
    expect(response.status).toBe(403);
  });
});

describe("remove_member", { retry: LIVE_RETRY }, () => {
  async function teamOfTwo(): Promise<{ admin: Connected; member: Connected }> {
    const admin = await signUpAndConnect("Team Admin");
    const email = await signUp("Team Member");
    const made = await asUser(admin.accessToken, () => callConfirmed("invite_member", { email }));
    const id = inviteId((made.structuredContent as { invitation: { accept_url: string } }).invitation.accept_url);
    expect((await accept(id, await browserSignIn(email))).status).toBe(200);
    const tokens = await connect(email, PASSWORD, admin.orgId);
    const userId = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!.id;
    return { admin, member: { ...tokens, userId, orgId: admin.orgId, email } };
  }

  it("removes a member, whose very next call is refused with 403", async () => {
    const { admin, member } = await teamOfTwo();
    expect((await asUser(member.accessToken, () => callTool("whoami"))).isError).toBeFalsy();

    // The member can't remove anyone, not even the admin.
    const refused = await asUser(member.accessToken, () => callConfirmed("remove_member", { email: admin.email }));
    expect(refused.content[0]!.text).toMatch(/^Not allowed \(403\)/);

    const removed = await asUser(admin.accessToken, () => callConfirmed("remove_member", { email: member.email }));
    expect(removed.structuredContent).toMatchObject({ removed: { email: member.email, role: "member" } });

    const after = await exports.default!.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${member.accessToken}`, host: "localhost", "content-type": "application/json",
        accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "whoami",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", arguments: {}, _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0" }, "io.modelcontextprotocol/clientCapabilities": {},
      } } }),
    });
    expect(after.status).toBe(403);

    // Removing again: not a member any more; nothing changes.
    const again = await asUser(admin.accessToken, () => callConfirmed("remove_member", { email: member.email }));
    expect(again.content[0]!.text).toMatch(/isn't a member of your company/);
  }, 60_000);

  it("won't remove yourself, someone in another company, or the last admin", async () => {
    const admin = await signUpAndConnect("Careful Admin");
    const self = await asUser(admin.accessToken, () => callConfirmed("remove_member", { email: admin.email }));
    expect(self.content[0]!.text).toMatch(/can't remove yourself/);

    const outsider = await signUpAndConnect("Other Company Admin");
    const other = await asUser(admin.accessToken, () => callConfirmed("remove_member", { email: outsider.email }));
    expect(other.content[0]!.text).toMatch(/isn't a member of your company/);
    expect(await env.DB.prepare("select count(*) as n from member where userId = ?").bind(outsider.userId).first<{ n: number }>()).toEqual({ n: 1 });

    // The rule's last line of defence, called directly: a caller who isn't the
    // admin being removed, in a company with one admin.
    const ghost: TenantContext = { orgId: admin.orgId, userId: "someone-else", role: "admin", tier: "shared", database: "HYPERDRIVE", plan: "free", monthlyCalls: 100, clientId: "t", requestId: "r" };
    expect(await removeMember(ghost, admin.email)).toEqual({ kind: "last_admin", email: admin.email });
  });
});

describe.skipIf(!sharedLive)("company settings (live, shared dev branch)", { retry: LIVE_RETRY }, () => {
  const orgs: string[] = [];
  afterAll(async () => {
    for (const org of orgs) await asOwner(org, (c) => c.query("delete from company_settings where org_id = $1", [org]));
  }, 120_000); // the same limit as the other live files' clean-up hooks

  it("are per company, cached under org:<orgId>:settings, and the cache is cleared on update", async () => {
    const a = await signUpAndConnect("Settings Admin A");
    const b = await signUpAndConnect("Settings Admin B");
    orgs.push(a.orgId, b.orgId);
    expect(settingsKey(a)).toBe(`org:${a.orgId}:settings`);

    // Not set yet: said plainly, no defaults, and nothing cached.
    const empty = await asUser(a.accessToken, () => callTool("get_company_settings"));
    expect(empty.structuredContent).toMatchObject({ configured: false, settings: null });
    expect(await env.SETTINGS.get(settingsKey(a))).toBeNull();

    // The first change must give all three.
    const partial = await asUser(a.accessToken, () => callConfirmed("update_company_settings", { currency: "USD" }));
    expect(partial.content[0]!.text).toMatch(/Missing: fiscal_year_start_month, sales_threshold/);

    const set = await asUser(a.accessToken, () => callConfirmed("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000.5 }));
    expect(set.structuredContent).toMatchObject({ settings: { currency: "PKR", fiscal_year_start_month: 7, sales_threshold_cents: 5000050, sales_threshold: 50000.5, updated_by: a.userId } });

    // First read from Neon fills the cache; the second comes from it.
    expect((await asUser(a.accessToken, () => callTool("get_company_settings"))).structuredContent).toMatchObject({ source: "database", settings: { currency: "PKR" } });
    expect(await env.SETTINGS.get(settingsKey(a), "json")).toMatchObject({ orgId: a.orgId, currency: "PKR" });
    expect((await asUser(a.accessToken, () => callTool("get_company_settings"))).structuredContent).toMatchObject({ source: "cache", settings: { currency: "PKR" } });

    // Company B sees none of it: no row, no cache entry of its own.
    expect((await asUser(b.accessToken, () => callTool("get_company_settings"))).structuredContent).toMatchObject({ configured: false });
    expect(await env.SETTINGS.get(settingsKey(b))).toBeNull();

    // An update clears A's cached copy, and the next read shows the new value.
    const changed = await asUser(a.accessToken, () => callConfirmed("update_company_settings", { sales_threshold: 75000 }));
    expect(changed.structuredContent).toMatchObject({ settings: { currency: "PKR", fiscal_year_start_month: 7, sales_threshold_cents: 7500000 } });
    expect(await env.SETTINGS.get(settingsKey(a))).toBeNull();
    expect((await asUser(a.accessToken, () => callTool("get_company_settings"))).structuredContent).toMatchObject({ source: "database", settings: { sales_threshold_cents: 7500000 } });
  }, 60_000);

  it("a member can read but not change them, and the refusal changes nothing", async () => {
    const admin = await signUpAndConnect("Settings Owner");
    orgs.push(admin.orgId);
    await asUser(admin.accessToken, () => callConfirmed("update_company_settings", { currency: "AED", fiscal_year_start_month: 1, sales_threshold: 1000 }));
    await env.DB.prepare("update member set role = 'member' where userId = ? and organizationId = ?").bind(admin.userId, admin.orgId).run();

    const refused = await asUser(admin.accessToken, () => callConfirmed("update_company_settings", { currency: "USD" }));
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/^Not allowed \(403\): only company admins can change the company's settings/);
    expect((await asUser(admin.accessToken, () => callTool("get_company_settings"))).structuredContent).toMatchObject({ settings: { currency: "AED" } });
  }, 60_000);

  it("ignores a cached value that names another company", async () => {
    const a = await signUpAndConnect("Poisoned Cache");
    orgs.push(a.orgId);
    await env.SETTINGS.put(settingsKey(a), JSON.stringify({ orgId: "someone-else", currency: "GBP", fiscal_year_start_month: 4, sales_threshold_cents: 1, updated_by: "x", updated_at: "2026-01-01T00:00:00Z" }));
    const result = await asUser(a.accessToken, () => callTool("get_company_settings"));
    expect(result.structuredContent).toMatchObject({ configured: false });
    expect(await env.SETTINGS.get(settingsKey(a))).toBeNull();
  });
});
