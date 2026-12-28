-- Migration 0002: products, suppliers, stock and purchase orders (NOTES.md).
--
-- The rules every table here follows:
--   * org_id is in the primary key AND in every foreign key, so a row can only
--     point at a row of the same company. A key without it could point across.
--   * Row-level security is on and FORCED, with the one company policy.
--   * stockroom_app gets only what the code uses. Movements and order lines are
--     never changed or deleted: they have no such grant.
--   * Nothing that can be worked out is stored: not the stock (the sum of the
--     movements), not what was received, not an order's total (3NF).

-- ---- One name, however it is typed --------------------------------------------------
-- Capital letters, extra spaces and invisible characters don't make a new name.
-- One function for the unique indexes and for every search, so the two can't
-- disagree. IMMUTABLE (it reads no table), as an index needs.
create function public.name_key(value text) returns text
  language sql immutable strict parallel safe
  return lower(btrim(regexp_replace(
    regexp_replace(normalize(value, NFKC), '[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]', '', 'g'),
    '\s+', ' ', 'g')));

-- ---- Settings: one row a company, and none until a manager changes something ---------
create table public.company_settings (
  org_id     text        primary key check (org_id <> ''),
  currency   text        not null default 'PKR' check (currency ~ '^[A-Z]{3}$'),
  time_zone  text        not null default 'Asia/Karachi' check (length(time_zone) between 1 and 64),
  updated_by text        not null,
  updated_at timestamptz not null default now()
);

-- ---- Products -------------------------------------------------------------------------
create table public.products (
  org_id        text        not null check (org_id <> ''),
  code          text        not null check (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  name          text        not null check (length(name) between 1 and 80 and name_key(name) <> ''),
  unit          text        not null check (length(unit) between 1 and 20), -- what one is: box, bag, bottle
  reorder_level integer     not null check (reorder_level between 0 and 1000000),
  target_level  integer     not null check (target_level between 1 and 1000000),
  created_by    text        not null,
  created_at    timestamptz not null default now(),
  primary key (org_id, code),
  check (target_level > reorder_level)
);
create unique index products_one_name on public.products (org_id, name_key(name));

-- One row per nickname or Urdu name.
create table public.product_other_names (
  org_id       text not null,
  product_code text not null,
  name         text not null check (length(name) between 1 and 80 and name_key(name) <> ''),
  primary key (org_id, product_code, name),
  foreign key (org_id, product_code) references public.products (org_id, code)
);
create unique index product_other_names_one_name on public.product_other_names (org_id, name_key(name));

-- ---- Suppliers -------------------------------------------------------------------------
create table public.suppliers (
  org_id        text          not null check (org_id <> ''),
  supplier_id   uuid          not null default gen_random_uuid(),
  name          text          not null check (length(name) between 1 and 80 and name_key(name) <> ''),
  delivery_days integer       not null check (delivery_days between 0 and 365),
  min_order     numeric(12,2) not null default 0 check (min_order >= 0), -- the smallest order they take, in money
  note          text          check (length(note) between 1 and 300),
  created_by    text          not null,
  created_at    timestamptz   not null default now(),
  primary key (org_id, supplier_id)
);
create unique index suppliers_one_name on public.suppliers (org_id, name_key(name));

-- What a supplier charges for a product, by the pack.
create table public.product_suppliers (
  org_id       text          not null,
  product_code text          not null,
  supplier_id  uuid          not null,
  pack_size    integer       not null check (pack_size between 1 and 100000), -- units in one pack
  pack_price   numeric(12,2) not null check (pack_price > 0),
  preferred    boolean       not null default false,
  primary key (org_id, product_code, supplier_id),
  foreign key (org_id, product_code) references public.products (org_id, code),
  foreign key (org_id, supplier_id) references public.suppliers (org_id, supplier_id)
);
create unique index product_suppliers_one_preferred on public.product_suppliers (org_id, product_code) where preferred;
create index product_suppliers_by_supplier on public.product_suppliers (org_id, supplier_id);

-- ---- Purchase orders ---------------------------------------------------------------------
create table public.purchase_orders (
  org_id          text        not null check (org_id <> ''),
  order_number    integer     not null check (order_number > 0), -- 1, 2, 3... in each company, shown as PO-0001
  supplier_id     uuid        not null,
  status          text        not null default 'waiting' check (status in ('waiting', 'approved', 'cancelled')),
  note            text        check (length(note) between 1 and 300),
  idempotency_key text        not null check (idempotency_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  created_by      text        not null,
  created_at      timestamptz not null default now(),
  decided_by      text,
  decided_at      timestamptz,
  primary key (org_id, order_number),
  unique (org_id, idempotency_key),
  foreign key (org_id, supplier_id) references public.suppliers (org_id, supplier_id),
  check ((status = 'waiting') = (decided_by is null)),
  check ((decided_by is null) = (decided_at is null))
);
create index purchase_orders_by_status on public.purchase_orders (org_id, status, order_number desc);

-- pack_size and pack_price are copies on purpose: the price at that time, which
-- must not move when the supplier's price does.
create table public.purchase_order_lines (
  org_id       text          not null,
  order_number integer       not null,
  product_code text          not null,
  quantity     integer       not null check (quantity between 1 and 1000000), -- in units, not packs
  pack_size    integer       not null check (pack_size >= 1),
  pack_price   numeric(12,2) not null check (pack_price > 0),
  primary key (org_id, order_number, product_code),
  foreign key (org_id, order_number) references public.purchase_orders (org_id, order_number),
  foreign key (org_id, product_code) references public.products (org_id, code),
  check (quantity % pack_size = 0) -- suppliers sell whole packs
);
create index purchase_order_lines_by_product on public.purchase_order_lines (org_id, product_code);

-- ---- Stock movements: every change, only ever added -----------------------------------------
create table public.stock_movements (
  org_id          text        not null check (org_id <> ''),
  movement_id     uuid        not null default gen_random_uuid(),
  product_code    text        not null,
  type            text        not null check (type in ('opening', 'in', 'out', 'damaged', 'correction')),
  change          integer     not null check (change between -1000000 and 1000000), -- plus or minus
  order_number    integer,    -- the purchase order a delivery belongs to
  idempotency_key text        not null check (idempotency_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  recorded_by     text        not null,
  recorded_at     timestamptz not null default now(),
  primary key (org_id, movement_id),
  unique (org_id, idempotency_key),
  foreign key (org_id, product_code) references public.products (org_id, code),
  -- A delivery can only be for a product that is on that order.
  foreign key (org_id, order_number, product_code) references public.purchase_order_lines (org_id, order_number, product_code),
  check (case type when 'opening' then change >= 0 when 'in' then change > 0
                   when 'correction' then change <> 0 else change < 0 end),
  check (order_number is null or type = 'in')
);
create unique index stock_movements_one_opening on public.stock_movements (org_id, product_code) where type = 'opening';
create index stock_movements_by_product on public.stock_movements (org_id, product_code, recorded_at desc);
create index stock_movements_by_order on public.stock_movements (org_id, order_number, product_code) where order_number is not null;

-- ---- Row-level security: the same rule on every table ----------------------------------------
do $$
declare t text;
begin
  foreach t in array array['company_settings', 'products', 'product_other_names', 'suppliers', 'product_suppliers',
                           'purchase_orders', 'purchase_order_lines', 'stock_movements'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy tenant_isolation on public.%I
                      using (org_id = current_setting(''app.tenant_id'', true))
                      with check (org_id = current_setting(''app.tenant_id'', true))', t);
  end loop;
end
$$;

-- ---- Grants: only what the code uses ----------------------------------------------------------
grant select, insert on public.company_settings, public.products, public.product_other_names, public.suppliers,
  public.product_suppliers, public.purchase_orders, public.purchase_order_lines, public.stock_movements to stockroom_app;
grant update (currency, time_zone, updated_by, updated_at) on public.company_settings to stockroom_app;
grant update (name, unit, reorder_level, target_level) on public.products to stockroom_app;
grant delete on public.product_other_names to stockroom_app; -- a manager takes a wrong nickname off
grant update (name, delivery_days, min_order, note) on public.suppliers to stockroom_app;
grant update (pack_size, pack_price, preferred) on public.product_suppliers to stockroom_app;
-- An order's supplier, note and lines can never change after it is made: only the decision.
grant update (status, decided_by, decided_at) on public.purchase_orders to stockroom_app;
-- TRUNCATE would skip row-level security, so no one may run it.
revoke truncate on all tables in schema public from public, stockroom_app, stockroom_auditor, neondb_owner;
