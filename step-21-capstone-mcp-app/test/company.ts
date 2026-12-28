// A company for the inventory tests: a manager and a staff member, signed in for
// real, plus helpers that put rows in as the owner. Each helper makes new codes or
// keys, so a retried test starts clean.
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { type SampleCompany, addSampleCompany } from "../db/seed/sample-companies";
import { type ToolResult, asUser, callConfirmed, callTool } from "./mcp-client";
import { type Connected, connect, postJson, signUpAndConnect, uniqueEmail } from "./oauth";
import { asOwner, ownerLive, ownerRows } from "./owner-db";

export const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");
export const key = () => crypto.randomUUID();
export const code = () => `T-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

/** Calls a tool as someone. `yes` also agrees when it asks for a confirmation. */
export const as = (who: Connected, tool: string, args: Record<string, unknown> = {}) => asUser(who.accessToken, () => callTool(tool, args));
export const yes = (who: Connected, tool: string, args: Record<string, unknown> = {}) => asUser(who.accessToken, () => callConfirmed(tool, args));
export const textOf = (r: ToolResult) => r.content[0]!.text;
/** The result of a call that must succeed. */
export function ok<T = Record<string, unknown>>(r: ToolResult): T {
  expect(r.isError, JSON.stringify(r)).toBeFalsy();
  return r.structuredContent as T;
}
export function refused(r: ToolResult, why: RegExp): void {
  expect(r.isError, JSON.stringify(r)).toBe(true);
  expect(textOf(r)).toMatch(why);
}
/** The confirmation token in an answer that asks first. */
export function tokenOf(r: ToolResult): string {
  const token = textOf(r).match(/confirmation_token: (\S+)/)?.[1];
  expect(token, textOf(r)).toBeDefined();
  return token!;
}

/** A second person in the company, as staff. */
export async function addStaff(company: Connected, name: string): Promise<Connected> {
  const email = uniqueEmail();
  const password = "correct-horse-member";
  expect((await postJson("/api/auth/sign-up/email", { name, email, password })).status).toBe(200);
  await env.DB.prepare("update member set organizationId = ?, role = 'member' where userId = (select id from user where email = ?)").bind(company.orgId, email).run();
  const tokens = await connect(email, password);
  const { id } = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!;
  return { ...tokens, userId: id, orgId: company.orgId, email };
}

export async function newCompany(name: string, sample?: SampleCompany) {
  const manager = await signUpAndConnect(`${name} Manager`);
  const staff = await addStaff(manager, `${name} Staff`);
  if (sample) await fill(manager, sample);
  return { manager, staff, orgId: manager.orgId };
}
export const fill = (who: Connected, sample: SampleCompany) =>
  asOwner(who.orgId, (c) => addSampleCompany((sql, params) => c.query(sql, params), who.orgId, who.userId, sample));

/** A product of its own for one test, counted when `stock` is given. */
export async function addProduct(orgId: string, stock?: number, name = `Thing ${crypto.randomUUID().slice(0, 8)}`): Promise<{ code: string; name: string }> {
  const p = { code: code(), name };
  await asOwner(orgId, async (c) => {
    await c.query("insert into products (org_id, code, name, unit, reorder_level, target_level, created_by) values ($1, $2, $3, 'box', 5, 20, 'test')", [orgId, p.code, name]);
    if (stock !== undefined) await c.query("insert into stock_movements (org_id, product_code, type, change, idempotency_key, recorded_by) values ($1, $2, 'opening', $3, $4, 'test')", [orgId, p.code, stock, key()]);
  });
  return p;
}
export const movements = (orgId: string, product: string) =>
  ownerRows<{ type: string; change: number }>(orgId, "select type, change from stock_movements where org_id = $1 and product_code = $2 order by recorded_at", [orgId, product]);
