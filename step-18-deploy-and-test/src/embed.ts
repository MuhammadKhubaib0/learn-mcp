// embed(): text in, 1,024-number vectors out, inside the Worker.
//
// Plan (why it looks like this):
// 1. Deployed and in `wrangler dev`, it calls Workers AI through the AI binding
//    (no API token in the Worker: the binding is the permission).
// 2. In unit tests and CI, EMBEDDINGS = "test" picks the deterministic test
//    embedder (src/embed-core.ts), so no test needs the network or a
//    Cloudflare login. vitest.config.ts sets it and turns remote bindings off.
// 3. It returns the MODEL NAME with the vectors. Search must compare a question
//    only with passages made by the same model, so the caller filters
//    `embedding_model = model` (see embed-core.ts for why).
// 4. Every answer goes through checkVectors: exactly one vector per text and
//    1,024 finite numbers each, or a loud EmbeddingError.

import { EMBEDDING_MODEL, MAX_BATCH, TEST_MODEL, testEmbed, vectorsFromBgeM3, type ModelName } from "./embed-core";
import { span } from "./observe";

export type Embedded = { model: ModelName; vectors: number[][] };

// Only what embed() needs from the Worker's env, so tests can pass a small fake.
export type EmbedEnv = { AI: Ai; EMBEDDINGS?: string };

export function embeddingModel(env: Pick<EmbedEnv, "EMBEDDINGS">): ModelName {
  return env.EMBEDDINGS === "test" ? TEST_MODEL : EMBEDDING_MODEL;
}

export async function embed(env: EmbedEnv, texts: string[]): Promise<Embedded> {
  const model = embeddingModel(env);
  if (texts.length === 0) return { model, vectors: [] };
  if (model === TEST_MODEL) return { model, vectors: testEmbed(texts) };

  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += MAX_BATCH) {
    const batch = texts.slice(i, i + MAX_BATCH);
    // Step 17: the Workers AI call is its own span (the count of texts only).
    const result = await span("ai.embed", { kind: "bge-m3", rows: batch.length }, () => env.AI.run(EMBEDDING_MODEL, { text: batch }));
    vectors.push(...vectorsFromBgeM3(result, batch.length));
  }
  return { model, vectors };
}
