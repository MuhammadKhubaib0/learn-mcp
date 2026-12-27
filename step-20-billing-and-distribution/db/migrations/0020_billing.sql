-- Step 20: billing. Which plan each company has, and how a payment on Stripe's
-- page is tied back to the company that started it.
--
-- Four tables:
--   plans              the three plans: price, monthly calls, Stripe price ID. No company data.
--   company_plans      one row per company that has ever paid. No row = Free.
--   checkout_sessions  which company started each Stripe Checkout session.
--   stripe_events      the Stripe events already processed, so each counts once.
--
-- Like the tenants catalog (0009), only the SHARED database's copy is used, for
-- every company on either tier. In a dedicated database the tables stay unused.
--
-- Two new roles, neither of which can log in:
--   stockroom_billing          the Worker's billing code switches to it with SET LOCAL
--                              ROLE, like stockroom_publisher (0018). It alone may write
--                              the three company tables. stockroom_app can only read plans
--                              and its own company's plan, so a bug in a sales tool can't
--                              give a company a plan it didn't pay for.
--   stockroom_checkout_lookup  owns the one lookup below, and nothing switches to it.
--
-- The narrow lookup: a Stripe webhook arrives with no signed-in user, so no company
-- is set and forced row-level security hides every session. The function
-- company_for_checkout_session answers one question, "which company started this
-- session?", with the company ID only. Everything after that runs with that
-- company set, under the usual policy.
--
-- Nothing here deletes or changes existing data.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_billing') then
    create role stockroom_billing nologin nobypassrls nosuperuser nocreatedb nocreaterole noinherit noreplication;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'stockroom_checkout_lookup') then
    create role stockroom_checkout_lookup nologin nobypassrls nosuperuser nocreatedb nocreaterole noinherit noreplication;
  end if;
end
$$;

-- ---- The plans ------------------------------------------------------------------

create table public.plans (
  plan                text    primary key check (plan in ('free', 'pro', 'team')),
  name                text    not null,
  monthly_price_cents integer not null check (monthly_price_cents >= 0),
  monthly_calls       integer not null check (monthly_calls > 0),
  -- Filled in by scripts/stripe-setup.ts, because every Stripe account has its own.
  stripe_price_id     text    unique check (stripe_price_id ~ '^price_[A-Za-z0-9_]+$'),
  constraint plans_free_costs_nothing check ((plan = 'free') = (monthly_price_cents = 0))
);
comment on table public.plans is
  'The three plans, in US dollars per company per month. The same for every company; changed only by the operator.';

insert into public.plans (plan, name, monthly_price_cents, monthly_calls) values
  ('free', 'Free',    0,   100),
  ('pro',  'Pro',  1900,  2000),
  ('team', 'Team', 4900, 10000);

-- ---- Each company's plan ----------------------------------------------------------

create table public.company_plans (
  org_id                 text        not null check (org_id <> ''),
  plan                   text        not null references public.plans (plan) check (plan <> 'free'),
  -- Stripe's own word for the subscription's state (active, past_due, canceled, ...).
  status                 text        not null check (status ~ '^[a-z_]{1,40}$'),
  stripe_subscription_id text        not null unique check (stripe_subscription_id ~ '^sub_[A-Za-z0-9_]+$'),
  -- The plan counts only until this moment, so it ends even if a message from
  -- Stripe is lost. Null = no paid access now.
  access_until           timestamptz,
  -- When Stripe created the newest event applied here: an older one is ignored.
  last_event_created     bigint      not null check (last_event_created > 0),
  updated_at             timestamptz not null default now(),
  primary key (org_id)
);
comment on table public.company_plans is
  'Step 20: the plan each paying company has. No row, or access_until in the past, means Free. Changed only by a verified Stripe webhook.';

-- ---- Who started each Checkout session ---------------------------------------------

create table public.checkout_sessions (
  org_id     text        not null check (org_id <> ''),
  session_id text        not null unique check (session_id ~ '^cs_[A-Za-z0-9_]+$'),
  user_id    text        not null check (user_id <> '' and length(user_id) <= 128),
  plan       text        not null references public.plans (plan) check (plan <> 'free'),
  status     text        not null default 'open' check (status in ('open', 'completed', 'expired')),
  created_at timestamptz not null default now(),
  primary key (org_id, session_id)
);
-- One open session per company, so two admins can't both pay for it.
create unique index checkout_sessions_one_open on public.checkout_sessions (org_id) where status = 'open';
comment on table public.checkout_sessions is
  'Step 20: the company that started each Stripe Checkout session. This record, never Stripe metadata, says whose plan a payment changes.';

-- ---- Events already processed -------------------------------------------------------

create table public.stripe_events (
  org_id        text        not null check (org_id <> ''),
  event_id      text        not null check (event_id ~ '^evt_[A-Za-z0-9_]+$'),
  type          text        not null check (length(type) <= 100),
  event_created bigint      not null,
  outcome       text        not null check (outcome in ('applied', 'older', 'other_subscription')),
  processed_at  timestamptz not null default now(),
  primary key (org_id, event_id)
);
comment on table public.stripe_events is
  'Step 20: each Stripe event processed, once. IDs, the type and the outcome only, never the event itself.';

-- ---- Row-level security: the usual rule on every company table -----------------------

alter table public.company_plans enable row level security;
alter table public.company_plans force row level security;
create policy tenant_isolation on public.company_plans
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.checkout_sessions enable row level security;
alter table public.checkout_sessions force row level security;
create policy tenant_isolation on public.checkout_sessions
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
-- The one exception, for the lookup's own role only, and read-only.
create policy webhook_lookup on public.checkout_sessions
  for select to stockroom_checkout_lookup using (true);

alter table public.stripe_events enable row level security;
alter table public.stripe_events force row level security;
create policy tenant_isolation on public.stripe_events
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- ---- Who may do what -------------------------------------------------------------------

grant select on public.plans, public.company_plans to stockroom_app;

grant usage on schema public to stockroom_billing;
grant select on public.plans to stockroom_billing;
grant select, insert, update on public.company_plans to stockroom_billing;
grant select, insert on public.checkout_sessions, public.stripe_events to stockroom_billing;
grant update (status) on public.checkout_sessions to stockroom_billing;
-- stockroom_app may switch to it (SET), without inheriting its rights.
grant stockroom_billing to stockroom_app with inherit false, set true;

revoke truncate on public.plans, public.company_plans, public.checkout_sessions, public.stripe_events
  from public, stockroom_app, stockroom_billing, stockroom_checkout_lookup, neondb_owner;

-- ---- The narrow lookup --------------------------------------------------------------------

grant usage on schema public to stockroom_checkout_lookup;
grant select (session_id, org_id) on public.checkout_sessions to stockroom_checkout_lookup;

-- SECURITY DEFINER runs it as its owner. That owner is the lookup role, which can
-- read two columns of one table, not neondb_owner, which could read everything.
-- The empty search_path stops anyone swapping in another table by name.
create function public.company_for_checkout_session(wanted_session_id text) returns text
  language sql stable security definer set search_path = ''
  as $$ select org_id from public.checkout_sessions where session_id = wanted_session_id $$;
comment on function public.company_for_checkout_session(text) is
  'Step 20: the company that started one Stripe Checkout session, or null. For the webhook, which has no signed-in user.';

-- Only the billing role may call it: not every role (Postgres's default), and not stockroom_app.
revoke all on function public.company_for_checkout_session(text) from public;
grant execute on function public.company_for_checkout_session(text) to stockroom_billing;

-- Handing a function to another role needs two rights for a moment: SET on that
-- role for us, and CREATE on the schema for it. Both are taken back straight away.
grant stockroom_checkout_lookup to current_user with inherit false, set true;
grant create on schema public to stockroom_checkout_lookup;
alter function public.company_for_checkout_session(text) owner to stockroom_checkout_lookup;
revoke create on schema public from stockroom_checkout_lookup;
revoke stockroom_checkout_lookup from current_user;
