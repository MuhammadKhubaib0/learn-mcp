// The parts of embedding that are the SAME in the Worker and in the scripts on
// your machine (npm run embed, npm run eval:retrieval): the model's name, the
// 1,024-number check, the test embedder and the vector literal for SQL.
//
// Plan (why it works this way):
// 1. ONE model for passages and questions. An embedding is a point on a map
//    that the model drew; bge-m3's map and another model's map have the same
//    number of coordinates but mean different things, so comparing a question
//    embedded by one with passages embedded by the other gives nonsense. Every
//    stored vector records its model (embedding_model), and search reads only
//    rows made by the model it embedded the question with.
// 2. Fail LOUDLY on a wrong shape. bge-m3 gives 1,024 numbers per text; the
//    column is vector(1024). A wrong count, a missing vector or a NaN is a bug
//    or a changed model, never something to store quietly or pad.
// 3. A deterministic TEST embedder, "test-hash-v1", for unit tests and CI: no
//    network, no Cloudflare login, the same input always gives the same
//    numbers. It is NOT a language model: it puts each word in one of 1,024
//    slots (feature hashing), so it only matches shared words. It checks the
//    wiring (shapes, SQL, tenancy, citations), not the quality of meaning,
//    and it has its own threshold. The measured run uses the real model.
// 4. This file imports nothing from Cloudflare, so Node (the scripts) can load it.

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const TEST_MODEL = "test-hash-v1";
export const DIMENSIONS = 1024;
// Texts per call: small batches keep each request well inside Workers AI's limits.
export const MAX_BATCH = 50;

export type ModelName = typeof EMBEDDING_MODEL | typeof TEST_MODEL;

// The similarity below which search abstains, per model (src/search.ts uses
// it; so does npm run eval:retrieval, which is why it lives in this file with
// no imports). The test embedder only counts shared words, so its scores run lower.
// bge-m3's POLICY threshold is 0.55, tuned with evals/retrieval.json: at 0.5
// "Can a customer pay us in Bitcoin?" returned credit-terms line 4 (0.531,
// about WHEN customers pay, not how) in a live test. At 0.55 all 10 answerable
// questions are still found (the weakest at 0.584) and all 4 off-topic ones
// abstain. The margin is thin (0.531 to 0.584): add every new miss to the set.
// Products stay at 0.5 (their own measurements, prompt 7).
export const THRESHOLDS: Record<ModelName, { policy: number; products: number }> = {
  [EMBEDDING_MODEL]: { policy: 0.55, products: 0.5 },
  [TEST_MODEL]: { policy: 0.3, products: 0.3 },
};

export class EmbeddingError extends Error {}

/**
 * Checks what a model returned: exactly one vector per text, each exactly
 * DIMENSIONS finite numbers. Returns them typed, or throws EmbeddingError.
 */
export function checkVectors(vectors: unknown, expectedCount: number): number[][] {
  if (!Array.isArray(vectors)) throw new EmbeddingError("The embeddings model returned no list of vectors.");
  if (vectors.length !== expectedCount) {
    throw new EmbeddingError(`The embeddings model returned ${vectors.length} vectors for ${expectedCount} texts.`);
  }
  vectors.forEach((v, i) => {
    if (!Array.isArray(v) || v.length !== DIMENSIONS) {
      throw new EmbeddingError(`Vector ${i} has ${Array.isArray(v) ? v.length : "no"} numbers; the column needs exactly ${DIMENSIONS}.`);
    }
    if (!v.every((x) => typeof x === "number" && Number.isFinite(x))) {
      throw new EmbeddingError(`Vector ${i} contains something that isn't a finite number.`);
    }
  });
  return vectors as number[][];
}

/** bge-m3's answer is { shape, data }: data holds one vector per text. */
export function vectorsFromBgeM3(result: unknown, expectedCount: number): number[][] {
  const data = typeof result === "object" && result !== null && "data" in result ? (result as { data: unknown }).data : undefined;
  return checkVectors(data, expectedCount);
}

// --- The test embedder ---------------------------------------------------------

// Common words that would make every text look alike.
const STOP = new Set(["a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "is", "are", "be", "can", "i", "we", "our", "it", "at", "by", "with", "do", "does", "what", "how", "may", "any", "this", "that"]);

// A crude stem, so "returns" and "returned" share a slot with "return".
function stem(word: string): string {
  for (const end of ["ing", "ed", "es", "s"]) {
    if (word.length > end.length + 2 && word.endsWith(end)) return word.slice(0, -end.length);
  }
  return word;
}

// FNV-1a: a small, fast, well-spread string hash.
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9%]+/).filter((w) => w && !STOP.has(w)).map(stem);
}

/** test-hash-v1: one unit-length vector of DIMENSIONS numbers per text. */
export function testEmbed(texts: string[]): number[][] {
  return texts.map((text) => {
    const v = new Array<number>(DIMENSIONS).fill(0);
    for (const w of words(text)) {
      const h = fnv1a(w);
      v[h % DIMENSIONS]! += h & 0x8000_0000 ? -1 : 1; // the top bit picks a sign, so collisions cancel instead of piling up
    }
    // An empty text still gets a direction (cosine of a zero vector is undefined).
    if (!v.some((x) => x !== 0)) v[0] = 1;
    const length = Math.hypot(...v);
    return v.map((x) => x / length);
  });
}

/** pgvector's text form, "[0.1,0.2,...]", passed as a parameter and cast with ::vector. */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
