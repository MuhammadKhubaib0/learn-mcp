// Embeddings from Node (npm run embed, npm run eval:retrieval), through
// Workers AI's REST API. The Worker itself uses the AI binding instead.
//
// The token is WORKERS_AI_API_TOKEN from the git-ignored .dev.vars.ai, a name
// Wrangler never reads (it would use a CLOUDFLARE_API_TOKEN it finds for
// deploys too). It is never printed; error messages show only Cloudflare's
// own reason, which doesn't contain it.

import { EMBEDDING_MODEL, MAX_BATCH, TEST_MODEL, testEmbed, vectorsFromBgeM3, type ModelName } from "../src/embed-core.ts";

export class WorkersAiError extends Error {}

export async function embedRemote(texts: string[]): Promise<number[][]> {
  const token = process.env.WORKERS_AI_API_TOKEN;
  const account = process.env.WORKERS_AI_ACCOUNT_ID;
  if (!token || !account) throw new WorkersAiError("WORKERS_AI_API_TOKEN or WORKERS_AI_ACCOUNT_ID is missing from .dev.vars.ai (or use --embedder test).");
  if (!/^[0-9a-f]{32}$/.test(account)) throw new WorkersAiError("WORKERS_AI_ACCOUNT_ID should be 32 hex characters (the account ID in the dashboard).");
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += MAX_BATCH) {
    const batch = texts.slice(i, i + MAX_BATCH);
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${EMBEDDING_MODEL}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: batch }),
    });
    const json = (await response.json().catch(() => null)) as { success?: boolean; result?: unknown; errors?: Array<{ message?: string }> } | null;
    if (!response.ok || !json?.success) {
      const reason = json?.errors?.map((e) => e.message).join("; ") || response.statusText;
      throw new WorkersAiError(`Workers AI refused the request (HTTP ${response.status}): ${reason}. Check the token has "Workers AI: Read" on this account.`);
    }
    vectors.push(...vectorsFromBgeM3(json.result, batch.length));
  }
  return vectors;
}

/** The chosen embedder: "bge-m3" (the real model, needs the token) or "test" (offline). */
export function embedderFor(name: string): { model: ModelName; embed: (texts: string[]) => Promise<number[][]> } {
  if (name === "test") return { model: TEST_MODEL, embed: async (texts) => testEmbed(texts) };
  if (name === "bge-m3") return { model: EMBEDDING_MODEL, embed: (texts) => (texts.length ? embedRemote(texts) : Promise.resolve([])) };
  throw new WorkersAiError('--embedder is "bge-m3" (default) or "test".');
}
