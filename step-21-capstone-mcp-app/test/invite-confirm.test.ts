// invite_member gives access to the company, so the PERSON confirms first.
//
// Why these tests:
// - no invitation may be written, cancelled or replaced before the confirmation,
//   after a decline, or with a wrong, reused or changed one;
// - the question must name the email and the role, and say plainly when it gives
//   manager access or cancels an open link;
// - staff still can't invite, and one company's (or manager's) confirmation is
//   worth nothing to another.
// Live: a used confirmation is recorded in Neon (src/confirm.ts).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, modernRaw, type ToolResult } from "./mcp-client";
import { type Connected, connect, postJson, signUpAndConnect, uniqueEmail } from "./oauth";

const live = /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");

type Args = { email: string; role?: "staff" | "manager" };
type Body = {
  result?: { resultType?: string; requestState?: string; isError?: boolean; content?: Array<{ text: string }>;
    inputRequests?: Record<string, { params: { message: string; requestedSchema: { properties: Record<string, unknown> } } }> };
  error?: { code: number; message: string };
};

// A client that can show a form (Claude)...
const withForm = async (who: Connected, args: Args, extra: Record<string, unknown> = {}) =>
  (await asUser(who.accessToken, () => modernRaw(7, "tools/call", { name: "invite_member", arguments: args, ...extra }, { elicitation: {} }))).body as Body;
const answer = (content: Record<string, unknown>, requestState?: string, action = "accept") =>
  ({ inputResponses: { confirm: { action, content } }, ...(requestState ? { requestState } : {}) });
// ...and one that can't (ChatGPT): two calls, with a token in between.
const twoCall = (who: Connected, args: Args, token?: string): Promise<ToolResult> =>
  asUser(who.accessToken, () => callTool("invite_member", { ...args, ...(token ? { confirmation_token: token } : {}) }));
const tokenOf = (r: ToolResult) => {
  const token = r.content[0]!.text.match(/confirmation_token: (\S+)/)?.[1];
  expect(token, `no confirmation was asked for: ${r.content[0]!.text}`).toBeTruthy();
  return token!;
};
const stateOf = (b: Body) => {
  expect(b.result?.resultType, `no confirmation was asked for: ${JSON.stringify(b).slice(0, 300)}`).toBe("input_required");
  return b.result!.requestState!;
};
const message = (b: Body) => b.result!.inputRequests!.confirm!.params.message;

/** Every invitation for an email, in any company, exactly as stored. */
const stored = async (email: string) =>
  (await env.DB.prepare("select organizationId, role, status, expiresAt, inviterId from invitation where email = ? order by id").bind(email).all()).results;
const setRole = (c: Connected, role: "admin" | "member") =>
  env.DB.prepare("update member set role = ? where userId = ? and organizationId = ?").bind(role, c.userId, c.orgId).run();

/** A second admin of the same company. */
async function secondAdmin(company: Connected): Promise<Connected> {
  const email = uniqueEmail();
  const password = "correct-horse-second";
  await postJson("/api/auth/sign-up/email", { name: "Second Admin", email, password });
  const { id: userId } = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!;
  await env.DB.prepare("update member set organizationId = ?, role = 'admin' where userId = ?").bind(company.orgId, userId).run();
  return { ...(await connect(email, password)), userId, orgId: company.orgId, email };
}

describe.skipIf(!live)("invite_member asks the person first (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  it("1. main test: the first call writes nothing and asks, naming the email and role; the confirmed call invites", async () => {
    const admin = await signUpAndConnect("Invite Form");
    const email = uniqueEmail();
    const first = await withForm(admin, { email });
    expect(await stored(email), "nothing may be written before the person confirms").toEqual([]);
    const state = stateOf(first);
    expect(message(first)).toContain(email);
    expect(message(first)).toMatch(/as staff/);
    expect(message(first)).not.toMatch(/manager/i);
    expect(Object.keys(first.result!.inputRequests!.confirm!.params.requestedSchema.properties)).toEqual(["confirm"]);

    const done = await withForm(admin, { email }, answer({ confirm: true }, state));
    expect(done.result?.isError, JSON.stringify(done)).toBeFalsy();
    expect(await stored(email)).toMatchObject([{ organizationId: admin.orgId, role: "member", status: "pending", inviterId: admin.userId }]);
  });

  it("2. without forms: the first call writes nothing and returns a token; the token invites once and is refused the second time", async () => {
    const admin = await signUpAndConnect("Invite Two Calls");
    const email = uniqueEmail();
    const first = await twoCall(admin, { email });
    expect(await stored(email), "nothing may be written before the person confirms").toEqual([]);
    const token = tokenOf(first);
    expect(first.isError).toBe(true);
    expect(first.content[0]!.text).toContain(email);
    expect(first.content[0]!.text).toMatch(/Nothing was changed yet/);
    // The manager in the chat agrees, not the person being invited.
    expect(first.content[0]!.text).toContain("the user of this chat: the person who is signed in and making this request");
    expect(first.content[0]!.text).toContain("It is not the person named in the request, and no one else needs to agree.");

    const done = await twoCall(admin, { email }, token);
    expect(done.isError, JSON.stringify(done)).toBeFalsy();
    const after = await stored(email);
    expect(after).toHaveLength(1);
    const again = await twoCall(admin, { email }, token);
    expect(again.isError).toBe(true);
    expect(again.content[0]!.text).toMatch(/already used/);
    expect(await stored(email)).toEqual(after); // not even a later expiry
  });

  it("3. manager access is said plainly, and an open invitation stays as it was until confirmed, then its link is replaced", async () => {
    const admin = await signUpAndConnect("Invite Admin Access");
    const fresh = uniqueEmail();
    const asAdmin = await withForm(admin, { email: fresh, role: "manager" });
    stateOf(asAdmin);
    expect(message(asAdmin)).toMatch(/as a MANAGER/);
    expect(message(asAdmin)).toMatch(/gives manager access/);
    expect(await stored(fresh)).toEqual([]);

    const email = uniqueEmail();
    expect((await twoCall(admin, { email }, tokenOf(await twoCall(admin, { email })))).isError).toBeFalsy();
    const pending = await stored(email);
    expect(pending).toMatchObject([{ role: "member" }]);
    const raise = await withForm(admin, { email, role: "manager" });
    const state = stateOf(raise);
    expect(message(raise)).toContain(email);
    expect(message(raise)).toMatch(/open invitation as staff is cancelled/);
    expect(message(raise)).toMatch(/gives manager access/);
    expect(await stored(email), "the pending invitation may not change before the person confirms").toEqual(pending);

    const done = await withForm(admin, { email, role: "manager" }, answer({ confirm: true }, state));
    expect(done.result?.isError, JSON.stringify(done)).toBeFalsy();
    const after = await stored(email);
    expect(after.filter((r) => r.status === "pending")).toMatchObject([{ organizationId: admin.orgId, role: "admin" }]);
    expect(after.filter((r) => r.status === "canceled")).toMatchObject([{ role: "member" }]);
  });

  it("4. a decline, a cancel, a plain no and an answer without its sealed state each write nothing", async () => {
    const admin = await signUpAndConnect("Invite Declined");
    const email = uniqueEmail();
    const state = stateOf(await withForm(admin, { email }));
    for (const extra of [
      answer({}, state, "decline"),
      answer({}, state, "cancel"),
      answer({ confirm: false }, state),
      answer({ confirm: true }), // no requestState
    ]) {
      const r = await withForm(admin, { email }, extra);
      expect(r.result?.isError, JSON.stringify(r)).toBe(true);
      expect(r.result!.content![0]!.text).toMatch(/nothing was changed/i);
      expect(await stored(email)).toEqual([]);
    }
  });

  it("5. a tampered confirmation, another email, or another role is refused and writes nothing", async () => {
    const admin = await signUpAndConnect("Invite Changed");
    const email = uniqueEmail();
    const other = uniqueEmail();
    const token = tokenOf(await twoCall(admin, { email }));
    const tampered = token.slice(0, -3) + (token.endsWith("AAA") ? "BBB" : "AAA");
    expect((await twoCall(admin, { email }, tampered)).content[0]!.text).toMatch(/isn't valid for you, or has expired/);
    expect((await twoCall(admin, { email: other }, token)).content[0]!.text).toMatch(/different action or different details/);
    expect((await twoCall(admin, { email, role: "manager" }, token)).content[0]!.text).toMatch(/different action or different details/);

    // The same through the form's sealed state.
    const state = stateOf(await withForm(admin, { email }));
    for (const args of [{ email: other }, { email, role: "manager" as const }]) {
      const r = await withForm(admin, args, answer({ confirm: true }, state));
      expect(r.result?.isError, JSON.stringify(r)).toBe(true);
      expect(r.result!.content![0]!.text).toMatch(/different action or different details/);
    }
    expect(await stored(email)).toEqual([]);
    expect(await stored(other)).toEqual([]);
  });

  it("6. staff can't invite, not even with a confirmation they got while they were a manager", async () => {
    const person = await signUpAndConnect("Invite Demoted");
    const email = uniqueEmail();
    const token = tokenOf(await twoCall(person, { email }));
    await setRole(person, "member");
    for (const r of [await twoCall(person, { email }), await twoCall(person, { email }, token)]) {
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toMatch(/^Not allowed \(403\): only managers can invite/);
      expect(r.content[0]!.text).not.toMatch(/confirmation_token/);
    }
    expect(await stored(email)).toEqual([]);
  });

  it("7. company B's admin, or another admin of company A, can't use A's confirmation; A still can", async () => {
    const a = await signUpAndConnect("Invite Company A");
    const colleague = await secondAdmin(a);
    const b = await signUpAndConnect("Invite Company B");
    const email = uniqueEmail();
    const token = tokenOf(await twoCall(a, { email }));
    const state = stateOf(await withForm(a, { email }));
    for (const [who, what] of [[b, "company B"], [colleague, "another admin of A"]] as const) {
      const byToken = await twoCall(who, { email }, token);
      expect(byToken.isError, what).toBe(true);
      expect(byToken.content[0]!.text, what).toMatch(/isn't valid for you, or has expired/);
      const byState = await withForm(who, { email }, answer({ confirm: true }, state));
      expect(byState.error, what).toMatchObject({ code: -32602 });
    }
    expect(await stored(email)).toEqual([]); // no invitation in either company
    expect((await twoCall(a, { email }, token)).isError).toBeFalsy();
    expect(await stored(email)).toMatchObject([{ organizationId: a.orgId, inviterId: a.userId }]);
  });
});
