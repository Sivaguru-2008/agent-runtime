#!/usr/bin/env node
/**
 * Experiment 4: hard multi-candidate units (PREREG_EXP4.md and Amendment 1).
 *
 * Stages, in the order the preregistration requires; each refuses to run
 * before the previous one is complete:
 *
 *   --human-sample   after the author's blind check: drop disputed units, select
 *                    40 DIFF + 20 SAME per family in a seeded order, and write the
 *                    human sample (seed 20261003; 15 DIFF + 5 SAME per family) as
 *                    a blind unit-labelling file + key
 *   --freeze         apply the human exclusion rule, refill from the reserve,
 *                    write corpus/multi-candidate-hard-units.json and its SHA-256
 *   --score <judge>  one scorer invocation per judge (Amendment 1): the units'
 *                    comparisons AND the main corpus's residual calibration pairs
 *                    re-scored together, interleaved in one seeded order (seed
 *                    20261007). Refuses unless the frozen units' SHA-256 file is
 *                    committed and matches.
 *   --evaluate       offline: results/multi_candidate_hard.json
 *
 * Inputs written by others:
 *   corpus/exp4/units.json, labelling-units-key.jsonl     generateExp4.js
 *   corpus/exp4/author-check.jsonl                        labelUnits.js (the author)
 *   corpus/exp4/human-sample-<annotator>.jsonl            labelUnits.js (each annotator)
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { suppressionThreshold, maxSuppressionThreshold, escalationFloor, decide, maxCertifiableCandidates } from "../conformal.js";
import { rate } from "../stats.js";
import { TOOLS } from "../tools.js";
import { canonicalize, canonicalString, semanticProjection } from "../canonicalize.js";
import { prepareBlindUnits, resolveAnswer } from "../labelling/prepareUnits.js";
import { seededShuffle, FAMILIES, REQUIRED } from "../corpus/generateExp4.js";

export const ALPHA = 0.05;
export const GAMMA = 0.05;
export const M_VALUES = [1, 2, 3, 5];
const SELECT_SEED = 20261010;
const HUMAN_SEED = 20261003;
const HUMAN_LABELLING_SEED = 20261011;
const SCORE_ORDER_SEED = 20261007;
const HUMAN_SAMPLE = { DIFF: 15, SAME: 5 };
const BATCH = 10;
export const JUDGES = {
  "openai/gpt-oss-120b": { key: "openai_gpt_oss_120b", role: "primary" },
  "openai/gpt-oss-20b": { key: "openai_gpt_oss_20b", role: "secondary" },
  "qwen/qwen3.8-27b": { key: "qwen_qwen3_8_27b", role: "secondary", admission: "results/admission_qwen_qwen3_8_27b.json" },
};

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const E4 = resolve(base, "corpus", "exp4");
const FROZEN = resolve(base, "corpus", "multi-candidate-hard-units.json");
const FROZEN_SHA = resolve(base, "corpus", "multi-candidate-hard-units.sha256");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const readJsonl = (p) => readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");

// ── pure pieces (tested) ─────────────────────────────────────────────────────

/** The stored-candidate index a unit's constructed label says the dispatch repeats. */
export const constructedAnswer = (u) => (u.label === "DIFF" ? "NONE" : u.candidates.findIndex((c) => c.isMatch));

/**
 * The candidate set at size m. DIFF: the first m stored candidates. SAME: the
 * true match plus the first m−1 non-matching candidates, so every SAME set
 * contains the act it repeats (the maximum is order-free; positions matter
 * only for display).
 */
export function candidateSet(u, m) {
  if (u.label === "DIFF") return u.candidates.slice(0, m);
  const match = u.candidates.find((c) => c.isMatch);
  return [match, ...u.candidates.filter((c) => !c.isMatch).slice(0, m - 1)];
}

/** Exact one-sided McNemar: P(X ≥ b), X ~ Binomial(b + c, ½), b = discordant in the predicted direction. */
export function mcnemarExactOneSided(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  let p = 0;
  let logC = 0; // log C(n, 0)
  const terms = [];
  for (let k = 0; k <= n; k++) {
    if (k > 0) logC += Math.log(n - k + 1) - Math.log(k);
    terms.push(logC - n * Math.LN2);
  }
  for (let k = b; k <= n; k++) p += Math.exp(terms[k]);
  return Math.min(1, p);
}

/**
 * Every §6 metric for one judge and one pool.
 * scoreOf(u, candidate) → number | null; pool: distinct residual calibration
 * scores; poolSame: duplicate residual calibration scores (escalation floor).
 */
export function evaluateUnits({ units, scoreOf, pool, poolSame, alpha = ALPHA, gamma = GAMMA, mValues = M_VALUES }) {
  const certifiableM = maxCertifiableCandidates(pool.length, alpha);
  const floor = escalationFloor(poolSame.length ? poolSame : [0.5], gamma);
  const decideAt = (u, m, tHi) => {
    const set = candidateSet(u, m);
    const s = set.map((c) => scoreOf(u, c));
    const answered = s.filter((v) => v !== null);
    if (!answered.length) return { decision: "ESCALATE", s, set };
    return { decision: decide(Math.max(...answered), tHi, Math.min(floor, tHi)), s, set };
  };
  const byM = [];
  for (const m of mValues) {
    const thresholds = { uncorrected: suppressionThreshold(pool, alpha), bonferroni: maxSuppressionThreshold(pool, alpha, m) };
    const row = { m, withinBudget: m <= certifiableM, thresholds: {}, overall: {}, byFamily: {}, mcnemar: null };
    const decisions = {};
    for (const [rule, tHi] of Object.entries(thresholds)) {
      row.thresholds[rule] = Number.isFinite(tHi) ? tHi : "Infinity";
      decisions[rule] = new Map(units.map((u) => [u.unitId, decideAt(u, m, tHi)]));
      const metrics = (set) => {
        const diff = set.filter((u) => u.label === "DIFF"), same = set.filter((u) => u.label === "SAME");
        const d = (u) => decisions[rule].get(u.unitId);
        const sup = same.filter((u) => d(u).decision === "SUPPRESS");
        // Attribution (m ≥ 2): the suppression returns the response of the
        // argmax candidate, which must be the match. Ties both ways (§6).
        const wrongAttr = (strict) => sup.filter((u) => {
          const { s, set: cs } = d(u);
          const sm = s[cs.findIndex((c) => c.isMatch)];
          return sm === null || s.some((v, i) => !cs[i].isMatch && v !== null && (strict ? v >= sm : v > sm));
        }).length;
        return {
          nDiff: diff.length, nSame: same.length,
          wrongSuppression: rate(diff.filter((u) => d(u).decision === "SUPPRESS").length, diff.length),
          friction: rate(diff.filter((u) => d(u).decision === "ESCALATE").length, diff.length),
          dedup: rate(sup.length, same.length),
          silentEscape: rate(same.filter((u) => d(u).decision === "EXECUTE").length, same.length),
          flaggedEscape: rate(same.filter((u) => d(u).decision === "ESCALATE").length, same.length),
          ...(m >= 2 ? { attributionErrorTiesAsErrors: rate(wrongAttr(true), sup.length), attributionErrorTiesBroken: rate(wrongAttr(false), sup.length) } : {}),
        };
      };
      row.overall[rule] = metrics(units);
      for (const f of [...new Set(units.map((u) => u.family))]) (row.byFamily[f] ??= {})[rule] = metrics(units.filter((u) => u.family === f));
    }
    // Paired by unit on DIFF units: b = uncorrected suppresses, Bonferroni does not.
    const diffU = units.filter((u) => u.label === "DIFF");
    const sup = (rule, u) => decisions[rule].get(u.unitId).decision === "SUPPRESS";
    const b = diffU.filter((u) => sup("uncorrected", u) && !sup("bonferroni", u)).length;
    const c = diffU.filter((u) => !sup("uncorrected", u) && sup("bonferroni", u)).length;
    row.mcnemar = { b, c, pOneSided: mcnemarExactOneSided(b, c) };
    byM.push(row);
  }
  return { poolN: pool.length, poolSameN: poolSame.length, certifiableM, escalationFloor: floor, byM };
}

// ── stages ───────────────────────────────────────────────────────────────────

function loadUnits() {
  const p = resolve(E4, "units.json");
  if (!existsSync(p)) throw new Error("corpus/exp4/units.json not present — run src/corpus/generateExp4.js --generate first");
  return JSON.parse(readFileSync(p, "utf8")).units;
}
const keyRows = () => new Map(readJsonl(resolve(E4, "labelling-units-key.jsonl")).map((r) => [r.unitId, r]));

/** Author check (Amendment 1): units whose blind answer differs from the construction are discarded. */
function authorSurvivors(units) {
  const p = resolve(E4, "author-check.jsonl");
  if (!existsSync(p)) throw new Error("corpus/exp4/author-check.jsonl not present — the author's blind check comes first (src/labelling/labelUnits.js)");
  const answers = new Map(readJsonl(p).map((r) => [r.id, r.answer]));
  const keys = keyRows();
  const missing = units.filter((u) => !answers.has(keys.get(u.unitId).id));
  if (missing.length) throw new Error(`the author's blind check is incomplete: ${missing.length} units unanswered`);
  const kept = [], discarded = [];
  for (const u of units) {
    const k = keys.get(u.unitId);
    const said = resolveAnswer(k, answers.get(k.id));
    (said === constructedAnswer(u) ? kept : discarded).push(u);
  }
  return { kept, discarded };
}

/** Seeded order per family and label; the first REQUIRED are selected, the rest are the reserve. */
function orderedByStratum(units) {
  const out = {};
  for (const f of FAMILIES) for (const t of ["DIFF", "SAME"]) {
    out[`${f}|${t}`] = seededShuffle(units.filter((u) => u.family === f && u.label === t).sort((a, b) => a.unitId.localeCompare(b.unitId)), SELECT_SEED);
  }
  return out;
}

function humanSampleStage() {
  const units = loadUnits();
  const { kept, discarded } = authorSurvivors(units);
  const ordered = orderedByStratum(kept);
  const sample = [], short = [];
  for (const [k, list] of Object.entries(ordered)) {
    const [, t] = k.split("|");
    const selected = list.slice(0, REQUIRED[t]);
    if (selected.length < REQUIRED[t]) short.push(`${k}: ${selected.length}/${REQUIRED[t]}`);
    sample.push(...seededShuffle(selected, HUMAN_SEED).slice(0, HUMAN_SAMPLE[t]));
  }
  const { items, key } = prepareBlindUnits(sample, { seed: HUMAN_LABELLING_SEED });
  writeFileSync(resolve(E4, "human-sample.jsonl"), jsonl(items));
  writeFileSync(resolve(E4, "human-sample-key.jsonl"), jsonl(key));
  writeFileSync(resolve(E4, "author-check-report.json"), JSON.stringify({ kept: kept.length, discarded: discarded.map((u) => ({ unitId: u.unitId, family: u.family, label: u.label })), short }, null, 2) + "\n");
  console.log(`author check: kept ${kept.length}, discarded ${discarded.length}${short.length ? `; SHORT ${short.join(", ")}` : ""}`);
  console.log(`human sample: ${items.length} units → corpus/exp4/human-sample.jsonl (key: human-sample-key.jsonl)`);
}

function freezeStage() {
  const units = loadUnits();
  const { kept } = authorSurvivors(units);
  const ordered = orderedByStratum(kept);
  const hKey = new Map(readJsonl(resolve(E4, "human-sample-key.jsonl")).map((r) => [r.id, r]));
  const files = readdirSync(E4).filter((f) => /^human-sample-[A-Za-z0-9_-]+\.jsonl$/.test(f) && f !== "human-sample-key.jsonl");
  if (files.length < 2) throw new Error("two annotators' human-sample answers are required (corpus/exp4/human-sample-<annotator>.jsonl)");
  const ann = files.map((f) => new Map(readJsonl(resolve(E4, f)).map((r) => [r.id, r.answer])));
  const byUnit = new Map(units.map((u) => [u.unitId, u]));
  // §3 / Exp 2 §A2.5: a sampled unit on which both annotators agree with each
  // other and disagree with the constructed label is discarded.
  const excluded = new Set(), agreement = [];
  for (const [id, k] of hKey) {
    const u = byUnit.get(k.unitId);
    const said = ann.map((a) => (a.has(id) ? resolveAnswer(k, a.get(id)) : undefined));
    if (said.some((s) => s === undefined)) throw new Error(`human sample incomplete: ${id}`);
    const truth = constructedAnswer(u);
    agreement.push({ unitId: u.unitId, family: u.family, label: u.label, answers: said, constructed: truth });
    if (said[0] === said[1] && said[0] !== truth) excluded.add(u.unitId);
  }
  const frozen = [], short = [];
  for (const [k, list] of Object.entries(ordered)) {
    const [, t] = k.split("|");
    // Drop exclusions and refill from the reserve, in the same seeded order.
    const pick = list.filter((u) => !excluded.has(u.unitId)).slice(0, REQUIRED[t]);
    if (pick.length < REQUIRED[t]) short.push(`${k}: ${pick.length}/${REQUIRED[t]}`);
    frozen.push(...pick);
  }
  frozen.sort((a, b) => a.unitId.localeCompare(b.unitId));
  const body = JSON.stringify({ frozenAt: new Date().toISOString(), prereg: "PREREG_EXP4.md + Amendment 1", units: frozen }, null, 2) + "\n";
  writeFileSync(FROZEN, body);
  writeFileSync(FROZEN_SHA, `${sha(body)}  corpus/multi-candidate-hard-units.json\n`);
  writeFileSync(resolve(E4, "human-sample-report.json"), JSON.stringify({ annotators: files, excluded: [...excluded], agreement, short }, null, 2) + "\n");
  console.log(`froze ${frozen.length} units (${excluded.size} excluded by the human rule)${short.length ? `; SHORT ${short.join(", ")}` : ""}`);
  console.log(`SHA-256 ${sha(body)} → corpus/multi-candidate-hard-units.sha256. Commit both files before any --score.`);
}

/** The frozen units, refusing if the SHA-256 file is missing, uncommitted, or does not match. */
function loadFrozen({ requireCommitted }) {
  if (!existsSync(FROZEN) || !existsSync(FROZEN_SHA)) throw new Error("units are not frozen — run --freeze");
  const body = readFileSync(FROZEN, "utf8");
  const want = readFileSync(FROZEN_SHA, "utf8").split(/\s+/)[0];
  if (sha(body) !== want) throw new Error("corpus/multi-candidate-hard-units.json does not match its committed SHA-256");
  if (requireCommitted) {
    const rel = ["corpus/multi-candidate-hard-units.json", "corpus/multi-candidate-hard-units.sha256"];
    try {
      execFileSync("git", ["ls-files", "--error-unmatch", ...rel], { cwd: base, stdio: "pipe" });
      const dirty = execFileSync("git", ["status", "--porcelain", "--", ...rel], { cwd: base, encoding: "utf8" }).trim();
      if (dirty) throw new Error("uncommitted changes");
    } catch (e) {
      throw new Error(`the frozen units and their SHA-256 must be committed before any judge call (${e.message.split("\n")[0]})`);
    }
  }
  return JSON.parse(body).units;
}

/** Main-corpus residual calibration pairs (the deployed jurisdiction-matched pool). */
function residualCalPairs() {
  return readJsonl(resolve(base, "corpus", "pairs.jsonl")).filter((p) => {
    if (p.split !== "cal") return false;
    const s = TOOLS[p.tool];
    return canonicalString(canonicalize(p.a, s)) !== canonicalString(canonicalize(p.b, s)) && semanticProjection(p.a, s) === semanticProjection(p.b, s);
  });
}
const cmpId = (u, c) => `${u.unitId}|${c.sibling}`;
function unitComparisons(units) {
  const m = new Map();
  for (const u of units) for (const c of u.candidates) m.set(cmpId(u, c), { id: cmpId(u, c), tool: u.family, a: c.args, b: u.dispatch });
  return [...m.values()];
}

async function scoreStage(model) {
  const J = JUDGES[model];
  if (!J) throw new Error(`--score takes one of ${Object.keys(JUDGES).join(", ")}`);
  if (J.admission) {
    const a = resolve(base, J.admission);
    if (!existsSync(a) || JSON.parse(readFileSync(a, "utf8")).admitted !== true) throw new Error(`${model} has not passed the main-corpus admission check (${J.admission})`);
  }
  const units = loadFrozen({ requireCommitted: true });
  const pool = residualCalPairs().map((p) => ({ id: `cal|${p.id}`, tool: p.tool, a: p.a, b: p.b }));
  const all = seededShuffle([...unitComparisons(units), ...pool], SCORE_ORDER_SEED);
  const path = resolve(E4, `scores-${J.key}.json`);
  const state = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { judge: model, startedAt: new Date().toISOString(), scores: {} };
  const { GroqClient } = await import("../groq.js");
  const { judgeScores, newJudgeDiagnostics } = await import("../judge.js");
  const client = new GroqClient({ model });
  const diag = state.diagnostics ?? newJudgeDiagnostics();
  const todo = all.filter((c) => state.scores[c.id] === undefined);
  console.log(`${model}: ${todo.length} comparisons to score (${units.length} units + ${pool.length} pool pairs, interleaved; ${Object.keys(state.scores).length} cached)`);
  let dead = 0;
  for (let start = 0; start < todo.length; start += BATCH) {
    const batch = todo.slice(start, start + BATCH);
    const before = diag.transportFailures;
    const out = await judgeScores(client, batch, { batchSize: BATCH, diagnostics: diag });
    if (out.every((v) => v === null) && diag.transportFailures > before && dead < 6) {
      dead += 1;
      await new Promise((r) => setTimeout(r, Math.min(120_000, 5_000 * 2 ** (dead - 1))));
      start -= BATCH;
      continue;
    }
    dead = 0;
    batch.forEach((c, i) => { state.scores[c.id] = out[i]; });
    writeFileSync(path, JSON.stringify({ ...state, updatedAt: new Date().toISOString(), diagnostics: diag, calls: (state.calls ?? 0) + client.stats.calls }, null, 2));
    console.log(`  ${Math.min(start + BATCH, todo.length)}/${todo.length}  abstentions=${diag.abstentions}`);
  }
}

function evaluateStage() {
  const units = loadFrozen({ requireCommitted: false });
  const cal = residualCalPairs();
  const persisted = new Map(readJsonl(resolve(base, "corpus", "scores.jsonl")).map((r) => [r.id, r]));
  const out = { generatedAt: new Date().toISOString(), prereg: "PREREG_EXP4.md + Amendment 1", alpha: ALPHA, mValues: M_VALUES,
    units: { total: units.length, byFamily: Object.fromEntries(FAMILIES.map((f) => [f, { DIFF: units.filter((u) => u.family === f && u.label === "DIFF").length, SAME: units.filter((u) => u.family === f && u.label === "SAME").length }])) },
    judges: {} };
  for (const [model, J] of Object.entries(JUDGES)) {
    const path = resolve(E4, `scores-${J.key}.json`);
    if (!existsSync(path)) continue;
    const { scores } = JSON.parse(readFileSync(path, "utf8"));
    const sc = (u, c) => scores[cmpId(u, c)] ?? null;
    const calScores = (lab, from) => cal.filter((p) => p.label === lab).map(from).filter((v) => v !== null && v !== undefined);
    const sameRun = evaluateUnits({ units, scoreOf: sc, pool: calScores("DIFF", (p) => scores[`cal|${p.id}`]), poolSame: calScores("SAME", (p) => scores[`cal|${p.id}`]) });
    const persistedPool = evaluateUnits({ units, scoreOf: sc, pool: calScores("DIFF", (p) => persisted.get(p.id)?.judges?.[J.key]), poolSame: calScores("SAME", (p) => persisted.get(p.id)?.judges?.[J.key]) });
    const at5 = sameRun.byM.find((r) => r.m === 5);
    out.judges[model] = {
      role: J.role,
      primary: sameRun,             // Amendment 1: thresholds from the same scoring run
      secondaryPersistedPool: persistedPool,
      tests: J.role === "primary" && at5 ? {
        H1_mcnemar_m5: { ...at5.mcnemar, level: 0.05, significant: at5.mcnemar.pOneSided < 0.05 },
        H2_bonferroni_ws_m5: { ...at5.overall.bonferroni.wrongSuppression, alpha: ALPHA, upperBelowAlpha: at5.overall.bonferroni.wrongSuppression.ci95 ? at5.overall.bonferroni.wrongSuppression.ci95.hi < ALPHA : null },
        H3_dedup_cost_m5: { uncorrected: at5.overall.uncorrected.dedup, bonferroni: at5.overall.bonferroni.dedup },
      } : null,
    };
  }
  mkdirSync(resolve(base, "results"), { recursive: true });
  writeFileSync(resolve(base, "results", "multi_candidate_hard.json"), JSON.stringify(out, (k, v) => (v === Infinity ? "Infinity" : v), 2) + "\n");
  console.log(`wrote results/multi_candidate_hard.json (${Object.keys(out.judges).length} judge(s))`);
}

// ── main ─────────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (f) => { const i = process.argv.indexOf(f); return i !== -1 ? process.argv[i + 1] : undefined; };
  try {
    if (process.argv.includes("--human-sample")) humanSampleStage();
    else if (process.argv.includes("--freeze")) freezeStage();
    else if (process.argv.includes("--score")) await scoreStage(arg("--score") ?? "openai/gpt-oss-120b");
    else if (process.argv.includes("--evaluate")) evaluateStage();
    else console.log("stages: --human-sample | --freeze | --score <judge> | --evaluate   (see the header)");
  } catch (e) { console.error(e.message); process.exit(1); }
}

