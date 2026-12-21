// Loads policy passages and product embeddings for a test company, with the
// TEST embedder (the same one the Worker uses in tests), as the owner, with the
// company set per transaction like npm run embed does.
import pg from "pg";
import { TEST_MODEL, testEmbed, toVectorLiteral } from "../src/embed-core";
import { textToEmbed } from "../src/passages";

async function asOwnerAt<T>(url: string, orgId: string, work: (c: pg.Client) => Promise<T>): Promise<T> {
  // A 15 s connect limit: long enough for a slow connect to Neon from here,
  // short enough that a stalled one fails with its message, not a bare test timeout.
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  // Log real socket errors. Closing the client ourselves also reports "This socket
  // has been closed"; that one is expected, so it is skipped (as in src/db.ts).
  let closing = false;
  c.on("error", (error) => !closing && console.error(JSON.stringify({ event: "owner_client_error", helper: "asOwnerAt", orgId, message: error.message.slice(0, 300) })));
  await c.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(c);
    await c.query("commit");
    return result;
  } catch (error) {
    await c.query("rollback").catch(() => {});
    throw error;
  } finally {
    closing = true;
    await c.end().catch(() => {});
  }
}

/** One policy document whose rules sit on lines 4, 5, 6, ... as in a real file. */
export async function loadPolicy(url: string, orgId: string, documentId: string, title: string, rules: string[]): Promise<void> {
  const vectors = testEmbed(rules.map((r) => textToEmbed(title, r)));
  await asOwnerAt(url, orgId, async (c) => {
    await c.query(
      `insert into policy_documents (org_id, document_id, title, updated_by) values ($1, $2, $3, 'test')
       on conflict (org_id, document_id) do update set title = excluded.title`,
      [orgId, documentId, title],
    );
    await c.query("delete from policy_passages where org_id = $1 and document_id = $2", [orgId, documentId]);
    for (const [i, rule] of rules.entries()) {
      await c.query(
        "insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model) values ($1, $2, $3, $4, $5::vector, $6)",
        [orgId, documentId, i + 4, rule, toVectorLiteral(vectors[i]!), TEST_MODEL],
      );
    }
  });
}

/** Gives a product a description (if given) and embeds every described product. */
export async function embedProducts(url: string, orgId: string, describe: Record<string, string> = {}): Promise<number> {
  return asOwnerAt(url, orgId, async (c) => {
    for (const [productId, description] of Object.entries(describe)) {
      await c.query("update products set description = $3 where org_id = $1 and product_id = $2", [orgId, productId, description]);
    }
    const { rows } = await c.query<{ product_id: string; name: string; description: string }>(
      "select product_id, name, description from products where org_id = $1 and description is not null", [orgId]);
    const vectors = testEmbed(rows.map((r) => `${r.name}: ${r.description}`));
    for (const [i, r] of rows.entries()) {
      await c.query(
        "update products set description_embedding = $3::vector, description_model = $4 where org_id = $1 and product_id = $2",
        [orgId, r.product_id, toVectorLiteral(vectors[i]!), TEST_MODEL]);
    }
    return rows.length;
  });
}

/** Removes a company's policy documents (their passages go with them). */
export async function deletePolicies(url: string, orgId: string): Promise<void> {
  await asOwnerAt(url, orgId, (c) => c.query("delete from policy_documents where org_id = $1", [orgId]));
}
