// Search by meaning: search_sales_policy and find_products.
//
// Plan (why it looks like this):
// 1. The question is embedded BEFORE the database transaction opens (by the
//    tool, through src/embed.ts), so a slow model call never holds a
//    connection. These functions get the finished vector and run inside
//    forTenant: one READ ONLY transaction with the company set, exactly like
//    every other read tool. The company comes from the token, never from
//    tool input.
// 2. The company filter is in the SQL too (org_id = $1), not left to
//    row-level security alone: two locks, and test/query-check proves the SQL
//    stays inside one company even for a role that bypasses RLS.
// 3. Same model only: `embedding_model = $3`. A question embedded by bge-m3 is
//    never compared with vectors another model made (src/embed-core.ts).
// 4. Distance is pgvector's cosine distance `<=>`; similarity = 1 - distance,
//    so 1 is "same direction" and about 0.2 is "unrelated" for bge-m3. ORDER BY
//    the distance expression itself, so an HNSW index (prompt 8) can serve it.
// 5. Cite or abstain. Only passages at or above the threshold are returned,
//    each with its document and line. If none is close enough, the answer is
//    `abstained: true` with no passages and a message telling the model to say
//    the policies don't cover it, instead of guessing from a weak match.
// 6. The threshold depends on the model (THRESHOLDS in src/embed-core.ts):
//    bge-m3 started at 0.5 (book lesson 19.15) and the question set moved
//    the policy threshold to 0.55 after a live false answer (Bitcoin). The test embedder only
//    counts shared words, so its scores are lower and it gets 0.3.
// 7. Small answers: at most 3 passages, at most 10 products.

import type { Query } from "./db";
import { THRESHOLDS, toVectorLiteral, type ModelName } from "./embed-core";
import type { HasTenant } from "./tenant";

export const POLICY_RESULTS = 3;
export const PRODUCTS_DEFAULT = 5;
export const PRODUCTS_MAX = 10;

export { THRESHOLDS };

export type QuestionVector = { model: ModelName; vector: number[] };

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * HNSW's catch with company filtering (migration 0012): the index finds the
 * nearest rows of the WHOLE table (hnsw.ef_search, 40 by default), and only
 * then are other companies' rows filtered out, so a company could get fewer
 * than 3 results, or a false abstention, while its answer is in the table.
 * hnsw.iterative_scan = relaxed_order (pgvector 0.8+) makes the index keep
 * scanning until enough rows pass the filter. "Relaxed" means the rows can
 * come back slightly out of order, so each search re-sorts them exactly by
 * distance (the materialized CTE, then ORDER BY distance).
 * Set with set_config(..., true): for this transaction only, like the
 * company, so it never follows a pooled connection to the next request.
 * With an exact scan (today's plan) it changes nothing.
 */
async function useIterativeScan(query: Query): Promise<void> {
  await query("select set_config('hnsw.iterative_scan', 'relaxed_order', true)");
}

// --- search_sales_policy --------------------------------------------------------

export interface PolicyHit {
  document_id: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
  citation: string; // "Discount policy (discounts, line 4)"
}

export interface PolicySearch {
  abstained: boolean;
  passages: PolicyHit[];
  best_similarity: number | null; // the closest passage, even when it was below the threshold
  threshold: number;
  model: ModelName;
  passages_searched: number; // the company's passages made by this model
}

export async function searchPolicy(query: Query, tenant: HasTenant, q: QuestionVector): Promise<PolicySearch> {
  const threshold = THRESHOLDS[q.model].policy;
  const vector = toVectorLiteral(q.vector);
  await useIterativeScan(query);
  // The nearest passages first (where an HNSW index can serve the ORDER BY),
  // then the join for titles and an EXACT re-sort by distance.
  const rows = await query<{ document_id: string; title: string; line: number; content: string; similarity: number }>(
    `with nearest as materialized (
       select p.org_id, p.document_id, p.line, p.content, p.embedding <=> $2::vector as distance
         from policy_passages p
        where p.org_id = $1 and p.embedding_model = $3
        order by p.embedding <=> $2::vector
        limit ${POLICY_RESULTS}
     )
     select n.document_id, d.title, n.line, n.content, (1 - n.distance)::float8 as similarity
       from nearest n
       join policy_documents d on d.org_id = n.org_id and d.document_id = n.document_id
      where d.org_id = $1
      order by n.distance`,
    [tenant.orgId, vector, q.model],
  );
  const [count] = await query<{ n: number }>(
    "select count(*)::int as n from policy_passages where org_id = $1 and embedding_model = $2",
    [tenant.orgId, q.model],
  );
  const passages = rows
    .filter((r) => r.similarity >= threshold)
    .map((r) => ({
      document_id: r.document_id,
      title: r.title,
      line: r.line,
      content: r.content,
      similarity: round3(r.similarity),
      citation: `${r.title} (${r.document_id}, line ${r.line})`,
    }));
  return {
    abstained: passages.length === 0,
    passages,
    best_similarity: rows[0] ? round3(rows[0].similarity) : null,
    threshold,
    model: q.model,
    passages_searched: count?.n ?? 0,
  };
}

// --- find_products ----------------------------------------------------------------

export interface ProductHit {
  product_id: string;
  name: string;
  category: string;
  description: string | null;
  list_price_rupees: number;
  similarity: number | null; // null when it was found by words only
  matched_by: Array<"meaning" | "words">;
}

export interface ProductSearch {
  abstained: boolean;
  products: ProductHit[];
  best_similarity: number | null;
  threshold: number;
  model: ModelName;
  products_searched: number;
}

// Reciprocal rank fusion (book lesson 19.14): a product's score is the sum of
// 1 / (60 + rank) over the lists it appears in. Ranks, not raw scores, so a
// cosine similarity and a text rank never need to be on the same scale.
const RRF_K = 60;

type ProductRow = { product_id: string; name: string; category: string; description: string | null; list_price_cents: number; similarity: number | null };

/**
 * Hybrid search (prompt 7): by MEANING over the descriptions, plus by WORDS
 * over the product ID and name, fused by rank.
 * Why words too: the question set showed meaning alone can't find a product
 * code. "P007" scored under 0.39 against every description, while a word
 * match finds P007 itself at rank 1. Words cover only the ID and name, the
 * places a code or an exact product name appears.
 * A product is returned only if it passes the meaning threshold OR matches a
 * word; with neither, the search abstains.
 */
export async function findProducts(query: Query, tenant: HasTenant, q: QuestionVector, limit: number, text: string): Promise<ProductSearch> {
  const threshold = THRESHOLDS[q.model].products;
  const take = Math.min(Math.max(1, Math.trunc(limit)), PRODUCTS_MAX);
  const columns = `p.product_id, p.name, c.name as category, p.description, p.list_price_cents::int as list_price_cents`;

  // 1) By meaning: the nearest descriptions made by the question's model,
  //    then an exact re-sort (see useIterativeScan).
  await useIterativeScan(query);
  const nearest = await query<ProductRow>(
    `with nearest as materialized (
       select p.org_id, p.product_id, p.description_embedding <=> $2::vector as distance
         from products p
        where p.org_id = $1 and p.description_model = $3
        order by p.description_embedding <=> $2::vector
        limit ${PRODUCTS_MAX}
     )
     select ${columns}, (1 - n.distance)::float8 as similarity
       from nearest n
       join products p on p.org_id = n.org_id and p.product_id = n.product_id
       join categories c on c.org_id = p.org_id and c.category_id = p.category_id
      where p.org_id = $1
      order by n.distance`,
    [tenant.orgId, toVectorLiteral(q.vector), q.model],
  );
  const byMeaning = nearest.filter((r) => (r.similarity ?? 0) >= threshold);

  // 2) By words: any word of the query in the product ID or name. The query
  //    becomes a tsquery inside Postgres from its own word list (each word
  //    quoted with quote_literal), so no text the model sends is parsed as
  //    tsquery syntax. 'simple' keeps codes like p007 exactly as written.
  const byWords = await query<ProductRow>(
    `with q as (
       select to_tsquery('simple', string_agg(quote_literal(lexeme), ' | ')) as tsq
         from unnest(to_tsvector('simple', $2))
     )
     select ${columns}, null::float8 as similarity
       from products p
       join categories c on c.org_id = p.org_id and c.category_id = p.category_id
       cross join q
      where p.org_id = $1 and to_tsvector('simple', p.product_id || ' ' || p.name) @@ q.tsq
      order by ts_rank(to_tsvector('simple', p.product_id || ' ' || p.name), q.tsq) desc, p.product_id
      limit ${PRODUCTS_MAX}`,
    [tenant.orgId, text],
  );

  const [count] = await query<{ n: number }>(
    "select count(*)::int as n from products where org_id = $1 and description_model = $2",
    [tenant.orgId, q.model],
  );

  // 3) Fuse by rank.
  const fused = new Map<string, { row: ProductRow; score: number; matched_by: Array<"meaning" | "words"> }>();
  const add = (rows: ProductRow[], how: "meaning" | "words") =>
    rows.forEach((row, i) => {
      const hit = fused.get(row.product_id) ?? { row, score: 0, matched_by: [] };
      hit.score += 1 / (RRF_K + i + 1);
      hit.matched_by.push(how);
      if (row.similarity !== null) hit.row = row; // keep the similarity when meaning found it too
      fused.set(row.product_id, hit);
    });
  add(byMeaning, "meaning");
  add(byWords, "words");
  const similarityOf = new Map(nearest.map((r) => [r.product_id, r.similarity]));

  const products = [...fused.values()]
    .sort((a, b) => b.score - a.score || a.row.product_id.localeCompare(b.row.product_id))
    .slice(0, take)
    .map(({ row, matched_by }) => {
      const similarity = similarityOf.get(row.product_id) ?? null;
      return {
        product_id: row.product_id,
        name: row.name,
        category: row.category,
        description: row.description,
        list_price_rupees: row.list_price_cents / 100,
        similarity: similarity === null ? null : round3(similarity),
        matched_by,
      };
    });
  return {
    abstained: products.length === 0,
    products,
    best_similarity: nearest[0]?.similarity == null ? null : round3(nearest[0].similarity),
    threshold,
    model: q.model,
    products_searched: count?.n ?? 0,
  };
}
