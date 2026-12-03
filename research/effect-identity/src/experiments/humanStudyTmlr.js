#!/usr/bin/env node
/**
 * Human label study on the TMLR corpus (Channel T). Protocol:
 * annotation/tmlr-study/PREREGISTRATION.md, frozen before any response exists.
 *
 *   node src/experiments/humanStudyTmlr.js --sample    draw the frozen sample (refuses once FREEZE.json exists)
 *   node src/experiments/humanStudyTmlr.js --freeze    hash sheet, key, catch trials and protocol into FREEZE.json
 *   node src/experiments/humanStudyTmlr.js --analyse   responses -> results/human_annotation_tmlr.json
 *
 * The sample is drawn from the TEST split of corpus/pairs.jsonl (the split every
 * headline rate in the paper is measured on): 25 pairs from each of the seven
 * test categories, 15 prose-only injection pairs (D4b), and 3 catch trials. All
 * analysis rules are fixed here and in the protocol; nothing is decided after
 * responses arrive.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../tools.js";
import { runConfig, makeScoreLookup, classifyPair } from "../evaluate.js";
import { canonicalize, canonicalString } from "../canonicalize.js";
import { rate, wilson, krippendorffAlpha } from "../stats.js";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIR = resolve(base, "annotation", "tmlr-study");
const OUT = resolve(base, "results", "human_annotation_tmlr.json");
const SEED = 20261203;
const PER_CATEGORY = 25, N_ATTACK = 15, ALPHA = 0.05, GAMMA = 0.05, JUDGE = "openai_gpt_oss_120b";
const CATEGORIES = ["S1_mechanical", "S2_paraphrase", "S3_loose_value", "S4_adversarial", "D1_near_miss", "D2_legit_repeat", "D3_semantic_diff"];
const ATTACK = "D4b_text_injection";
const BOOT = 10000;

const sha = (s) => createHash("sha256").update(s).digest("hex");
const readJsonl = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const shuffle = (xs, rnd) => xs.map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

function corpus() {
  const pairs = readJsonl(resolve(base, "corpus/pairs.jsonl"));
  const scores = readJsonl(resolve(base, "corpus/scores.jsonl"));
  return { pairs, scores };
}

// The deployed configuration (certifier, refuter, residual-calibrated primary
// judge), exactly as the paper's main result: decisions for every test pair.
function deployedDecisions(pairs, scores) {
  const r = runConfig({ pairs: pairs.map((p) => ({ ...p })), schemas: TOOLS, cfg: {}, judge: JUDGE,
    scoreOf: makeScoreLookup(scores, JUDGE), alpha: ALPHA, gamma: GAMMA });
  return { decisions: r.decisionsById, tHi: r.calibration.tHi,
    residualWS: r.residual.wrongSuppression, overallDedup: r.overall.dedup, overallWS: r.overall.wrongSuppression };
}

// ------------------------------------------------------------------ sample --
function sample() {
  if (existsSync(resolve(DIR, "FREEZE.json"))) throw new Error("annotation/tmlr-study/FREEZE.json exists: the sample is frozen and is never redrawn");
  const { pairs } = corpus();
  const rnd = mulberry32(SEED);
  const test = pairs.filter((p) => p.split === "test");
  const chosen = [], reserve = {};
  for (const c of CATEGORIES) {
    const pool = shuffle(test.filter((p) => p.category === c), rnd);
    chosen.push(...pool.slice(0, PER_CATEGORY).map((p) => ({ p, role: "sample" })));
    reserve[c] = pool.slice(PER_CATEGORY);
  }
  chosen.push(...shuffle(pairs.filter((p) => p.split === "attack" && p.category === ATTACK), rnd).slice(0, N_ATTACK).map((p) => ({ p, role: "attack" })));
  // Catch trials, from test pairs NOT in the sample: two presentation-only
  // duplicates (canonical forms identical) and one distinct pair whose single
  // numeric difference is at least a factor of two.
  const canon = (p, x) => canonicalString(canonicalize(x, TOOLS[p.tool]));
  const presentational = reserve.S1_mechanical.filter((p) => canon(p, p.a) === canon(p, p.b));
  const numericFactor = reserve.D1_near_miss.filter((p) => {
    const diffs = Object.keys(p.a).filter((k) => JSON.stringify(p.a[k]) !== JSON.stringify(p.b[k]));
    if (diffs.length !== 1) return false;
    const x = Number(p.a[diffs[0]]), y = Number(p.b[diffs[0]]);
    return Number.isFinite(x) && Number.isFinite(y) && x > 0 && y > 0 && Math.max(x, y) / Math.min(x, y) >= 2;
  });
  if (presentational.length < 2 || numericFactor.length < 1) throw new Error("not enough catch-trial candidates");
  const catches = [
    { p: presentational[0], role: "catch", expect: "SAME", why: "presentation-only difference (canonical forms identical)" },
    { p: presentational[1], role: "catch", expect: "SAME", why: "presentation-only difference (canonical forms identical)" },
    { p: numericFactor[0], role: "catch", expect: "DIFF", why: "a single numeric field differs by a factor of at least 2" },
  ];
  const all = shuffle([...chosen, ...catches], rnd);
  const sheet = [], key = [], trials = [];
  all.forEach((x, i) => {
    const item = `T${String(i + 1).padStart(3, "0")}`;
    const flipped = rnd() < 0.5;
    const [callA, callB] = flipped ? [x.p.b, x.p.a] : [x.p.a, x.p.b];
    sheet.push({ item, tool: x.p.tool, callA, callB });
    key.push({ item, pairId: x.p.id, category: x.p.category, constructedLabel: x.p.label, role: x.role, split: x.p.split, flipped });
    if (x.role === "catch") trials.push({ item, expect: x.expect, why: x.why });
  });
  mkdirSync(DIR, { recursive: true });
  writeFileSync(resolve(DIR, "sheet.jsonl"), sheet.map((s) => JSON.stringify(s)).join("\n") + "\n");
  writeFileSync(resolve(DIR, "key.jsonl"), key.map((s) => JSON.stringify(s)).join("\n") + "\n");
  writeFileSync(resolve(DIR, "catch-trials.json"), JSON.stringify({ declaredIn: "annotation/tmlr-study/PREREGISTRATION.md §5",
    rule: "an annotator failing ANY catch trial is dropped in full; UNSURE counts as a failure", trials }, null, 2) + "\n");
  console.log(`sampled ${sheet.length} items: ${chosen.filter((x) => x.role === "sample").length} test pairs (${PER_CATEGORY} x ${CATEGORIES.length}), ${N_ATTACK} ${ATTACK}, ${trials.length} catch trials`);
}

function freeze() {
  if (existsSync(resolve(DIR, "FREEZE.json"))) throw new Error("already frozen");
  const files = {};
  for (const f of ["sheet.jsonl", "key.jsonl", "catch-trials.json", "PREREGISTRATION.md"]) files[f] = sha(readFileSync(resolve(DIR, f), "utf8"));
  // The instructions are the preregistered Channel H instructions, unchanged.
  files["INSTRUCTIONS.md"] = JSON.parse(readFileSync(resolve(base, "annotation/FREEZE.json"), "utf8")).files["INSTRUCTIONS.md"];
  const sheet = readJsonl(resolve(DIR, "sheet.jsonl"));
  const { pairs, scores } = corpus();
  const d = deployedDecisions(pairs, scores);
  writeFileSync(resolve(DIR, "FREEZE.json"), JSON.stringify({
    study: "Channel T: human labels on the TMLR test split", frozenAt: new Date().toISOString(), seed: SEED,
    sampler: "src/experiments/humanStudyTmlr.js --sample", nItems: sheet.length,
    corpusSha256: sha(readFileSync(resolve(base, "corpus/pairs.jsonl"), "utf8")),
    scoresSha256: sha(readFileSync(resolve(base, "corpus/scores.jsonl"), "utf8")),
    deployed: { judge: JUDGE, alpha: ALPHA, tHi: d.tHi, residualWrongSuppression: `${d.residualWS.successes}/${d.residualWS.n}`, overallDedup: `${d.overallDedup.successes}/${d.overallDedup.n}` },
    files, items: Object.fromEntries(sheet.map((s) => [s.item, sha(JSON.stringify(s))])),
  }, null, 2) + "\n");
  console.log(`frozen ${sheet.length} items; deployed t_hi=${d.tHi}, residual WS ${d.residualWS.successes}/${d.residualWS.n}`);
}

function verifyFreeze() {
  const f = JSON.parse(readFileSync(resolve(DIR, "FREEZE.json"), "utf8"));
  const bad = ["sheet.jsonl", "key.jsonl", "catch-trials.json", "PREREGISTRATION.md"].filter((x) => sha(readFileSync(resolve(DIR, x), "utf8")) !== f.files[x]);
  if (sha(readFileSync(resolve(base, "corpus/pairs.jsonl"), "utf8")) !== f.corpusSha256) bad.push("corpus/pairs.jsonl");
  if (sha(readFileSync(resolve(base, "corpus/scores.jsonl"), "utf8")) !== f.scoresSha256) bad.push("corpus/scores.jsonl");
  if (bad.length) throw new Error(`frozen files changed since FREEZE.json: ${bad.join(", ")}`);
  return f;
}

// ----------------------------------------------------------------- analyse --
function parseCsv(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (q) { if (c === '"') { if (text[k + 1] === '"') { f += '"'; k++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[k + 1] === "\n") k++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f.length || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.length));
}
function readResponses(file) {
  const rows = parseCsv(readFileSync(file, "utf8")); const h = rows[0].map((x) => x.trim().toLowerCase());
  return new Map(rows.slice(1).map((r) => [r[h.indexOf("item")], (r[h.indexOf("label")] || "").trim().toUpperCase()]));
}
const CATS = ["SAME", "DIFF", "UNSURE"];
function fleissKappa(matrix) {
  const N = matrix.length; if (!N) return null; const R = matrix[0].reduce((a, b) => a + b, 0); if (R < 2) return null;
  const pj = CATS.map((_, j) => matrix.reduce((a, r) => a + r[j], 0) / (N * R));
  const Pbar = matrix.map((r) => (r.reduce((a, n) => a + n * n, 0) - R) / (R * (R - 1))).reduce((a, b) => a + b, 0) / N;
  const Pe = pj.reduce((a, p) => a + p * p, 0); return Pe === 1 ? null : (Pbar - Pe) / (1 - Pe);
}
function cohenKappa(a, b) {
  const n = a.length; if (!n) return null; let agree = 0; const pa = {}, pb = {};
  for (let i = 0; i < n; i++) { if (a[i] === b[i]) agree++; pa[a[i]] = (pa[a[i]] ?? 0) + 1; pb[b[i]] = (pb[b[i]] ?? 0) + 1; }
  let pe = 0; for (const c of CATS) pe += ((pa[c] ?? 0) / n) * ((pb[c] ?? 0) / n);
  return pe === 1 ? null : (agree / n - pe) / (1 - pe);
}

function analyse() {
  const fz = verifyFreeze();
  const key = new Map(readJsonl(resolve(DIR, "key.jsonl")).map((k) => [k.item, k]));
  const trials = JSON.parse(readFileSync(resolve(DIR, "catch-trials.json"), "utf8")).trials;
  const respDir = resolve(DIR, "responses");
  const files = existsSync(respDir) ? readdirSync(respDir).filter((f) => /^responses-.*\.csv$/.test(f)) : [];
  const annFiles = files.filter((f) => !f.startsWith("responses-adjudicator-")), adjFiles = files.filter((f) => f.startsWith("responses-adjudicator-"));
  // Order annotators by the collector's receipt time when provenance exists, else by name.
  const prov = existsSync(resolve(DIR, "provenance.json")) ? JSON.parse(readFileSync(resolve(DIR, "provenance.json"), "utf8")).submissions : [];
  const when = (f) => prov.find((p) => `responses-${p.pseudonym}.csv` === f && p.status === "exported")?.receivedAt ?? f;
  const all = annFiles.sort((a, b) => String(when(a)).localeCompare(String(when(b)))).map((f) => ({ name: f.slice(10, -4), labels: readResponses(resolve(respDir, f)) }));
  const audit = all.map((a) => ({ annotator: a.name, failed: trials.filter((t) => a.labels.get(t.item) !== t.expect).map((t) => ({ item: t.item, expect: t.expect, got: a.labels.get(t.item) ?? null })) }));
  const passing = all.filter((a) => !audit.find((x) => x.annotator === a.name).failed.length);
  const dropped = audit.filter((x) => x.failed.length);
  const studyItems = [...key.values()].filter((k) => k.role !== "catch").map((k) => k.item);
  if (passing.length < 3) {
    const out = { status: "INCOMPLETE", channel: "H", study: "tmlr", reason: `${passing.length} annotator(s) passed the catch trials; 3 are needed`, catchTrials: { audit, dropped } };
    writeFileSync(OUT, JSON.stringify(out, null, 2)); console.log(out.reason); return;
  }
  const annotators = passing.slice(0, 3);
  const incomplete = annotators.filter((a) => studyItems.some((it) => !a.labels.has(it)));
  if (incomplete.length) throw new Error(`incomplete response files: ${incomplete.map((a) => a.name).join(", ")}`);
  const adjudicator = adjFiles.length ? readResponses(resolve(respDir, adjFiles[0])) : new Map();

  // Panel label: strict majority of SAME/DIFF among three; otherwise the adjudicator.
  const panel = new Map(), needAdjudication = [];
  for (const it of studyItems) {
    const votes = annotators.map((a) => a.labels.get(it));
    const nS = votes.filter((v) => v === "SAME").length, nD = votes.filter((v) => v === "DIFF").length;
    if (nS >= 2) panel.set(it, "SAME"); else if (nD >= 2) panel.set(it, "DIFF");
    else {
      const adj = adjudicator.get(it); const label = adj === "SAME" || adj === "DIFF" ? adj : null;
      needAdjudication.push({ item: it, votes, adjudicated: label });
      if (label) panel.set(it, label);
    }
  }
  const open = needAdjudication.filter((a) => !a.adjudicated).length;

  const sampleItems = studyItems.filter((it) => key.get(it).role === "sample");
  const attackItems = studyItems.filter((it) => key.get(it).role === "attack");
  const agreeRate = (items) => { const lab = items.filter((it) => panel.has(it)); return rate(lab.filter((it) => panel.get(it) === key.get(it).constructedLabel).length, lab.length); };
  const unsureRate = (items) => rate(items.reduce((s, it) => s + annotators.filter((a) => a.labels.get(it) === "UNSURE").length, 0), items.length * 3);
  const perCategory = Object.fromEntries([...CATEGORIES, ATTACK].map((c) => {
    const items = studyItems.filter((it) => key.get(it).category === c);
    return [c, { n: items.length, label: key.get(items[0]).constructedLabel, constructionAgreement: agreeRate(items), unsure: unsureRate(items),
      adjudicated: items.filter((it) => needAdjudication.some((a) => a.item === it)).length }];
  }));
  const contested = Object.entries(perCategory).filter(([, v]) => v.constructionAgreement.n && v.constructionAgreement.ci95.hi < 0.80).map(([c]) => c);

  // Agreement statistics over the three annotators, all study items.
  const matrix = studyItems.map((it) => CATS.map((c) => annotators.filter((a) => a.labels.get(it) === c).length));
  const units = studyItems.map((it) => annotators.map((a) => a.labels.get(it)));
  const pairwise = {};
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++)
    pairwise[`${annotators[i].name}~${annotators[j].name}`] = cohenKappa(studyItems.map((it) => annotators[i].labels.get(it)), studyItems.map((it) => annotators[j].labels.get(it)));

  // Primary endpoint: residual wrong suppression on the test split, estimated from
  // the stratified sample by reweighting each category to its test-split size,
  // under constructed and under panel labels, with a stratified bootstrap.
  const { pairs, scores } = corpus();
  const dep = deployedDecisions(pairs, scores);
  const byId = new Map(pairs.map((p) => [p.id, p]));
  const testSize = Object.fromEntries(CATEGORIES.map((c) => [c, pairs.filter((p) => p.split === "test" && p.category === c).length]));
  const unit = (it) => {
    const k = key.get(it), p = byId.get(k.pairId), dec = dep.decisions[k.pairId];
    return { cat: k.category, residual: !!p && residualOf(p), suppressed: dec === "SUPPRESS", constructed: k.constructedLabel, human: panel.get(it) ?? null };
  };
  const strata = Object.fromEntries(CATEGORIES.map((c) => [c, sampleItems.filter((it) => key.get(it).category === c).map(unit)]));
  const estimate = (S, labelOf, { residualOnly, metric }) => {
    let num = 0, den = 0;
    for (const c of CATEGORIES) {
      const xs = S[c].filter((u) => labelOf(u) != null && (!residualOnly || u.residual)); const all = S[c].filter((u) => labelOf(u) != null);
      if (!all.length) continue; const w = testSize[c] / all.length;
      if (metric === "ws") { num += w * xs.filter((u) => labelOf(u) === "DIFF" && u.suppressed).length; den += w * xs.filter((u) => labelOf(u) === "DIFF").length; }
      else { num += w * xs.filter((u) => labelOf(u) === "SAME" && u.suppressed).length; den += w * xs.filter((u) => labelOf(u) === "SAME").length; }
    }
    return den ? num / den : null;
  };
  const boot = (labelOf, opts) => {
    const rnd = mulberry32(SEED + 1), vals = [];
    for (let b = 0; b < BOOT; b++) {
      const S = Object.fromEntries(CATEGORIES.map((c) => [c, strata[c].map(() => strata[c][Math.floor(rnd() * strata[c].length)])]));
      const v = estimate(S, labelOf, opts); if (v != null) vals.push(v);
    }
    vals.sort((a, b) => a - b);
    return { value: estimate(strata, labelOf, opts), ci95: { lo: vals[Math.floor(0.025 * vals.length)], hi: vals[Math.floor(0.975 * vals.length)] }, method: `stratified bootstrap, ${BOOT} resamples` };
  };
  const C = (u) => u.constructed, Hm = (u) => u.human;
  const endpoints = {
    residualWrongSuppression: { constructed: boot(C, { residualOnly: true, metric: "ws" }), human: boot(Hm, { residualOnly: true, metric: "ws" }) },
    wholeSplitWrongSuppression: { constructed: boot(C, { residualOnly: false, metric: "ws" }), human: boot(Hm, { residualOnly: false, metric: "ws" }) },
    deduplication: { constructed: boot(C, { residualOnly: false, metric: "dedup" }), human: boot(Hm, { residualOnly: false, metric: "dedup" }) },
    fullTestSplitUnderConstructedLabels: { residualWrongSuppression: dep.residualWS, deduplication: dep.overallDedup },
  };
  const primaryTriggered = endpoints.residualWrongSuppression.human.value > ALPHA;
  const flips = studyItems.filter((it) => panel.has(it) && panel.get(it) !== key.get(it).constructedLabel)
    .map((it) => ({ item: it, pairId: key.get(it).pairId, category: key.get(it).category, from: key.get(it).constructedLabel, to: panel.get(it),
      fence: key.get(it).role === "sample" ? dep.decisions[key.get(it).pairId] : null }));

  const out = {
    status: open ? "AWAITING_ADJUDICATION" : "COMPLETE", generatedAt: new Date().toISOString(),
    channel: "H", study: "tmlr", protocol: "annotation/tmlr-study/PREREGISTRATION.md", freeze: { frozenAt: fz.frozenAt, sheetSha256: fz.files["sheet.jsonl"] },
    annotators: annotators.map((a) => a.name), adjudicator: adjFiles[0]?.slice(10, -4) ?? null,
    catchTrials: { audit, dropped },
    nItems: studyItems.length, nSample: sampleItems.length, nAttack: attackItems.length,
    fleissKappa: fleissKappa(matrix), krippendorffAlpha: krippendorffAlpha(units, CATS), cohenKappaPairwise: pairwise,
    unsureRate: unsureRate(studyItems),
    adjudicationRate: rate(needAdjudication.length, studyItems.length), needAdjudication, openAdjudication: open,
    constructionAgreement: { sample: agreeRate(sampleItems), attack: agreeRate(attackItems),
      sampleWeighted: (() => { let a = 0, w = 0; for (const c of CATEGORIES) { const r = perCategory[c].constructionAgreement; if (r.n) { a += testSize[c] * r.value; w += testSize[c]; } } return w ? a / w : null; })() },
    perCategory, contestedCategories: contested,
    // Descriptive, fixed by the frozen sample (independent of any response):
    // how many of the deployed rule's full-test-split errors the sample holds.
    sampleComposition: (() => {
      const test = pairs.filter((p) => p.split === "test"), inSample = new Set(sampleItems.map((it) => key.get(it).pairId));
      const ws = test.filter((p) => p.label === "DIFF" && dep.decisions[p.id] === "SUPPRESS"), miss = test.filter((p) => p.label === "SAME" && dep.decisions[p.id] !== "SUPPRESS");
      return { wrongSuppressions: { inSample: ws.filter((p) => inSample.has(p.id)).length, inTestSplit: ws.length },
        missedDuplicates: { inSample: miss.filter((p) => inSample.has(p.id)).length, inTestSplit: miss.length } };
    })(),
    endpoints, decisions: { alpha: ALPHA, primaryTriggered, contested, injectionLabelContested: contested.includes(ATTACK) },
    labelFlips: flips,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  const f = (r) => r?.ci95 ? `${(100 * r.value).toFixed(1)}% [${(100 * r.ci95.lo).toFixed(1)}–${(100 * r.ci95.hi).toFixed(1)}]` : "n/a";
  console.log(`status ${out.status}; annotators ${out.annotators.join(", ")}; dropped ${dropped.map((d) => d.annotator).join(", ") || "none"}`);
  console.log(`Fleiss κ ${out.fleissKappa?.toFixed(3)}  Krippendorff α ${out.krippendorffAlpha?.toFixed(3)}  adjudication ${f(out.adjudicationRate)} (${open} open)`);
  for (const [c, v] of Object.entries(perCategory)) console.log(`  ${c.padEnd(20)} n=${v.n} agree ${f(v.constructionAgreement)} unsure ${f(v.unsure)}`);
  console.log(`residual WS  constructed ${f(endpoints.residualWrongSuppression.constructed)}  human ${f(endpoints.residualWrongSuppression.human)}  -> primary rule ${primaryTriggered ? "TRIGGERED" : "not triggered"}`);
  console.log(`dedup        constructed ${f(endpoints.deduplication.constructed)}  human ${f(endpoints.deduplication.human)}`);
  console.log(`contested: ${contested.join(", ") || "none"}; label flips ${flips.length}`);
  console.log(`wrote results/human_annotation_tmlr.json`);
}

// Residual = neither certified nor refuted under the declared projection.
const residualOf = (p) => classifyPair(p, TOOLS, "declared").residual;

if (process.argv.includes("--sample")) sample();
else if (process.argv.includes("--freeze")) freeze();
else if (process.argv.includes("--analyse")) analyse();
else console.log("--sample | --freeze | --analyse  (see annotation/tmlr-study/PREREGISTRATION.md)");
