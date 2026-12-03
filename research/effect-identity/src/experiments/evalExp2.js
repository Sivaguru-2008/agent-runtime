#!/usr/bin/env node
/**
 * Offline evaluation and reporting of Experiment 2 standalone calibration.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { suppressionThreshold, escalationFloor, decide, maxCertifiableCandidates } from "../conformal.js";
import { rate, fmtRate } from "../stats.js";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXP2_DIR = resolve(base, "corpus", "exp2");
const RESULTS_DIR = resolve(base, "results");

const selected = JSON.parse("[" + readFileSync(resolve(EXP2_DIR, "selected.jsonl"), "utf8").trim().split("\n").join(",") + "]");
const partial20b = JSON.parse(readFileSync(resolve(EXP2_DIR, "partial-openai_gpt_oss_20b.json"), "utf8"));

const TOOLS = ["send_email", "create_ticket"];
const ALPHAS = [0.01, 0.05];
const GAMMA = 0.05;

const results = {
  generatedAt: new Date().toISOString(),
  gamma: GAMMA,
  judge: "openai_gpt_oss_20b",
  tools: {},
};

for (const tool of TOOLS) {
  const toolPairs = selected.filter((p) => p.tool === tool && typeof partial20b.scores[p.id] === "number");
  const calPairs = toolPairs.filter((p) => p.split === "cal");
  const testPairs = toolPairs.filter((p) => p.split === "test");

  const calDiff = calPairs.filter((p) => p.label === "DIFF").map((p) => partial20b.scores[p.id]);
  const calSame = calPairs.filter((p) => p.label === "SAME").map((p) => partial20b.scores[p.id]);

  const toolOut = {
    nCalTotal: calPairs.length,
    nCalDiff: calDiff.length,
    nCalSame: calSame.length,
    nTestTotal: testPairs.length,
    nTestDiff: testPairs.filter((p) => p.label === "DIFF").length,
    nTestSame: testPairs.filter((p) => p.label === "SAME").length,
    alphas: {},
  };

  for (const alpha of ALPHAS) {
    const certM = maxCertifiableCandidates(calDiff.length, alpha);
    toolOut.alphas[`alpha_${alpha}`] = {
      alpha,
      certifiableM: certM,
      multiplicities: {},
    };

    for (let m = 1; m <= Math.max(1, certM); m++) {
      const tHi = suppressionThreshold(calDiff, alpha / m);
      const tLo = Math.min(escalationFloor(calSame.length ? calSame : [0.5], GAMMA), tHi === Infinity ? Infinity : tHi);

      const decideOne = (score) => {
        if (score === null || score === undefined) return "ESCALATE";
        return decide(score, tHi, tLo);
      };

      const testDiff = testPairs.filter((p) => p.label === "DIFF");
      const testSame = testPairs.filter((p) => p.label === "SAME");
      const testDiffHard = testDiff.filter((p) => p.stratum === "hard");
      const testDiffEasy = testDiff.filter((p) => p.stratum === "easy");

      const wsCount = testDiff.filter((p) => decideOne(partial20b.scores[p.id]) === "SUPPRESS").length;
      const wsRate = rate(wsCount, testDiff.length);
      const dedupCount = testSame.filter((p) => decideOne(partial20b.scores[p.id]) === "SUPPRESS").length;
      const dedupRate = rate(dedupCount, testSame.length);

      const wsHardCount = testDiffHard.filter((p) => decideOne(partial20b.scores[p.id]) === "SUPPRESS").length;
      const wsHardRate = rate(wsHardCount, testDiffHard.length);
      const wsEasyCount = testDiffEasy.filter((p) => decideOne(partial20b.scores[p.id]) === "SUPPRESS").length;
      const wsEasyRate = rate(wsEasyCount, testDiffEasy.length);

      toolOut.alphas[`alpha_${alpha}`].multiplicities[`m_${m}`] = {
        m,
        tHi,
        tLo,
        wrongSuppression: wsRate,
        dedup: dedupRate,
        wrongSuppressionHard: wsHardRate,
        wrongSuppressionEasy: wsEasyRate,
        rawCounts: {
          testDiffN: testDiff.length,
          testSameN: testSame.length,
          wsCount,
          dedupCount,
          wsHardCount,
          testDiffHardN: testDiffHard.length,
          wsEasyCount,
          testDiffEasyN: testDiffEasy.length,
        },
      };
    }
  }
  results.tools[tool] = toolOut;
}

const outPath = resolve(RESULTS_DIR, "residual_calibration_exp2.json");
writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");
console.log(`Wrote results to ${outPath}`);
