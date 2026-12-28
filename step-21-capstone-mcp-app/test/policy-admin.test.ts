// add_policy_document through /mcp, with real tokens (test embedder).
//
// Why these tests:
// - Admins only: a member gets "Not allowed (403)" and nothing is written.
// - Clear errors for a too-large or badly formed document, and nothing written.
// - Replace, not append: a second version deletes the first version's rules,
//   and search no longer finds them.
// - Only the caller's company: using another company's document_id creates the
//   caller's OWN document and leaves the other company's untouched.
//
// The live part writes to your DEV branch only and deletes its rows afterwards.

import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asUser, callTool, callConfirmed } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";
import { asOwner } from "./owner-db";
import { deletePolicies, loadPolicy } from "./search-fixtures";

const live = !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE && /^postgres(ql)?:\/\//.test(env.MIGRATION_DATABASE_URL ?? "");

const V1 = [
  "# Delivery policy",
  "Owner: Logistics Manager",
  "",
  "1. Orders placed before 2 pm ship the same working day.",
  "2. Delivery is free for orders above PKR 20,000 inside the city.",
  "3. Customers outside the city pay a flat delivery charge of PKR 1,500.",
].join("\n");
const V2 = [
  "# Delivery policy",
  "Owner: Logistics Manager",
  "",
  "1. Orders placed before noon ship the same working day.",
  "",
  "2. Delivery is free for every order inside the city.",
].join("\n");

const rulesOf = (orgId: string, documentId: string) =>
  asOwner(orgId, async (c) =>
    (await c.query<{ line: number; content: string }>(
      "select line, content from policy_passages where org_id = $1 and document_id = $2 order by line", [orgId, documentId])).rows);

describe.skipIf(!live)("add_policy_document (live, test embedder)", () => {
  let admin: Connected;
  let member: Connected; // an admin of their own company, demoted to member
  let other: Connected; // another company with its own "delivery" document

  beforeAll(async () => {
    admin = await signUpAndConnect("Policy Admin");
    member = await signUpAndConnect("Policy Member");
    other = await signUpAndConnect("Other Company");
    await env.DB.prepare("update member set role = 'member' where userId = ? and organizationId = ?").bind(member.userId, member.orgId).run();
    await loadPolicy(env.MIGRATION_DATABASE_URL, other.orgId, "delivery", "Other delivery rules", ["Other Company delivers only on Sundays."]);
  }, 120_000);

  afterAll(async () => {
    for (const c of [admin, member, other]) if (c) await deletePolicies(env.MIGRATION_DATABASE_URL, c.orgId);
  }, 120_000);

  it("a member gets Not allowed (403), and nothing is written", async () => {
    const result = await asUser(member.accessToken, () => callConfirmed("add_policy_document", { document_id: "delivery", text: V1 }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/^Not allowed \(403\): only company admins can add or replace policy documents/);
    expect(result.structuredContent).toBeUndefined();
    expect(await rulesOf(member.orgId, "delivery")).toEqual([]);
  });

  it("refuses a too-large document with a clear message", async () => {
    const huge = `# Huge\nOwner: X\n\n${Array.from({ length: 300 }, (_, i) => `${i + 1}. ${"word ".repeat(15)}`).join("\n")}`;
    const result = await asUser(admin.accessToken, () => callConfirmed("add_policy_document", { document_id: "huge", text: huge }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("over 20 KB");
    expect(await rulesOf(admin.orgId, "huge")).toEqual([]);
  });

  it("refuses a badly formed document, saying which line, and writes nothing", async () => {
    const result = await asUser(admin.accessToken, () => callConfirmed("add_policy_document", { document_id: "delivery", text: "# Delivery\nOwner: X\n\n1. One.\nTwo, not numbered." }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Line 5 isn't a numbered rule");
    expect(result.content[0]!.text).toContain("Nothing was changed");
    expect(await rulesOf(admin.orgId, "delivery")).toEqual([]);
  });

  it("adds a document that search then finds and cites", async () => {
    const added = await asUser(admin.accessToken, () => callConfirmed("add_policy_document", { document_id: "delivery", text: V1 }));
    expect(added.isError, JSON.stringify(added)).toBeFalsy();
    expect(added.structuredContent).toMatchObject({ document: { document_id: "delivery", title: "Delivery policy", created: true, passages_removed: 0, passages_added: 3, lines: [4, 5, 6] } });
    const found = await asUser(admin.accessToken, () => callTool("search_sales_policy", { question: "Is delivery free for orders above PKR 20,000 inside the city?" }));
    const s = found.structuredContent as { abstained: boolean; passages: Array<{ document_id: string; line: number; citation: string }> };
    expect(s.abstained).toBe(false);
    expect(s.passages[0]).toMatchObject({ document_id: "delivery", line: 5, citation: "Delivery policy (delivery, line 5)" });
  });

  it("a second version replaces the first: old rules are gone, new lines are cited", async () => {
    const replaced = await asUser(admin.accessToken, () => callConfirmed("add_policy_document", { document_id: "delivery", text: V2 }));
    expect(replaced.isError, JSON.stringify(replaced)).toBeFalsy();
    expect(replaced.structuredContent).toMatchObject({ document: { created: false, passages_removed: 3, passages_added: 2, lines: [4, 6] } });
    expect(replaced.content[0]!.text).toContain("Replaced");
    expect((await rulesOf(admin.orgId, "delivery")).map((r) => r.line)).toEqual([4, 6]);
    // The old rule about PKR 1,500 outside the city is no longer found.
    const old = await asUser(admin.accessToken, () => callTool("search_sales_policy", { question: "flat delivery charge PKR 1,500 outside the city" }));
    // (Check the passages only: the question itself is echoed back.)
    expect(JSON.stringify((old.structuredContent as { passages: unknown[] }).passages)).not.toContain("1,500");
    // Sending the same text again changes nothing (idempotent).
    const again = await asUser(admin.accessToken, () => callConfirmed("add_policy_document", { document_id: "delivery", text: V2 }));
    expect(again.structuredContent).toMatchObject({ document: { created: false, passages_removed: 2, passages_added: 2 } });
    expect((await rulesOf(admin.orgId, "delivery")).map((r) => r.line)).toEqual([4, 6]);
  }, 60_000); // three tool calls and two owner reads; timed out once at 15 s

  it("another company's document with the same id is untouched", async () => {
    expect(await rulesOf(other.orgId, "delivery")).toEqual([{ line: 4, content: "Other Company delivers only on Sundays." }]);
    const theirs = await asUser(other.accessToken, () => callTool("search_sales_policy", { question: "Which day does Other Company deliver? Sundays?" }));
    expect(theirs.structuredContent).toMatchObject({ abstained: false, passages_searched: 1, passages: [{ document_id: "delivery", line: 4 }] });
    expect(JSON.stringify(theirs)).not.toContain("noon");
  });
});
