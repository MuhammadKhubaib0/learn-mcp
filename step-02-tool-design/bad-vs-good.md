# Bad vs good: `save` vs `create_note`

Both tools save a note to the same KV namespace. `save` ([src/bad-tool.ts](src/bad-tool.ts)) is designed badly on purpose, and `create_note` ([src/server.ts](src/server.ts)) is the real one. The model never reads our code. It chooses and fills in tools only from what `tools/list` sends it, so that's what this page compares. Every claim below is checked by [test/bad-tool.test.ts](test/bad-tool.test.ts).

`save` is not registered on the live server: next to `create_note` it would confuse the model.

## What the model sees

**`save`**: a name and two fields. `"info": {}` is an empty schema, which means "anything at all".

```json
{
  "name": "save",
  "inputSchema": {
    "type": "object",
    "properties": { "text": { "type": "string" }, "info": {} },
    "required": ["text"]
  }
}
```

**`create_note`** (abridged): a title, a description that says when to use it and what comes back, a limit and an example on every field, a fixed list of kinds, no extra fields allowed, and annotations.

```json
{
  "name": "create_note",
  "title": "Create an account note",
  "description": "Save a new note about a customer account, such as a call summary or a follow-up to do. Use this only when the user asks to record, save or add a note. Returns the new note's ID. Each call creates a separate note, so calling it twice saves two copies.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "account": { "type": "string", "minLength": 1, "maxLength": 100, "description": "The customer account the note is about, for example \"Karachi Foods\". …" },
      "body": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "The note itself, in the user's words, …" },
      "kind": { "type": "string", "enum": ["call", "meeting", "email", "follow_up", "other"], "default": "other", "description": "…" }
    },
    "required": ["account", "body"],
    "additionalProperties": false
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false }
}
```

## Six differences, and what each one does to the model

| | `save` (bad) | `create_note` (good) | Why the good one gets called correctly more often |
|---|---|---|---|
| 1. Name | `save`: save what? | `create_note` | A model picks tools by name first. "save" could mean a note, a file or settings, so the model may call it for the wrong request, or skip it for "write down that Ali called" |
| 2. Title and description | None | Says when to use it, what it returns, and that two calls save two notes | The description is the only instruction the model gets. Without one it must guess, and guesses differ between Claude and ChatGPT |
| 3. Schema | `text` has no limits; `info` accepts anything | Required fields, length limits, an enum for `kind`, no unknown fields | Bad input fails early with a message that says what to fix. With `save`, an empty note or a 50-page paste is accepted, and anything put in `info` is silently thrown away |
| 4. Fields | No account | `account` is required | The customer is the most important fact in a sales note. With `save`, the model either crams it into `text` (inconsistent) or leaves it out (the note is useless later) |
| 5. Annotations | None | All four set | With no hints, hosts must assume the tool might destroy data, so Claude and ChatGPT ask before every call. `create_note` is honestly marked as a write that destroys nothing |
| 6. Result | `"ok"` | `Saved note n_… for Karachi Foods`, plus `structuredContent` with the full note | After `"ok"` the model has no ID, so it can't read, correct or delete the note it just made, and it can't tell the user which note was saved |

## In one line

A tool's name, description and schema are its prompt. `save` makes the model guess, then accepts the guess and hides the result. `create_note` tells the model exactly when and how to call it, rejects a wrong call with a fix, and hands back what the next call needs.
