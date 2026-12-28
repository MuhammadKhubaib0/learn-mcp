-- Migration 0001: the two roles the Worker uses, and the two tables that no
-- business feature owns. The business tables come in README prompt 4.
--
-- Roles:
--   neondb_owner       runs migrations, from your computer only. Neon gave it
--                      BYPASSRLS, so it skips row-level security: the Worker must
--                      never connect as it.
--   stockroom_app      the CONNECTOR: the only role the Worker logs in as, through
--                      Hyperdrive. It gets only what a migration grants it, and
--                      NOBYPASSRLS. No password here: this file is committed.
--                      scripts/set-connector-password.ts sets a random one per
--                      branch; until then the role can't log in.
--   stockroom_auditor  NOLOGIN. The Worker switches to it with SET LOCAL ROLE to
--                      write the audit log, so ordinary tool code can't.
--
-- Roles are made in SQL, not in the Neon console: a role made in the console
-- joins neon_superuser and gets BYPASSRLS. Each branch is its own Postgres, and a
-- branch copied from one that ran this file already has them, so create once.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    create role stockroom_app login nobypassrls nosuperuser nocreatedb nocreaterole noinherit noreplication;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'stockroom_auditor') then
    create role stockroom_auditor nologin nobypassrls nosuperuser nocreatedb nocreaterole noinherit noreplication;
  end if;
end
$$;

-- May look up objects in the schema, but never create any.
revoke create on schema public from public;
grant usage on schema public to stockroom_app, stockroom_auditor;
-- May switch to the auditor role, without having its rights the rest of the time.
grant stockroom_auditor to stockroom_app with inherit false, set true;

-- ---- The audit log: who did what ------------------------------------------------
-- IDs, the action, the outcome and the time only: never arguments, results, names,
-- emails or secrets. Nobody can change a row, and only rows older than 90 days can
-- be deleted.
create table public.audit_log (
  org_id     text        not null check (org_id <> ''),
  audit_id   uuid        not null default gen_random_uuid(),
  at         timestamptz not null default now(),
  user_id    text        not null check (user_id <> '' and length(user_id) <= 128),
  client_id  text        check (length(client_id) <= 128),
  request_id text        check (length(request_id) <= 64),
  action     text        not null check (action ~ '^[a-z_/]{1,64}$'),
  outcome    text        not null check (outcome in ('ok', 'refused', 'limited', 'error', 'threw', 'input_required', 'invalid_input')),
  subject    text        check (subject ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  ms         integer     check (ms >= 0),
  primary key (org_id, audit_id)
);
create index audit_log_by_time on public.audit_log (org_id, at desc);

-- ---- Used confirmations: each one works once --------------------------------------
-- The key does the work: adding the same confirmation twice is impossible.
create table public.used_confirmations (
  org_id  text        not null check (org_id <> ''),
  nonce   uuid        not null,
  used_at timestamptz not null default now(),
  primary key (org_id, nonce)
);

-- ---- Row-level security: a role sees and writes only the company set for the
-- transaction. FORCE applies it to the tables' owner too.
alter table public.audit_log enable row level security;
alter table public.audit_log force row level security;
create policy tenant_isolation on public.audit_log
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
-- RESTRICTIVE, so it is AND-ed with the rule above: a DELETE must also be on a row
-- older than 90 days.
create policy delete_only_old on public.audit_log as restrictive for delete
  using (at < now() - interval '90 days');

alter table public.used_confirmations enable row level security;
alter table public.used_confirmations force row level security;
create policy tenant_isolation on public.used_confirmations
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- ---- Grants: only what the code uses ------------------------------------------------
grant select on public.audit_log to stockroom_app;
grant insert, delete on public.audit_log to stockroom_auditor;
grant select (org_id, at) on public.audit_log to stockroom_auditor; -- its DELETE's own WHERE
grant insert, select on public.used_confirmations to stockroom_app;
-- TRUNCATE would skip row-level security, so no one may run it.
revoke truncate on all tables in schema public from public, stockroom_app, stockroom_auditor, neondb_owner;
