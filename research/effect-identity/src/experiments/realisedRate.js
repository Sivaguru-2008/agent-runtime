#!/usr/bin/env node
/**
 * What realised wrong-suppression rates does a VALID procedure produce at our
 * sample sizes?  (TMLR revision: "the bound is violated" misreading.)
 *
 *   node src/experiments/realisedRate.js        → results/realised_rate.json
 *
 * Theorem 1 bounds the EXPECTED wrong-suppression rate, over calibration draws,
 * by α. A single test split realises one draw. For split-conformal calibration
 * with continuous exchangeable scores the distribution of that draw is known
 * exactly, so an observed rate above α can be judged against it rather than
 * against α:
 *
 *   - the threshold is the k-th smallest of n distinct calibration scores,
 *     k = ⌈(n+1)(1−α)⌉;
 *   - conditional on the calibration draw, a fresh distinct score exceeds it
 *     with probability P ~ Beta(n+1−k, k)  (Vovk 2012; Angelopoulos & Bates 2023);
 *   - given P, the number of wrongly suppressed pairs among N test distinct
 *     residual pairs is Binomial(N, P); marginally it is
 *     BetaBinomial(N, n+1−k, k).
 *
 * This is the reference for an EXACT procedure. Ties in a discretised judge
 * score (the judge reports integers 0–100) only make the strict-inequality rule
 * more conservative, so the reference is the least favourable case: a valid
 * procedure on our scores should sit at or below it.
 *
 * Decided-by-refuter distinct pairs are never wrongly suppressed (provably,
 * under A5′), so the whole-split count equals the residual count and the
 * whole-split rate is the residual count over the larger denominator; its
 * reference follows from the same distribution.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ALPHA = 0.05;

// ── exact Beta-Binomial ──────────────────────────────────────────────────────
// Lanczos log-gamma (g = 7, n = 9); accurate to ~1e-15 for the arguments used.
const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
export function lgamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = LANCZOS[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LANCZOS[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
const lbeta = (a, b) => lgamma(a) + lgamma(b) - lgamma(a + b);
const lchoose = (n, k) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);

/** P(X = x), x = 0..N, for X ~ BetaBinomial(N, a, b). */
export function betaBinomialPmf(N, a, b) {
  const p = Array.from({ length: N + 1 }, (_, x) => Math.exp(lchoose(N, x) + lbeta(x + a, N - x + b) - lbeta(a, b)));
  const s = p.reduce((u, v) => u + v, 0);
  return p.map((v) => v / s);
}

/** Reference distribution of realised wrong suppressions for pool n, test N. */
export function reference(n, N, alpha = ALPHA, denominator = N) {
  const k = Math.ceil((n + 1) * (1 - alpha));
  if (k > n) return { n, N, k, certifiable: false };
  const a = n + 1 - k, b = k;
  const pmf = betaBinomialPmf(N, a, b);
  const cdf = []; pmf.reduce((c, v, i) => (cdf[i] = c + v), 0);
  const quant = (q) => cdf.findIndex((v) => v >= q - 1e-12);
  const pAbove = pmf.reduce((s, v, x) => s + (x / denominator > alpha ? v : 0), 0);
  return {
    n, N, k, denominator, certifiable: true,
    betaParams: { a, b },
    expectedRate: a / (a + b),
    pAboveAlpha: pAbove,
    predictive95: { loCount: quant(0.025), hiCount: quant(0.975), lo: quant(0.025) / denominator, hi: quant(0.975) / denominator },
    predictive90: { loCount: quant(0.05), hiCount: quant(0.95), lo: quant(0.05) / denominator, hi: quant(0.95) / denominator },
    /** Mid-p percentile of an observed count: P(X < x) + ½P(X = x). */
    percentile: (x) => (x > 0 ? cdf[x - 1] : 0) + 0.5 * pmf[x],
  };
}

function main() {
  const stab = JSON.parse(readFileSync(resolve(base, "results", "scoring_stability.json"), "utf8"));
  const seed = existsSync(resolve(base, "results", "seed_split.json"))
    ? JSON.parse(readFileSync(resolve(base, "results", "seed_split.json"), "utf8")) : null;

  const out = { generatedAt: new Date().toISOString(), alpha: ALPHA, method: "BetaBinomial(N, n+1-k, k), k = ceil((n+1)(1-alpha)); exact for continuous exchangeable scores, least favourable under ties", scorings: {}, seedSplit: null };

  // Every residual scoring condition of the stability experiment: same pool size,
  // same 144 residual distinct test pairs, different scoring runs.
  for (const [name, c] of Object.entries(stab.conditions)) {
    const ws = c.residualWrongSuppression;
    if (!ws || !Number.isFinite(c.poolN) || !ws.n) continue;
    const ref = reference(c.poolN, ws.n);
    if (!ref.certifiable) continue;
    out.scorings[name] = {
      poolN: c.poolN, testN: ws.n, observed: ws.successes, observedRate: ws.value,
      percentile: ref.percentile(ws.successes),
      pAtLeastObserved: 1 - (ws.successes > 0 ? betaBinomialPmf(ws.n, ref.betaParams.a, ref.betaParams.b).slice(0, ws.successes).reduce((s, v) => s + v, 0) : 0),
      reference: { expectedRate: ref.expectedRate, pAboveAlpha: ref.pAboveAlpha, predictive95: ref.predictive95, predictive90: ref.predictive90 },
    };
  }

  // Seed-level splits report the WHOLE-split rate; residual count / whole denominator.
  if (seed?.judges?.openai_gpt_oss_120b) {
    const j = seed.judges.openai_gpt_oss_120b;
    const nPool = Math.round(j.seedSplit.meanNCalDiff);
    const nWhole = Math.round(j.seedSplit.meanNTestDiff);
    const ratioResidual = 144 / j.original.ws.n; // residual share of distinct test pairs in the shipped split
    const nRes = Math.round(nWhole * ratioResidual);
    const ref = reference(nPool, nRes, ALPHA, nWhole);
    out.seedSplit = {
      judge: "openai_gpt_oss_120b", reps: seed.reps,
      meanPoolN: nPool, meanWholeTestN: nWhole, approxResidualTestN: nRes,
      observedShareAboveAlpha: j.seedSplit.ws.shareAboveAlpha,
      observedMeanRate: j.seedSplit.ws.mean,
      reference: { expectedWholeRate: ref.expectedRate * nRes / nWhole, pAboveAlpha: ref.pAboveAlpha, predictive95: ref.predictive95 },
      note: "split sizes vary across seed-level splits; the reference uses the mean pool and test sizes and the shipped split's residual share",
    };
  }

  // The deployed pool against the main residual test split, stated once for the text.
  const d = reference(142, 144);
  out.deployed = { poolN: 142, testN: 144, k: d.k, expectedRate: d.expectedRate, pAboveAlpha: d.pAboveAlpha, predictive95: d.predictive95, predictive90: d.predictive90 };

  writeFileSync(resolve(base, "results", "realised_rate.json"), JSON.stringify(out, null, 2) + "\n");
  const pc = (v) => `${(100 * v).toFixed(1)}%`;
  console.log(`deployed pool n=142, N=144: E[rate]=${pc(d.expectedRate)}, P(rate>α)=${pc(d.pAboveAlpha)}, 95% predictive ${d.predictive95.loCount}–${d.predictive95.hiCount} of 144 (${pc(d.predictive95.lo)}–${pc(d.predictive95.hi)})`);
  for (const [k, s] of Object.entries(out.scorings)) console.log(`  ${k}: ${s.observed}/${s.testN} (${pc(s.observedRate)}) at the ${(100 * s.percentile).toFixed(0)}th percentile`);
  if (out.seedSplit) console.log(`seed-level splits: ${pc(out.seedSplit.observedShareAboveAlpha)} above α observed vs ${pc(out.seedSplit.reference.pAboveAlpha)} for an exact procedure`);
  console.log("wrote results/realised_rate.json");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
