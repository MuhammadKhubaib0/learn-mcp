// The notes toolset, end to end, through the real /mcp endpoint.
//
// Why: the model only ever sees tool results, so these tests check what it would
// see: a full note lifecycle, newest-first listing, clear "not found" errors the
// model can recover from, and bad input rejected by the schema before any
// storage is touched. KV here is Wrangler's local simulation, never the real one.

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOTE_ID_PATTERN, newNoteId } from "../src/notes";
import { callTool, modernCall, savedNoteId } from "./mcp-client";

// A well-formed ID that no note has, to test "not found".
const MISSING_ID = "n_000000000_00000000";

describe("note IDs", () => {
  it("sort newest first as plain text, the order KV lists keys in", () => {
    const older = newNoteId(Date.UTC(2026, 11, 1));
    const newer = newNoteId(Date.UTC(2026, 11, 2));
    expect(older).toMatch(NOTE_ID_PATTERN);
    expect(newer).toMatch(NOTE_ID_PATTERN);
    expect([older, newer].sort()).toEqual([newer, older]);
  });
});

// Hosts decide when to ask the user from these hints, so a wrong value is a real
// bug: a read marked as a write nags the user; a delete marked safe skips the ask.
describe("tool annotations", () => {
  it("marks reads read-only, create as a non-destructive write, and delete as destructive", async () => {
    const body = (await modernCall(1, "tools/list")) as {
      result: { tools: { name: string; title?: string; annotations?: Record<string, boolean> }[] };
    };
    const byName = Object.fromEntries(body.result.tools.map((t) => [t.name, t]));

    expect(Object.keys(byName).sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes", "whoami"]);
    const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    expect(byName.list_notes!.annotations).toEqual(read);
    expect(byName.get_note!.annotations).toEqual(read);
    expect(byName.whoami!.annotations).toEqual(read);
    expect(byName.list_company_members!.annotations).toEqual(read);
    expect(byName.create_note!.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(byName.delete_note!.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    // The Anthropic Directory also requires a title on every tool.
    for (const tool of body.result.tools) expect(tool.title, tool.name).toBeTruthy();
  });
});

describe("notes lifecycle", () => {
  it("creates, reads, lists and deletes a note, with structured content at each step", async () => {
    const created = await callTool("create_note", {
      account: "Karachi Foods",
      body: "Called Ali, wants a price list on Friday.",
      kind: "follow_up",
    });
    expect(created.isError).toBeFalsy();
    const id = savedNoteId(created);
    const expectedNote = {
      id,
      account: "Karachi Foods",
      body: "Called Ali, wants a price list on Friday.",
      kind: "follow_up",
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    };
    expect(created.structuredContent).toEqual({ note: expectedNote });

    const read = await callTool("get_note", { id });
    expect(read.isError).toBeFalsy();
    expect(read.content[0]!.text).toContain("Account: Karachi Foods");
    expect(read.content[0]!.text).toContain("Kind: follow_up");
    expect(read.content[0]!.text).toContain("Called Ali, wants a price list on Friday.");
    expect(read.structuredContent).toEqual({ note: expectedNote });

    const list = await callTool("list_notes", { limit: 50 });
    expect(list.content[0]!.text).toContain(id);
    const listed = (list.structuredContent!.notes as { id: string }[]).find((n) => n.id === id);
    expect(listed).toEqual({
      id,
      account: "Karachi Foods",
      kind: "follow_up",
      createdAt: expectedNote.createdAt,
      preview: "Called Ali, wants a price list on Friday.",
    });

    const deleted = await callTool("delete_note", { id });
    expect(deleted.isError).toBeFalsy();
    expect(deleted.content[0]!.text).toBe(`Deleted note ${id}.`);
    expect(deleted.structuredContent).toEqual({ deletedId: id });

    // Gone: reading or deleting again is a recoverable error that names a next step,
    // with text only, since there is no note to fit the output schema.
    for (const tool of ["get_note", "delete_note"]) {
      const again = await callTool(tool, { id });
      expect(again.isError).toBe(true);
      expect(again.content[0]!.text).toContain("list_notes");
      expect(again.structuredContent).toBeUndefined();
    }
  });

  it("defaults kind to other when it is left out", async () => {
    const created = await callTool("create_note", { account: "Lahore Traders", body: "Prefers email." });
    expect(created.content[0]!.text).toContain("(other)");
  });

  it("pages through notes with a cursor", async () => {
    for (let i = 0; i < 3; i++) {
      await callTool("create_note", { account: "Paging Test", body: `Note ${i}` });
    }
    const first = await callTool("list_notes", { limit: 2 });
    const cursor = /cursor "([^"]+)"/.exec(first.content[0]!.text)?.[1];
    expect(cursor, first.content[0]!.text).toBeDefined();

    // The same cursor is in structuredContent, for programs that page through.
    expect(first.structuredContent!.nextCursor).toBe(cursor);
    expect(first.structuredContent!.notes).toHaveLength(2);

    const second = await callTool("list_notes", { limit: 2, cursor });
    expect(second.isError).toBeFalsy();
    expect(second.content[0]!.text).toContain("Paging Test");
  });
});

describe("recoverable errors", () => {
  it("says a missing note was not found and how to find a real ID", async () => {
    const result = await callTool("get_note", { id: MISSING_ID });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(`No note with ID ${MISSING_ID}`);
  });

  // Wrangler's local KV treats an unknown cursor as "past the end" and returns an
  // empty page; real KV may reject it instead. Either way the model must get a
  // usable answer, never a broken call.
  it("answers a bad cursor with a next step or an empty page", async () => {
    const result = await callTool("list_notes", { cursor: "not-a-real-cursor" });
    const text = result.content[0]!.text;
    if (result.isError) {
      expect(text).toContain("without a cursor");
    } else {
      expect(text).toBe("No more notes.");
    }
  });
});

// Each bad call must come back as a recoverable error whose text tells the model
// what to do next, not just that something was wrong.
describe("schemas reject bad input with a next step", () => {
  const badCalls: [string, string, Record<string, unknown>, string][] = [
    ["an empty body", "create_note", { account: "Karachi Foods", body: "   " }, "Ask the user what the note should say"],
    [
      "a body over 2,000 characters",
      "create_note",
      { account: "Karachi Foods", body: "x".repeat(2001) },
      "split it into two notes",
    ],
    ["a missing account", "create_note", { body: "No account given." }, "Ask the user which customer"],
    [
      "a kind not on the list",
      "create_note",
      { account: "Karachi Foods", body: "Hi", kind: "phonecall" },
      "Use other if none fits",
    ],
    [
      "an unknown field",
      "create_note",
      { account: "Karachi Foods", body: "Price list", due_date: "Friday" },
      "Unknown field(s): due_date. create_note takes only: account, body, kind. Put extra details",
    ],
    ["a made-up ID", "get_note", { id: "note-1" }, "get one from list_notes"],
    ["a missing ID", "delete_note", {}, "Call list_notes to find the note's ID"],
    ["a limit above 50", "list_notes", { limit: 500 }, "page through them with the cursor"],
    ["a limit that is not a number", "list_notes", { limit: "ten" }, "whole number from 1 to 50"],
  ];

  it.each(badCalls)("rejects %s", async (_label, tool, args, nextStep) => {
    const result = await callTool(tool, args);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(nextStep);
  });

  it("saves nothing when create_note is rejected", async () => {
    await callTool("create_note", { account: "Rejected Co", body: "Hi", due_date: "Friday" });
    const list = await callTool("list_notes", { limit: 50 });
    expect(list.content[0]!.text).not.toContain("Rejected Co");
  });
});

describe("a delete of a missing note", () => {
  it("says plainly that nothing was deleted", async () => {
    const result = await callTool("delete_note", { id: MISSING_ID });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Nothing was deleted.");
  });
});

// Real KV can fail (an outage, or the free plan's daily write limit). The tests
// make the local KV fail on purpose and check what the model would see.
describe("storage failures", () => {
  const INTERNAL = "KV PUT failed: 429 internal-detail-xyz";

  afterEach(() => vi.restoreAllMocks());

  it("turn a failed write into a safe, retryable error with no internal details", async () => {
    vi.spyOn(env.NOTES, "put").mockRejectedValueOnce(new Error(INTERNAL));
    // Keep the expected error log out of the test output, but check it is written.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await callTool("create_note", { account: "Outage Co", body: "During an outage." });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(
      "Notes storage is not available right now. The note was not saved, so it is safe to try again. Try again in a minute.",
    );
    expect(JSON.stringify(result)).not.toContain("internal-detail-xyz");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("internal-detail-xyz"));
  });

  it("turn a failed read into an error that says nothing changed", async () => {
    vi.spyOn(env.NOTES, "get").mockRejectedValueOnce(new Error(INTERNAL));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await callTool("get_note", { id: MISSING_ID });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Nothing was changed.");
  });
});
