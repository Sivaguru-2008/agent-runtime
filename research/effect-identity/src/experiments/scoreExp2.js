#!/usr/bin/env node
/**
 * Experiment 2 scoring and standalone tool-conditional residual calibration.
 * (PREREG_EXP2.md §A3.4)
 *
 * Interleaves calibration and test comparisons in one seeded random order
 * (seed 20261005), scores across admitted judges, and computes:
 *   - Standalone tool-conditional thresholds t_hi(m) for send_email and create_ticket
 *   - Tool-conditional wrong suppression (WS) and deduplication (Dedup) on test
 *   - Stratified breakdown (hard vs easy)
 *
 *   node src/experiments/scoreExp2.js [--judges a,b,c] [--batch N] [--offline]
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { GroqClient, JUDGE_MODELS } from "../groq.js";
import { judgeScores, lexicalScores, judgeKey, newJudgeDiagnostics } from "../judge.js";
import { suppressionThreshold, escalationFloor, decide, maxCertifiableCandidates } from "../conformal.js";
import { POLICY, canonicalize, canonicalString, semanticProjection } from "../canonicalize.js";
import { rate } from "../stats.js";

const EXP2_SCHEMAS = {
  send_email: {
    effect: "IRREVERSIBLE",
    fields: { to: POLICY.CI, thread_id: POLICY.ID, subject: POLICY.TEXT, body: POLICY.TEXT },
  },
  create_ticket: {
    effect: "IRREVERSIBLE",
    fields: { project: POLICY.ID, component: POLICY.CI, priority: POLICY.CI, title: POLICY.TEXT, description: POLICY.TEXT },
  },
};

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXP2_DIR = resolve(base, "corpus", "exp2");
const RESULTS_DIR = resolve(base, "results");

const INTERLEAVE_SEED = 20261005;
const GAMMA = 0.05;
const ALPHAS = [0.01, 0.05];

const argAfter = (flag, fallback) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const BATCH = Number(argAfter("--batch", "5"));
const OFFLINE = process.argv.includes("--offline");

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(arr, seed) {
  const r = mulberry32(seed), a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const DEFAULT_JUDGES = [
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
];

function readJudges() {
  const v = argAfter("--judges", null);
  return v ? v.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_JUDGES;
}

const partialPath = (model) => resolve(EXP2_DIR, `partial-${judgeKey(model)}.json`);

function loadPartial(model) {
  const p = partialPath(model);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8")).scores ?? {};
  } catch {
    return {};
  }
}

async function scoreModel(model, pairs) {
  const key = judgeKey(model);
  const cached = loadPartial(model);
  const todo = pairs.filter((p) => cached[p.id] === undefined);

  if (todo.length === 0) {
    console.log(`  [${model}] all ${pairs.length} pairs already scored in cache`);
    return cached;
  }

  if (OFFLINE) {
    console.log(`  [${model}] offline mode: ${todo.length} pairs unscored`);
    return cached;
  }

  console.log(`  [${model}] scoring ${todo.length} pairs (${Object.keys(cached).length} cached, batch=${BATCH})...`);
  const client = new GroqClient({ model });
  const diag = newJudgeDiagnostics();
  const scores = { ...cached };
  const t0 = Date.now();

  let consecutiveDead = 0;
  for (let start = 0; start < todo.length; start += BATCH) {
    const batch = todo.slice(start, start + BATCH);
    const before = diag.transportFailures;
    const batchScores = await judgeScores(client, batch, { batchSize: BATCH, diagnostics: diag });
    const allNull = batchScores.every((v) => v === null);
    const hadTransport = diag.transportFailures > before;

    if (allNull && hadTransport && consecutiveDead < 6) {
      consecutiveDead += 1;
      const waitMs = Math.min(120_000, 5000 * 2 ** (consecutiveDead - 1));
      console.log(`  [${model}] ! batch at ${start} failed on transport — waiting ${waitMs / 1000}s`);
      await new Promise((r) => setTimeout(r, waitMs));
      start -= BATCH;
      continue;
    }
    consecutiveDead = 0;
    batch.forEach((p, i) => { scores[p.id] = batchScores[i]; });

    writeFileSync(partialPath(model), JSON.stringify({
      model,
      updatedAt: new Date().toISOString(),
      diagnostics: diag,
      scores,
    }, null, 2));

    const answered = Object.values(scores).filter((v) => typeof v === "number").length;
    console.log(`  [${model}] ${answered}/${pairs.length} answered (${((answered / pairs.length) * 100).toFixed(1)}%), abstain=${diag.abstentions}`);
  }

  console.log(`  [${model}] finished scoring in ${Math.round((Date.now() - t0) / 1000)}s`);
  return scores;
}

async function main() {
  const selectedPath = resolve(EXP2_DIR, "selected.jsonl");
  const labelsPath = resolve(EXP2_DIR, "labels.jsonl");

  if (!existsSync(selectedPath)) throw new Error(`Missing ${selectedPath}`);
  const selected = readFileSync(selectedPath, "utf8").trim().split("\n").map(JSON.parse);

  const labelMap = new Map();
  if (existsSync(labelsPath)) {
    for (const l of readFileSync(labelsPath, "utf8").trim().split("\n").map(JSON.parse)) {
      labelMap.set(l.pairId, l.label);
    }
  }

  // Ensure all pairs have labels attached
  for (const p of selected) {
    p.label = labelMap.get(p.id) ?? p.label;
  }

  console.log(`Loaded ${selected.length} pairs from selected.jsonl`);
  const interleaved = seededShuffle(selected, INTERLEAVE_SEED);

  const judgesToScore = readJudges();
  console.log(`Judges to evaluate: ${judgesToScore.join(", ")}`);

  const modelScores = {};
  for (const model of judgesToScore) {
    modelScores[judgeKey(model)] = await scoreModel(model, interleaved);
  }

  // Lexical baseline scores
  console.log("Computing lexical baseline scores...");
  const lexicalList = await lexicalScores(selected, EXP2_SCHEMAS);
  const lexicalMap = new Map(selected.map((p, i) => [p.id, lexicalList[i]]));

  // Build merged scores.jsonl
  const scoresRows = selected.map((p) => {
    const judgeObj = {};
    for (const model of judgesToScore) {
      const k = judgeKey(model);
      judgeObj[k] = modelScores[k]?.[p.id] ?? null;
    }
    const primaryKey = judgeKey(judgesToScore[0]);
    return {
      id: p.id,
      tool: p.tool,
      split: p.split,
      label: p.label,
      stratum: p.stratum,
      lexical: lexicalMap.get(p.id) ?? null,
      judges: judgeObj,
      judge: judgeObj[primaryKey] ?? null,
    };
  });

  const scoresJsonlPath = resolve(EXP2_DIR, "scores.jsonl");
  writeFileSync(scoresJsonlPath, scoresRows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  console.log(`Wrote ${scoresRows.length} rows to ${scoresJsonlPath}`);

  // Calibration analysis per tool and judge
  console.log("\n=================== CALIBRATION ANALYSIS ===================");
  const scoreLookup = new Map(scoresRows.map((r) => [r.id, r]));
  const TOOLS = ["send_email", "create_ticket"];

  const results = {
    generatedAt: new Date().toISOString(),
    gamma: GAMMA,
    interleaveSeed: INTERLEAVE_SEED,
    tools: {},
  };

  for (const tool of TOOLS) {
    const toolPairs = selected.filter((p) => p.tool === tool);
    const calPairs = toolPairs.filter((p) => p.split === "cal");
    const testPairs = toolPairs.filter((p) => p.split === "test");

    const toolResult = {
      nCalTotal: calPairs.length,
      nTestTotal: testPairs.length,
      judges: {},
    };

    console.log(`\nTool: ${tool}`);
    console.log(`  Cal pairs: ${calPairs.length} (DIFF=${calPairs.filter((p) => p.label === "DIFF").length}, SAME=${calPairs.filter((p) => p.label === "SAME").length})`);
    console.log(`  Test pairs: ${testPairs.length} (DIFF=${testPairs.filter((p) => p.label === "DIFF").length}, SAME=${testPairs.filter((p) => p.label === "SAME").length})`);

    for (const model of judgesToScore) {
      const jk = judgeKey(model);
      const scoreOf = (p) => scoreLookup.get(p.id)?.judges?.[jk] ?? null;

      const calDiff = calPairs.filter((p) => p.label === "DIFF" && scoreOf(p) !== null).map(scoreOf);
      const calSame = calPairs.filter((p) => p.label === "SAME" && scoreOf(p) !== null).map(scoreOf);

      toolResult.judges[jk] = {
        model,
        nCalDiff: calDiff.length,
        nCalSame: calSame.length,
        alphas: {},
      };

      for (const alpha of ALPHAS) {
        const tHi = suppressionThreshold(calDiff, alpha);
        const tLo = Math.min(escalationFloor(calSame.length ? calSame : [0.5], GAMMA), tHi === Infinity ? Infinity : tHi);
        const certM = maxCertifiableCandidates(calDiff.length, alpha);

        const decideOne = (p) => {
          const s = scoreOf(p);
          if (s === null) return "ESCALATE";
          return decide(s, tHi, tLo);
        };

        const testSame = testPairs.filter((p) => p.label === "SAME");
        const testDiff = testPairs.filter((p) => p.label === "DIFF");
        const testDiffHard = testDiff.filter((p) => p.stratum === "hard");
        const testDiffEasy = testDiff.filter((p) => p.stratum === "easy");

        const wsCount = testDiff.filter((p) => decideOne(p) === "SUPPRESS").length;
        const wsRate = rate(wsCount, testDiff.length);
        const dedupCount = testSame.filter((p) => decideOne(p) === "SUPPRESS").length;
        const dedupRate = rate(dedupCount, testSame.length);

        const wsHardCount = testDiffHard.filter((p) => decideOne(p) === "SUPPRESS").length;
        const wsHardRate = rate(wsHardCount, testDiffHard.length);
        const wsEasyCount = testDiffEasy.filter((p) => decideOne(p) === "SUPPRESS").length;
        const wsEasyRate = rate(wsEasyCount, testDiffEasy.length);

        toolResult.judges[jk].alphas[`alpha_${alpha}`] = {
          alpha,
          tHi,
          tLo,
          certifiableM: certM,
          wrongSuppression: wsRate,
          dedup: dedupRate,
          wrongSuppressionHard: wsHardRate,
          wrongSuppressionEasy: wsEasyRate,
        };

        console.log(`  [${model}] α=${alpha}: tHi=${tHi.toFixed(4)}, tLo=${tLo.toFixed(4)}, m*=${certM}`);
        console.log(`    Test WS: ${wsCount}/${testDiff.length} (${(wsRate * 100).toFixed(2)}%) [Hard: ${wsHardCount}/${testDiffHard.length}, Easy: ${wsEasyCount}/${testDiffEasy.length}]`);
        console.log(`    Test Dedup: ${dedupCount}/${testSame.length} (${(dedupRate * 100).toFixed(2)}%)`);
      }
    }
    results.tools[tool] = toolResult;
  }

  const outReportPath = resolve(RESULTS_DIR, "residual_calibration_exp2.json");
  writeFileSync(outReportPath, JSON.stringify(results, null, 2) + "\n");
  console.log(`\nWrote complete analysis report to ${outReportPath}`);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
