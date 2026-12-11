// The embedding helpers and the policy splitter. No network: the Worker's env
// here has EMBEDDINGS = "test" and no remote bindings (vitest.config.ts).
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { checkVectors, DIMENSIONS, EmbeddingError, EMBEDDING_MODEL, TEST_MODEL, THRESHOLDS, testEmbed, toVectorLiteral } from "../src/embed-core";
import { embed, embeddingModel, type EmbedEnv } from "../src/embed";
import { PolicyFormatError, splitPolicy } from "../src/passages";

const cosine = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i]!, 0); // vectors are unit length

describe("embed()", () => {
  it("uses the offline test embedder in tests", async () => {
    expect(embeddingModel(env)).toBe(TEST_MODEL);
    const { model, vectors } = await embed(env as EmbedEnv, ["new customer discount", "return damaged goods"]);
    expect(model).toBe(TEST_MODEL);
    expect(vectors).toHaveLength(2);
    for (const v of vectors) expect(v).toHaveLength(DIMENSIONS);
  });

  it("keeps the thresholds the question set tuned (change them only with evals/retrieval.json)", () => {
    expect(THRESHOLDS[EMBEDDING_MODEL]).toEqual({ policy: 0.55, products: 0.5 });
    expect(THRESHOLDS[TEST_MODEL]).toEqual({ policy: 0.3, products: 0.3 });
  });

  it("picks bge-m3 when EMBEDDINGS isn't 'test'", () => {
    expect(embeddingModel({ EMBEDDINGS: "bge-m3" })).toBe(EMBEDDING_MODEL);
    expect(embeddingModel({})).toBe(EMBEDDING_MODEL);
  });

  it("fails loudly when the model returns the wrong number of numbers", async () => {
    const fakeAi = { run: async () => ({ shape: [1, 768], data: [new Array(768).fill(0.1)] }) } as unknown as Ai;
    await expect(embed({ AI: fakeAi, EMBEDDINGS: "bge-m3" }, ["hello"])).rejects.toThrow(/768 numbers.*1024/);
  });

  it("fails loudly when the model returns too few vectors", async () => {
    const fakeAi = { run: async () => ({ data: [new Array(DIMENSIONS).fill(0.1)] }) } as unknown as Ai;
    await expect(embed({ AI: fakeAi, EMBEDDINGS: "bge-m3" }, ["one", "two"])).rejects.toThrow(EmbeddingError);
  });

  it("sends batches and keeps the order", async () => {
    const calls: number[] = [];
    const fakeAi = {
      run: async (_model: string, input: { text: string[] }) => {
        calls.push(input.text.length);
        return { data: input.text.map((t) => testEmbed([t])[0]) };
      },
    } as unknown as Ai;
    const texts = Array.from({ length: 120 }, (_, i) => `text ${i}`);
    const { vectors } = await embed({ AI: fakeAi, EMBEDDINGS: "bge-m3" }, texts);
    expect(calls).toEqual([50, 50, 20]);
    expect(vectors[119]).toEqual(testEmbed(["text 119"])[0]);
  });
});

describe("checkVectors", () => {
  it("refuses NaN and non-lists", () => {
    const bad = new Array(DIMENSIONS).fill(0);
    bad[5] = Number.NaN;
    expect(() => checkVectors([bad], 1)).toThrow(/finite/);
    expect(() => checkVectors(undefined, 1)).toThrow(EmbeddingError);
  });
});

describe("the test embedder", () => {
  it("is deterministic and unit length", () => {
    const [a] = testEmbed(["Credit terms: approved customers get 30-day credit"]);
    const [b] = testEmbed(["Credit terms: approved customers get 30-day credit"]);
    expect(a).toEqual(b);
    expect(Math.hypot(...a!)).toBeCloseTo(1, 10);
  });

  it("scores shared words above unrelated text", () => {
    const [question, rule, other] = testEmbed([
      "What discount can a new customer get?",
      "Discount policy: A sales rep may give a new customer a discount of up to 10%.",
      "Returns policy: Refunds go back to the original payment method.",
    ]);
    expect(cosine(question!, rule!)).toBeGreaterThan(cosine(question!, other!));
  });

  it("writes pgvector's text form", () => {
    expect(toVectorLiteral([0.5, -1, 0])).toBe("[0.5,-1,0]");
  });
});

describe("splitPolicy", () => {
  const doc = ["# Discount policy", "Owner: Head of Sales", "", "1. First rule.", "2. Second rule.", "", "3. Third rule after a gap."].join("\r\n");

  it("makes one passage per rule with the file's real line numbers", () => {
    expect(splitPolicy(doc)).toEqual({
      title: "Discount policy",
      owner: "Head of Sales",
      passages: [
        { line: 4, content: "First rule." },
        { line: 5, content: "Second rule." },
        { line: 7, content: "Third rule after a gap." },
      ],
    });
  });

  it.each([
    ["no title", "Discount policy\nOwner: X\n\n1. Rule.", /Line 1/],
    ["no owner", "# T\n\n\n1. Rule.", /Line 2/],
    ["not blank", "# T\nOwner: X\nintro\n1. Rule.", /Line 3/],
    ["a loose line", "# T\nOwner: X\n\n1. Rule.\nmore text", /Line 5 isn't a numbered rule/],
    ["a skipped number", "# T\nOwner: X\n\n1. Rule.\n3. Rule.", /rule 2 was expected/],
    ["no rules", "# T\nOwner: X\n", /no numbered rules/],
    ["too long", `# T\nOwner: X\n\n1. ${"x".repeat(20_000)}`, /over 20 KB/],
  ])("refuses %s with a clear message", (_name, text, message) => {
    expect(() => splitPolicy(text)).toThrow(PolicyFormatError);
    expect(() => splitPolicy(text)).toThrow(message);
  });
});
