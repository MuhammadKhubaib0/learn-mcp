// npm run eval:retrieval: measures search_sales_policy's retrieval with the
// fixed question set in evals/retrieval.json.
//   npm run eval:retrieval                  -> the real model (bge-m3), needs .dev.vars.ai
//   npm run eval:retrieval -- --sweep       -> also tries thresholds 0.30 to 0.70
//   npm run eval:retrieval:ci               -> the test embedder, checked against evals/baseline.json
//   add --write-baseline to record this run's numbers as the new baseline.
//
// Plan (why it looks like this):
// 1. Two numbers, as in book lesson 19.16:
//    - found in top 3: for the questions the policies answer, the expected
//      document and line is among the (at most three) passages returned;
//    - abstained correctly: for the questions they don't answer, nothing is
//      returned. Wrong abstentions and wrong answers are listed by question.
// 2. Same pieces as the server: the policy files, src/passages.ts's splitter,
//    the same "title: rule" text, the same model, the same THRESHOLDS and the
//    same top-3-at-or-above-the-threshold rule as src/search.ts. Ranking is
//    by cosine similarity, which is what pgvector's <=> computes on an exact
//    scan. So no database is needed, and CI can run it.
// 3. CI uses the deterministic test embedder (no network, no token) and fails
//    if either number drops below the baseline. A change to the splitter, the
//    thresholds or the policy text that hurts retrieval then fails the build.
//    The test embedder only matches words, so its numbers are lower than
//    bge-m3's; the baseline keeps one entry per model.
// 4. The run with the real model is the one that measures quality and tunes
//    the threshold. It costs about 70 short texts of Workers AI, far inside
//    the free daily allowance.

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { THRESHOLDS, type ModelName } from "../src/embed-core.ts";
import { splitPolicy, textToEmbed } from "../src/passages.ts";
import { embedderFor } from "./workers-ai.ts";

const TOP = 3;
const QUESTIONS_FILE = "evals/retrieval.json";
const BASELINE_FILE = "evals/baseline.json";

type Expect = { document: string; line: number } | "abstain";
type Question = { id: string; policies: string; question: string; expect: Expect };
type Scores = { found_in_top3: number; answerable: number; abstained_correctly: number; off_topic: number };

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] ?? "" : undefined);

let embedder: ReturnType<typeof embedderFor>;
try {
  embedder = embedderFor(arg("--embedder") ?? "bge-m3");
} catch (error) {
  fail((error as Error).message);
}
const model: ModelName = embedder.model;
const thresholdArg = arg("--threshold");
const threshold = thresholdArg === undefined ? THRESHOLDS[model].policy : Number(thresholdArg);
if (!(threshold > 0 && threshold < 1)) fail("--threshold must be a number between 0 and 1.");

const questions = (JSON.parse(readFileSync(QUESTIONS_FILE, "utf8")) as { questions: Question[] }).questions;

// --- Each policy set's passages, as npm run embed loads them ----------------------

type Passage = { document: string; line: number; content: string; vector: number[] };
const sets = [...new Set(questions.map((q) => q.policies))];
const passagesBySet = new Map<string, Passage[]>();
const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  return dot / Math.sqrt(na * nb);
};

try {
  for (const set of sets) {
    const folder = join("policies", set);
    const rows = readdirSync(folder).filter((f) => f.endsWith(".md")).sort().flatMap((file) => {
      const doc = splitPolicy(readFileSync(join(folder, file), "utf8"));
      return doc.passages.map((p) => ({ document: basename(file, ".md"), line: p.line, content: p.content, text: textToEmbed(doc.title, p.content) }));
    });
    const vectors = await embedder.embed(rows.map((r) => r.text));
    passagesBySet.set(set, rows.map((r, i) => ({ document: r.document, line: r.line, content: r.content, vector: vectors[i]! })));
  }
  var questionVectors = await embedder.embed(questions.map((q) => q.question));
} catch (error) {
  fail((error as Error).message);
}

// --- Rank once; scoring at any threshold reuses the ranking -------------------------

const ranked = questions.map((q, i) => {
  const passages = passagesBySet.get(q.policies);
  if (!passages) fail(`${q.id}: no policies/${q.policies} folder.`);
  const top = passages
    .map((p) => ({ document: p.document, line: p.line, content: p.content, similarity: cosine(questionVectors[i]!, p.vector) }))
    .sort((a, b) => b.similarity - a.similarity);
  return { q, top };
});

const isExpected = (e: Expect, p: { document: string; line: number }) => e !== "abstain" && e.document === p.document && e.line === p.line;

function score(at: number): Scores & { rows: Array<{ id: string; ok: boolean; note: string }> } {
  const s: Scores = { found_in_top3: 0, answerable: 0, abstained_correctly: 0, off_topic: 0 };
  const rows = ranked.map(({ q, top }) => {
    const returned = top.filter((p) => p.similarity >= at).slice(0, TOP);
    if (q.expect === "abstain") {
      s.off_topic++;
      const ok = returned.length === 0;
      if (ok) s.abstained_correctly++;
      return { id: q.id, ok, note: ok ? "abstained" : `WRONG ANSWER: returned ${returned[0]!.document} line ${returned[0]!.line}` };
    }
    s.answerable++;
    const expect = q.expect;
    const ok = returned.some((p) => isExpected(expect, p));
    if (ok) s.found_in_top3++;
    const rank = top.findIndex((p) => isExpected(expect, p)) + 1;
    const note = ok ? `found at rank ${rank}` : returned.length === 0 ? "WRONG ABSTENTION" : `MISSED: expected at rank ${rank}`;
    return { id: q.id, ok, note };
  });
  return { ...s, rows };
}

// --- Report -------------------------------------------------------------------------

const result = score(threshold);
console.log(`Retrieval eval: ${questions.length} questions, model ${model}, threshold ${threshold}, top ${TOP}\n`);
console.log("id           result                       best   expected  question");
for (const [i, { q, top }] of ranked.entries()) {
  const row = result.rows[i]!;
  const expectedSim = q.expect === "abstain" ? "   -  " : (top.find((p) => isExpected(q.expect, p))?.similarity ?? 0).toFixed(3).padStart(6);
  console.log(`${q.id.padEnd(12)} ${(row.ok ? "✓ " : "✗ ") + row.note.padEnd(27)} ${top[0]!.similarity.toFixed(3)}  ${expectedSim}    ${q.question.slice(0, 70)}`);
}
console.log(`\nFound in top ${TOP}:     ${result.found_in_top3}/${result.answerable}`);
console.log(`Abstained correctly: ${result.abstained_correctly}/${result.off_topic}`);

if (args.includes("--sweep")) {
  console.log("\nthreshold  found  abstained  (lowest similarity of an expected rule; highest of an off-topic question)");
  for (let t = 0.3; t <= 0.701; t += 0.05) {
    const s = score(t);
    console.log(`  ${t.toFixed(2)}     ${s.found_in_top3}/${s.answerable}     ${s.abstained_correctly}/${s.off_topic}`);
  }
  const expectedSims = ranked.filter(({ q }) => q.expect !== "abstain").map(({ q, top }) => top.find((p) => isExpected(q.expect, p))!.similarity);
  const offTopicBest = ranked.filter(({ q }) => q.expect === "abstain").map(({ top }) => top[0]!.similarity);
  console.log(`\nLowest expected-rule similarity: ${Math.min(...expectedSims).toFixed(3)}. Highest off-topic similarity: ${Math.max(...offTopicBest).toFixed(3)}.`);
}

// --- Baseline: CI fails if either number drops ---------------------------------------

const baseline = (() => {
  try {
    return JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Record<string, Scores & { threshold: number }>;
  } catch {
    return {} as Record<string, Scores & { threshold: number }>;
  }
})();

if (args.includes("--write-baseline")) {
  const { rows: _rows, ...numbers } = result;
  baseline[model] = { ...numbers, threshold };
  writeFileSync(BASELINE_FILE, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`\nWrote ${BASELINE_FILE} for ${model}.`);
}

if (args.includes("--check-baseline")) {
  const base = baseline[model];
  if (!base) fail(`${BASELINE_FILE} has no entry for ${model}. Run with --write-baseline first.`);
  const drops = [
    result.found_in_top3 < base.found_in_top3 ? `found in top ${TOP} dropped from ${base.found_in_top3} to ${result.found_in_top3}` : "",
    result.abstained_correctly < base.abstained_correctly ? `correct abstentions dropped from ${base.abstained_correctly} to ${result.abstained_correctly}` : "",
  ].filter(Boolean);
  if (drops.length) fail(`Retrieval got worse: ${drops.join("; ")}.`);
  console.log(`\nBaseline check passed (${model}: found ${base.found_in_top3}, abstained ${base.abstained_correctly}).`);
}
