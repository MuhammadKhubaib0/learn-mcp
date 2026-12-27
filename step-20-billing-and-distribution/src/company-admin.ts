// The caller's companies, and an admin's invitations and removals, written
// through Better Auth's database adapter (D1).
//
// Plan (why it works this way):
// 1. Better Auth's organization plugin has endpoints for all of this, but they
//    expect a signed-in BROWSER session (a cookie). An MCP tool call carries
//    the connector's OAuth access token instead, so the tools can't call them.
//    So these functions write the same tables through the same adapter the
//    plugin uses, and do the plugin's checks themselves:
//    - the company is ALWAYS tenant.orgId, from the verified token;
//    - the caller must be an admin THERE, by the role read for this request
//      (server.ts checks it before calling anything here);
//    - nobody is ever named by an ID from the model: people are named by
//      email, and looked up inside the caller's own company.
// 2. An invitation is a row, not an email: this server sends no mail. The tool
//    returns a link for the admin to send themselves, and the invitee accepts
//    on /accept-invitation, signed in, where Better Auth's own endpoint checks
//    that their VERIFIED email matches the invitation (TENANCY.md, "limits").
// 3. Removing someone deletes their member row. Their token still verifies,
//    but resolveTenant reads the member table on every request, so their very
//    next call gets 403. Nothing else needs revoking for the company's data.
// 4. Guard rails: an admin can't remove themselves, and the last admin can't
//    be removed, so a company never ends up with nobody who can manage it.

import { auth } from "./auth";
import type { Role, TenantContext } from "./tenant";

export const INVITATION_HOURS = 48; // Better Auth's own default lifetime

const normalEmail = (email: string) => email.trim().toLowerCase();

async function adapter() {
  return (await auth.$context).adapter;
}

export interface MyCompany {
  companyId: string;
  name: string;
  role: string;
  current: boolean;
}

/** Every company the caller belongs to, the token's company marked current. */
export async function listMyCompanies(tenant: Pick<TenantContext, "orgId" | "userId">): Promise<MyCompany[]> {
  const db = await adapter();
  // Only the caller's own memberships: the userId is from the verified token.
  const memberships = await db.findMany<{ organizationId: string; role: string; createdAt: Date }>({
    model: "member",
    where: [{ field: "userId", value: tenant.userId }],
    sortBy: { field: "createdAt", direction: "asc" },
    limit: 100,
  });
  if (memberships.length === 0) return [];
  const orgs = await db.findMany<{ id: string; name: string }>({
    model: "organization",
    where: [{ field: "id", operator: "in", value: memberships.map((m) => m.organizationId) }],
  });
  const names = new Map(orgs.map((o) => [o.id, o.name]));
  return memberships.map((m) => ({
    companyId: m.organizationId,
    name: names.get(m.organizationId) ?? "(unnamed company)",
    role: m.role,
    current: m.organizationId === tenant.orgId,
  }));
}

async function memberByEmail(orgId: string, email: string) {
  const db = await adapter();
  const user = await db.findOne<{ id: string; name: string; email: string }>({ model: "user", where: [{ field: "email", value: normalEmail(email) }] });
  if (!user) return null;
  const member = await db.findOne<{ id: string; role: string }>({
    model: "member",
    where: [{ field: "userId", value: user.id }, { field: "organizationId", value: orgId }],
  });
  return member ? { user, member } : null;
}

/** The invitation for this email in the caller's company that can still be accepted, if any. */
async function pendingInvitation(orgId: string, email: string) {
  const db = await adapter();
  return (await db.findMany<{ id: string; role: string; expiresAt: Date }>({
    model: "invitation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
  })).find((i) => new Date(i.expiresAt) > new Date());
}

/**
 * What inviting this email would do, read only (step 18): the tool puts it in
 * the question the person confirms, before inviteMember writes anything.
 */
export async function previewInvite(tenant: TenantContext, emailInput: string): Promise<{ kind: "already_member"; email: string } | { kind: "new"; email: string } | { kind: "pending"; email: string; role: string }> {
  const email = normalEmail(emailInput);
  if (await memberByEmail(tenant.orgId, email)) return { kind: "already_member", email };
  const pending = await pendingInvitation(tenant.orgId, email);
  return pending ? { kind: "pending", email, role: pending.role } : { kind: "new", email };
}

export type InviteResult =
  | { kind: "already_member"; email: string }
  | { kind: "invited"; invitationId: string; email: string; role: Role; expiresAt: string; renewed: boolean };

/**
 * Invites an email into the CALLER's company, or renews the pending invitation
 * for that email (same link, new role and expiry), so a repeat doesn't pile up
 * invitations. The admin check and the person's confirmation are the caller's
 * job (server.ts).
 */
export async function inviteMember(tenant: TenantContext, emailInput: string, role: Role): Promise<InviteResult> {
  const email = normalEmail(emailInput);
  if (await memberByEmail(tenant.orgId, email)) return { kind: "already_member", email };

  const db = await adapter();
  const expiresAt = new Date(Date.now() + INVITATION_HOURS * 3600_000);
  const pending = await pendingInvitation(tenant.orgId, email);

  if (pending) {
    await db.update({
      model: "invitation",
      where: [{ field: "id", value: pending.id }, { field: "organizationId", value: tenant.orgId }],
      update: { role, expiresAt, inviterId: tenant.userId },
    });
    return { kind: "invited", invitationId: pending.id, email, role, expiresAt: expiresAt.toISOString(), renewed: true };
  }

  const created = await db.create<Record<string, unknown>, { id: string }>({
    model: "invitation",
    data: {
      organizationId: tenant.orgId, // the caller's company, from the token
      email,
      role,
      status: "pending",
      expiresAt,
      createdAt: new Date(),
      inviterId: tenant.userId,
    },
  });
  return { kind: "invited", invitationId: created.id, email, role, expiresAt: expiresAt.toISOString(), renewed: false };
}

export type RemoveResult =
  | { kind: "removed"; email: string; name: string; role: string }
  | { kind: "not_member"; email: string }
  | { kind: "self" }
  | { kind: "last_admin"; email: string };

/** Removes a person (by email) from the CALLER's company. Admin check is the caller's job. */
export async function removeMember(tenant: TenantContext, emailInput: string): Promise<RemoveResult> {
  const email = normalEmail(emailInput);
  const found = await memberByEmail(tenant.orgId, email);
  if (!found) return { kind: "not_member", email };
  if (found.user.id === tenant.userId) return { kind: "self" };

  const db = await adapter();
  if (found.member.role === "admin") {
    const admins = await db.count({ model: "member", where: [{ field: "organizationId", value: tenant.orgId }, { field: "role", value: "admin" }] });
    // The caller is an admin too, so this only bites if roles changed mid-call;
    // it stays as the rule's last line of defence.
    if (admins <= 1) return { kind: "last_admin", email };
  }
  // Both conditions: the member row's id AND the caller's company.
  await db.delete({ model: "member", where: [{ field: "id", value: found.member.id }, { field: "organizationId", value: tenant.orgId }] });
  return { kind: "removed", email, name: found.user.name, role: found.member.role };
}
