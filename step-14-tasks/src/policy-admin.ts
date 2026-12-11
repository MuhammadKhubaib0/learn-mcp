// add_policy_document's database half: replace one policy document, for the
// caller's company, in ONE transaction.
//
// Plan (why it looks like this):
// 1. The tool does the slow, fallible work FIRST, outside any transaction:
//    the role check, splitting (src/passages.ts) and embedding (src/embed.ts).
//    Only finished passages and vectors reach this function, so the write
//    transaction is short and a model failure changes nothing.
// 2. One transaction (forTenant "write"), with the company set: upsert the
//    document, delete its old passages, insert the new ones. Any reader sees
//    the old version or the new one, never a half-replaced document, and a
//    failure part-way rolls everything back.
// 3. The company comes from the token (tenant.orgId), never from input, and
//    every statement also filters org_id = $1. Row-level security limits the
//    connector's DELETE to the caller's company too (migration 0011).
// 4. updated_by is the verified user ID, so we know who changed a policy.
// 5. All new passages go in with ONE insert (unnest of three arrays) instead
//    of one round trip per rule.
// 6. A cap on documents per company keeps one company from filling the table
//    and the embedding bill: replacing an existing document is always allowed.

import type { Query } from "./db";
import { InputError } from "./errors";
import { toVectorLiteral, type ModelName } from "./embed-core";
import type { Passage } from "./passages";
import type { HasTenant } from "./tenant";

export const MAX_DOCUMENTS = 50;

export interface Replacement {
  documentId: string;
  title: string;
  passages: Passage[];
  vectors: number[][]; // one per passage, same order
  model: ModelName;
}

export interface Replaced {
  document_id: string;
  title: string;
  created: boolean; // false = an earlier version was replaced
  passages_removed: number;
  passages_added: number;
  lines: number[];
  model: ModelName;
}

export async function replacePolicyDocument(query: Query, tenant: HasTenant, r: Replacement): Promise<Replaced> {
  if (r.vectors.length !== r.passages.length) throw new Error("replacePolicyDocument: one vector per passage is required.");

  const [existing] = await query<{ n: number; this_one: boolean }>(
    "select count(*)::int as n, bool_or(document_id = $2) as this_one from policy_documents where org_id = $1",
    [tenant.orgId, r.documentId],
  );
  if (!existing?.this_one && (existing?.n ?? 0) >= MAX_DOCUMENTS) {
    throw new InputError(`Your company already has ${MAX_DOCUMENTS} policy documents, the most allowed. Replace an existing document_id instead. Nothing was changed.`);
  }

  // xmax = 0 only for a row this statement inserted, so it tells new from replaced.
  const [doc] = await query<{ created: boolean }>(
    `insert into policy_documents (org_id, document_id, title, updated_by, updated_at)
     values ($1, $2, $3, $4, now())
     on conflict (org_id, document_id) do update
       set title = excluded.title, updated_by = excluded.updated_by, updated_at = now()
     returning (xmax = 0) as created`,
    [tenant.orgId, r.documentId, r.title, tenant.userId],
  );

  const removed = await query<{ line: number }>(
    "delete from policy_passages where org_id = $1 and document_id = $2 returning line",
    [tenant.orgId, r.documentId],
  );

  await query(
    `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     select $1, $2, t.line, t.content, t.embedding::vector, $6
       from unnest($3::int[], $4::text[], $5::text[]) as t(line, content, embedding)`,
    [tenant.orgId, r.documentId, r.passages.map((p) => p.line), r.passages.map((p) => p.content), r.vectors.map(toVectorLiteral), r.model],
  );

  return {
    document_id: r.documentId,
    title: r.title,
    created: doc?.created ?? false,
    passages_removed: removed.length,
    passages_added: r.passages.length,
    lines: r.passages.map((p) => p.line),
    model: r.model,
  };
}
