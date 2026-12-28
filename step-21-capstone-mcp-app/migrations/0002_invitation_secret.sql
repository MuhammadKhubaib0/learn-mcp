-- Migration 0002: the one-time invitation link (NOTES.md, rule 4).
--
-- secretHash is the SHA-256 of the secret in an invitation link. The secret itself
-- is never stored. It is in the plugin's schema too (src/auth-options.ts), so the
-- Better Auth CLI knows the column.
alter table "invitation" add column "secretHash" text;
create unique index "invitation_secretHash_uidx" on "invitation" ("secretHash");
