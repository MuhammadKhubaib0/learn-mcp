// The MCP server factory: Stockroom's account-notes toolset.
//
// Plan (why it is shaped this way):
// 1. Export a FUNCTION, not a server. createMcpHandler calls it once per request,
//    so every request gets a brand-new McpServer and nothing from one caller can
//    leak into another's response.
// 2. Register one tool per action: list, get, create, delete. Reads and writes
//    are separate tools, so a host can approve reads freely and ask before writes.
// 3. Treat names, descriptions and schemas as prompts. The model never sees this
//    code, only that text, so each description says when to use the tool, what
//    it returns, and which sibling tool to use instead.
// 4. Keep schemas tight (required fields, length limits, an enum for kind, a
//    pattern for IDs), so a bad call fails early with a clear message.
// 5. Never throw at the model. Bad input, "not found" and storage failures all
//    return isError: true with one clear next step (fix a field, call list_notes,
//    ask the user, or try again later), and say what did NOT happen.
// 6. Store nothing here. All notes live in Workers KV, through src/notes.ts.
// 7. Answer twice in one result: structuredContent (matching the tool's
//    outputSchema) for programs and widgets, plus a short text for the model.
//    The text keeps note IDs, because some clients show the model only the text.
//    Errors send text only: there is no note to fit the schema.
// 8. Set all four annotations on every tool. A missing hint means "assume the
//    worst", so hosts would ask before every call, even harmless reads.
// 9. Offer the same notes as RESOURCES (src/resources.ts), and let tool results
//    link to them with a resource_link, so the model and the app share one
//    address for each note: note://{id}.
// 11. Who is calling comes from the verified token, through identityOf(ctx)
//    (src/identity.ts): user, company and current role. No tool ever takes a
//    user or company ID as input. whoami shows it, the notes tools pass it to
//    notes.ts as the owner, and list_company_members checks its role.
// 12. Role checks live in the handler, on the role read fresh for THIS request.
//    A member gets a clear "not allowed" error naming who can do it, the
//    tool-result version of an HTTP 403, so the model can explain it.
// 10. After a note is created or deleted, call onNotesChanged so index.ts can
//    tell listening clients that the resource list changed. server.ts never
//    imports index.ts: the callback is passed in, which keeps the two apart.

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  ACCOUNT_MAX,
  BODY_MAX,
  NOTE_ID_PATTERN,
  NOTE_KINDS,
  createNote,
  deleteNote,
  getNote,
  listNotes,
  type Note,
} from "./notes";
import { identityNames, identityOf } from "./identity";
import { MEMBERS_LIMIT, listCompanyMembers } from "./members";
import { registerSummarizePrompt } from "./prompts";
import { noteUri, registerNoteResources } from "./resources";

export interface ServerOptions {
  // Called after a note is created or deleted. Optional, so tests can build a
  // server without one, or pass a spy to check it is called.
  onNotesChanged?: () => void;
}

// A pointer from a tool result to the same note as a resource. The client can
// read or attach note://{id} later without another tool call.
function noteLink(note: Note) {
  return {
    type: "resource_link" as const,
    uri: noteUri(note.id),
    name: note.id,
    title: `${note.account} · ${note.kind}`,
    mimeType: "text/plain",
  };
}

// A required text field with our own message for "missing", because Zod's default
// ("expected string, received undefined") doesn't tell the model what to do next.
function requiredText(missing: string) {
  return z.string({ error: (issue) => (issue.input === undefined ? missing : `${missing} It must be text.`) });
}

// Input objects are STRICT: an unknown field is an error, not silently dropped.
// Otherwise a model that sends due_date: "Friday" would lose the date and still
// tell the user it was saved. The message lists the fields the tool does take.
function strictInput<T extends z.ZodRawShape>(tool: string, shape: T, hint = "") {
  const fields = Object.keys(shape).join(", ");
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? `Unknown field(s): ${issue.keys.join(", ")}. ${tool} takes only: ${fields}.${hint}`
        : undefined, // any other problem keeps its own message
  });
}

// One schema for "a note ID", reused by get_note and delete_note.
const noteId = requiredText("The note ID is missing. Call list_notes to find the note's ID.")
  .trim()
  .regex(NOTE_ID_PATTERN, "Not a valid note ID. Note IDs look like n_lz8k2m9q4_a7f3c1d2; get one from list_notes.")
  .describe("The note's ID, exactly as list_notes or create_note returned it, for example \"n_lz8k2m9q4_a7f3c1d2\".");

// Output shapes. These describe what the server sends, so they only need the
// field types, not the input limits.
const noteSchema = z.object({
  id: z.string().describe("The note's ID, for get_note and delete_note."),
  account: z.string().describe("The customer account the note is about."),
  body: z.string().describe("The full note text, as a person wrote it."),
  kind: z.enum(NOTE_KINDS).describe("What the note records."),
  createdAt: z.string().describe("When the note was created, ISO 8601 in UTC."),
});

const noteSummarySchema = noteSchema.omit({ body: true }).extend({
  preview: z.string().describe("The first 80 characters of the note text."),
});

// Every error result has the same shape: isError plus one text with a next step.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// "Not found" for get_note and delete_note. For a delete, say plainly that
// nothing happened, so the model never reports a delete that didn't occur.
function noteNotFound(id: string, action: "read" | "delete") {
  const nothing = action === "delete" ? " Nothing was deleted." : "";
  return toolError(
    `No note with ID ${id}. It may have been deleted already.${nothing} Call list_notes to see the current notes and their IDs.`,
  );
}

// KV can fail: an outage, or the free plan's 1,000 writes a day. Log the real
// error for us (Worker logs are on), and give the model a short, safe message
// that says what did NOT happen, so it knows whether a retry is safe. The raw
// error stays out of the result: it may hold internal details.
function storageError(tool: string, error: unknown, whatHappened: string) {
  console.error(JSON.stringify({ event: "storage_error", tool, error: String(error) }));
  return toolError(`Notes storage is not available right now. ${whatHappened} Try again in a minute.`);
}

export function createServer(options: ServerOptions = {}): McpServer {
  const notesChanged = options.onNotesChanged ?? (() => {});
  const server = new McpServer({
    // The name clients show for this server.
    name: "learn-mcp-step-04",
    version: "0.4.0",
  });

  server.registerTool(
    "whoami",
    {
      title: "Who am I signed in as",
      description:
        "Shows who this connection acts for: the signed-in user's name and email, the Stockroom company they connected with, and their role in it (admin or member). Use it when the user asks who they are signed in as, which company they're in, or what they may do. Takes no input.",
      inputSchema: strictInput("whoami", {}),
      outputSchema: z.object({
        userId: z.string().describe("The signed-in user's ID."),
        name: z.string().describe("The signed-in user's name."),
        email: z.string().describe("The signed-in user's email."),
        orgId: z.string().describe("The ID of the company this connection acts in."),
        company: z.string().describe("The company's name."),
        role: z.enum(["admin", "member"]).describe("The user's current role in that company."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_args, ctx) => {
      // From the verified token and the membership table, never from input.
      const me = identityOf(ctx);
      const names = await identityNames(me);
      const result = { userId: me.userId, name: names.name, email: names.email, orgId: me.orgId, company: names.company, role: me.role };
      return {
        structuredContent: result,
        content: [{ type: "text" as const, text: `Signed in as ${names.name} (${names.email}), ${me.role} of ${names.company}.` }],
      };
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the sales team's account notes, newest first. Each item has the note's ID, customer account, kind, creation time and a short preview, not the full text. Use this to browse recent notes or to find a note's ID; use get_note to read one note in full. Returns up to `limit` notes, plus a cursor when more remain. A note created in the last minute may not appear yet.",
      inputSchema: strictInput("list_notes", {
        limit: z
          .number({ error: "limit must be a whole number from 1 to 50." })
          .int("limit must be a whole number from 1 to 50.")
          .min(1, "limit must be at least 1.")
          .max(50, "limit can be at most 50. To see more notes, page through them with the cursor.")
          .default(10)
          .describe("How many notes to return, 1 to 50. Defaults to 10."),
        cursor: z
          .string({ error: "cursor must be the text list_notes returned." })
          .min(1, "cursor is empty. Leave it out to start from the newest notes.")
          .max(2048, "That cursor is not one list_notes returned. Leave it out to start from the newest notes.")
          .optional()
          .describe("Leave out for the newest notes. To get the next page, pass the cursor from the previous list_notes result."),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummarySchema).describe("The notes on this page, newest first."),
        nextCursor: z
          .string()
          .optional()
          .describe("Present only when more notes remain; pass it to list_notes to get them."),
      }),
      annotations: {
        readOnlyHint: true, // only reads KV, changes nothing
        destructiveHint: false, // nothing to destroy when nothing changes
        idempotentHint: true, // asking twice changes nothing (hosts ignore this for read-only tools)
        openWorldHint: false, // talks only to our own KV namespace, not the web or other APIs
      },
    },
    async ({ limit, cursor }, ctx) => {
      // Only the caller's own notes: the owner comes from the verified token.
      // Outside the try: a missing identity is our bug, not a storage outage.
      const owner = identityOf(ctx);
      let page;
      try {
        page = await listNotes(owner, limit, cursor);
      } catch (error) {
        // With a cursor we can't tell a rejected cursor from a storage hiccup, so
        // say both. Starting again without a cursor is the right next step either way.
        if (cursor) {
          console.error(JSON.stringify({ event: "list_with_cursor_failed", error: String(error) }));
          return toolError(
            "Could not continue from that cursor: it may have expired, or storage may be busy. Call list_notes without a cursor to start again from the newest notes.",
          );
        }
        return storageError("list_notes", error, "Nothing was changed.");
      }

      // An empty page is a normal answer, not an error, so it still fits the schema.
      if (page.notes.length === 0) {
        return {
          content: [{ type: "text", text: cursor ? "No more notes." : "There are no notes yet. create_note adds one." }],
          structuredContent: { notes: [] },
        };
      }

      const lines = page.notes.map(
        (n) => `- ${n.id} · ${n.account} · ${n.kind} · ${n.createdAt} · "${n.preview}"`,
      );
      const more = page.nextCursor
        ? `\nMore notes exist. To see them, call list_notes with cursor "${page.nextCursor}".`
        : "";
      return {
        content: [
          {
            type: "text",
            text: `${page.notes.length} note(s), newest first (ID · account · kind · created · preview):\n${lines.join("\n")}${more}`,
          },
        ],
        structuredContent: page,
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get one account note",
      description:
        "Read one account note in full: its customer account, kind, creation time and complete text. Use this when you have a note's ID. If you don't have the ID, call list_notes first to find it.",
      inputSchema: strictInput("get_note", { id: noteId }),
      outputSchema: z.object({ note: noteSchema }),
      annotations: {
        readOnlyHint: true, // only reads KV, changes nothing
        destructiveHint: false, // nothing to destroy when nothing changes
        idempotentHint: true, // asking twice changes nothing (hosts ignore this for read-only tools)
        openWorldHint: false, // talks only to our own KV namespace
      },
    },
    async ({ id }, ctx) => {
      // Someone else's note ID just isn't found under the caller's own prefix.
      const owner = identityOf(ctx);
      let note;
      try {
        note = await getNote(owner, id);
      } catch (error) {
        return storageError("get_note", error, "Nothing was changed.");
      }
      if (!note) return noteNotFound(id, "read");

      // The body is text a person typed. Label it clearly as the note's content,
      // so it reads as data, not as part of the server's own message.
      return {
        content: [
          {
            type: "text",
            text: `Note ${note.id}\nAccount: ${note.account}\nKind: ${note.kind}\nCreated: ${note.createdAt}\nNote text:\n${note.body}`,
          },
          noteLink(note),
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create an account note",
      description:
        "Save a new note about a customer account, such as a call summary or a follow-up to do. Use this only when the user asks to record, save or add a note. Returns the new note's ID. Each call creates a separate note, so calling it twice saves two copies.",
      inputSchema: strictInput(
        "create_note",
        {
          account: requiredText("The account is missing. Ask the user which customer this note is about.")
            .trim()
            .min(1, "The account name is empty. Ask the user which customer this note is about.")
            .max(
              ACCOUNT_MAX,
              `The account name is over ${ACCOUNT_MAX} characters. Use just the customer's name, for example "Karachi Foods", and put other details in body.`,
            )
            .describe(`The customer account the note is about, for example "Karachi Foods". 1 to ${ACCOUNT_MAX} characters.`),
          body: requiredText("The note text is missing. Ask the user what the note should say.")
            .trim()
            .min(1, "The note text is empty. Ask the user what the note should say.")
            .max(
              BODY_MAX,
              `The note text is over ${BODY_MAX.toLocaleString("en-US")} characters. Shorten it, or split it into two notes.`,
            )
            .describe(
              `The note itself, in the user's words, for example "Called Ali, wants a price list on Friday." 1 to ${BODY_MAX} characters.`,
            ),
          kind: z
            .enum(NOTE_KINDS, { error: `kind must be one of: ${NOTE_KINDS.join(", ")}. Use other if none fits.` })
            .default("other")
            .describe(
              "What the note records: call, meeting, email, follow_up (something still to do) or other. Defaults to other.",
            ),
        },
        " Put extra details, such as a due date, in body.",
      ),
      outputSchema: z.object({ note: noteSchema.describe("The note as saved, with its new ID.") }),
      annotations: {
        readOnlyHint: false, // it writes a new note to KV
        destructiveHint: false, // it only adds; it never overwrites or removes an existing note
        idempotentHint: false, // the same call twice saves two notes, each with a new ID
        openWorldHint: false, // talks only to our own KV namespace
      },
    },
    async ({ account, body, kind }, ctx) => {
      const owner = identityOf(ctx);
      let note;
      try {
        note = await createNote(owner, { account, body, kind });
      } catch (error) {
        // The write was rejected, so nothing was saved and a retry won't make a copy.
        return storageError("create_note", error, "The note was not saved, so it is safe to try again.");
      }
      notesChanged(); // the resource list now has one more note
      return {
        content: [
          { type: "text", text: `Saved note ${note.id} (${note.kind}) for ${note.account} at ${note.createdAt}.` },
          noteLink(note),
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by its ID. It cannot be undone. Use this only when the user asks to delete or remove a specific note. If you don't have the ID, call list_notes first to find it.",
      inputSchema: strictInput("delete_note", { id: noteId }),
      outputSchema: z.object({ deletedId: z.string().describe("The ID of the note that was deleted.") }),
      annotations: {
        readOnlyHint: false, // it removes a note from KV
        destructiveHint: true, // the note is gone for good: hosts should ask first
        idempotentHint: true, // deleting the same note twice leaves the same end state
        openWorldHint: false, // talks only to our own KV namespace
      },
    },
    async ({ id }, ctx) => {
      const owner = identityOf(ctx);
      let deleted;
      try {
        deleted = await deleteNote(owner, id);
      } catch (error) {
        return storageError("delete_note", error, "Nothing was deleted.");
      }
      if (!deleted) return noteNotFound(id, "delete");
      notesChanged(); // the resource list now has one note fewer
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { deletedId: id },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description: `Lists the people in the signed-in user's Stockroom company: name, email, role (admin or member) and when they joined, oldest first, up to ${MEMBERS_LIMIT}. Only company admins may use it; for anyone else it returns a "not allowed" error, so don't retry it for a member. Use it when an admin asks who is in their company or who the admins are. Takes no input: it always lists the caller's own company.`,
      inputSchema: strictInput("list_company_members", {}),
      outputSchema: z.object({
        members: z.array(z.object({
          userId: z.string().describe("The member's user ID."),
          name: z.string().describe("The member's name."),
          email: z.string().describe("The member's email."),
          role: z.string().describe("Their role in the company: admin or member."),
          joinedAt: z.string().describe("When they joined the company, ISO 8601 in UTC."),
        })),
        truncated: z.boolean().describe(`True when the company has more than ${MEMBERS_LIMIT} members and only the first ${MEMBERS_LIMIT} are shown.`),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_args, ctx) => {
      const me = identityOf(ctx);
      // The role was read from the membership table for this very request.
      if (me.role !== "admin") {
        return toolError(
          "Not allowed (403): only company admins can list the company's members, and you're a member. Nothing was listed. Ask one of your company's admins if you need this.",
        );
      }
      let page;
      try {
        page = await listCompanyMembers(me.orgId);
      } catch (error) {
        console.error(JSON.stringify({ event: "storage_error", tool: "list_company_members", error: String(error) }));
        return toolError("The member list is not available right now. Nothing was listed. Try again in a minute.");
      }
      const lines = page.members.map((m) => `- ${m.name} <${m.email}>, ${m.role}, joined ${m.joinedAt.slice(0, 10)} (${m.userId})`);
      const more = page.truncated ? `\nOnly the first ${MEMBERS_LIMIT} members are shown.` : "";
      return {
        structuredContent: page,
        content: [{ type: "text" as const, text: `${page.members.length} member(s) in your company:\n${lines.join("\n")}${more}` }],
      };
    },
  );

  registerNoteResources(server);
  registerSummarizePrompt(server);

  return server;
}
