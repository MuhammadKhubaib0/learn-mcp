// Notes as MCP RESOURCES: read-only data at a fixed address, note://{id}.
//
// Plan (why it is shaped this way):
// 1. Tools are chosen by the MODEL. Resources are chosen by the APP or the user:
//    a rep picks "Karachi Foods" from the attach menu and the note lands in the
//    chat. Same notes as the tools, a different person in control.
// 2. One resource TEMPLATE, note://{id}, covers every note, so we never register
//    one resource per note (notes come and go; registrations are per request).
// 3. resources/list reuses the KV metadata list_notes already reads: one KV call,
//    newest first. resources/read returns the full note as plain text.
// 4. Reading is never a side effect: these handlers only read KV.
// 6. From step 4, notes belong to one person in one company. Both handlers read
//    the owner from the verified token (identityOf), and every result is marked
//    cacheScope "private" with ttlMs 0: it depends on who asked, so no shared
//    cache may ever hand one person's notes to another.
// 5. Errors follow the spec: an unknown or malformed note:// URI is a
//    "not found" (-32602, never an empty contents list); a KV failure is an
//    internal error (-32603) with the real cause kept in our logs.

import { type McpServer, ProtocolError, ProtocolErrorCode, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { identityOf } from "./identity";
import { NOTE_ID_PATTERN, type Note, type NoteSummary, getNote, listNotes } from "./notes";

export const NOTE_URI_PREFIX = "note://";
export const noteUri = (id: string) => `${NOTE_URI_PREFIX}${id}`;

// How many notes resources/list shows. The attach menu is for picking a recent
// note, not for browsing everything; list_notes pages through the rest.
const RESOURCE_LIST_LIMIT = 100;

// What a client shows in its attach menu for one note.
function describeNote(n: NoteSummary) {
  return {
    uri: noteUri(n.id),
    name: n.id,
    title: `${n.account} · ${n.kind} · ${n.createdAt.slice(0, 10)}`,
    description: n.preview,
    mimeType: "text/plain",
    annotations: { audience: ["user", "assistant"] as ("user" | "assistant")[], lastModified: n.createdAt },
  };
}

// The resource body: a short header so the note still makes sense when it is
// attached to a chat on its own, then the text exactly as the person wrote it.
export function noteAsText(note: Note): string {
  return `Account: ${note.account}\nKind: ${note.kind}\nCreated: ${note.createdAt}\nNote ID: ${note.id}\n\n${note.body}`;
}

// Per-person results: only the asking client may cache them, and not for long.
const PRIVATE = { cacheScope: "private", ttlMs: 0 } as const;

function storageFailure(error: unknown): never {
  console.error(JSON.stringify({ event: "storage_error", where: "resources", error: String(error) }));
  throw new ProtocolError(ProtocolErrorCode.InternalError, "Notes storage is not available right now. Try again in a minute.");
}

export function registerNoteResources(server: McpServer): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async (ctx) => {
        const owner = identityOf(ctx);
        let page;
        try {
          page = await listNotes(owner, RESOURCE_LIST_LIMIT);
        } catch (error) {
          storageFailure(error);
        }
        return { resources: page.notes.map(describeNote), ...PRIVATE };
      },
    }),
    {
      title: "Account note",
      description:
        "One sales account note, as plain text: the customer account, kind, creation time and the full note. Attach one to give the conversation that note.",
      mimeType: "text/plain",
    },
    async (uri, { id }, ctx) => {
      // Check the address before touching storage: a template variable can be
      // anything the client typed, and a bad one is simply "not found".
      if (typeof id !== "string" || !NOTE_ID_PATTERN.test(id)) {
        throw new ResourceNotFoundError(
          uri.href,
          `${uri.href} is not a note address. Note URIs look like note://n_lz8k2m9q4_a7f3c1d2; resources/list shows the real ones.`,
        );
      }

      const owner = identityOf(ctx);
      let note;
      try {
        note = await getNote(owner, id);
      } catch (error) {
        storageFailure(error);
      }
      if (!note) {
        throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}. It may have been deleted.`);
      }

      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: noteAsText(note) }], ...PRIVATE };
    },
  );
}
