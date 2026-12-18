-- Step 16: a least-privilege database role for the work no person is behind.
--
-- The outbox safety net (sweepCompany) and the publish step (the events queue's
-- "publish" messages) run as the service identity, not as a person. They need
-- only two things: read event_outbox, and set published_at. Today they connect
-- as stockroom_app, which can also write orders, customers, settings and more.
--
-- stockroom_publisher can do ONLY those two things. It can't log in: the code
-- switches to it inside one transaction with SET LOCAL ROLE, right after the
-- company is set, and the switch ends with that transaction. Row-level security
-- still applies to it (the policy is for every role, and it has no BYPASSRLS),
-- so it sees only the one company set for the transaction.
--
-- What this protects against: a bug in the sweep or publish code that writes
-- somewhere it shouldn't. Postgres refuses the write. What it doesn't: code
-- that runs RESET ROLE first (SECURITY.md has the limit).
--
-- Nothing here deletes or changes data.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_publisher') then
    create role stockroom_publisher nologin nobypassrls nosuperuser nocreatedb nocreaterole noinherit noreplication;
  end if;
end
$$;

grant usage on schema public to stockroom_publisher;
grant select on public.event_outbox to stockroom_publisher;
grant update (published_at) on public.event_outbox to stockroom_publisher;
revoke truncate on public.event_outbox from stockroom_publisher;

-- stockroom_app may switch to it (SET), but doesn't gain its rights by default
-- (INHERIT FALSE), so stockroom_app's own privileges stay exactly as they were.
grant stockroom_publisher to stockroom_app with inherit false, set true;
