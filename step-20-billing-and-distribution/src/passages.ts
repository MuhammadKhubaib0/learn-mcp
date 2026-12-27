// Splits a policy document into passages: ONE passage per numbered rule.
//
// Plan (why it looks like this):
// 1. A rule is the unit a sales rep asks about ("what discount can I give a
//    new customer?"), so it is the unit we embed, find and cite. A whole file
//    as one vector would blur discounts, returns and credit into one point.
// 2. Each passage keeps its REAL line number in the file, counting the title,
//    the owner line and the blank line, so a citation like
//    "discounts.md line 4" can be checked by opening the file.
// 3. The format is strict and the errors say exactly what is wrong. The same
//    splitter runs in npm run embed and (prompt 6) in the admin tool that
//    adds a document, where the text comes from a model and must be checked:
//      # Title
//      Owner: Someone
//      (blank line)
//      1. First rule.
//      2. Second rule.
// 4. Limits (20 KB, 100 rules, 1,000 characters a rule) keep one document
//    from costing much to embed or flooding the search results. They match
//    the column checks in migration 0011.
// 5. Pure: no database, no Cloudflare, so Node and the Worker both use it.

export const MAX_DOCUMENT_BYTES = 20_000;
export const MAX_RULES = 100;
export const MAX_RULE_CHARS = 1_000;
export const MAX_TITLE_CHARS = 120;

export type Passage = { line: number; content: string };
export type PolicyDocument = { title: string; owner: string; passages: Passage[] };

export class PolicyFormatError extends Error {}

export function splitPolicy(text: string): PolicyDocument {
  if (new TextEncoder().encode(text).length > MAX_DOCUMENT_BYTES) {
    throw new PolicyFormatError(`The document is over ${MAX_DOCUMENT_BYTES / 1000} KB; split it into smaller documents.`);
  }
  // Windows line endings count as one line break, like an editor shows them.
  const lines = text.replace(/\r\n?/g, "\n").split("\n");

  const titleMatch = /^# (.+)$/.exec(lines[0] ?? "");
  if (!titleMatch) throw new PolicyFormatError('Line 1 must be the title, starting with "# ".');
  const title = titleMatch[1]!.trim();
  if (title.length > MAX_TITLE_CHARS) throw new PolicyFormatError(`The title is longer than ${MAX_TITLE_CHARS} characters.`);

  const ownerMatch = /^Owner: (.+)$/.exec(lines[1] ?? "");
  if (!ownerMatch) throw new PolicyFormatError('Line 2 must say who owns the policy, as "Owner: <role>".');
  if ((lines[2] ?? "").trim() !== "") throw new PolicyFormatError("Line 3 must be blank.");

  const passages: Passage[] = [];
  lines.forEach((raw, index) => {
    if (index < 3) return;
    const line = raw.trim();
    if (line === "") return;
    const rule = /^(\d+)\. (.+)$/.exec(line);
    const lineNumber = index + 1; // files count lines from 1
    if (!rule) throw new PolicyFormatError(`Line ${lineNumber} isn't a numbered rule ("1. ..."). Put each rule on one line.`);
    const expected = passages.length + 1;
    if (Number(rule[1]) !== expected) throw new PolicyFormatError(`Line ${lineNumber} is rule ${rule[1]}, but rule ${expected} was expected next.`);
    const content = rule[2]!.trim();
    if (content.length > MAX_RULE_CHARS) throw new PolicyFormatError(`Rule ${expected} (line ${lineNumber}) is over ${MAX_RULE_CHARS} characters.`);
    passages.push({ line: lineNumber, content });
  });

  if (passages.length === 0) throw new PolicyFormatError("The document has no numbered rules.");
  if (passages.length > MAX_RULES) throw new PolicyFormatError(`The document has ${passages.length} rules; the limit is ${MAX_RULES}.`);
  return { title, owner: ownerMatch[1]!.trim(), passages };
}

/**
 * The text we EMBED for a passage: the document title plus the rule, so
 * "up to 10% on their first order" carries the word "Discount" with it.
 * The stored content (what is cited and shown) stays the rule alone.
 */
export function textToEmbed(title: string, content: string): string {
  return `${title}: ${content}`;
}
