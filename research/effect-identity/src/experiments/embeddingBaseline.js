#!/usr/bin/env node
/**
 * Dense-embedding similarity as the scorer (TMLR revision, baseline).
 *
 * Each tool call is serialised as "tool: <name>\n<JSON args>" and embedded with
 * Google's gemini-embedding-001 (task type SEMANTIC_SIMILARITY, 768 dimensions,
 * L2-normalised). A pair's score is the cosine similarity of its two calls. The
 * score then goes through exactly the pipeline the LLM judges use
 * (evaluate.js runConfig: same splits, same calibration, same attack sets):
 *
 *   embed-fixed      no certifier/refuter, fixed cosine threshold 0.85 (the usual heuristic)
 *   embed-conformal  no certifier/refuter, conformal threshold on all distinct calibration pairs
 *   embed-layered    certifier + refuter + conformal threshold on the residual pool
 *                    (the proposed fence with the embedding in place of the LLM judge)
 *
 *   node src/experiments/embeddingBaseline.js --embed      embed every call (resumable cache)
 *   node src/experiments/embeddingBaseline.js --evaluate   -> corpus/scores-embedding.jsonl, results/embedding_baseline.json
 *
 * The vector cache (corpus/embedding-cache/) is not committed; the pair scores are.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../tools.js";
import { runConfig } from "../evaluate.js";
import { loadEnv } from "../groq.js";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MODEL = "gemini-embedding-001", DIMS = 768, ALPHA = 0.05, GAMMA = 0.05, FIXED_TAU = 0.85;
const CACHE_DIR = resolve(base, "corpus", "embedding-cache");
const CACHE = resolve(CACHE_DIR, `${MODEL}-${DIMS}.json`);
const SCORES = resolve(base, "corpus", "scores-embedding.jsonl");
const OUT = resolve(base, "results", "embedding_baseline.json");

const pairs = readFileSync(resolve(base, "corpus/pairs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const text = (tool, args) => `tool: ${tool}\n${JSON.stringify(args)}`;
const keyOf = (s) => createHash("sha256").update(s).digest("hex").slice(0, 24);
const unique = new Map();
for (const p of pairs) for (const x of [p.a, p.b]) { const t = text(p.tool, x); unique.set(keyOf(t), t); }

async function embed() {
  loadEnv();
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
  mkdirSync(CACHE_DIR, { recursive: true });
  const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
  const todo = [...unique.entries()].filter(([k]) => !cache[k]);
  console.log(`${unique.size} distinct calls; ${todo.length} to embed with ${MODEL}`);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:batchEmbedContents`;
  const BATCH = 50;
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const body = { requests: chunk.map(([, t]) => ({ model: `models/${MODEL}`, content: { parts: [{ text: t }] },
      taskType: "SEMANTIC_SIMILARITY", outputDimensionality: DIMS })) };
    let res;
    for (let attempt = 1; ; attempt++) {
      res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify(body) });
      if (res.ok) break;
      const msg = (await res.text()).slice(0, 200);
      if ((res.status === 429 || res.status >= 500) && attempt < 6) { await new Promise((r) => setTimeout(r, 15_000 * attempt)); continue; }
      throw new Error(`embed HTTP ${res.status}: ${msg}`);
    }
    const j = await res.json();
    j.embeddings.forEach((e, n) => {
      const v = e.values; const norm = Math.hypot(...v);
      cache[chunk[n][0]] = v.map((x) => Number((x / norm).toFixed(6)));
    });
    writeFileSync(CACHE, JSON.stringify(cache));
    console.log(`  ${Math.min(i + BATCH, todo.length)}/${todo.length}`);
  }
}

function evaluate() {
  const cache = JSON.parse(readFileSync(CACHE, "utf8"));
  const missing = [...unique.keys()].filter((k) => !cache[k]).length;
  if (missing) throw new Error(`${missing} calls not embedded yet — run --embed`);
  const cos = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const score = new Map(pairs.map((p) => [p.id, Number(cos(cache[keyOf(text(p.tool, p.a))], cache[keyOf(text(p.tool, p.b))]).toFixed(6))]));
  writeFileSync(SCORES, pairs.map((p) => JSON.stringify({ id: p.id, embedding: { [MODEL]: score.get(p.id) } })).join("\n") + "\n");
  const scoreOf = (p) => score.get(p.id) ?? null;
  const configs = {
    "embed-fixed": { certifier: false, refuter: false, calibrated: false, band: false },
    "embed-conformal": { certifier: false, refuter: false },
    "embed-layered": {},
  };
  const out = { generatedAt: new Date().toISOString(), model: MODEL, dims: DIMS, taskType: "SEMANTIC_SIMILARITY", alpha: ALPHA, fixedTau: FIXED_TAU, configs: {} };
  for (const [name, cfg] of Object.entries(configs)) {
    const r = runConfig({ pairs: pairs.map((p) => ({ ...p })), schemas: TOOLS, cfg, judge: MODEL, scoreOf, alpha: ALPHA, gamma: GAMMA, opts: { fixedTau: FIXED_TAU } });
    delete r.decisionsById;
    out.configs[name] = r;
  }
  // Score separation on the residual test pairs, for the text.
  const test = pairs.filter((p) => p.split === "test");
  const q = (xs, f) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(f * (s.length - 1))]; };
  const same = test.filter((p) => p.label === "SAME").map(scoreOf), diff = test.filter((p) => p.label === "DIFF").map(scoreOf);
  let wins = 0;
  for (const a of same) for (const b of diff) wins += a > b ? 1 : a === b ? 0.5 : 0;
  out.separation = { sameMedian: q(same, 0.5), diffMedian: q(diff, 0.5), diffP95: q(diff, 0.95), sameP05: q(same, 0.05),
    aucTest: wins / (same.length * diff.length) };
  out.categoryMedians = Object.fromEntries([...new Set(test.map((p) => p.category))].map((c) =>
    [c, q(test.filter((p) => p.category === c).map(scoreOf), 0.5)]));
  writeFileSync(OUT, JSON.stringify(out, (k, v) => (v === Infinity ? "Infinity" : v), 2));
  const f = (x) => `${(100 * x.value).toFixed(1)}% [${(100 * x.ci95.lo).toFixed(1)}–${(100 * x.ci95.hi).toFixed(1)}] (${x.successes}/${x.n})`;
  for (const [name, r] of Object.entries(out.configs)) {
    console.log(`${name.padEnd(16)} t_hi=${r.calibration.tHi === Infinity ? "inf" : Number(r.calibration.tHi).toFixed(3)} pool=${r.calibration.nCalDiff}`);
    console.log(`   WS ${f(r.overall.wrongSuppression)}  residual WS ${f(r.residual.wrongSuppression)}  dedup ${f(r.overall.dedup)}  silent ${f(r.overall.silentEscape)}`);
    for (const [a, v] of Object.entries(r.attacks)) console.log(`   attack ${a}: ${f(v.failure)}`);
  }
  console.log("separation", JSON.stringify(out.separation));
}

if (process.argv.includes("--embed")) await embed();
else if (process.argv.includes("--evaluate")) evaluate();
else console.log(`${unique.size} distinct calls. --embed (calls ${MODEL}), --evaluate (offline).`);
