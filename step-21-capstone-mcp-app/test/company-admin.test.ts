// Invitations (the one-time link), removals, and picking a company.
//
// Why these tests:
// - The link is the only thing that lets someone into a company, so it must work
//   once, for 24 hours, for exactly the invited email, and stop when it is
//   replaced or when the manager who made it stops being one (NOTES.md, rule 4).
// - The database holds only the secret's hash, and no log line holds the secret.
// - A removed member loses access on their very next call.
// - Someone in two companies picks one while connecting; the token then speaks
//   for that company only.
// Asking first, and staff being refused, are in invite-confirm.test.ts.

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inviteMember, removeMember } from "../src/company-admin";
import type { Role, TenantContext } from "../src/tenant";
import { asUser, callTool } from "./mcp-client";
import { type Connected, call, connect, cookiesFrom, postJson, signUpAndConnect, uniqueEmail } from "./oauth";

const PASSWORD = "correct-horse-invited";
const asManager = (c: Connected): TenantContext => ({ orgId: c.orgId, userId: c.userId, role: "admin", clientId: "t", requestId: "r" });

/** Makes an account and returns its email and browser session, as the page does. */
async function signUp(name: string, email = uniqueEmail()) {
  const response = await postJson("/api/auth/sign-up/email", { name, email, password: PASSWORD });
  expect(response.status, await response.clone().text()).toBe(200);
  return { email, cookie: cookiesFrom(response) };
}
/** An invitation made by the function the tool calls once the manager has confirmed. */
async function invite(manager: Connected, email: string, role: Role = "member") {
  const made = await inviteMember(asManager(manager), email, role);
  if (made.kind !== "invited") throw new Error(made.kind);
  return made;
}
const accept = (secret: string, cookie: string) => postJson("/accept-invitation", { secret }, cookie);
const rolesOf = async (email: string, orgId: string) =>
  (await env.DB.prepare("select m.role from member m join user u on u.id = m.userId where u.email = ? and m.organizationId = ?").bind(email, orgId).all<{ role: string }>()).results.map((r) => r.role);

describe("the one-time invitation link", () => {
  afterEach(() => vi.restoreAllMocks());

  it("1. joins the invited person once, with the invited role; the database keeps only a hash, and no log line has the secret", async () => {
    const manager = await signUpAndConnect("Hiring Manager");
    const hire = await signUp("New Hire");
    const lines: string[] = [];
    for (const level of ["log", "error", "warn", "info"] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(" ")); });
    const { secret, invitationId } = await invite(manager, hire.email.toUpperCase());
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await env.DB.prepare("select * from invitation where id = ?").bind(invitationId).first();
    expect(JSON.stringify(row)).not.toContain(secret);

    const joined = await accept(secret, hire.cookie);
    expect(joined.status).toBe(200);
    expect(await joined.json()).toEqual({ company: "Hiring Manager's company", role: "staff" });
    expect(await rolesOf(hire.email, manager.orgId)).toEqual(["member"]);

    // Used: the second try is refused and changes nothing.
    expect((await accept(secret, hire.cookie)).status).toBe(403);
    expect(await rolesOf(hire.email, manager.orgId)).toEqual(["member"]);

    const logged = lines.join("\n");
    expect(logged).toContain('"event":"invitation_accepted"');
    for (const hidden of [secret, hire.email]) expect(logged).not.toContain(hidden);
  });

  it("2. two requests at the same moment: only one can use the link", async () => {
    const manager = await signUpAndConnect("Racing Manager");
    const hire = await signUp("Racer");
    const { secret } = await invite(manager, hire.email);
    const statuses = (await Promise.all([accept(secret, hire.cookie), accept(secret, hire.cookie)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 403]);
    expect(await rolesOf(hire.email, manager.orgId)).toEqual(["member"]);
  });

  it("3. expired, replaced, another person's, unknown, or from someone who is no longer a manager: the same refusal, and nobody joins", async () => {
    const manager = await signUpAndConnect("Careful Manager");
    const hire = await signUp("Invited Person");
    const stranger = await signUp("Stranger");
    const refused = async (secret: string, cookie: string, why: string) => {
      const response = await accept(secret, cookie);
      expect(response.status, why).toBe(403);
      return response.text();
    };

    const old = await invite(manager, hire.email);
    const current = await invite(manager, hire.email, "admin"); // cancels the first link
    const answers = [
      await refused(old.secret, hire.cookie, "replaced"),
      await refused(current.secret, stranger.cookie, "another email"),
      await refused("A".repeat(43), hire.cookie, "unknown"),
    ];
    await env.DB.prepare("update invitation set expiresAt = ? where id = ?").bind(new Date(Date.now() - 1000).toISOString(), current.invitationId).run();
    answers.push(await refused(current.secret, hire.cookie, "expired"));
    const last = await invite(manager, hire.email);
    await env.DB.prepare("update member set role = 'member' where userId = ? and organizationId = ?").bind(manager.userId, manager.orgId).run();
    answers.push(await refused(last.secret, hire.cookie, "the inviter was demoted"));

    expect(new Set(answers).size, "one answer for every reason").toBe(1);
    expect(await rolesOf(hire.email, manager.orgId)).toEqual([]);
    expect(await rolesOf(stranger.email, manager.orgId)).toEqual([]);
  });

  it("4. needs a signed-in person and our own page; the link lasts 24 hours", async () => {
    const manager = await signUpAndConnect("Page Manager");
    const hire = await signUp("Page Hire");
    const { secret, expiresAt } = await invite(manager, hire.email);
    const hours = (Date.parse(expiresAt) - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    expect((await accept(secret, "")).status).toBe(401);
    const elsewhere = await call("/accept-invitation", {
      method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json", cookie: hire.cookie }, body: JSON.stringify({ secret }),
    });
    expect(elsewhere.status).toBe(403);
    expect(await rolesOf(hire.email, manager.orgId)).toEqual([]);
  });

  it("5. someone in two companies picks one while connecting, and the token speaks for that one only", async () => {
    const manager = await signUpAndConnect("Second Company");
    const hire = await signUp("Two Companies");
    const { secret } = await invite(manager, hire.email);
    expect((await accept(secret, hire.cookie)).status).toBe(200);
    const own = (await env.DB.prepare("select m.organizationId as id from member m join user u on u.id = m.userId where u.email = ? and m.organizationId <> ?").bind(hire.email, manager.orgId).first<{ id: string }>())!.id;
    for (const [orgId, role] of [[manager.orgId, "staff"], [own, "manager"]] as const) {
      const { accessToken } = await connect(hire.email, PASSWORD, orgId);
      expect((await asUser(accessToken, () => callTool("get_started"))).structuredContent).toMatchObject({ orgId, role });
    }
  }, 60_000);
});

describe("removing someone", () => {
  it("6. won't remove yourself, someone in another company, or the last manager", async () => {
    const manager = await signUpAndConnect("Only Manager");
    const outsider = await signUpAndConnect("Other Company Manager");
    expect(await removeMember(asManager(manager), manager.email)).toEqual({ kind: "self" });
    expect(await removeMember(asManager(manager), outsider.email)).toEqual({ kind: "not_member", email: outsider.email });
    expect(await rolesOf(outsider.email, outsider.orgId)).toEqual(["admin"]);
    // The last line of defence: a caller who isn't the manager being removed.
    expect(await removeMember({ ...asManager(manager), userId: "someone-else" }, manager.email)).toEqual({ kind: "last_admin", email: manager.email });
    expect(await rolesOf(manager.email, manager.orgId)).toEqual(["admin"]);
  });
});
