// Skills over MCP (io.modelcontextprotocol/skills), step 10.
//
// A skill is packaged know-how: a SKILL.md (frontmatter with a name and a
// description, then instructions) plus optional files, served as skill://
// resources. The client lists skills with skills/list, fetches one entry with
// skills/get and reads the files with resources/read; it checks each file
// against the digest in the entry, and may ask the user to approve the skill
// before the model sees it.
//
// What the SDK (@modelcontextprotocol/server/ext/skills) does for us:
// - implements skills/list and skills/get, and adds resultType, ttlMs and
//   cacheScope to every answer;
// - registers one resource template, skill://stockroom/{+path}, so
//   resources/read serves the files, and unknown files get the same "not
//   found" error as any other resource;
// - checks every entry our source returns against the spec (frontmatter,
//   digests, sizes) and refuses a broken one;
// - declares the extension in server/discover.
//
// What we still decide, in the SkillSource below:
// - WHICH skills a caller may see and read: the shared monthly-sales-review
//   skill, plus the caller's OWN company-playbook (src/playbook.ts), built from
//   the verified tenant (tenantOf(ctx)) and that company's row in Neon. No
//   company or user ID ever comes from the request: the URI is the same for
//   every caller, and what it holds depends only on who is signed in.
// - The cache hints. Every answer is cacheScope "private" with ttlMs 0: the
//   list and the playbook differ per company, and one shared cache must never
//   hand one company's answer to another.
// - The URIs. The same fixed URIs for every caller, with no company or user
//   ID in them, so there is nothing of another company's to guess.
//
// The shared files come from skills/<name>/ (versioned Markdown, packed by
// npm run build:skills into skills.generated.ts); the playbook is rendered
// per request. Entries and digests are computed from the exact bytes served,
// on each request: a few small files, so it is cheap, and nothing is kept in
// the Worker's memory between requests. Because the playbook's digest comes
// from its bytes, it changes exactly when the company's playbook changes.
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { forTenant } from "./db";
import { safeErrorForLog } from "./errors";
import { PLAYBOOK_SKILL, loadPlaybook, renderPlaybook } from "./playbook";
import { SKILL_FILES } from "./skills.generated";
import { type TenantContext, tenantOf } from "./tenant";

export const SKILLS_BASE = "skill://stockroom/";
export const SKILL_CACHE = { ttlMs: 0, cacheScope: "private" } as const;

/** The SKILL.md URI of a shared skill, e.g. skill://stockroom/monthly-sales-review/SKILL.md. */
export const skillUri = (name: string) => `${SKILLS_BASE}${name}/SKILL.md`;

export const PLAYBOOK_URI = skillUri(PLAYBOOK_SKILL);
// A shared skill may never take the per-company skill's name (and so its URI).
if (Object.hasOwn(SKILL_FILES, PLAYBOOK_SKILL)) throw new Error(`skills/${PLAYBOOK_SKILL} would shadow the per-company playbook`);

/** The caller's company's playbook SKILL.md, read from its own database. */
async function playbookText(tenant: TenantContext): Promise<string> {
  return renderPlaybook(await forTenant(tenant, "read", (query, t) => loadPlaybook(query, t)));
}

/** The company-playbook entry for these exact bytes. */
export function playbookEntry(text: string): Promise<Skill> {
  return skillEntry(PLAYBOOK_SKILL, { "SKILL.md": text }, { baseUri: SKILLS_BASE });
}

/** Entries for the skills every company shares, with digests of the served bytes. */
async function sharedSkills(): Promise<Skill[]> {
  return Promise.all(Object.entries(SKILL_FILES).map(([name, files]) => skillEntry(name, { ...files }, { baseUri: SKILLS_BASE })));
}

/** The file at a skill:// URI, or undefined. Only names and paths we packed are served. */
function sharedFile(uri: string): string | undefined {
  if (!uri.startsWith(SKILLS_BASE)) return undefined;
  const [name, ...rest] = uri.slice(SKILLS_BASE.length).split("/");
  const path = rest.join("/");
  // Object.hasOwn: "constructor" or "__proto__" in a URI must not reach the prototype.
  if (!name || !Object.hasOwn(SKILL_FILES, name)) return undefined;
  const files = SKILL_FILES[name]!;
  return Object.hasOwn(files, path) ? files[path] : undefined;
}

const source: SkillSource = {
  async list(_params, ctx: ServerContext) {
    const tenant = tenantOf(ctx); // every skills request comes from a signed-in caller
    const shared = await sharedSkills();
    try {
      return { skills: [...shared, await playbookEntry(await playbookText(tenant))] };
    } catch (error) {
      // The database couldn't answer. A partial list is allowed: still offer the
      // shared skill, log why the playbook is missing, and let skills/get (which
      // fails clearly) tell a client that asks for it.
      console.error(JSON.stringify({ event: "skills_error", method: "skills/list", orgId: tenant.orgId, userId: tenant.userId, requestId: tenant.requestId, ...safeErrorForLog(error) }));
      return { skills: shared };
    }
  },
  async get(uri, ctx) {
    const tenant = tenantOf(ctx);
    if (uri === PLAYBOOK_URI) return playbookEntry(await playbookText(tenant));
    return (await sharedSkills()).find((skill) => skill.uri === uri);
  },
  async read(uri, ctx) {
    const tenant = tenantOf(ctx);
    if (uri === PLAYBOOK_URI) return { text: await playbookText(tenant), mimeType: "text/markdown" };
    const text = sharedFile(uri);
    return text === undefined ? undefined : { text, mimeType: "text/markdown" };
  },
};

// One extension object for the module; attach() wires it into each request's
// new McpServer. It holds no caller data: everything above runs per request.
const skills = new SkillsExtension({ source, baseUri: SKILLS_BASE, cacheHint: SKILL_CACHE });

export function registerSkills(server: McpServer): void {
  skills.attach(server);
}
