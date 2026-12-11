-- Migration 0013 (step 10): each company's own playbook, the data behind its
-- company-playbook skill: sales targets, product terms and sign-off steps.
--
-- Why plain lists of short text: an admin writes these, and the server renders
-- them into the skill as QUOTED DATA under a fixed heading (src/playbook.ts),
-- never as instructions. Keeping them as short single lines, with no backticks
-- (which could close the quoted block) and no control characters, is checked
-- in the tool (Zod) AND here, so no other path can store anything else.
--
-- One row per company, no shared default: a company without a row has no
-- playbook yet, and the skill says so. Same forced row-level security as every
-- company table. The Worker's connector may read, add and change its OWN
-- company's row (update_company_playbook, admin-only in the tool), never
-- delete it; WITH CHECK refuses a row for any other company.
--
-- Like every migration it runs on every tenant database, so a dedicated
-- company's playbook lives in its own database.

create table public.company_playbooks (
  org_id         text        not null check (org_id <> ''),
  sales_targets  text[]      not null default '{}' check (cardinality(sales_targets) <= 10),
  product_terms  text[]      not null default '{}' check (cardinality(product_terms) <= 10),
  signoff_steps  text[]      not null default '{}' check (cardinality(signoff_steps) <= 8),
  updated_by     text        not null check (updated_by <> ''),
  updated_at     timestamptz not null default now(),
  primary key (org_id),
  -- Each item is 1 to 200 characters (the tool's limit), so the whole list
  -- joined is at most 10 * 201 characters.
  check (length(array_to_string(sales_targets, '|')) <= 2010),
  check (length(array_to_string(product_terms, '|')) <= 2010),
  check (length(array_to_string(signoff_steps, '|')) <= 1608),
  -- No backtick and no control character (line breaks, tabs, escapes) in any item.
  check (array_to_string(sales_targets || product_terms || signoff_steps, ' ') !~ '[`[:cntrl:]]'),
  -- No empty or NULL items.
  check (array_position(sales_targets || product_terms || signoff_steps, '') is null),
  check (array_position(sales_targets || product_terms || signoff_steps, null) is null)
);

comment on table public.company_playbooks is
  'One company''s playbook (sales targets, product terms, sign-off steps), rendered into its company-playbook skill as quoted data. No row = not set yet.';

alter table public.company_playbooks enable row level security;
alter table public.company_playbooks force row level security;
create policy tenant_isolation on public.company_playbooks
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update on public.company_playbooks to stockroom_app;
revoke truncate on public.company_playbooks from public, stockroom_app, neondb_owner;
