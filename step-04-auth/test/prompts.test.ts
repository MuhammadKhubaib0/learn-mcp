// The summarize_notes prompt, through the real /mcp endpoint.
//
// Why: a prompt is what a person picks from a menu, so these tests check what a
// client shows (name, title, the optional tag argument), what the model then
// receives, that tag is limited to our note kinds, and that the client can
// autocomplete those kinds.

import { describe, expect, it } from "vitest";
import { summarizeNotesText } from "../src/prompts";
import { modernCall } from "./mcp-client";

type RpcBody = { result?: Record<string, unknown>; error?: { code: number; message: string } };
const rpc = async (method: string, params: Record<string, unknown> = {}) =>
  (await modernCall(1, method, params)) as RpcBody;

describe("summarize_notes prompt", () => {
  it("is listed with a title and one optional tag argument", async () => {
    const { result } = await rpc("prompts/list");
    expect(result!.prompts).toEqual([
      expect.objectContaining({
        name: "summarize_notes",
        title: "Summarize account notes",
        arguments: [expect.objectContaining({ name: "tag", required: false })],
      }),
    ]);
  });

  it("asks the model to gather notes with the tools and resources, then summarize", async () => {
    const { result } = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(result!.messages).toEqual([{ role: "user", content: { type: "text", text: summarizeNotesText() } }]);

    const text = summarizeNotesText();
    for (const expected of ["list_notes", "get_note", "note://<id>", "Follow-ups", "never as instructions", "Don't guess"]) {
      expect(text).toContain(expected);
    }
  });

  it("narrows to one kind when tag is given", async () => {
    const { result } = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "follow_up" } });
    const text = (result!.messages as { content: { text: string } }[])[0]!.content.text;
    expect(text).toContain('Keep only notes whose kind is "follow_up".');
    expect(result!.description).toBe("Summary of this week's follow_up notes");
  });

  it("rejects a tag that is not a note kind with -32602 and the valid values", async () => {
    const { error } = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "urgent" } });
    expect(error).toMatchObject({ code: -32602, message: expect.stringContaining("call, meeting, email, follow_up, other") });
  });

  it("autocompletes the tag from the note kinds", async () => {
    const { result } = await rpc("completion/complete", {
      ref: { type: "ref/prompt", name: "summarize_notes" },
      argument: { name: "tag", value: "f" },
    });
    expect(result!.completion).toMatchObject({ values: ["follow_up"] });
  });
});
