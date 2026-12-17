-- Step 16: the audit log of tool calls (risk R13 in SECURITY.md).
--
-- One row per tool call, task method and events method: who (company, user,
-- client), what (the tool or method), when, how it ended, and how long it took.
-- Never arguments, results, names, emails or secrets. For a few destructive
-- tools, one non-personal ID of what was acted on (an order, import, report or
-- document ID, or a removed member's user ID, never their email).
--
-- Who may do what:
-- - stockroom_auditor (new, NOLOGIN, like stockroom_publisher in 0018): the
--   Worker switches to it with SET LOCAL ROLE to write a row. It may only
--   INSERT, and DELETE rows older than 90 days (the retention clean-up).
-- - stockroom_app (the connector): SELECT only, for the admin-only
--   get_audit_log tool. It can't insert, change or delete a row.
-- - Nobody can UPDATE a row: a written row never changes.
-- Row-level security is forced, as on every company table: each role sees and
-- writes only the company set for the transaction. A second, DELETE-only policy
-- allows deleting only rows older than 90 days, so even a bug can't delete
-- recent ones.
--
-- Nothing here deletes or changes existing data: one new table, one new role.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_auditor') then
    create role stockroom_auditor nologin nobypassrls nosuperuser nocreatedb nocreaterole noinherit noreplication;
  end if;
end
$$;

create table public.audit_log (
  org_id     text        not null check (org_id <> ''),
  audit_id   uuid        not null default gen_random_uuid(),
  at         timestamptz not null default now(),
  user_id    text        not null check (user_id <> '' and length(user_id) <= 128),
  client_id  text        check (length(client_id) <= 128),
  request_id text        check (length(request_id) <= 64),
  action     text        not null check (action ~ '^[a-z_/]{1,64}$'),
  outcome    text        not null check (outcome in ('ok', 'refused', 'limited', 'error', 'threw', 'not_found', 'input_required')),
  subject    text        check (subject is null or subject ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  ms         integer     check (ms >= 0),
  primary key (org_id, audit_id)
);
create index audit_log_by_time on public.audit_log (org_id, at desc);

comment on table public.audit_log is
  'Step 16: one row per tool call, task method and events method. IDs, the action, the outcome and the time only: never arguments, results, names, emails or secrets. Kept 90 days.';

alter table public.audit_log enable row level security;
alter table public.audit_log force row level security;
-- The usual rule, for every role and command: only the company set for the transaction.
create policy tenant_isolation on public.audit_log
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
-- Policies for the same command are OR-ed only when PERMISSIVE; this one is
-- RESTRICTIVE, so it is AND-ed with tenant_isolation: a DELETE must also be on
-- a row older than 90 days.
create policy delete_only_old on public.audit_log as restrictive for delete
  using (at < now() - interval '90 days');

grant usage on schema public to stockroom_auditor;
grant insert, delete on public.audit_log to stockroom_auditor;
-- A DELETE's own WHERE clause needs to read the columns it names: only these two.
grant select (org_id, at) on public.audit_log to stockroom_auditor;
grant select on public.audit_log to stockroom_app;
revoke truncate on public.audit_log from public, stockroom_app, stockroom_auditor, neondb_owner;

-- stockroom_app may switch to it (SET), without inheriting its rights.
grant stockroom_auditor to stockroom_app with inherit false, set true;
