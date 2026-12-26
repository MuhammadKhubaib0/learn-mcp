// Step 10: Skills over MCP, the shared monthly-sales-review skill (prompts 3
// and 4). Checks the server from a client's side: the extension is declared,
// skills/list and skills/get return a complete entry, every file it names can
// be read and matches its digest and size (what a client verifies before it
// loads a skill), every answer is cacheScope private, and the shared skill is
// the same for two companies and holds none of their data. Runs in the Workers
// runtime; the per-company playbook gets its own tests in prompt 5.
import { describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, modernCall } from "./mcp-client";
import { signUpAndConnect } from "./oauth";

const SKILLS = "io.modelcontextprotocol/skills";
const REVIEW = "skill://stockroom/monthly-sales-review/SKILL.md";
const WIDGETS_FILE = "skill://stockroom/monthly-sales-review/references/widgets.md";
// Prompt 6: the order procedure moved out of create_order's description into its own skill.
const NEW_ORDER = "skill://stockroom/new-sales-order/SKILL.md";

interface SkillEntry {
  uri: string;
  frontmatter: { name: string; description: string; metadata?: { version?: string } };
  resources: Array<{ uri: string; digest: string; size: number }> | "dynamic";
}
interface ListResult { result: { resultType: string; skills: SkillEntry[]; ttlMs: number; cacheScope: string } }
interface GetResult { result?: { resultType: string; skill: SkillEntry; ttlMs: number; cacheScope: string }; error?: { code: number; message: string } }
interface ReadResult {
  result?: { contents: Array<{ uri: string; mimeType?: string; text: string }>; ttlMs?: number; cacheScope?: string };
  error?: { code: number; message: string };
}

const sha256 = async (text: string) =>
  "sha256:" + [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");

const list = () => modernCall(1, "skills/list") as Promise<ListResult>;
const get = (uri: string) => modernCall(1, "skills/get", { uri }) as Promise<GetResult>;
const read = (uri: string) => modernCall(1, "resources/read", { uri }) as Promise<ReadResult>;

describe("Skills over MCP: the shared monthly-sales-review skill (step 10)", { retry: LIVE_RETRY }, () => {
  it("declares the skills extension in server/discover", async () => {
    const found = (await modernCall(1, "server/discover")) as { result: { capabilities: { resources?: object; extensions?: Record<string, unknown> } } };
    expect(found.result.capabilities.resources).toBeDefined();
    expect(found.result.capabilities.extensions?.[SKILLS]).toEqual({});
  });

  it("skills/list gives a complete, private entry with name, description, version and every file", async () => {
    const { result } = await list();
    expect(result).toMatchObject({ resultType: "complete", ttlMs: 0, cacheScope: "private" });
    const review = result.skills.find((s) => s.uri === REVIEW);
    expect(review, "monthly-sales-review is listed").toBeDefined();
    expect(review!.frontmatter.name).toBe("monthly-sales-review");
    expect(review!.frontmatter.description).toMatch(/monthly sales review/i);
    expect(review!.frontmatter.metadata?.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(review!.resources).not.toBe("dynamic"); // a manifest, so approval can bind to it
    expect((review!.resources as Array<{ uri: string }>).map((r) => r.uri).sort()).toEqual([WIDGETS_FILE, REVIEW].sort());
  });

  it("skills/get returns the same entry; an unknown URI is -32602", async () => {
    const { result: listed } = await list();
    const got = await get(REVIEW);
    expect(got.result).toMatchObject({ resultType: "complete", ttlMs: 0, cacheScope: "private" });
    expect(got.result!.skill).toEqual(listed.skills.find((s) => s.uri === REVIEW));

    const missing = await get("skill://stockroom/no-such-skill/SKILL.md");
    expect(missing.result).toBeUndefined();
    expect(missing.error?.code).toBe(-32602);
  });

  it("every file in the manifest reads back with the listed size and digest, as private markdown", async () => {
    const { result } = await get(REVIEW).then((g) => ({ result: g.result! }));
    for (const file of result.skill.resources as Array<{ uri: string; digest: string; size: number }>) {
      const { result: content } = await read(file.uri);
      const [page] = content!.contents;
      expect(page).toMatchObject({ uri: file.uri, mimeType: "text/markdown" });
      expect(new TextEncoder().encode(page!.text).byteLength, file.uri).toBe(file.size);
      expect(await sha256(page!.text), file.uri).toBe(file.digest);
      expect(content!.cacheScope, file.uri).toBe("private");
    }
  });

  it("SKILL.md starts with frontmatter that matches the entry, and links only to files in the manifest", async () => {
    const text = (await read(REVIEW)).result!.contents[0]!.text;
    expect(text.startsWith("---\nname: monthly-sales-review\n")).toBe(true);
    for (const [, link] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (link!.startsWith("#")) continue; // a heading in the same file
      expect(`skill://stockroom/monthly-sales-review/${link}`, link).toBe(WIDGETS_FILE);
    }
  });

  it("lists the new-sales-order skill too, with its own manifest", async () => {
    const order = (await list()).result.skills.find((s) => s.uri === NEW_ORDER);
    expect(order?.frontmatter.name).toBe("new-sales-order");
    expect(order?.frontmatter.description).toMatch(/order/i);
    expect((order!.resources as Array<{ uri: string }>).map((r) => r.uri)).toEqual([NEW_ORDER]);
  });

  it("the order skill names only real tools and covers the order path", async () => {
    const tools = ((await modernCall(1, "tools/list")) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    const text = (await read(NEW_ORDER)).result!.contents[0]!.text;
    // best_customers is a question of answer_business_question; idempotency_key is a create_order field.
    const named = new Set([...text.matchAll(/`([a-z]+(?:_[a-z]+)+)/g)].map((m) => m[1]!).filter((n) => !["best_customers", "idempotency_key"].includes(n)));
    for (const name of named) expect(tools, `the skill names ${name}`).toContain(name);
    for (const needed of ["open_order_form", "find_products", "search_sales_policy", "create_order"]) expect(named, needed).toContain(needed);
  });

  it("create_order's description keeps its every-call rules, not the lookup procedure the skill now holds", async () => {
    const tools = ((await modernCall(1, "tools/list")) as { result: { tools: Array<{ name: string; description?: string }> } }).result.tools;
    const about = tools.find((t) => t.name === "create_order")!.description!;
    for (const rule of ["open_order_form", "idempotency_key", "Confirm", "never guessed", "list price"]) expect(about, rule).toContain(rule);
    // The old route to product IDs (via get_sales_summary) was a multi-tool procedure, and out of date.
    expect(about).not.toContain("get_sales_summary");
  });

  it("names only tools this server has, and covers the two it is built on", async () => {
    const tools = ((await modernCall(1, "tools/list")) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    const text = (await read(REVIEW)).result!.contents[0]!.text + (await read(WIDGETS_FILE)).result!.contents[0]!.text;
    // Snake_case words in backticks are tool names, or one of the result and
    // input fields the skill quotes. Anything else is a tool that doesn't exist.
    const FIELDS = ["group_by", "data_range", "last_order_date", "fiscal_year_start_month"];
    const named = new Set([...text.matchAll(/`([a-z]+(?:_[a-z]+)+)/g)].map((m) => m[1]!).filter((n) => !FIELDS.includes(n)));
    for (const name of named) expect(tools, `the skill names ${name}`).toContain(name);
    for (const needed of ["get_sales_summary", "list_orders", "get_company_settings"]) expect(named, needed).toContain(needed);
  });

  it("a file that isn't in the skill, or a path that escapes it, is not served", async () => {
    for (const uri of [
      "skill://stockroom/monthly-sales-review/references/secret.md",
      "skill://stockroom/monthly-sales-review/../widgets.generated.ts",
      "skill://stockroom/constructor/SKILL.md",
      "skill://stockroom/__proto__/SKILL.md",
      "skill://other/monthly-sales-review/SKILL.md",
    ]) {
      const { result, error } = await read(uri);
      expect(result, uri).toBeUndefined();
      expect(error, uri).toBeDefined();
    }
  });

  it("is the same for two companies and holds none of their data", async () => {
    const a = await signUpAndConnect("Skills A");
    const b = await signUpAndConnect("Skills B");
    const meA = (await asUser(a.accessToken, () => callTool("whoami"))).structuredContent as { orgId: string; userId?: string; email: string };
    const meB = (await asUser(b.accessToken, () => callTool("whoami"))).structuredContent as { orgId: string; email: string };
    const [listA, listB] = [await asUser(a.accessToken, list), await asUser(b.accessToken, list)];
    expect(listA.result).toEqual(listB.result);
    for (const uri of [REVIEW, WIDGETS_FILE]) {
      const [pageA, pageB] = [await asUser(a.accessToken, () => read(uri)), await asUser(b.accessToken, () => read(uri))];
      expect(pageA.result).toEqual(pageB.result);
    }
    const all = JSON.stringify([listA, await asUser(a.accessToken, () => read(REVIEW)), await asUser(a.accessToken, () => read(WIDGETS_FILE))]);
    for (const secret of [meA.orgId, meA.email, meB.orgId, meB.email, a.accessToken, b.accessToken]) expect(all).not.toContain(secret);
  }, 60_000);
});
