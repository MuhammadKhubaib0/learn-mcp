-- Migration 0012: HNSW indexes for search by meaning (book lessons 19.13, 19.14).
--
-- Plan (why it looks like this):
-- 1. Today a company has about 15 passages and 14 products, and EXPLAIN shows
--    an exact scan: Postgres measures the distance to every one of the
--    company's rows and keeps the 3 nearest, in a few milliseconds. That is the
--    right plan at this size, and the planner keeps choosing it even with this
--    index, because reading 16 rows beats walking a graph.
-- 2. The index is for growth: once a company has tens of thousands of
--    passages (or the table holds many companies' rows), an exact scan reads
--    them all on every question. HNSW (a layered graph of near neighbours)
--    reaches the nearest rows by visiting a few hundred instead. It is
--    APPROXIMATE: it can miss a true neighbour, which the retrieval question
--    set (npm run eval:retrieval) is there to catch.
-- 3. vector_cosine_ops, because search orders by cosine distance (<=>). An
--    index built for another operator (<-> or <#>) would never be used.
-- 4. pgvector's defaults, m = 16 and ef_construction = 64, written out so
--    they are visible. Larger values give better recall and a bigger, slower-
--    to-build index; nothing here needs more yet.
-- 5. THE CATCH WITH COMPANY FILTERING: HNSW finds the nearest rows of the
--    WHOLE table first (hnsw.ef_search, 40 by default) and only then applies
--    `org_id = $1` and row-level security. If most of those 40 belong to
--    other companies, the search returns fewer than 3 of this company's rows,
--    or none, and the tool ABSTAINS although the answer is in the table. The
--    fix is in src/search.ts, not here: each search sets
--    hnsw.iterative_scan = relaxed_order (pgvector 0.8+) for its transaction,
--    so the index keeps scanning until enough rows pass the filter, then
--    re-sorts them exactly. The company still lives on the same row as the
--    embedding (migration 0011), which is what makes filtering possible at all.
-- 6. Plain CREATE INDEX, inside the migration's transaction. CONCURRENTLY
--    can't run in a transaction, and at this size the table is locked for
--    milliseconds. A large production table would build it CONCURRENTLY, in a
--    migration of its own.
--
-- Like every migration it runs on every tenant database (db:migrate:all).

create index if not exists policy_passages_embedding_hnsw
  on public.policy_passages using hnsw (embedding vector_cosine_ops)
  with (m = 16, ef_construction = 64);

create index if not exists products_description_embedding_hnsw
  on public.products using hnsw (description_embedding vector_cosine_ops)
  with (m = 16, ef_construction = 64);
