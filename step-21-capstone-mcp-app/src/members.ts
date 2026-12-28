// A company's members, read from Better Auth's tables in D1.
//
// Plan (why it is shaped this way):
// 1. The company is always the CALLER's company (tenant.orgId, from the token),
//    never one named in a tool argument, so an admin of one company can't list
//    another company's people.
// 2. Only what an admin needs to see: name, email, role and when they joined.
//    Never password hashes, sessions or tokens, which live in other tables.
// 3. A fixed upper limit keeps the result small enough for a model's context.
//    Real paging comes with real company sizes; a personal company has one person.

import { env } from "cloudflare:workers";

export const MEMBERS_LIMIT = 100;

export interface CompanyMember {
  userId: string;
  name: string;
  email: string;
  role: string;
  joinedAt: string; // ISO 8601
}

export async function listCompanyMembers(orgId: string): Promise<{ members: CompanyMember[]; truncated: boolean }> {
  // One row more than we show, to know whether there are more.
  const { results } = await env.DB
    .prepare(
      `select u.id as userId, u.name as name, u.email as email, m.role as role, m.createdAt as joinedAt
         from member m join user u on u.id = m.userId
        where m.organizationId = ?
        order by m.createdAt
        limit ?`,
    )
    .bind(orgId, MEMBERS_LIMIT + 1)
    .all<{ userId: string; name: string; email: string; role: string; joinedAt: string | number }>();

  const members = results.slice(0, MEMBERS_LIMIT).map((row) => ({
    ...row,
    // Better Auth stores dates as text or epoch numbers depending on the path;
    // always hand the model one format.
    joinedAt: new Date(row.joinedAt).toISOString(),
  }));
  return { members, truncated: results.length > MEMBERS_LIMIT };
}

/**
 * Names for user IDs that came from the caller's own company's rows ("recorded by
 * Ali"). Someone who has since left still has a name; an unknown ID gets a plain word.
 */
export async function peopleNames(ids: ReadonlyArray<string | null>): Promise<(id: string | null) => string> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))].slice(0, 90); // D1 allows 100 values a query
  if (wanted.length === 0) return () => "someone";
  try {
    const { results } = await env.DB.prepare(`select id, name from user where id in (${wanted.map(() => "?").join(", ")})`).bind(...wanted).all<{ id: string; name: string }>();
    return (id) => results.find((r) => r.id === id)?.name ?? "someone who has left";
  } catch {
    // A missing name must never make a saved change look like a failed one.
    return () => "a colleague";
  }
}
