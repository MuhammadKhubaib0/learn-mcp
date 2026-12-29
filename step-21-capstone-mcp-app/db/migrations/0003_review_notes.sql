-- Migration 0003: each company's own notes for the weekly review (NOTES.md).
--
-- One optional text on the company's settings row. It is ONE value, written and
-- replaced as a whole, so it needs no table of its own (3NF). null = none yet.
--
-- The notes are DATA that the server quotes to the model. No backtick, which
-- could close the quoted block in the skill, and no control character except a
-- line break. The tool checks the same (src/review.ts); this covers every other way in.
--
-- company_settings already has forced row-level security and stockroom_app may
-- already read it. It may change only the columns named here and in 0002.
alter table public.company_settings
  add column review_notes text
    check (length(review_notes) between 1 and 1000
           and translate(review_notes, E'\n', '') !~ '[`[:cntrl:]]');

grant update (review_notes) on public.company_settings to stockroom_app;
