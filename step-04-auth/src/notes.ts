// Notes storage in Workers KV.
//
// Plan (why it is shaped this way):
// 1. Keep every KV detail in this file. The tools in server.ts only deal with
//    notes, so making notes per-user (step 4) changed the keys here, once.
// 2. Store each note under its own key, with the full note as JSON:
//      org:<orgId>:user:<userId>:note:<noteId>
//    KV is shared by every copy of the Worker in every city, unlike memory.
//    The company comes first, then the owner, so one prefix holds exactly one
//    person's notes in one company, and list() can never reach past it.
// 2b. Every function takes the OWNER (from the verified token, via
//    identityOf), never an ID from tool input. A note ID alone can't reach
//    another person's note: the key is built from the caller's own owner, so
//    someone else's note ID simply isn't found.
// 3. Put a small summary (account, kind, date, preview) in the key's METADATA.
//    KV returns metadata with list(), so list_notes needs ONE call instead of
//    one get() per note.
// 4. Make IDs sort newest first. KV lists keys in alphabetical order, so each ID
//    starts with a "reverse timestamp" (a big number minus the time): newer notes
//    get smaller numbers and come first.
// 5. Never keep notes in a module-level variable. Each copy of the Worker has
//    its own memory, and Cloudflare can stop a copy at any time.

import { env } from "cloudflare:workers";

// The kinds of note a sales rep writes. A fixed list, so the schema can be an enum.
export const NOTE_KINDS = ["call", "meeting", "email", "follow_up", "other"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

// Field limits, shared with the tool schemas so the two never disagree.
export const ACCOUNT_MAX = 100;
export const BODY_MAX = 2000;
const PREVIEW_LENGTH = 80;

// "n_" + 9 base-36 characters (reverse timestamp) + "_" + 8 hex characters (random).
// The tools validate IDs against this, so a made-up ID fails before reaching KV.
export const NOTE_ID_PATTERN = /^n_[0-9a-z]{9}_[0-9a-f]{8}$/;

export interface Note {
  id: string;
  account: string;
  body: string;
  kind: NoteKind;
  createdAt: string; // ISO 8601, set by the server
}

// What list_notes shows for each note. Stored as KV metadata, which is capped at
// 1,024 bytes, so it holds a short preview and never the whole body.
export interface NoteSummary {
  id: string;
  account: string;
  kind: NoteKind;
  createdAt: string;
  preview: string;
}

type NoteMetadata = Omit<NoteSummary, "id">;

// Whose notes: the company and the user, both from the verified token.
export interface NoteOwner {
  orgId: string;
  userId: string;
}

// The parts are joined with ":", so an ID that contained ":" could fake a
// different prefix. Better Auth's IDs never do; refuse rather than assume.
function safePart(value: string, what: string): string {
  if (value === "" || value.includes(":")) throw new Error(`Invalid ${what} for a notes key.`);
  return value;
}

// org:<orgId>:user:<userId>:note: built only here, so every read, write, list
// and delete uses the same prefix.
export function notesPrefix(owner: NoteOwner): string {
  return `org:${safePart(owner.orgId, "company ID")}:user:${safePart(owner.userId, "user ID")}:note:`;
}
const keyFor = (owner: NoteOwner, id: string) => `${notesPrefix(owner)}${id}`;

// The largest number that fits in 9 base-36 digits (about the year 5188), so the
// reverse timestamp always has exactly 9 digits and sorts correctly as text.
const MAX_TIME = 36 ** 9 - 1;

// Exported (with `now` as a parameter) so a test can check the ordering without
// waiting for the clock to tick.
export function newNoteId(now: number = Date.now()): string {
  const reverse = (MAX_TIME - now).toString(36).padStart(9, "0");
  const random = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
  return `n_${reverse}_${random}`;
}

// Array.from splits by character, not by UTF-16 unit, so an emoji or an Urdu
// character is never cut in half.
function previewOf(body: string): string {
  const chars = Array.from(body);
  return chars.length > PREVIEW_LENGTH ? `${chars.slice(0, PREVIEW_LENGTH).join("")}…` : body;
}

export async function createNote(owner: NoteOwner, input: { account: string; body: string; kind: NoteKind }): Promise<Note> {
  const note: Note = { id: newNoteId(), ...input, createdAt: new Date().toISOString() };
  const metadata: NoteMetadata = {
    account: note.account,
    kind: note.kind,
    createdAt: note.createdAt,
    preview: previewOf(note.body),
  };
  await env.NOTES.put(keyFor(owner, note.id), JSON.stringify(note), { metadata });
  return note;
}

// null means "no such note", which the tool turns into a recoverable error.
export async function getNote(owner: NoteOwner, id: string): Promise<Note | null> {
  return env.NOTES.get<Note>(keyFor(owner, id), "json");
}

export async function listNotes(
  owner: NoteOwner,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  // Only this owner's prefix. A cursor from another person's listing can't
  // widen it: KV always applies the prefix too.
  const prefix = notesPrefix(owner);
  const page = await env.NOTES.list<NoteMetadata>({ prefix, limit, cursor });

  const notes: NoteSummary[] = [];
  for (const key of page.keys) {
    // Every note this server writes has metadata. A key without it was not made
    // by createNote, so skip it rather than show a half-empty row.
    if (!key.metadata) continue;
    notes.push({ id: key.name.slice(prefix.length), ...key.metadata });
  }

  // KV gives a cursor only when more keys are left to read.
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

// KV's delete() succeeds even for a key that never existed, so read first: the
// tool can then say "not found" instead of pretending a delete happened.
export async function deleteNote(owner: NoteOwner, id: string): Promise<boolean> {
  const existing = await env.NOTES.get(keyFor(owner, id));
  if (existing === null) return false;
  await env.NOTES.delete(keyFor(owner, id));
  return true;
}
