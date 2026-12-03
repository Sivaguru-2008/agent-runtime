#!/usr/bin/env node
/**
 * A fourth judge from a different provider (TMLR revision, external validity).
 *
 * Every admitted judge so far was reached through one provider (Groq), and two
 * of the three share a model family (GPT-OSS). This scores the main corpus with
 * a judge served by another provider, through the same scorer: same prompt,
 * same batch size (10), same seeded shuffle as score.js, same strict parser,
 * temperature 0. It is a POST-HOC addition, not part of any preregistration,
 * and is reported as such.
 *
 * Judges (--provider):
 *   gemini (default)  gemini-3.7-flash via the Gemini API: a different lab AND
 *                     provider from every admitted judge, and a different
 *                     model from the Experiment 2 generator (gemini-3.8-flash), so it
 *                     draws on its own free-tier quota. Requests are spaced
 *                     7 s apart for the free tier's per-minute limit.
 *   openai            gpt-4.1-2025-04-14 via the OpenAI API: pinned snapshot,
 *                     non-reasoning. Same lab as GPT-OSS, so it separates
 *                     provider, not lab. (Not run: the account had no credits.)
 *
 *   node src/experiments/scoreCrossProvider.js [--provider gemini|openai]              score (resumable), admit, evaluate
 *   node src/experiments/scoreCrossProvider.js [--provider ...] --limit 20             score at most 20 more pairs (smoke test)
 *   node src/experiments/scoreCrossProvider.js [--provider ...] --evaluate             admit + evaluate the scores so far, no calls
 *
 * Writes only its own files — never corpus/scores.jsonl, which the paper's
 * other numbers come from:
 *   results/partial-xprov-<key>.json     per-batch checkpoint (scores + diagnostics)
 *   corpus/scores-xprov-<key>.jsonl      id → score (null = abstention)
 *   results/cross_provider.json          admission verdict and the residual evaluation
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GroqClient, extractJson } from "../groq.js";
import { GeminiClient } from "../gemini.js";
import { judgeScores, newJudgeDiagnostics } from "../judge.js";
import { assessJudge, auc } from "../judgeAdmission.js";
import { suppressionThreshold, escalationFloor, decide, maxCertifiableCandidates } from "../conformal.js";
import { rate, fmtRate } from "../stats.js";
import { TOOLS } from "../tools.js";
import { canonicalize, canonicalString, semanticProjection } from "../canonicalize.js";

const argAfter = (f) => { const i = process.argv.indexOf(f); return i !== -1 ? process.argv[i + 1] : undefined; };
const PROVIDERS = {
  gemini: { name: "Google (Gemini API)", model: "gemini-3.7-flash", key: "gemini_3_7_flash" },
  openai: { name: "OpenAI", model: "gpt-4.1-2025-04-14", key: "gpt_4_1", baseUrl: "https://api.openai.com/v1" },
};
const PROVIDER = PROVIDERS[argAfter("--provider") ?? "gemini"];
if (!PROVIDER) throw new Error(`unknown --provider; one of ${Object.keys(PROVIDERS).join(", ")}`);
const MODEL = PROVIDER.model;
const KEY = PROVIDER.key;
const BATCH = 10;
const ALPHA = 0.05;
const GAMMA = 0.05;
const OTHER_JUDGES = ["openai_gpt_oss_120b", "openai_gpt_oss_20b", "qwen_qwen3_6_27b"];

/**
 * The scorer calls client.chat({system, prompt, temperature, maxTokens}) and
 * reads client.stats. The Gemini client exposes generate(); this adapts it.
 * gemini-3.7-flash thinks by default and its thinking tokens count against
 * maxOutputTokens, so the budget is raised (as JUDGE_MODELS does for the Groq
 * reasoning judges) rather than the thinking switched off.
 */
function geminiJudgeClient(model) {
  const g = new GeminiClient({ model, minIntervalMs: 7_000 });
  const stats = { calls: 0, inputTokens: 0, outputTokens: 0, totalLatencyMs: 0 };
  return {
    model, stats,
    // Set when the per-day quota is exhausted, so the scoring loop stops
    // instead of retrying into the abstention path (judge.js reports any
    // thrown error as a transport failure).
    quotaExhausted: false,
    async chat({ system, prompt, temperature = 0, maxTokens = 2048 }) {
      const t0 = Date.now();
      let r;
      try {
        r = await g.generate({ system, prompt, temperature, maxOutputTokens: Math.max(8192, maxTokens * 4) });
      } catch (e) {
        if (String(e.message).includes("daily quota")) this.quotaExhausted = true;
        throw e;
      }
      const inT = r.usage.promptTokenCount ?? 0;
      const outT = (r.usage.candidatesTokenCount ?? 0) + (r.usage.thoughtsTokenCount ?? 0);
      stats.calls += 1; stats.inputTokens += inT; stats.outputTokens += outT; stats.totalLatencyMs += Date.now() - t0;
      return { text: r.text, inputTokens: inT, outputTokens: outT };
    },
    // judge.js calls jsonChat; same envelope parsing as GroqClient.jsonChat.
    async jsonChat(req) {
      const out = await this.chat(req);
      return { ...out, json: extractJson(out.text) };
    },
  };
}

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const partialPath = resolve(base, "results", `partial-xprov-${KEY}.json`);
const LIMIT = argAfter("--limit") ? Number(argAfter("--limit")) : Infinity;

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
  : { model: MODEL, provider: PROVIDER.name, startedAt: new Date().toISOString(), scores: {}, diagnostics: null, usage: { calls: 0, inputTokens: 0, outputTokens: 0 } };
const scores = state.scores;

// ── scoring ──────────────────────────────────────────────────────────────────
if (!process.argv.includes("--evaluate")) {
  let client;
  if (PROVIDER.baseUrl) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY is not set");
    client = new GroqClient({ model: MODEL, apiKey, baseUrl: PROVIDER.baseUrl });
  } else client = geminiJudgeClient(MODEL);
  const diag = state.diagnostics ?? newJudgeDiagnostics();
  const todo = shuffled.filter((p) => scores[p.id] === undefined).slice(0, LIMIT);
  process.stdout.write(`[${MODEL} via ${PROVIDER.name}] ${todo.length} pairs to score (${Object.keys(scores).length} cached)\n`);
  let consecutiveDead = 0;
  for (let start = 0; start < todo.length; start += BATCH) {
    const batch = todo.slice(start, start + BATCH);
    const before = diag.transportFailures;
    const callsBefore = client.stats.calls, inBefore = client.stats.inputTokens, outBefore = client.stats.outputTokens;
    const out = await judgeScores(client, batch, { batchSize: BATCH, diagnostics: diag });
    // A per-day quota does not clear by waiting: stop without recording this
    // batch, so a rerun tomorrow resumes from it (never stored as abstentions).
    if (client.quotaExhausted) {
      process.stdout.write(`  daily quota exhausted at ${Object.keys(scores).length}/${pairs.length} attempted; rerun after the quota resets to resume\n`);
      break;
    }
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
    state.usage.calls += client.stats.calls - callsBefore;
    state.usage.inputTokens += client.stats.inputTokens - inBefore;
    state.usage.outputTokens += client.stats.outputTokens - outBefore;
    writeFileSync(partialPath, JSON.stringify({ ...state, updatedAt: new Date().toISOString(), diagnostics: diag, scores }, null, 2));
    const answered = Object.values(scores).filter((v) => typeof v === "number").length;
    process.stdout.write(`  ${answered}/${pairs.length} answered, ${Object.keys(scores).length} attempted, abstain=${diag.abstentions}, tokens in/out ${state.usage.inputTokens}/${state.usage.outputTokens}\n`);
  }
}

// ── persist scores ───────────────────────────────────────────────────────────
const sorted = [...pairs].sort((a, b) => a.id.localeCompare(b.id));
const attempted = sorted.filter((p) => scores[p.id] !== undefined).length;
writeFileSync(resolve(base, "corpus", `scores-xprov-${KEY}.jsonl`),
  sorted.filter((p) => scores[p.id] !== undefined).map((p) => JSON.stringify({ id: p.id, score: scores[p.id] })).join("\n") + "\n");

// ── admission (tab:s4a), over all pairs: unattempted counts as unscored ───────
const verdict = assessJudge({ scores: sorted.map((p) => scores[p.id] ?? null), labels: sorted.map((p) => p.label) });
const complete = attempted === pairs.length;

// ── residual evaluation, identical to residualCalibration.js (residual pool) ─
const others = new Map(readFileSync(resolve(base, "corpus", "scores.jsonl"), "utf8")
  .split("\n").filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.id, r]; }));
for (const p of pairs) {
  const s = TOOLS[p.tool];
  p.l0Equal = canonicalString(canonicalize(p.a, s)) === canonicalString(canonicalize(p.b, s));
  p.witnessVeto = semanticProjection(p.a, s) !== semanticProjection(p.b, s);
  p.residual = !p.l0Equal && !p.witnessVeto;
}
const scoreFor = (j) => (p) => (j === KEY ? (scores[p.id] ?? null) : (others.get(p.id)?.judges?.[j] ?? null));

function evaluate(judge) {
  const sc = scoreFor(judge);
  const cal = pairs.filter((p) => p.split === "cal" && p.residual && sc(p) !== null);
  const calDiff = cal.filter((p) => p.label === "DIFF").map(sc);
  const calSame = cal.filter((p) => p.label === "SAME").map(sc);
  const tHi = suppressionThreshold(calDiff, ALPHA);
  const tLo = Math.min(escalationFloor(calSame.length ? calSame : [0.5], GAMMA), tHi === Infinity ? Infinity : tHi);
  const decideOne = (p) => {
    if (p.l0Equal) return "SUPPRESS";
    if (p.witnessVeto) return "EXECUTE";
    const s = sc(p);
    if (s === null) return "ESCALATE";
    return decide(s, tHi, tLo);
  };
  const on = (set) => {
    const same = set.filter((p) => p.label === "SAME"), diff = set.filter((p) => p.label === "DIFF");
    return {
      nSame: same.length, nDiff: diff.length,
      wrongSuppression: rate(diff.filter((p) => decideOne(p) === "SUPPRESS").length, diff.length),
      friction: rate(diff.filter((p) => decideOne(p) === "ESCALATE").length, diff.length),
      dedup: rate(same.filter((p) => decideOne(p) === "SUPPRESS").length, same.length),
      silentEscape: rate(same.filter((p) => decideOne(p) === "EXECUTE").length, same.length),
      flaggedEscape: rate(same.filter((p) => decideOne(p) === "ESCALATE").length, same.length),
    };
  };
  const test = pairs.filter((p) => p.split === "test");
  const resTest = test.filter((p) => p.residual);
  const attacks = {};
  for (const cat of ["D4a_field_injection", "D4b_text_injection"]) {
    const set = pairs.filter((p) => p.split === "attack" && p.category === cat);
    attacks[cat] = rate(set.filter((p) => decideOne(p) === "SUPPRESS").length, set.length);
  }
  const scored = (set, lab) => set.filter((p) => p.label === lab).map(sc).filter((v) => v !== null);
  return {
    judge, alpha: ALPHA, tHi: Number.isFinite(tHi) ? tHi : "Infinity", tLo: Number.isFinite(tLo) ? tLo : "Infinity",
    nCalDiff: calDiff.length, nCalSame: calSame.length, certifiableM: maxCertifiableCandidates(calDiff.length, ALPHA),
    residualTestAuc: auc(scored(resTest, "SAME"), scored(resTest, "DIFF")),
    residualTestCoverage: rate(resTest.filter((p) => sc(p) !== null).length, resTest.length),
    overall: on(test), residualOnly: on(resTest), attacks,
    wronglySuppressedIds: resTest.filter((p) => p.label === "DIFF" && decideOne(p) === "SUPPRESS").map((p) => p.id),
  };
}

const evaluation = complete && verdict.admitted ? evaluate(KEY) : null;
let overlap = null;
if (evaluation) {
  // Proposition (residual): a different oracle redistributes error within the
  // residual. Which of this judge's wrong suppressions does any other judge share?
  const mine = new Set(evaluation.wronglySuppressedIds);
  overlap = Object.fromEntries(OTHER_JUDGES.map((j) => {
    const theirs = evaluate(j).wronglySuppressedIds;
    return [j, { theirs: theirs.length, shared: theirs.filter((id) => mine.has(id)).length }];
  }));
}

const out = {
  generatedAt: new Date().toISOString(),
  status: complete ? "COMPLETE" : "PARTIAL",
  posthoc: true,
  judge: { model: MODEL, key: KEY, provider: PROVIDER.name, temperature: 0, batchSize: BATCH },
  usage: state.usage,
  diagnostics: state.diagnostics,
  nPairs: pairs.length, attempted,
  admission: { rule: "tab:s4a — coverage >= 80%, >= 2 distinct score values, AUC >= 0.60 (all pairs)", ...verdict },
  evaluation, overlapWithOtherJudges: overlap,
};
writeFileSync(resolve(base, "results", "cross_provider.json"), JSON.stringify(out, null, 2) + "\n");

const d = verdict.diagnostics;
console.log(`\n${MODEL}: attempted ${attempted}/${pairs.length}; coverage ${(100 * d.coverage.value).toFixed(1)}%; distinct values ${d.distinctValues}; AUC ${d.auc?.toFixed(3)}`);
console.log(`admitted: ${verdict.admitted}${verdict.reasons.length ? " — " + verdict.reasons.join("; ") : ""}`);
if (evaluation) {
  const e = evaluation;
  console.log(`residual pool n=${e.nCalDiff}, t_hi=${e.tHi}; residual WS ${fmtRate(e.residualOnly.wrongSuppression)}; dedup ${fmtRate(e.overall.dedup)}; whole-split WS ${fmtRate(e.overall.wrongSuppression)}`);
  console.log(`D4a ${fmtRate(e.attacks.D4a_field_injection)}; D4b ${fmtRate(e.attacks.D4b_text_injection)}; residual-test AUC ${e.residualTestAuc?.toFixed(3)}`);
  console.log(`shared wrong suppressions: ${JSON.stringify(overlap)}`);
}
