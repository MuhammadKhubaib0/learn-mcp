// Each person sees only their own notes, and only admins see who is in the
// company. Tested with real tokens for different people, through /mcp.
//
// Why these tests: a cross-user or cross-company leak fails a step outright.
// So every path to a note is tried as the WRONG person: list, get, delete, the
// resource list and resource read. Then the role check: a member asks for the
// admin-only tool and gets a clear "not allowed", while the admin gets the list.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { asUser, callTool, modernCall, savedNoteId } from "./mcp-client";
import { type Connected, connect, postJson, signUpAndConnect, uniqueEmail } from "./oauth";

type Rpc = { result?: Record<string, unknown>; error?: { code: number; message: string } };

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

async function aNoteBy(person: Connected): Promise<string> {
  return asUser(person.accessToken, async () =>
    savedNoteId(await callTool("create_note", { account: "Karachi Foods", body: "Private: discount 12% agreed.", kind: "call" })));
}

describe("notes are per user", () => {
  it("stores notes under org:<orgId>:user:<userId>:note:<noteId>", async () => {
    const ali = await signUpAndConnect("Ali");
    const id = await aNoteBy(ali);
    const { keys } = await env.NOTES.list({ prefix: `org:${ali.orgId}:user:${ali.userId}:note:` });
    expect(keys.map((k) => k.name)).toEqual([`org:${ali.orgId}:user:${ali.userId}:note:${id}`]);
  });

  for (const [label, makeOther] of [
    ["another company", async () => signUpAndConnect("Bilal")],
    ["the same company", async (owner: Connected) => joinAsMember(owner, "Hina")],
  ] as const) {
    it(`a user in ${label} can't list, read, delete or open another user's note`, async () => {
      const owner = await signUpAndConnect("Ayesha");
      const other = await makeOther(owner);
      expect(other.userId).not.toBe(owner.userId);
      const id = await aNoteBy(owner);

      await asUser(other.accessToken, async () => {
        const list = await callTool("list_notes");
        expect(JSON.stringify(list)).not.toContain(id);

        const read = await callTool("get_note", { id });
        expect(read.isError).toBe(true);
        expect(read.content[0]!.text).toContain(`No note with ID ${id}`);

        const removed = await callTool("delete_note", { id });
        expect(removed.isError).toBe(true);
        expect(removed.content[0]!.text).toContain("Nothing was deleted");

        const resources = (await modernCall(2, "resources/list")) as Rpc;
        expect(JSON.stringify(resources.result)).not.toContain(id);

        const resource = (await modernCall(3, "resources/read", { uri: `note://${id}` })) as Rpc;
        expect(resource.error?.code).toBe(-32602);
      });

      // The owner's note is untouched.
      const mine = await asUser(owner.accessToken, () => callTool("get_note", { id }));
      expect(mine.isError).toBeFalsy();
      expect(mine.structuredContent).toMatchObject({ note: { id, body: "Private: discount 12% agreed." } });
    });
  }

  it("marks note resources private, so no shared cache serves them to someone else", async () => {
    const ali = await signUpAndConnect("Ali");
    const id = await aNoteBy(ali);
    await asUser(ali.accessToken, async () => {
      const list = (await modernCall(1, "resources/list")) as Rpc;
      expect(list.result).toMatchObject({ cacheScope: "private", ttlMs: 0 });
      const read = (await modernCall(2, "resources/read", { uri: `note://${id}` })) as Rpc;
      expect(read.result).toMatchObject({ cacheScope: "private", ttlMs: 0 });
    });
  });
});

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
