// Loads one company's sales policies (and its product descriptions) into
// Neon as passages with embeddings. Runs on your computer with Node:
//   npm run embed -- --org demo-company --policies standard          -> shared dev branch
//   npm run embed:enterprise -- --org <orgId> --policies premium     -> enterprise dev branch
//   npm run embed:production / embed:enterprise:production -- ...          -> the graded branches
//   add --dry-run to embed and write everything, then undo it.
//   add --embedder test to use the offline test embedder (no token, no network).
//
// Plan (why it looks like this):
// 1. One passage per numbered rule (src/passages.ts), keeping the rule's real
//    line number for citations. The document id is the file name
//    (policies/standard/discounts.md -> "discounts").
// 2. Embeddings come from Workers AI's REST API with an API token, because
//    this runs in Node, outside a Worker, where there is no AI binding. The
//    token is WORKERS_AI_API_TOKEN in the git-ignored .dev.vars.ai, a name
//    Wrangler never reads: Wrangler picks up any CLOUDFLARE_API_TOKEN it finds
//    and would use it for deploys too. The token is never printed.
// 3. The SAME model as the Worker (@cf/baai/bge-m3), recorded on every row in
//    embedding_model: the search embeds the question with that model and reads
//    only rows made by it (src/embed-core.ts explains why).
// 4. Embed FIRST, then write in ONE short transaction: a slow network call
//    never holds a database transaction open, and the company's documents,
//    passages and product embeddings all land together or not at all.
// 5. Inside the transaction the company is set with set_config(..., true),
//    as the Worker does, and every statement also says org_id = $1. (The owner
//    role has BYPASSRLS; the script doesn't rely on that.)
// 6. Running it twice gives the same result: documents are upserted and their
//    passages replaced (delete, then insert), never duplicated.
// 7. The company must live in this database. A dedicated (enterprise) company
//    is refused on the shared database, so its policies can't land in the
//    wrong place.

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import pg from "pg";
import { DIMENSIONS, toVectorLiteral, type ModelName } from "../src/embed-core.ts";
import { embedderFor } from "./workers-ai.ts";
import { splitPolicy, textToEmbed, PolicyFormatError } from "../src/passages.ts";

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] ?? "" : undefined);
const dryRun = args.includes("--dry-run");

const org = arg("--org");
if (!org) fail("Say which company: npm run embed -- --org <orgId> --policies standard");
if (!/^[A-Za-z0-9_-]{3,64}$/.test(org)) fail(`"${org}" doesn't look like an org ID.`);

const policySet = arg("--policies");
if (!policySet || !/^[a-z0-9-]+$/.test(policySet)) fail("Say which policy folder to load: --policies standard (or premium).");
const folder = join("policies", policySet);

const fromKey = arg("--from") ?? "MIGRATION_DATABASE_URL";
if (!/^([A-Z][A-Z0-9]*_)?MIGRATION_DATABASE_URL$/.test(fromKey)) fail(`--from must name an owner string such as ENTERPRISE_MIGRATION_DATABASE_URL, not ${fromKey}.`);
const url = process.env[fromKey];
if (!url || !/^postgres(ql)?:\/\//.test(url)) fail(`${fromKey} is missing. See .dev.vars.example.`);


// --- 1. Read and split the policy files ---------------------------------------

let files: string[];
try {
  files = readdirSync(folder).filter((f) => f.endsWith(".md")).sort();
} catch {
  fail(`There is no folder ${folder}.`);
}
if (files.length === 0) fail(`${folder} has no .md files.`);

const documents = files.map((file) => {
  const documentId = basename(file, ".md");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(documentId)) fail(`${file}: a file name must be lowercase letters, digits and dashes.`);
  try {
    return { documentId, ...splitPolicy(readFileSync(join(folder, file), "utf8")) };
  } catch (error) {
    if (error instanceof PolicyFormatError) fail(`${file}: ${error.message}`);
    throw error;
  }
});

// --- 2. Embeddings, through Workers AI's REST API (scripts/workers-ai.ts) ------

let embedder: ReturnType<typeof embedderFor>;
try {
  embedder = embedderFor(arg("--embedder") ?? "bge-m3");
} catch (error) {
  fail((error as Error).message);
}
const model: ModelName = embedder.model;
const embedTexts = (texts: string[]) => embedder.embed(texts);

// --- 3. Connect, check the company lives here, embed, write ----------------------

const client = new pg.Client({ connectionString: url });
client.on("error", (error) => fail(`Lost the connection to Neon: ${error.message}`));
await client.connect();
console.log(`Neon endpoint ${new URL(url).hostname.split(".")[0]}: loading ${folder} for ${org} with ${model}${dryRun ? " (dry run)" : ""}`);

try {
  const { rows: [ready] } = await client.query<{ ok: boolean }>("select to_regclass('public.policy_passages') is not null as ok");
  if (!ready?.ok) fail("policy_passages doesn't exist on this branch. Run the migrations first (npm run db:migrate).");

  // The tenants catalog lives in the shared database. A dedicated company's
  // rows belong in its own database, never here.
  if (fromKey === "MIGRATION_DATABASE_URL") {
    const { rows } = await client.query<{ database_binding: string }>("select database_binding from tenants where org_id = $1", [org]);
    if (rows[0]) fail(`${org} is a dedicated company (${rows[0].database_binding}). Load it with npm run embed:enterprise.`);
  }

  // Product descriptions to embed, read as this company.
  await client.query("begin");
  await client.query("select set_config('app.tenant_id', $1, true)", [org]);
  const { rows: products } = await client.query<{ product_id: string; name: string; description: string }>(
    "select product_id, name, description from products where org_id = $1 and description is not null order by product_id",
    [org],
  );
  await client.query("commit");
  if (products.length === 0) fail(`${org} has no products with descriptions in this database. Is it the right company and branch? (npm run db:seed copies the demo products.)`);

  // All the embedding calls, before any write transaction opens.
  const passageTexts = documents.flatMap((d) => d.passages.map((p) => textToEmbed(d.title, p.content)));
  const productTexts = products.map((p) => `${p.name}: ${p.description}`);
  const started = Date.now();
  const vectors = await embedTexts([...passageTexts, ...productTexts]);
  const passageVectors = vectors.slice(0, passageTexts.length);
  const productVectors = vectors.slice(passageTexts.length);
  console.log(`Embedded ${vectors.length} texts (${DIMENSIONS} numbers each) in ${Date.now() - started} ms.`);

  await client.query("begin");
  await client.query("select set_config('app.tenant_id', $1, true)", [org]);
  let v = 0;
  for (const d of documents) {
    await client.query(
      `insert into policy_documents (org_id, document_id, title, updated_by, updated_at)
       values ($1, $2, $3, 'npm run embed', now())
       on conflict (org_id, document_id) do update set title = excluded.title, updated_by = excluded.updated_by, updated_at = now()`,
      [org, d.documentId, d.title],
    );
    await client.query("delete from policy_passages where org_id = $1 and document_id = $2", [org, d.documentId]);
    for (const p of d.passages) {
      await client.query(
        `insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         values ($1, $2, $3, $4, $5::vector, $6)`,
        [org, d.documentId, p.line, p.content, toVectorLiteral(passageVectors[v++]!), model],
      );
    }
    console.log(`  ${d.documentId}: "${d.title}", ${d.passages.length} passages (lines ${d.passages.map((p) => p.line).join(", ")})`);
  }
  for (const [i, p] of products.entries()) {
    await client.query(
      "update products set description_embedding = $3::vector, description_model = $4 where org_id = $1 and product_id = $2",
      [org, p.product_id, toVectorLiteral(productVectors[i]!), model],
    );
  }
  console.log(`  products: ${products.length} description embeddings`);

  if (dryRun) {
    await client.query("rollback");
    console.log("Dry run: everything rolled back.");
  } else {
    await client.query("commit");
    console.log(`Done: ${documents.length} documents, ${passageTexts.length} passages, ${products.length} products for ${org}.`);
  }
} catch (error) {
  await client.query("rollback").catch(() => {});
  fail(error instanceof Error ? error.message.slice(0, 300) : "Unknown error.");
} finally {
  await client.end();
}
