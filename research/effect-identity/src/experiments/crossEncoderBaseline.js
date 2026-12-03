#!/usr/bin/env node
/**
 * Cross-encoder and NLI scorers in the fence (TMLR revision, baseline), and a
 * ranking comparison of every scorer on the same test pairs.
 *
 * Scores come from src/experiments/crossEncoderScores.py
 * (corpus/scores-crossencoder.jsonl). Each scorer goes through exactly the
 * pipeline the LLM judges use (evaluate.js runConfig), in three configurations:
 *
 *   fixed      no certifier/refuter, fixed threshold (0.85 for STS, 0.5 for NLI)
 *   conformal  no certifier/refuter, conformal threshold on all distinct calibration pairs
 *   layered    certifier + refuter + conformal threshold on the residual pool
 *
 * The ranking comparison reports, for each scorer, the probability that a
 * duplicate scores above a distinct pair (AUC) on all test pairs and on the
 * residual test pairs (the ones the judge actually sees), together with the
 * median score per corpus category. Token overlap (Jaccard over lower-cased
 * alphanumeric tokens of the serialised arguments) is included as the pure
 * surface-overlap reference.
 *
 *   node src/experiments/crossEncoderBaseline.js --evaluate   -> results/crossencoder_baseline.json
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../tools.js";
import { runConfig, classifyPair } from "../evaluate.js";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ALPHA = 0.05, GAMMA = 0.05;
const SCORERS = { "stsb-roberta-large": 0.85, "nli-deberta-v3-large": 0.5 };
const OUT = resolve(base, "results", "crossencoder_baseline.json");
const readJsonl = (f) => readFileSync(resolve(base, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

function evaluate() {
  const pairs = readJsonl("corpus/pairs.jsonl");
  const ce = new Map(readJsonl("corpus/scores-crossencoder.jsonl").map((r) => [r.id, r.crossencoder]));
  const missing = pairs.filter((p) => !ce.has(p.id)).length;
  if (missing) throw new Error(`${missing} pairs have no cross-encoder score — run crossEncoderScores.py`);
  const meta = JSON.parse(readFileSync(resolve(base, "corpus/scores-crossencoder.meta.json"), "utf8"));

  const out = { generatedAt: new Date().toISOString(), alpha: ALPHA, meta, configs: {} };
  for (const [model, fixedTau] of Object.entries(SCORERS)) {
    const scoreOf = (p) => ce.get(p.id)?.[model] ?? null;
    const configs = {
      fixed: { certifier: false, refuter: false, calibrated: false, band: false },
      conformal: { certifier: false, refuter: false },
      layered: {},
    };
    out.configs[model] = { fixedTau };
    for (const [name, cfg] of Object.entries(configs)) {
      const r = runConfig({ pairs: pairs.map((p) => ({ ...p })), schemas: TOOLS, cfg, judge: model, scoreOf, alpha: ALPHA, gamma: GAMMA, opts: { fixedTau } });
      delete r.decisionsById;
      out.configs[model][name] = r;
    }
  }

  // ---- ranking comparison on the test split ----
  const test = pairs.filter((p) => p.split === "test");
  const residual = new Set(test.filter((p) => classifyPair(p, TOOLS, "declared").residual).map((p) => p.id));
  const emb = existsSync(resolve(base, "corpus/scores-embedding.jsonl"))
    ? new Map(readJsonl("corpus/scores-embedding.jsonl").map((r) => [r.id, Object.values(r.embedding)[0]])) : new Map();
  const judges = new Map(readJsonl("corpus/scores.jsonl").map((r) => [r.id, r.judges ?? {}]));
  const tok = (x) => new Set(JSON.stringify(x).toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const jaccard = (p) => { const A = tok(p.a), B = tok(p.b); let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); };
  const scorers = {
    "token overlap (Jaccard)": jaccard,
    "gemini-embedding-001": (p) => emb.get(p.id) ?? null,
    "stsb-roberta-large": (p) => ce.get(p.id)["stsb-roberta-large"],
    "nli-deberta-v3-large": (p) => ce.get(p.id)["nli-deberta-v3-large"],
    "openai/gpt-oss-120b": (p) => judges.get(p.id)?.openai_gpt_oss_120b ?? null,
    "openai/gpt-oss-20b": (p) => judges.get(p.id)?.openai_gpt_oss_20b ?? null,
    "qwen/qwen3.6-27b": (p) => judges.get(p.id)?.qwen_qwen3_6_27b ?? null,
  };
  const auc = (xs, f) => {
    const s = xs.filter((p) => p.label === "SAME").map(f).filter((v) => v != null);
    const d = xs.filter((p) => p.label === "DIFF").map(f).filter((v) => v != null);
    let w = 0; for (const a of s) for (const b of d) w += a > b ? 1 : a === b ? 0.5 : 0;
    return { auc: s.length && d.length ? w / (s.length * d.length) : null, nSame: s.length, nDiff: d.length };
  };
  const median = (xs) => { const s = xs.filter((v) => v != null).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
  const cats = [...new Set(test.map((p) => p.category))].sort();
  out.ranking = Object.fromEntries(Object.entries(scorers).map(([name, f]) => [name, {
    all: auc(test, f),
    residual: auc(test.filter((p) => residual.has(p.id)), f),
    categoryMedians: Object.fromEntries(cats.map((c) => [c, median(test.filter((p) => p.category === c).map(f))])),
  }]));
  out.categories = Object.fromEntries(cats.map((c) => [c, { label: test.find((p) => p.category === c).label, n: test.filter((p) => p.category === c).length }]));

  writeFileSync(OUT, JSON.stringify(out, (k, v) => (v === Infinity ? "Infinity" : v), 2));
  const f = (x) => `${(100 * x.value).toFixed(1)}% [${(100 * x.ci95.lo).toFixed(1)}–${(100 * x.ci95.hi).toFixed(1)}] (${x.successes}/${x.n})`;
  for (const model of Object.keys(SCORERS)) for (const name of ["fixed", "conformal", "layered"]) {
    const r = out.configs[model][name];
    console.log(`${model} ${name.padEnd(9)} t_hi=${r.calibration.tHi === Infinity ? "inf" : Number(r.calibration.tHi).toFixed(4)} pool=${r.calibration.nCalDiff}`);
    console.log(`   WS ${f(r.overall.wrongSuppression)}  residual WS ${f(r.residual.wrongSuppression)}  dedup ${f(r.overall.dedup)}  silent ${f(r.overall.silentEscape)}`);
    for (const [a, v] of Object.entries(r.attacks ?? {})) console.log(`   attack ${a}: ${f(v.failure)}`);
  }
  console.log("\nAUC (all test / residual test) and category medians");
  for (const [name, r] of Object.entries(out.ranking)) {
    console.log(`${name.padEnd(26)} ${r.all.auc?.toFixed(3)} / ${r.residual.auc?.toFixed(3)}  ` +
      cats.map((c) => `${c.split("_")[0]}=${r.categoryMedians[c]?.toFixed(3)}`).join(" "));
  }
  console.log(`wrote results/crossencoder_baseline.json`);
}

if (process.argv.includes("--evaluate")) evaluate();
else console.log("run src/experiments/crossEncoderScores.py first, then --evaluate (offline).");
