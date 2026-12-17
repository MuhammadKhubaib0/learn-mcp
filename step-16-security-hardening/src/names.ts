// Names people choose (step 16, risk R9 in SECURITY.md): display names at
// sign-up and company names. Anyone can sign up, so a name is outsider-written
// text that later appears in tool results (list_company_members, whoami,
// invitations). It must be short, one line, and plain.
//
// Rules: trimmed; 1 to MAX_NAME characters; no control characters (which
// includes line breaks and tabs), and no invisible direction or formatting
// marks (they can make text read differently from how it's stored).

import { APIError } from "better-auth/api";

export const MAX_NAME = 80;

// \p{Cc}: control characters (line breaks, tabs, NUL...). \p{Cf}: invisible
// formatting, such as zero-width spaces and right-to-left overrides.
const FORBIDDEN = /[\p{Cc}\p{Cf}]/u;

/** The reason a name is refused, or null if it's fine. */
export function nameProblem(raw: unknown, what = "Name"): string | null {
  if (typeof raw !== "string") return `${what} must be text.`;
  const name = raw.trim();
  if (name.length === 0) return `${what} can't be empty.`;
  if ([...name].length > MAX_NAME) return `${what} can be at most ${MAX_NAME} characters.`;
  if (FORBIDDEN.test(name)) return `${what} must be one line of plain text, without line breaks or hidden characters.`;
  return null;
}

/** For Better Auth's hooks: refuses a bad name with a clear 400, never saves it. */
export function requireGoodName(raw: unknown, what = "Name"): void {
  const problem = nameProblem(raw, what);
  if (problem) throw new APIError("BAD_REQUEST", { message: problem });
}
