// The audit log (src/audit.ts, migration 0001, risk R13).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool } from "./mcp-client";
import { type Connected, connect, postJson, signUpAndConnect, uniqueEmail } from "./oauth";
import { asOwner, ownerLive } from "./owner-db";
import { AUDITOR_ROLE, writeAudit } from "../src/audit";
import { inTenantTransaction } from "../src/db";

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");
const rows = (orgId: string) => asOwner(orgId, async (c) =>
  (await c.query<Record<string, unknown>>("select * from audit_log where org_id = $1 order by at", [orgId])).rows);
const waitFor = async (check: () => Promise<boolean>, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await check()) return; await new Promise((r) => setTimeout(r, 250)); }
};

async function joinAsMember(company: Connected, name: string): Promise<Connected> {
  const email = uniqueEmail(); const password = "correct-horse-member";
  await postJson("/api/auth/sign-up/email", { name, email, password });
  const { id: userId } = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!;
  await env.DB.prepare("delete from member where userId = ?").bind(userId).run();
  await env.DB.prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), company.orgId, userId, new Date().toISOString()).run();
  return { ...(await connect(email, password)), userId, orgId: company.orgId, email };
}

describe.skipIf(!live)("the audit log (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  it("1. every tool call writes one row with only IDs, the action, the outcome and the time: no arguments, names or emails", async () => {
    const a = await signUpAndConnect("Audit Admin");
    await asUser(a.accessToken, () => callTool("get_started"));
    await asUser(a.accessToken, () => callTool("get_audit_log", { outcome: "refused" }));
    await waitFor(async () => (await rows(a.orgId)).length >= 2);
    const r = await rows(a.orgId);
    expect(r.map((x) => x.action)).toEqual(expect.arrayContaining(["get_started", "get_audit_log"]));
    expect(Object.keys(r[0]!).sort()).toEqual(["action", "at", "audit_id", "client_id", "ms", "org_id", "outcome", "request_id", "subject", "user_id"]);
    const text = JSON.stringify(r);
    expect(text).not.toContain(a.email);
    expect(text).not.toContain("refused"); // the argument it was called with
    expect(text).not.toContain("Audit Admin");
  });

  it("2. get_audit_log: a manager sees only their company's rows; only_mine narrows to them; staff are refused", async () => {
    const a = await signUpAndConnect("Audit Reader A");
    const b = await signUpAndConnect("Audit Reader B");
    const m = await joinAsMember(a, "Audit Member");
    await asUser(m.accessToken, () => callTool("get_started"));
    await asUser(b.accessToken, () => callTool("get_started"));
    await waitFor(async () => (await rows(a.orgId)).length >= 1 && (await rows(b.orgId)).length >= 1);
    const seen = await asUser(a.accessToken, () => callTool("get_audit_log", {}));
    expect(seen.isError, JSON.stringify(seen)).toBeFalsy();
    const entries = (seen.structuredContent as { entries: Array<{ user_id: string }> }).entries;
    expect(entries.some((e) => e.user_id === m.userId)).toBe(true);
    expect(entries.some((e) => e.user_id === b.userId)).toBe(false);
    const mine = await asUser(a.accessToken, () => callTool("get_audit_log", { only_mine: true }));
    expect((mine.structuredContent as { entries: Array<{ user_id: string }> }).entries.every((e) => e.user_id === a.userId)).toBe(true);
    const refused = await asUser(m.accessToken, () => callTool("get_audit_log", {}));
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/^Not allowed \(403\)/);
  });

  it("3. no one can change or delete a recent row: the connector can't, and the auditor can delete only rows older than 90 days", async () => {
    const a = await signUpAndConnect("Audit Guard");
    await writeAudit({ orgId: a.orgId, userId: a.userId, action: "get_started", outcome: "ok" });
    for (const sql of ["update audit_log set outcome = 'error'", "delete from audit_log", "insert into audit_log (org_id, user_id, action, outcome) values ($1, 'x', 'get_started', 'ok')"]) {
      await expect(inTenantTransaction(a.orgId, "write", (q) => q(sql.includes("$1") ? sql : `${sql} where org_id = $1`, [a.orgId])), sql).rejects.toThrow(/permission denied/);
    }
    // As the auditor: a recent row can't be deleted (the restrictive policy), and nothing else can be touched.
    const deleted = await inTenantTransaction(a.orgId, "write", async (q) => {
      await q(`set local role ${AUDITOR_ROLE}`);
      return q("delete from audit_log where org_id = $1 returning 1", [a.orgId]);
    });
    expect(deleted).toHaveLength(0);
    for (const sql of ["update audit_log set outcome = 'error' where false", "select count(*) from used_confirmations"]) {
      await expect(inTenantTransaction(a.orgId, "write", async (q) => { await q(`set local role ${AUDITOR_ROLE}`); return q(sql); }), sql).rejects.toThrow(/permission denied/);
    }
    expect(await rows(a.orgId)).toHaveLength(1);
  });

  it("4. retention: writing a row clears this company's rows older than 90 days, and newer ones stay", async () => {
    const a = await signUpAndConnect("Audit Retention");
    await asOwner(a.orgId, (c) => c.query(
      `insert into audit_log (org_id, user_id, action, outcome, at) values ($1, 'u', 'get_started', 'ok', now() - interval '91 days'), ($1, 'u', 'get_started', 'ok', now() - interval '89 days')`, [a.orgId]));
    await writeAudit({ orgId: a.orgId, userId: a.userId, action: "get_started", outcome: "ok" });
    expect(await rows(a.orgId)).toHaveLength(2);
  });
});
