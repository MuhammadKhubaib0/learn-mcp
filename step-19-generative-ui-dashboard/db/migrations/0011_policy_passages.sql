-- Migration 0011: search by meaning with pgvector (book lessons 19.13 to 19.16).
--
-- Plan (why it looks like this):
-- 1. pgvector is a Postgres extension, so vectors live in the SAME database,
--    the SAME tables layout and under the SAME row-level security as every
--    other company row. No separate vector database, no second copy of any
--    company's data, no second place to enforce tenancy.
-- 2. One passage = one numbered rule of a policy document, stored with its
--    document and the line number it has in the file, so every answer can cite
--    "discounts, line 7" and a person can check it.
-- 3. The company and the embedding sit on the SAME row (lesson 19.13): with the
--    vectors in a separate table, a search filtered after the join can come
--    back short, crowded out by other companies' nearest rows.
-- 4. embedding vector(1024): the column matches the model (bge-m3 on Workers
--    AI gives 1,024 numbers). A vector of any other length is refused by the
--    type itself. embedding_model records which model made it, so a search
--    never compares numbers from two different models (two different maps).
-- 5. Products get a plain description and its embedding, for find_products.
--    The descriptions are written here for the 14 demo products and matched by
--    NAME, so every company that copied the demo (the seed script copies by
--    product_id and name) gets them. Embeddings are filled by `npm run embed`.
-- 6. Forced RLS with the same tenant_isolation policy as migration 0008.
-- 7. The Worker's connector may read both tables, add documents and passages,
--    rename a document, and DELETE passages: add_policy_document (admin-only)
--    replaces a document's passages. RLS limits every one of those to the
--    caller's own company. No TRUNCATE for anyone (it skips RLS).
-- 8. No vector index yet: a dozen passages per company scan exactly in well
--    under a millisecond. Prompt 8 checks with EXPLAIN and adds HNSW.
--
-- Like every migration it runs on every tenant database (db:migrate:all), so a
-- dedicated company's passages live in its own database, next to its data.

create extension if not exists vector;

create table public.policy_documents (
  org_id       text        not null check (org_id <> ''),
  -- A short slug such as "discounts": what citations name.
  document_id  text        not null check (document_id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  title        text        not null check (length(trim(title)) between 1 and 120),
  updated_by   text        not null check (updated_by <> ''),
  updated_at   timestamptz not null default now(),
  primary key (org_id, document_id)
);

create table public.policy_passages (
  org_id           text         not null check (org_id <> ''),
  document_id      text         not null,
  -- The rule's line number IN THE FILE (counting the title, owner and blank
  -- lines), so a citation points at the line a person actually sees.
  line             integer      not null check (line between 1 and 10000),
  content          text         not null check (length(trim(content)) between 1 and 1000),
  embedding        vector(1024) not null,
  embedding_model  text         not null check (embedding_model <> ''),
  primary key (org_id, document_id, line),
  -- The company is in the key, so a passage can only belong to its own
  -- company's document. Deleting a document removes its passages.
  foreign key (org_id, document_id) references public.policy_documents (org_id, document_id) on delete cascade
);

comment on table public.policy_documents is 'Step 08: a company''s policy documents (discounts, returns, credit terms...).';
comment on table public.policy_passages is 'Step 08: one numbered rule per row, with its file line and its bge-m3 embedding (1,024 numbers).';

alter table public.products
  add column description            text         check (description is null or length(trim(description)) between 1 and 300),
  add column description_embedding  vector(1024),
  add column description_model      text,
  -- An embedding always says which model made it, and never exists without text.
  add constraint products_embedding_has_model
    check ((description_embedding is null) = (description_model is null)),
  add constraint products_embedding_has_description
    check (description_embedding is null or description is not null);

comment on column public.products.description is 'Step 08: one plain sentence about the product, searched by meaning (find_products).';

-- One plain sentence per demo product, matched by name in every company that has it.
update public.products p
   set description = d.description
  from (values
    ('Basmati Rice 5kg',        'Long-grain aged basmati rice in a 5 kg bag, for biryani, pulao and everyday family meals.'),
    ('Biscuits Family Pack',    'A large family pack of sweet tea biscuits, a snack to serve with tea or pack in lunch boxes.'),
    ('Black Tea 950g',          'Strong black tea leaves in a 950 g pack, for making doodh patti and everyday chai.'),
    ('Cooking Oil 5L',          'Vegetable cooking oil in a 5 litre bottle, for frying and everyday cooking.'),
    ('Daal Chana 1kg',          'Split chickpea lentils in a 1 kg pack, a protein-rich pulse for daal and curries.'),
    ('Dishwash Liquid 1L',      'Lemon dishwashing liquid in a 1 litre bottle that cuts grease on plates, pots and pans.'),
    ('Laundry Detergent 2kg',   'Washing powder in a 2 kg bag for machine and hand washing, removes stains from clothes.'),
    ('Mineral Water 1.5L x6',   'Six 1.5 litre bottles of purified drinking water, for homes, offices and travel.'),
    ('Red Chilli Powder 200g',  'Ground hot red chilli in a 200 g pack, a spice that adds heat and colour to food.'),
    ('Saffron 1g',              'One gram of pure saffron threads, a premium spice for colour and aroma in rice and desserts.'),
    ('Salted Crisps 50g x12',   'Twelve 50 g packets of salted potato crisps, a crunchy snack for parties and shops.'),
    ('Sugar 1kg',               'Refined white sugar in a 1 kg pack, for tea, baking and sweets.'),
    ('Toilet Soap x4',          'A pack of four bath soap bars for washing hands and body, gentle on skin.'),
    ('Whole Wheat Flour 10kg',  'Whole wheat atta flour in a 10 kg bag, for chapati, roti and paratha.')
  ) as d(name, description)
 where p.name = d.name;

alter table public.policy_documents enable row level security;
alter table public.policy_documents force row level security;
create policy tenant_isolation on public.policy_documents
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table public.policy_passages enable row level security;
alter table public.policy_passages force row level security;
create policy tenant_isolation on public.policy_passages
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

-- The connector: read both; add documents and passages; rename a document
-- (title, updated_by, updated_at); delete passages when a document is replaced.
grant select, insert, update on public.policy_documents to stockroom_app;
grant select, insert, delete on public.policy_passages to stockroom_app;
revoke truncate on public.policy_documents, public.policy_passages from public, stockroom_app, neondb_owner;
