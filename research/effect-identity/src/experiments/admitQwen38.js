#!/usr/bin/env node
/**
 * Admission run for qwen/qwen3.8-27b on the main corpus (PREREG_EXP2.md §A3.3).
 *
 * The scorer, prompt, batch size (10) and seeded shuffle are those of
 * score.js; only the output location differs. score.js rewrites
 * corpus/scores.jsonl wholesale and folds every results/partial-<judge>.json
 * into it, so this run writes to its own files and never touches the persisted
 * scores the paper's numbers come from. Qwen3.8-27B is a different model from
 * the admitted Qwen3.6-27B and is never merged into that column.
 *
 *   node src/experiments/admitQwen38.js        score (resumable) and assess
 *   node src/experiments/admitQwen38.js --assess   assess the scores so far, no calls
 *
 * Outputs:
 *   results/admission-qwen38-partial.json          per-batch checkpoint
 *   corpus/scores-qwen38-admission.jsonl           id → score (null = abstention)
 *   results/admission_qwen_qwen3_8_27b.json        the tab:s4a admission verdict
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GroqClient } from "../groq.js";
import { judgeScores, newJudgeDiagnostics } from "../judge.js";
import { assessJudge } from "../judgeAdmission.js";

const MODEL = "qwen/qwen3.8-27b";
const BATCH = 10;
const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const partialPath = resolve(base, "results", "admission-qwen38-partial.json");

const pairs = readFileSync(resolve(base, "corpus", "pairs.jsonl"), "utf8")
  .split("\n").filter(Boolean).map((l) => JSON.parse(l));

// score.js's shuffle, reproduced exactly (LCG seeded at 7, Fisher–Yates).
let seed = 7;
const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const order = pairs.map((_, i) => i);
for (let i = order.length - 1; i > 0; i--) {
  const j = Math.floor(rand() * (i + 1));
  [order[i], order[j]] = [order[j], order[i]];
}
const shuffled = order.map((i) => pairs[i]);

const state = existsSync(partialPath)
  ? JSON.parse(readFileSync(partialPath, "utf8"))
  : { model: MODEL, startedAt: new Date().toISOString(), scores: {}, diagnostics: null };
const scores = state.scores;

if (!process.argv.includes("--assess")) {
  const client = new GroqClient({ model: MODEL });
  const diag = state.diagnostics ?? newJudgeDiagnostics();
  const todo = shuffled.filter((p) => scores[p.id] === undefined);
  process.stdout.write(`[${MODEL}] ${todo.length} pairs to score (${Object.keys(scores).length} cached)\n`);
  let consecutiveDead = 0;
  for (let start = 0; start < todo.length; start += BATCH) {
    const batch = todo.slice(start, start + BATCH);
    const before = diag.transportFailures;
    const out = await judgeScores(client, batch, { batchSize: BATCH, diagnostics: diag });
    // As in score.js: a batch lost entirely to transport is retried after a
    // backoff rather than recorded as abstentions.
    if (out.every((v) => v === null) && diag.transportFailures > before && consecutiveDead < 6) {
      consecutiveDead += 1;
      const waitMs = Math.min(120_000, 5_000 * 2 ** (consecutiveDead - 1));
      process.stdout.write(`  ! batch at ${start} failed on transport (${consecutiveDead}) — waiting ${waitMs / 1000}s\n`);
      await new Promise((r) => setTimeout(r, waitMs));
      start -= BATCH;
      continue;
    }
    consecutiveDead = 0;
    batch.forEach((p, i) => { scores[p.id] = out[i]; });
    const answered = Object.values(scores).filter((v) => typeof v === "number").length;
    writeFileSync(partialPath, JSON.stringify({
      ...state, updatedAt: new Date().toISOString(), diagnostics: diag, scores,
      calls: (state.calls ?? 0) + client.stats.calls,
    }, null, 2));
    process.stdout.write(`  ${answered}/${pairs.length} answered, ${Object.keys(scores).length} attempted, abstain=${diag.abstentions}\n`);
  }
}

const rows = [...pairs].sort((a, b) => a.id.localeCompare(b.id));
const attempted = rows.filter((p) => scores[p.id] !== undefined).length;
writeFileSync(resolve(base, "corpus", "scores-qwen38-admission.jsonl"),
  rows.filter((p) => scores[p.id] !== undefined).map((p) => JSON.stringify({ id: p.id, score: scores[p.id] })).join("\n") + "\n");

// Admission is assessed over all 1,066 pairs: a pair never attempted counts as
// unscored, exactly as an abstention does, so a stopped run cannot pass on a
// convenient subset.
const verdict = assessJudge({ scores: rows.map((p) => scores[p.id] ?? null), labels: rows.map((p) => p.label) });
const out = {
  model: MODEL, corpus: "corpus/pairs.jsonl", nPairs: pairs.length, attempted,
  complete: attempted === pairs.length,
  rule: "tab:s4a — coverage >= 80%, >= 2 distinct score values, AUC >= 0.60 (all pairs)",
  ...verdict,
  assessedAt: new Date().toISOString(),
};
writeFileSync(resolve(base, "results", "admission_qwen_qwen3_8_27b.json"), JSON.stringify(out, null, 2) + "\n");
const d = verdict.diagnostics;
console.log(`\n${MODEL}: attempted ${attempted}/${pairs.length}; coverage ${(100 * d.coverage.value).toFixed(1)}% (${d.coverage.successes}/${d.n}); distinct values ${d.distinctValues}; AUC ${d.auc?.toFixed(3)}`);
console.log(`admitted: ${verdict.admitted}${verdict.reasons.length ? " — " + verdict.reasons.join("; ") : ""}`);
process.exit(0);
