// Only admins see who is in the company, and never another company's people.
// Tested with real tokens for different people, through /mcp.
//
// Why these tests: a cross-user or cross-company leak fails a step outright.
// A member asks for the admin-only tool and gets a clear "not allowed", while
// the admin gets the list. (Sales data isolation between companies is tested
// in sales-tools.test.ts and sales-queries.test.ts.)

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { asUser, callTool } from "./mcp-client";
import { type Connected, connect, postJson, signUpAndConnect, uniqueEmail } from "./oauth";

// A second person in an EXISTING company, as a plain member: sign up (which
// makes a personal company), move their membership into the other company,
// then connect, so their token is for that company.
async function joinAsMember(company: Connected, name: string): Promise<Connected> {
  const email = uniqueEmail();
  const password = "correct-horse-member";
  await postJson("/api/auth/sign-up/email", { name, email, password });
  const { id: userId } = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!;
  await env.DB.prepare("delete from member where userId = ?").bind(userId).run();
  await env.DB
    .prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), company.orgId, userId, new Date().toISOString())
    .run();
  const tokens = await connect(email, password);
  return { ...tokens, userId, orgId: company.orgId, email };
}

describe("list_company_members is admin-only", () => {
  it("lets an admin list everyone in their own company", async () => {
    const admin = await signUpAndConnect("Ayesha");
    const member = await joinAsMember(admin, "Hina");
    const result = await asUser(admin.accessToken, () => callTool("list_company_members"));
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      truncated: false,
      members: [
        expect.objectContaining({ userId: admin.userId, name: "Ayesha", role: "admin" }),
        expect.objectContaining({ userId: member.userId, name: "Hina", email: member.email, role: "member" }),
      ],
    });
  });

  it("refuses a member with a clear 403-style error and lists nothing", async () => {
    const admin = await signUpAndConnect("Ayesha");
    const member = await joinAsMember(admin, "Hina");
    const result = await asUser(member.accessToken, () => callTool("list_company_members"));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/^Not allowed \(403\): only company admins/);
    expect(result.content[0]!.text).not.toContain(admin.email);
    expect(result.structuredContent).toBeUndefined();
  });

  it("never shows another company's people", async () => {
    const mine = await signUpAndConnect("Ayesha");
    const theirs = await signUpAndConnect("Bilal");
    const result = await asUser(mine.accessToken, () => callTool("list_company_members"));
    expect(JSON.stringify(result)).not.toContain(theirs.email);
  });
});
