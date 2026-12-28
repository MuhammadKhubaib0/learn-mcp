// A manager's invitations and removals, and accepting an invitation (D1).
//
// Plan (why it works this way):
// 1. Better Auth's organization plugin has endpoints for this, but its
//    invitations can be accepted by anyone signed in with the right email, with
//    no secret and no single use. Ours can't (NOTES.md, rule 4), so auth.ts turns
//    the plugin's endpoints off and these functions write the same tables:
//    - the company is ALWAYS tenant.orgId, from the verified token;
//    - the caller must be a manager THERE, by the role read for this request
//      (server.ts checks it before calling anything here);
//    - people are named by email, and looked up inside the caller's own company.
// 2. An invitation is a link with a random secret after "#". Browsers never send
//    that part with a page request, so it can't reach a request log. The database
//    holds only its SHA-256. This server sends no mail: the manager passes the
//    link on.
// 3. The link lasts 24 hours and works once, for exactly the invited email.
//    Inviting the same email again cancels the old link. Accepting adds the member
//    and marks the invitation used in ONE D1 batch (a transaction), so two
//    requests at once can't both use it.
// 4. The manager who invited must still be a manager when the link is used: a
//    removed or demoted manager's open links stop working.
// 5. Removing someone deletes their member row. Their token still verifies, but
//    resolveTenant reads the member table on every request, so their very next
//    call gets 403.
// 6. Guard rails: a manager can't remove themselves, and the last manager can't be
//    removed, so a company never ends up with nobody who can manage it.

import { env } from "cloudflare:workers";
import type { Role, TenantContext } from "./tenant";

export const INVITATION_HOURS = 24;

const normalEmail = (email: string) => email.trim().toLowerCase();

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function memberByEmail(orgId: string, email: string) {
  return env.DB
    .prepare(
      `select m.id as memberId, m.role as role, u.id as userId, u.name as name
         from member m join user u on u.id = m.userId
        where m.organizationId = ? and u.email = ?`,
    )
    .bind(orgId, email)
    .first<{ memberId: string; role: string; userId: string; name: string }>();
}

/**
 * What inviting this email would do, read only: the tool puts it in the question
 * the person confirms, before inviteMember writes anything.
 */
export async function previewInvite(tenant: TenantContext, emailInput: string): Promise<{ kind: "already_member" | "new"; email: string } | { kind: "pending"; email: string; role: Role }> {
  const email = normalEmail(emailInput);
  if (await memberByEmail(tenant.orgId, email)) return { kind: "already_member", email };
  const pending = await env.DB
    .prepare("select role from invitation where organizationId = ? and email = ? and status = 'pending' and expiresAt > ?")
    .bind(tenant.orgId, email, new Date().toISOString())
    .first<{ role: Role }>();
  return pending ? { kind: "pending", email, role: pending.role } : { kind: "new", email };
}

export type InviteResult =
  | { kind: "already_member"; email: string }
  | { kind: "invited"; invitationId: string; secret: string; email: string; expiresAt: string };

/**
 * Invites an email into the CALLER's company. Any earlier open invitation for
 * that email is cancelled in the same transaction. The secret is returned once
 * and never stored. The role check and the confirmation are server.ts's job.
 */
export async function inviteMember(tenant: TenantContext, emailInput: string, role: Role): Promise<InviteResult> {
  const email = normalEmail(emailInput);
  if (await memberByEmail(tenant.orgId, email)) return { kind: "already_member", email };

  const invitationId = crypto.randomUUID();
  // 32 random bytes, in the letters that need no escaping in a link.
  const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITATION_HOURS * 3600_000).toISOString();
  await env.DB.batch([
    env.DB.prepare("update invitation set status = 'canceled' where organizationId = ? and email = ? and status = 'pending'").bind(tenant.orgId, email),
    env.DB
      .prepare(
        `insert into invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId, secretHash)
         values (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      )
      .bind(invitationId, tenant.orgId, email, role, expiresAt, now.toISOString(), tenant.userId, await sha256(secret)),
  ]);
  return { kind: "invited", invitationId, secret, email, expiresAt };
}

/**
 * Uses an invitation for the signed-in person. null for every reason it can't be
 * used (unknown, expired, used, replaced, another email, the inviter is no longer
 * a manager): the page gives one answer, so it reveals nothing about the others.
 */
export async function acceptInvitation(user: { id: string; email: string }, secret: string): Promise<{ invitationId: string; orgId: string; role: Role; company: string } | null> {
  const now = new Date().toISOString();
  // The same conditions for both statements. ?1 hash, ?2 now, ?3 email.
  const usable = `i.secretHash = ?1 and i.status = 'pending' and i.expiresAt > ?2 and i.email = ?3
    and exists (select 1 from member a where a.organizationId = i.organizationId and a.userId = i.inviterId and a.role = 'admin')`;
  const values = [await sha256(secret), now, normalEmail(user.email)];
  const [, used] = await env.DB.batch<{ id: string; organizationId: string; role: Role }>([
    env.DB
      .prepare(
        `insert into member (id, organizationId, userId, role, createdAt)
         select ?4, i.organizationId, ?5, i.role, ?2 from invitation i
          where ${usable} and not exists (select 1 from member m where m.organizationId = i.organizationId and m.userId = ?5)`,
      )
      .bind(...values, crypto.randomUUID(), user.id),
    env.DB
      .prepare(`update invitation as i set status = 'accepted' where ${usable} returning id, organizationId, role`)
      .bind(...values),
  ]);
  const row = used?.results[0];
  if (!row) return null;
  const company = await env.DB.prepare("select name from organization where id = ?").bind(row.organizationId).first<{ name: string }>();
  return { invitationId: row.id, orgId: row.organizationId, role: row.role, company: company?.name ?? "the company" };
}

export type RemoveResult =
  | { kind: "removed"; email: string; name: string; role: Role }
  | { kind: "not_member"; email: string }
  | { kind: "self" }
  | { kind: "last_admin"; email: string };

/** Removes a person (by email) from the CALLER's company. The role check is server.ts's job. */
export async function removeMember(tenant: TenantContext, emailInput: string): Promise<RemoveResult> {
  const email = normalEmail(emailInput);
  const found = await memberByEmail(tenant.orgId, email);
  if (!found) return { kind: "not_member", email };
  if (found.userId === tenant.userId) return { kind: "self" };
  // One statement, so two removals at once can't take out the last two managers.
  const { meta } = await env.DB
    .prepare(
      `delete from member where id = ?1 and organizationId = ?2
         and (role <> 'admin' or (select count(*) from member where organizationId = ?2 and role = 'admin') > 1)`,
    )
    .bind(found.memberId, tenant.orgId)
    .run();
  if (meta.changes === 0) return { kind: "last_admin", email };
  return { kind: "removed", email, name: found.name, role: found.role as Role };
}
