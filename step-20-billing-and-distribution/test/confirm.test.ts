// Step 16, prompt 4 (risk R2): confirmations for destructive tools (src/confirm.ts).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { decodeJwt } from "jose";
import { z } from "zod";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, modernRaw } from "./mcp-client";
import { type Connected, connect, postJson, signUpAndConnect, uniqueEmail } from "./oauth";
import { CONFIRM_FIELDS, TYPED_SCHEMA, YES_NO_SCHEMA, argsHash, bindOf, confirmFields, type ConfirmPayload } from "../src/confirm";

const ELICIT = { elicitation: {} };
const KEY = (env as { REQUEST_STATE_SECRET: string }).REQUEST_STATE_SECRET;
const live = /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");
const SETTINGS = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 };

describe("confirmation building blocks (offline)", () => {
  it("1. the arguments' hash ignores key order and the fallback's own fields", async () => {
    const a = await argsHash({ email: "x@example.com", currency: "PKR" });
    expect(await argsHash({ currency: "PKR", email: "x@example.com" })).toBe(a);
    expect(await argsHash({ email: "x@example.com", currency: "PKR", confirmation_token: "t", confirm_text: "c" })).toBe(a);
    expect(await argsHash({ email: "y@example.com", currency: "PKR" })).not.toBe(a);
    expect([...CONFIRM_FIELDS]).toEqual(["confirmation_token", "confirm_text"]);
  });

  it("2. the forms ask only for confirm or confirm_text: never a password, token, card or other secret; the fallback's fields say who must agree", () => {
    // 0.12.1: ChatGPT took "the person" to be the one invited.
    for (const field of Object.values(confirmFields)) {
      expect(field.description).toContain("the user of this chat: the person who is signed in and making this request");
      expect(field.description).toContain("It is not the person named in the request, and no one else needs to agree.");
    }
    for (const schema of [YES_NO_SCHEMA, TYPED_SCHEMA]) {
      const json = z.toJSONSchema(schema) as { properties: Record<string, unknown> };
      expect(Object.keys(json.properties).every((k) => k === "confirm" || k === "confirm_text")).toBe(true);
      expect(JSON.stringify(json)).not.toMatch(/passw|token|card|cvv|iban|account number|payment|secret|api.?key|otp/i);
    }
  });

  it("3. the binding is the verified company, user and client, and a seal under one binding fails under another", async () => {
    const ctxOf = (orgId: string, userId: string) => ({ http: { authInfo: { extra: { tenant: { orgId, userId, clientId: "c" } } } } }) as never;
    expect(bindOf(ctxOf("A", "u1"))).toBe(JSON.stringify(["confirm", "A", "u1", "c"]));
    const codec = createRequestStateCodec<ConfirmPayload>({ key: KEY, ttlSeconds: 300, bind: bindOf });
    const sealed = await codec.mint({ v: 1, tool: "t", argsHash: "h", summary: "s", nonce: "n" }, ctxOf("A", "u1"));
    await expect(codec.verify(sealed, ctxOf("A", "u1"))).resolves.toMatchObject({ tool: "t" });
    await expect(codec.verify(sealed, ctxOf("A", "u2"))).rejects.toThrow();
    await expect(codec.verify(sealed, ctxOf("B", "u1"))).rejects.toThrow();
    await expect(codec.verify(sealed.slice(0, -2) + (sealed.endsWith("AA") ? "BB" : "AA"), ctxOf("A", "u1"))).rejects.toThrow();
  });

  it("3b. no tenant on the request: binding fails closed, so nothing is sealed or accepted (step 17, rule 4)", async () => {
    const none = { http: { authInfo: { extra: {} } } } as never;
    expect(() => bindOf(none)).toThrow(/No tenant context/);
    expect(() => bindOf({} as never)).toThrow(/No tenant context/);
    const codec = createRequestStateCodec<ConfirmPayload>({ key: KEY, ttlSeconds: 300, bind: bindOf });
    await expect(codec.mint({ v: 1, tool: "t", argsHash: "h", summary: "s", nonce: "n" }, none)).rejects.toThrow();
  });
});

// A second person in an existing company (as in isolation.test.ts), with the role chosen.
async function join(company: Connected, name: string, role: "admin" | "member"): Promise<Connected> {
  const email = uniqueEmail();
  const password = "correct-horse-member";
  await postJson("/api/auth/sign-up/email", { name, email, password });
  const { id: userId } = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!;
  await env.DB.prepare("delete from member where userId = ?").bind(userId).run();
  await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), company.orgId, userId, role, new Date().toISOString()).run();
  return { ...(await connect(email, password)), userId, orgId: company.orgId, email };
}
const isMember = async (c: Connected) =>
  !!(await env.DB.prepare("select 1 from member where userId = ? and organizationId = ?").bind(c.userId, c.orgId).first());

type Body = { result?: { resultType?: string; requestState?: string; inputRequests?: Record<string, { method: string; params: { mode?: string; message: string; requestedSchema: { properties: Record<string, unknown> } } }>; isError?: boolean; content?: Array<{ text: string }> }; error?: { code: number; message: string } };
const call = async (who: Connected, name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}, caps: Record<string, unknown> = ELICIT) =>
  (await asUser(who.accessToken, () => modernRaw(7, "tools/call", { name, arguments: args, ...extra }, caps))).body as Body;
const answer = (content: Record<string, unknown>, requestState?: string, action = "accept") =>
  ({ inputResponses: { confirm: { action, content } }, ...(requestState ? { requestState } : {}) });

describe.skipIf(!live)("confirmations through /mcp (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  it("4. elicitation, typed: remove_member asks the PERSON to type the email; the right email removes them", async () => {
    const admin = await signUpAndConnect("Confirm Admin");
    const m = await join(admin, "To Remove", "member");
    const first = await call(admin, "remove_member", { email: m.email });
    expect(first.result?.resultType).toBe("input_required");
    const req = first.result!.inputRequests!.confirm!;
    expect(req.method).toBe("elicitation/create");
    expect(req.params.message).toContain(m.email);
    expect(Object.keys(req.params.requestedSchema.properties)).toEqual(["confirm_text"]);
    expect(await isMember(m)).toBe(true); // nothing happened yet
    const done = await call(admin, "remove_member", { email: m.email }, answer({ confirm_text: m.email.toUpperCase() }, first.result!.requestState));
    expect(done.result?.isError, JSON.stringify(done)).toBeFalsy();
    expect(await isMember(m)).toBe(false);
  });

  it("5. elicitation, typed: a wrong email, a decline and a missing state each change nothing", async () => {
    const admin = await signUpAndConnect("Confirm Admin 2");
    const m = await join(admin, "Stays", "member");
    const first = await call(admin, "remove_member", { email: m.email });
    const state = first.result!.requestState!;
    for (const extra of [
      answer({ confirm_text: "someone@else.example" }, state),
      answer({}, state, "decline"),
      answer({ confirm_text: m.email }), // no requestState
    ]) {
      const r = await call(admin, "remove_member", { email: m.email }, extra);
      expect(r.result?.isError, JSON.stringify(r)).toBe(true);
      expect(r.result!.content![0]!.text).toMatch(/nothing was changed/i);
    }
    expect(await isMember(m)).toBe(true);
  });

  it("6. single use: the same state, by the same user, works once and is refused the second time", async () => {
    const admin = await signUpAndConnect("Confirm Replay");
    const first = await call(admin, "update_company_settings", SETTINGS);
    const state = first.result!.requestState!;
    const once = await call(admin, "update_company_settings", SETTINGS, answer({ confirm: true }, state));
    expect(once.result?.isError, JSON.stringify(once)).toBeFalsy();
    const twice = await call(admin, "update_company_settings", SETTINGS, answer({ confirm: true }, state));
    expect(twice.result?.isError).toBe(true);
    expect(twice.result!.content![0]!.text).toMatch(/already used/);
  });

  it("7. a changed state, another admin of the same company, and a user of another company are refused with -32602", async () => {
    const admin = await signUpAndConnect("Confirm Owner");
    const other = await join(admin, "Other Admin", "admin");
    const outsider = await signUpAndConnect("Other Company");
    const first = await call(admin, "update_company_settings", SETTINGS);
    const state = first.result!.requestState!;
    const tampered = state.slice(0, -3) + (state.endsWith("AAA") ? "BBB" : "AAA");
    for (const [who, s, what] of [[admin, tampered, "tampered"], [other, state, "same company, other admin"], [outsider, state, "other company"]] as const) {
      const r = await call(who, "update_company_settings", SETTINGS, answer({ confirm: true }, s));
      expect(r.error, what).toMatchObject({ code: -32602 });
      expect(r.error!.message, what).toMatch(/requestState/);
    }
    // The real owner can still use it: nothing above spent it.
    const ok = await call(admin, "update_company_settings", SETTINGS, answer({ confirm: true }, state));
    expect(ok.result?.isError, JSON.stringify(ok)).toBeFalsy();
  });

  it("8. an expired state (same key and binding, a 1-second life) is refused with -32602", async () => {
    const admin = await signUpAndConnect("Confirm Expiry");
    const claims = decodeJwt(admin.accessToken) as { client_id?: string; azp?: string };
    const ctx = { http: { authInfo: { extra: { tenant: { orgId: admin.orgId, userId: admin.userId, clientId: claims.client_id ?? claims.azp } } } } } as never;
    const short = createRequestStateCodec<ConfirmPayload>({ key: KEY, ttlSeconds: 1, bind: bindOf });
    const state = await short.mint({ v: 1, tool: "update_company_settings", argsHash: await argsHash(SETTINGS), summary: "s", nonce: crypto.randomUUID() }, ctx);
    await new Promise((r) => setTimeout(r, 2_100));
    const r = await call(admin, "update_company_settings", SETTINGS, answer({ confirm: true }, state));
    expect(r.error).toMatchObject({ code: -32602 });
  });

  it("9. a confirmation for other arguments, or another tool, is refused and changes nothing", async () => {
    const admin = await signUpAndConnect("Confirm Args");
    const keep = await join(admin, "Keep", "member");
    const go = await join(admin, "Go", "member");
    const forGo = (await call(admin, "remove_member", { email: go.email })).result!.requestState!;
    const swapped = await call(admin, "remove_member", { email: keep.email }, answer({ confirm_text: keep.email }, forGo));
    expect(swapped.result?.isError).toBe(true);
    expect(swapped.result!.content![0]!.text).toMatch(/different action or different details/);
    const settingsState = (await call(admin, "update_company_settings", SETTINGS)).result!.requestState!;
    const otherTool = await call(admin, "remove_member", { email: keep.email }, answer({ confirm_text: keep.email }, settingsState));
    expect(otherTool.result?.isError).toBe(true);
    expect(await isMember(keep)).toBe(true);
    expect(await isMember(go)).toBe(true);
  });

  it("10. fallback (no elicitation): the first call returns a token; only a second call with it (and the typed text) acts, once", async () => {
    const admin = await signUpAndConnect("Fallback Admin");
    const m = await join(admin, "Fallback Member", "member");
    const first = await asUser(admin.accessToken, () => callTool("remove_member", { email: m.email }));
    expect(first.isError).toBe(true);
    const text = first.content[0]!.text;
    expect(text).toMatch(/Nothing was changed yet/);
    expect(text).toContain("the user of this chat: the person who is signed in and making this request"); // typed confirmations
    expect(text).toContain("It is not the person named in the request, and no one else needs to agree.");
    const token = text.match(/confirmation_token: (\S+)/)![1]!;
    expect(await isMember(m)).toBe(true);
    const wrong = await asUser(admin.accessToken, () => callTool("remove_member", { email: m.email, confirmation_token: token, confirm_text: "nope" }));
    expect(wrong.isError).toBe(true);
    const ok = await asUser(admin.accessToken, () => callTool("remove_member", { email: m.email, confirmation_token: token, confirm_text: m.email }));
    expect(ok.isError, JSON.stringify(ok)).toBeFalsy();
    expect(await isMember(m)).toBe(false);
    const again = await asUser(admin.accessToken, () => callTool("remove_member", { email: m.email, confirmation_token: token, confirm_text: m.email }));
    expect(again.isError).toBe(true);
  });

  it("11. fallback: a token used by another admin, another company, or for another tool is refused", async () => {
    const admin = await signUpAndConnect("Fallback Owner");
    const other = await join(admin, "Fallback Other", "admin");
    const outsider = await signUpAndConnect("Fallback Outsider");
    const first = await asUser(admin.accessToken, () => callTool("update_company_settings", SETTINGS));
    const token = first.content[0]!.text.match(/confirmation_token: (\S+)/)![1]!;
    for (const who of [other, outsider]) {
      const r = await asUser(who.accessToken, () => callTool("update_company_settings", { ...SETTINGS, confirmation_token: token }));
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toMatch(/isn't valid for you, or has expired/);
    }
    const draftClear = await asUser(admin.accessToken, () => callTool("bulk_import_orders", { csv: "order_date,customer_id,product_id,quantity\n2026-01-01,C001,P001,1", confirmation_token: token }));
    expect(draftClear.isError).toBe(true);
    expect(draftClear.content[0]!.text).toMatch(/different action or different details/);
  });

  it("12. cross-company: company A's confirmation (state or token), replayed by company B's admin, is refused and changes nothing in either company", async () => {
    const a = await signUpAndConnect("Replay Company A");
    const aMember = await join(a, "A's Member", "member");
    const b = await signUpAndConnect("Replay Company B");
    const bMember = await join(b, "B's Member", "member");
    const members = async (orgId: string) =>
      (await env.DB.prepare("select count(*) as n from member where organizationId = ?").bind(orgId).first<{ n: number }>())!.n;
    const before = { a: await members(a.orgId), b: await members(b.orgId) };

    // Elicitation: A's sealed requestState for removing A's member...
    const state = (await call(a, "remove_member", { email: aMember.email })).result!.requestState!;
    // ...replayed by B, for A's member and for B's own member: the SDK refuses both before any handler runs.
    for (const target of [aMember.email, bMember.email]) {
      const r = await call(b, "remove_member", { email: target }, answer({ confirm_text: target }, state));
      expect(r.error, target).toMatchObject({ code: -32602 });
    }
    // The fallback: A's token, replayed by B the same two ways.
    const token = (await asUser(a.accessToken, () => callTool("remove_member", { email: aMember.email }))).content[0]!.text.match(/confirmation_token: (\S+)/)![1]!;
    for (const target of [aMember.email, bMember.email]) {
      const r = await asUser(b.accessToken, () => callTool("remove_member", { email: target, confirmation_token: token, confirm_text: target }));
      expect(r.isError, target).toBe(true);
      expect(r.content[0]!.text, target).toMatch(/isn't valid for you, or has expired/);
    }
    // Nothing changed in either company.
    expect(await isMember(aMember)).toBe(true);
    expect(await isMember(bMember)).toBe(true);
    expect({ a: await members(a.orgId), b: await members(b.orgId) }).toEqual(before);
    // And A's own state and token were never spent by those attempts: A can still use them, once each.
    const ok = await call(a, "remove_member", { email: aMember.email }, answer({ confirm_text: aMember.email }, state));
    expect(ok.result?.isError, JSON.stringify(ok)).toBeFalsy();
    expect(await isMember(aMember)).toBe(false);
    expect(await members(b.orgId)).toBe(before.b);
  });
});
