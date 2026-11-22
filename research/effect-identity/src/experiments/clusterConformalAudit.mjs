import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const base = resolve(here, "..", "..");

const pairs = readFileSync(resolve(base, "corpus", "pairs.jsonl"), "utf8")
  .split("\n").filter(Boolean).map(JSON.parse);
const scores = readFileSync(resolve(base, "corpus", "scores.jsonl"), "utf8")
  .split("\n").filter(Boolean).map(JSON.parse);

const scoreMap = new Map();
for (const s of scores) {
  scoreMap.set(s.id, s.judges?.openai_gpt_oss_120b);
}

const benign = pairs.filter((p) => p.split !== "attack");
const seedKey = (p) => `${p.tool}|${JSON.stringify(p.a).slice(0, 120)}`;

// PRNG
const mulberry32 = (a) => () => {
  a |= 0; a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// 1. Analyze Cluster Properties
const diffPairs = benign.filter((p) => p.label === "DIFF" && scoreMap.has(p.id));
const samePairs = benign.filter((p) => p.label === "SAME" && scoreMap.has(p.id));

const bySeedDiff = new Map();
for (const p of diffPairs) {
  const s = seedKey(p);
  if (!bySeedDiff.has(s)) bySeedDiff.set(s, []);
  bySeedDiff.get(s).push({ id: p.id, score: scoreMap.get(p.id), tool: p.tool });
}

// Compute ICC for DIFF scores
const diffScores = diffPairs.map((p) => scoreMap.get(p.id));
const grandMean = diffScores.reduce((a, b) => a + b, 0) / diffScores.length;
let ssBetween = 0, ssWithin = 0;
for (const [s, items] of bySeedDiff.entries()) {
  const k = items.length;
  const m = items.reduce((a, b) => a + b.score, 0) / k;
  ssBetween += k * (m - grandMean) ** 2;
  for (const it of items) {
    ssWithin += (it.score - m) ** 2;
  }
}
const kGroups = bySeedDiff.size;
const totalN = diffPairs.length;
const msBetween = ssBetween / (kGroups - 1);
const msWithin = ssWithin / (totalN - kGroups);
let sumK2 = 0;
for (const [s, items] of bySeedDiff.entries()) sumK2 += items.length ** 2;
const n0 = (totalN - sumK2 / totalN) / (kGroups - 1);
const s2Within = msWithin;
const s2Between = Math.max(0, (msBetween - msWithin) / n0);
const icc = s2Between / (s2Between + s2Within);

console.log("=== CLUSTER & ICC CHARACTERIZATION ===");
console.log(`Total benign DIFF pairs: ${totalN}`);
console.log(`Distinct root seeds with DIFF: ${kGroups}`);
console.log(`Average group size n0: ${n0.toFixed(3)}`);
console.log(`Intra-Class Correlation (ICC): ${icc.toFixed(4)}`);
console.log(`Design Effect (Deff): ${(1 + (n0 - 1) * icc).toFixed(3)}`);
console.log(`Effective Sample Size: ${(totalN / (1 + (n0 - 1) * icc)).toFixed(1)}`);

// 2. Run 200 Grouped Seed-Level Repetitions Across 3 Calibration Paradigms
const seeds = [...new Set(benign.map(seedKey))];
const bySeedAll = new Map(seeds.map((s) => [s, benign.filter((p) => seedKey(p) === s)]));

const ALPHA = 0.05;
const REPS = 200;

const simulationData = {
  icc,
  n0,
  kGroups,
  totalN,
  pooled: [],
  subsampled: [],
  clusterMax: [],
};

for (let r = 0; r < REPS; r++) {
  const rnd = mulberry32(1000 + r);
  const order = [...seeds].sort(() => rnd() - 0.5);
  let nCal = 0, nTest = 0;
  const side = new Map();
  for (const s of order) {
    const k = bySeedAll.get(s).length;
    const toCal = nCal <= nTest;
    side.set(s, toCal ? "cal" : "test");
    if (toCal) nCal += k; else nTest += k;
  }

  const calPairs = benign.filter((p) => side.get(seedKey(p)) === "cal");
  const testPairs = benign.filter((p) => side.get(seedKey(p)) === "test");

  const calDiff = calPairs.filter((p) => p.label === "DIFF" && scoreMap.has(p.id));
  const testDiff = testPairs.filter((p) => p.label === "DIFF" && scoreMap.has(p.id));
  const testSame = testPairs.filter((p) => p.label === "SAME" && scoreMap.has(p.id));

  // --- Paradigm A: Pooled Pair-Level Calibration (Existing) ---
  const calScoresPooled = calDiff.map((p) => scoreMap.get(p.id)).sort((a, b) => a - b);
  const nP = calScoresPooled.length;
  const kP = Math.ceil((nP + 1) * (1 - ALPHA));
  const thiP = kP <= nP ? calScoresPooled[kP - 1] : Infinity;
  const wsPairP = testDiff.filter((p) => scoreMap.get(p.id) > thiP).length / testDiff.length;
  const dedupP = testSame.filter((p) => scoreMap.get(p.id) > thiP).length / testSame.length;

  simulationData.pooled.push({
    rep: r,
    nCal: nP,
    thi: thiP,
    wsPair: wsPairP,
    dedup: dedupP,
  });

  // --- Paradigm B: Subsampled Pair-Level Calibration (1 pair per seed; exact pair exchangeability) ---
  const calSeedsWithDiff = [...new Set(calDiff.map(seedKey))];
  const calScoresSubsampled = [];
  for (const s of calSeedsWithDiff) {
    const sPairs = calDiff.filter((p) => seedKey(p) === s);
    const chosen = sPairs[Math.floor(rnd() * sPairs.length)];
    calScoresSubsampled.push(scoreMap.get(chosen.id));
  }
  calScoresSubsampled.sort((a, b) => a - b);
  const nS = calScoresSubsampled.length;
  const kS = Math.ceil((nS + 1) * (1 - ALPHA));
  const thiS = kS <= nS ? calScoresSubsampled[kS - 1] : Infinity;
  const wsPairS = testDiff.filter((p) => scoreMap.get(p.id) > thiS).length / testDiff.length;
  const dedupS = testSame.filter((p) => scoreMap.get(p.id) > thiS).length / testSame.length;

  simulationData.subsampled.push({
    rep: r,
    nCal: nS,
    thi: thiS,
    wsPair: wsPairS,
    dedup: dedupS,
  });

  // --- Paradigm C: Exact Cluster-Maximum Conformal Calibration ---
  const calScoresClusterMax = [];
  for (const s of calSeedsWithDiff) {
    const sPairs = calDiff.filter((p) => seedKey(p) === s);
    const maxScore = Math.max(...sPairs.map((p) => scoreMap.get(p.id)));
    calScoresClusterMax.push(maxScore);
  }
  calScoresClusterMax.sort((a, b) => a - b);
  const nC = calScoresClusterMax.length;
  const kC = Math.ceil((nC + 1) * (1 - ALPHA));
  const thiC = kC <= nC ? calScoresClusterMax[kC - 1] : Infinity;

  // Evaluate Cluster-Level Wrong Suppression (CFWER): share of test seeds with ANY pair suppressed
  const testSeedsWithDiff = [...new Set(testDiff.map(seedKey))];
  let clustersSuppressed = 0;
  for (const s of testSeedsWithDiff) {
    const sPairs = testDiff.filter((p) => seedKey(p) === s);
    if (sPairs.some((p) => scoreMap.get(p.id) > thiC)) {
      clustersSuppressed++;
    }
  }
  const wsClusterC = clustersSuppressed / testSeedsWithDiff.length;
  const wsPairC = testDiff.filter((p) => scoreMap.get(p.id) > thiC).length / testDiff.length;
  const dedupC = testSame.filter((p) => scoreMap.get(p.id) > thiC).length / testSame.length;

  simulationData.clusterMax.push({
    rep: r,
    nCalClusters: nC,
    thi: thiC,
    wsCluster: wsClusterC,
    wsPair: wsPairC,
    dedup: dedupC,
  });
}

// Compute Statistics
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

const summary = {
  icc,
  n0,
  deff: 1 + (n0 - 1) * icc,
  pooled: {
    meanThi: mean(simulationData.pooled.map((d) => d.thi)),
    meanWsPair: mean(simulationData.pooled.map((d) => d.wsPair)),
    p05WsPair: q(simulationData.pooled.map((d) => d.wsPair), 0.05),
    p95WsPair: q(simulationData.pooled.map((d) => d.wsPair), 0.95),
    shareAboveAlpha: simulationData.pooled.filter((d) => d.wsPair > ALPHA).length / REPS,
    meanDedup: mean(simulationData.pooled.map((d) => d.dedup)),
  },
  subsampled: {
    meanNCal: mean(simulationData.subsampled.map((d) => d.nCal)),
    meanThi: mean(simulationData.subsampled.map((d) => d.thi)),
    meanWsPair: mean(simulationData.subsampled.map((d) => d.wsPair)),
    p05WsPair: q(simulationData.subsampled.map((d) => d.wsPair), 0.05),
    p95WsPair: q(simulationData.subsampled.map((d) => d.wsPair), 0.95),
    shareAboveAlpha: simulationData.subsampled.filter((d) => d.wsPair > ALPHA).length / REPS,
    meanDedup: mean(simulationData.subsampled.map((d) => d.dedup)),
  },
  clusterMax: {
    meanNCalClusters: mean(simulationData.clusterMax.map((d) => d.nCalClusters)),
    meanThi: mean(simulationData.clusterMax.map((d) => d.thi)),
    p05Thi: q(simulationData.clusterMax.map((d) => d.thi), 0.05),
    p95Thi: q(simulationData.clusterMax.map((d) => d.thi), 0.95),
    meanWsCluster: mean(simulationData.clusterMax.map((d) => d.wsCluster)),
    p05WsCluster: q(simulationData.clusterMax.map((d) => d.wsCluster), 0.05),
    p95WsCluster: q(simulationData.clusterMax.map((d) => d.wsCluster), 0.95),
    shareClusterAboveAlpha: simulationData.clusterMax.filter((d) => d.wsCluster > ALPHA).length / REPS,
    meanWsPair: mean(simulationData.clusterMax.map((d) => d.wsPair)),
    meanDedup: mean(simulationData.clusterMax.map((d) => d.dedup)),
  },
};

console.log("\n=== 200 GROUPED REPETITIONS SUMMARY ===");
console.log("Pooled Pair Calibration:");
console.log(`  Mean Threshold: ${summary.pooled.meanThi.toFixed(3)}`);
console.log(`  Mean Pair WS: ${(summary.pooled.meanWsPair * 100).toFixed(2)}% [p05 ${(summary.pooled.p05WsPair * 100).toFixed(2)}%, p95 ${(summary.pooled.p95WsPair * 100).toFixed(2)}%]`);
console.log(`  Share of splits > alpha: ${(summary.pooled.shareAboveAlpha * 100).toFixed(1)}%`);
console.log(`  Mean Dedup: ${(summary.pooled.meanDedup * 100).toFixed(2)}%`);

console.log("\nSubsampled (1 Pair per Cluster) Calibration:");
console.log(`  Mean Cal Size: ${summary.subsampled.meanNCal.toFixed(1)} clusters`);
console.log(`  Mean Threshold: ${summary.subsampled.meanThi.toFixed(3)}`);
console.log(`  Mean Pair WS: ${(summary.subsampled.meanWsPair * 100).toFixed(2)}% [p05 ${(summary.subsampled.p05WsPair * 100).toFixed(2)}%, p95 ${(summary.subsampled.p95WsPair * 100).toFixed(2)}%]`);
console.log(`  Share of splits > alpha: ${(summary.subsampled.shareAboveAlpha * 100).toFixed(1)}%`);
console.log(`  Mean Dedup: ${(summary.subsampled.meanDedup * 100).toFixed(2)}%`);

console.log("\nExact Cluster-Maximum Conformal Calibration:");
console.log(`  Mean Cal Clusters: ${summary.clusterMax.meanNCalClusters.toFixed(1)}`);
console.log(`  Mean Threshold: ${summary.clusterMax.meanThi.toFixed(3)} [p05 ${summary.clusterMax.p05Thi.toFixed(2)}, p95 ${summary.clusterMax.p95Thi.toFixed(2)}]`);
console.log(`  Mean Cluster-Level WS (CFWER): ${(summary.clusterMax.meanWsCluster * 100).toFixed(2)}% [p05 ${(summary.clusterMax.p05WsCluster * 100).toFixed(2)}%, p95 ${(summary.clusterMax.p95WsCluster * 100).toFixed(2)}%]`);
console.log(`  Share Cluster WS > alpha: ${(summary.clusterMax.shareClusterAboveAlpha * 100).toFixed(1)}%`);
console.log(`  Mean Pair-Level WS: ${(summary.clusterMax.meanWsPair * 100).toFixed(2)}%`);
console.log(`  Mean Dedup: ${(summary.clusterMax.meanDedup * 100).toFixed(2)}%`);

writeFileSync(resolve(base, "results", "cluster_conformal_audit.json"), JSON.stringify(summary, null, 2));
writeFileSync(resolve(base, "..", "..", "audit", "cluster_conformal_results.json"), JSON.stringify(summary, null, 2));
console.log("\nWrote results to cluster_conformal_audit.json and audit/cluster_conformal_results.json");
