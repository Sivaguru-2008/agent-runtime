#!/usr/bin/env node
/**
 * Calibration-conditional (PAC-style) threshold on the nominal split.
 *
 *   node src/experiments/pacThreshold.js   -> results/pac_threshold.json
 *
 * Rank (TMLR appendix, Eq. k-pac): the smallest k such that
 *   sum_{j=n-k+1}^{n} C(n,j) (a/m)^j (1-a/m)^(n-j) >= 1 - delta,
 * threshold tau = s_(k), the k-th smallest residual distinct calibration score
 * of the primary judge (persisted scoring). Evaluated on the residual test pairs
 * with the deployed decision rule (strict inequality; escalation floor from the
 * duplicate calibration scores, capped at tau), and on the whole test split
 * with the certifier and refuter in front. No model calls.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../tools.js";
import { classifyPair } from "../evaluate.js";
import { suppressionThreshold, escalationFloor, decide } from "../conformal.js";
import { rate } from "../stats.js";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const JKEY = "openai_gpt_oss_120b", ALPHA = 0.05, DELTA = 0.05, GAMMA = 0.05, M = 1;
const readJsonl = (f) => readFileSync(resolve(base, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const pairs = readJsonl("corpus/pairs.jsonl").filter((p) => p.split === "cal" || p.split === "test");
for (const p of pairs) p.facts = classifyPair(p, TOOLS, "declared");
const score = new Map(readJsonl("corpus/scores.jsonl").map((r) => [r.id, r.judges?.[JKEY] ?? null]));

// Binomial upper tail P(X >= t), X ~ Bin(n, p), computed in log space.
const lgamma = (z) => { // Lanczos
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1; let x = c[0]; for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
  const t = z + g + 0.5; return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
};
const logChoose = (n, k) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
const upperTail = (n, p, t) => { let s = 0; for (let j = t; j <= n; j++) s += Math.exp(logChoose(n, j) + j * Math.log(p) + (n - j) * Math.log1p(-p)); return s; };

const cal = pairs.filter((p) => p.split === "cal" && p.facts.residual);
const pool = cal.filter((p) => p.label === "DIFF").map((p) => score.get(p.id)).filter((v) => v !== null).sort((a, b) => a - b);
const sameCal = cal.filter((p) => p.label === "SAME").map((p) => score.get(p.id)).filter((v) => v !== null);
const n = pool.length;
let kPac = null;
for (let k = 1; k <= n; k++) if (upperTail(n, ALPHA / M, n - k + 1) >= 1 - DELTA) { kPac = k; break; }
const tPac = kPac === null ? Infinity : pool[kPac - 1];
const tMarg = suppressionThreshold(pool, ALPHA);

const test = pairs.filter((p) => p.split === "test");
const evalAt = (tHi) => {
  const tLo = Math.min(escalationFloor(sameCal.length ? sameCal : [0.5], GAMMA), tHi);
  const fence = (p) => {
    if (p.facts.certifies) return "SUPPRESS";
    if (p.facts.refutes) return "EXECUTE";
    const s = score.get(p.id);
    return s === null || s === undefined ? "ESCALATE" : decide(s, tHi, tLo);
  };
  const resDiff = test.filter((p) => p.facts.residual && p.label === "DIFF"), resSame = test.filter((p) => p.facts.residual && p.label === "SAME");
  const allDiff = test.filter((p) => p.label === "DIFF"), allSame = test.filter((p) => p.label === "SAME");
  const c = (xs, d) => xs.filter((p) => fence(p) === d).length;
  return {
    tHi: tHi === Infinity ? "Infinity" : tHi, tLo,
    residualWrongSuppression: rate(c(resDiff, "SUPPRESS"), resDiff.length),
    residualDedup: rate(c(resSame, "SUPPRESS"), resSame.length),
    wrongSuppression: rate(c(allDiff, "SUPPRESS"), allDiff.length),
    dedup: rate(c(allSame, "SUPPRESS"), allSame.length),
    silentEscape: rate(c(allSame, "EXECUTE"), allSame.length),
    flaggedEscape: rate(c(allSame, "ESCALATE"), allSame.length),
  };
};
const out = { generatedAt: new Date().toISOString(), judge: JKEY, alpha: ALPHA, delta: DELTA, m: M, poolN: n,
  kPac, pac: evalAt(tPac), marginal: evalAt(tMarg) };
writeFileSync(resolve(base, "results", "pac_threshold.json"), JSON.stringify(out, null, 2));
const f = (x) => `${(100 * x.value).toFixed(1)}% [${(100 * x.ci95.lo).toFixed(1)}–${(100 * x.ci95.hi).toFixed(1)}] (${x.successes}/${x.n})`;
for (const k of ["pac", "marginal"]) {
  const r = out[k];
  console.log(`${k.padEnd(9)} tHi=${r.tHi}  residual WS ${f(r.residualWrongSuppression)}  residual dedup ${f(r.residualDedup)}  WS ${f(r.wrongSuppression)}  dedup ${f(r.dedup)}  silent ${f(r.silentEscape)}`);
}
console.log(`n=${n}  k_PAC=${kPac}`);
