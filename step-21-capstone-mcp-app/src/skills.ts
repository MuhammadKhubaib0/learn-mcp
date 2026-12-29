// Skills over MCP (io.modelcontextprotocol/skills), the way step 10 built them.
//
// Two skills:
//   weekly-reorder-review   the steps, the same for every company. A file in
//                           skills/, packed by `npm run build:skills`.
//   company-review-notes    the caller's OWN notes, made for each request from
//                           their company's row in Neon.
//
// - The addresses are the same for every caller and hold no company or user ID.
//   What company-review-notes holds depends only on who is signed in, so there is
//   no address of another company's to guess.
// - Every answer is private and never kept, so no shared cache can hand one
//   company's notes to another.
// - A client may ask the person to approve a skill, and ties that to the file's
//   digest. The digest comes from the exact bytes served, so it changes when, and
//   only when, the notes change.
// - The SDK's extension answers skills/list and skills/get, serves the files
//   through resources/read, and refuses anything not listed here.
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { SkillsExtension, type Skill, type SkillSource, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { PRIVATE, companyRead } from "./company-read";
import { NOTES_SKILL, renderNotesSkill } from "./review";
import { readSettings } from "./settings";
import { SKILL_FILES } from "./skills.generated";

const BASE = "skill://stockroom/";
export const skillUri = (name: string) => `${BASE}${name}/SKILL.md`;
export const NOTES_URI = skillUri(NOTES_SKILL);

const entry = (name: string, files: Record<string, string>): Promise<Skill> => skillEntry(name, files, { baseUri: BASE });
const sharedSkills = () => Promise.all(Object.entries(SKILL_FILES).map(([name, files]) => entry(name, { ...files })));
const notesText = (ctx: ServerContext) =>
  companyRead(ctx, NOTES_SKILL, async (query, t) => renderNotesSkill((await readSettings(query, t.orgId)).review_notes));

/** A shared skill's file. Object.hasOwn: "constructor" in an address must find nothing. */
function sharedFile(uri: string): string | undefined {
  if (!uri.startsWith(BASE)) return undefined;
  const [name = "", ...rest] = uri.slice(BASE.length).split("/");
  const files = Object.hasOwn(SKILL_FILES, name) ? SKILL_FILES[name]! : {};
  const path = rest.join("/");
  return Object.hasOwn(files, path) ? files[path] : undefined;
}

const source: SkillSource = {
  async list(_params, ctx) {
    const shared = await sharedSkills();
    try {
      return { skills: [...shared, await entry(NOTES_SKILL, { "SKILL.md": await notesText(ctx) })] };
    } catch {
      return { skills: shared }; // the notes couldn't be read (companyRead logged why): still offer the steps
    }
  },
  async get(uri, ctx) {
    if (uri === NOTES_URI) return entry(NOTES_SKILL, { "SKILL.md": await notesText(ctx) });
    return (await sharedSkills()).find((skill) => skill.uri === uri);
  },
  async read(uri, ctx) {
    const text = uri === NOTES_URI ? await notesText(ctx) : sharedFile(uri);
    return text === undefined ? undefined : { text, mimeType: "text/markdown" };
  },
};

// Holds no caller data: everything above runs once per request.
const skills = new SkillsExtension({ source, baseUri: BASE, cacheHint: PRIVATE });
export const registerSkills = (server: McpServer): void => skills.attach(server);
