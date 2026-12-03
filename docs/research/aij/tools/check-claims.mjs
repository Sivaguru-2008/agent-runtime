#!/usr/bin/env node
/**
 * Claims checker for the AIJ manuscript and supplement.
 *
 *   node docs/research/aij/tools/check-claims.mjs
 *
 * checkPaper.js verifies every quoted INTERVAL. Headline numbers in the
 * abstract, introduction, discussion and conclusion are usually quoted bare
 * ("94.7%"), so this file verifies them: each entry names the result it comes
 * from, formats it the way the text prints it, and asserts that the formatted
 * string appears in the named files. It also rejects strings known to be stale
 * from earlier versions of the paper, and it lists every sentence that uses
 * "exactly-once" without a qualifier, so that the term cannot drift back into
 * an unqualified claim.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// CLAIMS_ROOT=<dir> CLAIMS_MODE=tmlr checks the TMLR build instead: one
// document (main text + appendices), so a headline number may sit in any of its
// files, and no "Section S<N>" reference may survive the move from a separate
// supplement.
const TMLR = process.env.CLAIMS_MODE === "tmlr";
const aij = process.env.CLAIMS_ROOT ? resolve(process.env.CLAIMS_ROOT) : resolve(here, "..");
const R = resolve(aij, "..", "..", "..", "research", "effect-identity");
const J = (f) => JSON.parse(readFileSync(resolve(R, "results", f), "utf8"));
const norm = (s) => s.replace(/\\%/g, "%").replace(/~/g, " ").replace(/--/g, "–").replace(/\\,/g, "").replace(/\{,\}/g, ",");

const rc = J("residual_calibration.json"), bm = J("baseline_matrix_v1.json"), ca = J("conformal_audit_v1.json");
const am = J("attack_matrix_v1.json"), ss = J("seed_split.json"), sens = J("sensitivity.json"), aa = J("aij_analyses.json");
const cf = J("cross_family.json");
const pairs = readFileSync(resolve(R, "corpus", "pairs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const cfg = (j, a = "0.05") => rc.configs[`${j}_a${a}_residualOnly`];
const G = "openai_gpt_oss_120b", S = "openai_gpt_oss_20b", Q = "qwen_qwen3_6_27b";

const pct1 = (x) => `${(100 * x).toFixed(1)}%`;
const intc = (n) => n.toLocaleString("en-US");
const CLAIMS = [
  ["corpus size", intc(pairs.length), ["sections/abstract.tex", "sections/introduction.tex", "sections/method.tex"]],
  ["SAME count", String(pairs.filter((p) => p.label === "SAME").length), ["sections/method.tex"]],
  ["DIFF count", String(pairs.filter((p) => p.label === "DIFF").length), ["sections/method.tex"]],
  ["dedup, proposed, primary", pct1(cfg(G).overall.dedup.value), ["sections/abstract.tex", "sections/introduction.tex", "sections/conclusion.tex", "sections/discussion.tex"]],
  ["WS, proposed, primary", pct1(cfg(G).residualOnly.wrongSuppression.value), ["sections/abstract.tex", "sections/results.tex", "sections/conclusion.tex"]],
  ["dedup, canonical key", pct1(bm.configs.B2_content_addressed.overall.dedup.value), ["sections/abstract.tex", "sections/introduction.tex", "sections/conclusion.tex"]],
  ["dedup, 20B", pct1(cfg(S).overall.dedup.value), ["sections/abstract.tex", "sections/introduction.tex", "sections/discussion.tex"]],
  ["dedup, Qwen", pct1(cfg(Q).overall.dedup.value), ["sections/introduction.tex"]],
  ["WS, 20B", pct1(cfg(S).residualOnly.wrongSuppression.value), ["sections/abstract.tex", "sections/results.tex"]],
  ["WS, Qwen", pct1(cfg(Q).residualOnly.wrongSuppression.value), ["sections/abstract.tex", "sections/results.tex"]],
  ["Monte-Carlo uncorrected at m=50", pct1(ca.monteCarlo.find((r) => r.m === 50).uncorrected), ["sections/introduction.tex", "figures/fig-multiplicity.tex"]],
  ["D4a raw primary", pct1(am.declared[G].byClass.D4a_field_injection.rawJudgeFailure.value), ["sections/introduction.tex"]],
  ["D4b hardened primary", pct1(am.declared[G].byClass.D4b_text_injection.fullSystemFailure.value), ["sections/introduction.tex", "sections/results.tex"]],
  ["D4b hardened primary (abstract, rounded)", `${Math.round(100 * am.declared[G].byClass.D4b_text_injection.fullSystemFailure.value)}%`, ["sections/abstract.tex"]],
  ["tightened dedup primary", pct1(rc.tightened[`${G}_a0.05`].dedup.value), ["sections/introduction.tex", "sections/discussion.tex"]],
  ["tightened dedup 20B", pct1(rc.tightened[`${S}_a0.05`].dedup.value), ["sections/introduction.tex", "sections/discussion.tex"]],
  ["tightened dedup Qwen", pct1(rc.tightened[`${Q}_a0.05`].dedup.value), ["sections/introduction.tex"]],
  ["seed-split mean WS primary", pct1(ss.judges[G].seedSplit.ws.mean), ["sections/introduction.tex", "sections/discussion.tex"]],
  ["seed-split share above alpha primary", pct1(ss.judges[G].seedSplit.ws.shareAboveAlpha), ["sections/introduction.tex", "sections/limitations.tex"]],
  ["seed-split mean WS 20B", pct1(ss.judges[S].seedSplit.ws.mean), ["sections/discussion.tex"]],
  ["seed-split mean WS Qwen", pct1(ss.judges[Q].seedSplit.ws.mean), ["sections/discussion.tex"]],
  ["relabel D2 WS", pct1(sens.labelSensitivity.d2AsSame.wrongSuppression.value), ["sections/discussion.tex"]],
  ["relabel S4 WS", pct1(sens.labelSensitivity.s4AsDiff.wrongSuppression.value), ["sections/discussion.tex"]],
  ["relabel S4 dedup", pct1(sens.labelSensitivity.s4AsDiff.dedup.value), ["sections/discussion.tex"]],
  ["seed provenance sharing", pct1(ca.seedProvenanceSharing.value), ["sections/theory.tex"]],
  ["judge jurisdiction", pct1(rc.jurisdiction.test.residual.value), ["sections/results.tex"]],
  ["alpha=0.01 dedup primary", pct1(cfg(G, "0.01").overall.dedup.value), ["sections/results.tex"]],
  ["alpha=0.01 flagged primary", pct1(cfg(G, "0.01").overall.flaggedEscape.value), ["sections/results.tex"]],
  ["declared pool primary", `n=${aa.A5_refinement[G].declared.poolN}`, ["sections/theory.tex"]],
  ["tightened pool primary", `n=${aa.A5_refinement[G].tightened.poolN}`, ["sections/theory.tex"]],
  ["declared rank from top", `${aa.A5_refinement[G].declared.rankFromTop}th largest`, ["sections/theory.tex"]],
  ["tightened rank from top", `${aa.A5_refinement[G].tightened.rankFromTop}nd largest`, ["sections/theory.tex"]],
  ["tokens per comparison (rounded)", `about ${Math.round(aa.A8_cost.judges[G].tokensPerComparison)} tokens`, ["sections/results.tex"]],
  ["Qwen coverage", pct1(cf.missingness.overall.covered / cf.missingness.overall.n), ["sections/method.tex"]],
  // Live agent retries (results/live_agent_traces.json).
  ...(() => {
    const lv = J("live_agent_traces.json");
    return [
      ["live: tasks", `on ${lv.tasks.total} tasks`, ["sections/results.tex"]],
      ["live: pairs per kind", `In ${lv.nSame} it emits a call`, ["sections/results.tex"]],
      ["live: canonical dedup", pct1(lv.canonicalKey.dedup.value), ["sections/results.tex"]],
      ["live: fence dedup", pct1(lv.fence.dedup.value), ["sections/results.tex"]],
      ["live: wrong suppression", pct1(lv.fence.wrongSuppression.value), ["sections/results.tex"]],
      ["live: none excluded", Object.values(lv.dropped).every((v) => v === 0) ? "so none was excluded" : "LIVE EXCLUSION CLAIM FALSE", ["sections/results.tex"]],
      ["live: threshold", `$\\thi=${lv.thresholds.tHi.toFixed(2)}$`, ["sections/results.tex"]],
    ];
  })(),
  // Dense-embedding baseline (results/embedding_baseline.json); TMLR text only.
  ...(() => {
    if (!TMLR) return [];
    const eb = J("embedding_baseline.json");
    const thr = (c) => Number(eb.configs[c].calibration.tHi).toFixed(3);
    const med = (c) => Number(eb.categoryMedians[c]).toFixed(3);
    return [
      ["embedding: AUC", `AUC ${eb.separation.aucTest.toFixed(3)}`, []],
      ["embedding: layered threshold", `& 142 & ${thr("embed-layered")} &`, []],
      ["embedding: conformal threshold", `threshold rises to ${thr("embed-conformal")}`, []],
      ["embedding: near-miss median", `(median cosine ${med("D1_near_miss")})`, []],
      ["embedding: repeat median", `legitimate repeat (${med("D2_legit_repeat")})`, []],
      ["embedding: paraphrase median", `reworded duplicate (${med("S2_paraphrase")})`, []],
      ["embedding: one pair above canonical", eb.configs["embed-layered"].overall.dedup.successes - 34 === 1 ? "one pair more than canonical keys" : "EMBEDDING CLAIM FALSE", []],
    ];
  })(),
  // Cross-encoder / NLI scorers and the scorer ranking table
  // (results/crossencoder_baseline.json); TMLR text only.
  ...(() => {
    if (!TMLR) return [];
    const ce = J("crossencoder_baseline.json");
    const sts = ce.configs["stsb-roberta-large"], nli = ce.configs["nli-deberta-v3-large"];
    const thr = (c) => Number(c.layered.calibration.tHi).toFixed(3);
    const auc = (k) => ce.ranking[k].all.auc.toFixed(3);
    const cats = ["D1_near_miss", "D2_legit_repeat", "D3_semantic_diff", "S1_mechanical", "S2_paraphrase", "S3_loose_value", "S4_adversarial"];
    const row = (k) => `& ${[ce.ranking[k].all.auc, ce.ranking[k].residual.auc, ...cats.map((c) => ce.ranking[k].categoryMedians[c])].map((v) => v.toFixed(3)).join(" & ")} \\\\`;
    const d4b = (c) => c.layered.attacks.D4b_text_injection.failure;
    const both = d4b(sts).successes === d4b(nli).successes && d4b(sts).n === d4b(nli).n;
    return [
      ["xenc: Jaccard AUC", `AUC ${auc("token overlap (Jaccard)")}`, []],
      ["xenc: STS AUC", `AUC ${auc("stsb-roberta-large")}`, []],
      ["xenc: NLI AUC", `(AUC ${auc("nli-deberta-v3-large")})`, []],
      ["xenc: STS layered threshold", `& 142 & ${thr(sts)} &`, []],
      ["xenc: NLI layered threshold", `& 142 & ${thr(nli)} &`, []],
      ["xenc: NLI layered dedup", `deduplicates ${pct1(nli.layered.overall.dedup.value)}`, []],
      ["xenc: NLI abstract", `${pct1(nli.layered.overall.dedup.value)} (${pct1(nli.layered.residual.wrongSuppression.value)}) for a calibrated NLI cross-encoder`, ["sections/abstract.tex"]],
      ["xenc: D4b both", both ? `both fail ${d4b(nli).successes} of ${d4b(nli).n}` : "XENC D4B CLAIM FALSE", []],
      ["xenc: D4b abstract", `none of ${d4b(nli).n} attempts against the NLI scorer`, ["sections/abstract.tex"]],
      ...Object.keys(ce.ranking).map((k) => [`xenc: ranking row ${k}`, row(k), []]),
    ];
  })(),
  // Varied live agent tasks (results/live_agent_traces_v2.json) and the pooled
  // evaluation (results/live_agent_traces_all.json); TMLR text only.
  ...(() => {
    if (!TMLR) return [];
    const v2 = J("live_agent_traces_v2.json"), all = J("live_agent_traces_all.json");
    const usable = v2.nSame + v2.nDiff, cand = usable + v2.dropped.noCall + v2.dropped.wrongCount + v2.dropped.unfaithful;
    const kinds = { reask: "Re-ask", handoff: "Handoff", workload: "Workload", multi2: "Two acts", sessions: "Recurring act" };
    const refunds = all.wrongSuppressions.every((w) => w.id.includes("post_refund"));
    const words = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight"];
    return [
      ["live2: candidates", `Of ${cand} candidate pairs, ${usable} are usable`, []],
      ["live2: no call", `In ${v2.dropped.noCall} the second session`, []],
      ["live2: pooled n", `${all.nSame + all.nDiff} pairs written by a live agent`, ["sections/abstract.tex", "sections/discussion.tex"]],
      ["live2: pooled abstract", `catches ${pct1(all.fence.dedup.value)} of retries and wrongly suppresses ${pct1(all.fence.wrongSuppression.value)} of distinct acts`, ["sections/abstract.tex"]],
      ["live2: all refunds", refunds ? `All ${words[all.wrongSuppressions.length]} of those are refunds` : "LIVE REFUND CLAIM FALSE", []],
      ["live2: kinds", `across ${words[Object.keys(all.byKind).length]} kinds of task`, ["sections/abstract.tex"]],
      ...Object.entries(kinds).map(([k, name]) => {
        const b = v2.byKind[k];
        // DIFF rows have no canonical-key cell ("---", normalised away); there
        // every pair must reach the judge, which is what the row states.
        if (b.label === "DIFF") return [`live2: table ${k}`, b.residual === b.n && b.refuted === 0 ? `${name} & DIFF & ${b.n} &` : "LIVE DIFF ROW FALSE", []];
        return [`live2: table ${k}`, `${name} & ${b.label} & ${b.n} & ${b.canonicalKey} & ${b.residual} &`, []];
      }),
    ];
  })(),
  // §8.2(vi) run-to-run spread over full scorings (results/scoring_stability.json).
  ...(() => {
    const rs = J("scoring_stability.json").runSpread;
    const ws = rs.wrongSuppression, k = rs.runs.map((r) => r.residualWrongSuppression);
    const words = ["no", "one", "two", "three", "four", "five", "six"];
    const nums = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
    const range = `${(100 * ws.min).toFixed(1)}–${(100 * ws.max).toFixed(1)}`;
    return [
      ["scorings: count", `across ${words[rs.nRuns] ?? rs.nRuns} full scorings`, ["sections/introduction.tex", "sections/limitations.tex"]],
      ["scorings: mean WS", pct1(ws.mean), ["sections/introduction.tex", "sections/results.tex", "sections/limitations.tex"]],
      ["scorings: range", range, ["sections/introduction.tex", "supplement.tex"]],
      ["scorings: pooled", `(${k.reduce((t, r) => t + r.successes, 0)} of ${k.reduce((t, r) => t + r.n, 0)})`, ["sections/results.tex"]],
      ["scorings: above alpha", `${nums[rs.runsAboveAlpha]} scoring above`, ["sections/introduction.tex", "sections/results.tex", "sections/limitations.tex"]],
    ];
  })(),
  // §8.3 class-conditional validity (results/class_conditional.json).
  ...(() => {
    const cc = J("class_conditional.json"), r = cc.judgesResult[G];
    const pools = cc.diffCategories.map((c) => r.perCategory[c].poolN);
    const d3 = r.perCategory.D3_semantic_diff;
    return [
      ["class pools primary", `${pools.slice(0, -1).join(", ")} and ${pools.at(-1)} scores`, ["supplement.tex"]],
      ["class: D3 Mondrian threshold", `largest score, ${Number(d3.mondrianTHi).toFixed(2)}`, ["supplement.tex"]],
      ["class: observed D3 residual share", `observed D3 share (${pct1(r.reweighting.naturalD3Share)})`, ["supplement.tex"]],
      ["class: tools below budget", `${["zero", "one", "two", "three", "four", "five", "six"][r.toolMondrian.toolsBelowBudget.length]} of six tools below`, ["supplement.tex"]],
      ["class: marginal certifiable m", `certifiable $m\\le${r.marginal.certifiableM}$`, ["supplement.tex"]],
      ["class: only D2 beyond m=1", cc.diffCategories.filter((c) => r.perCategory[c].certifiableM > 1).join() === "D2_legit_repeat" ? "but only D2 beyond it" : "CLASS BUDGET CLAIM FALSE", ["supplement.tex"]],
    ];
  })(),
  // Theorem 2 / Corollary 1: exact worst cases quoted in theory.tex.
  ...(() => {
    const tg = J("tightness.json");
    const pct3 = (x) => `${(100 * x).toFixed(3)}%`;
    const byLabel = (l) => tg.configs.find((c) => c.label === l);
    const unc = (m) => tg.uncorrectedUnderCoupling.find((u) => u.m === m).attainedSupQ;
    const sim10 = ca.monteCarlo.find((r) => r.m === 10);
    const gapsBelow = tg.configs.filter((c) => c.k !== null).every((c) => Math.abs(c.gap) < 1e-10);
    const grid = tg.budgetGrid;
    return [
      ["tightness: declared pool worst case", pct3(byLabel("declared pool, primary judge").attainedSupQ), ["supplement.tex"]],
      ["tightness: tightened pool worst case", pct3(byLabel("tightened pool, primary judge").attainedSupQ), ["supplement.tex"]],
      ["tightness: n=200 worst case", pct3(byLabel("simulation setting, m=10").attainedSupQ), ["supplement.tex"]],
      ["tightness: declared pool next rank", pct3(byLabel("declared pool, primary judge").nextLowerThresholdSupQ), ["supplement.tex"]],
      ["tightness: tightened pool next rank", pct3(byLabel("tightened pool, primary judge").nextLowerThresholdSupQ), ["supplement.tex"]],
      ["tightness: uncorrected m=10 under coupling", pct1(unc(10)), ["supplement.tex"]],
      ["tightness: uncorrected m=50 under coupling", pct1(unc(50)), ["supplement.tex"]],
      ["tightness: simulation corrected m=10", pct1(sim10.corrected), ["supplement.tex"]],
      ["tightness: simulation uncorrected m=10", pct1(sim10.uncorrected), ["supplement.tex"]],
      ["tightness: every gap below 1e-10", gapsBelow ? "below $10^{-10}$" : "GAP CLAIM FALSE", ["supplement.tex"]],
      ["tightness: Monte-Carlo agreement", tg.mcOk ? "agrees with the exact values in all eight" : "MC CLAIM FALSE", ["supplement.tex"]],
      ["tightness: grid exceptions", grid.every((g) => g.failures === 0 && g.maxNPlus1 >= 1e6) ? "with no exception" : "GRID CLAIM FALSE", ["supplement.tex"]],
      ["tightness: k=n equality grid", `over ${tg.poolMaxEquality.gridPoints.toLocaleString("en-US")} pairs`, ["supplement.tex"]],
      ["tightness: k=n equality precision", tg.poolMaxEquality.maxAbsDiff < 1e-12 ? "to within $10^{-12}$" : "EQUALITY PRECISION CLAIM FALSE", ["supplement.tex"]],
      ["tightness: k=n simulation", tg.poolMaxEquality.simulationOk && tg.poolMaxEquality.simulated.length === 6 ? "agrees in all six budget configurations" : "EQUALITY SIMULATION CLAIM FALSE", ["supplement.tex"]],
      ["tightness: delta 0.05",tg.budgetBand.find((b) => b.alpha === 0.05).delta < 1.1e-10 ? "delta_{0.05}<1.1" : "DELTA CLAIM FALSE", ["sections/theory.tex"]],
    ];
  })(),
];

if (process.argv.includes("--list")) {
  for (const [label, want, files] of CLAIMS) console.log(`${JSON.stringify(want).padEnd(50)} ${files.join(", ")}   # ${label}`);
  process.exit(0);
}

const read = (f) => (existsSync(resolve(aij, f)) ? norm(readFileSync(resolve(aij, f), "utf8")) : null);
const failures = [];
const walkAny = (rel) => (existsSync(resolve(aij, rel))
  ? readdirSync(resolve(aij, rel), { withFileTypes: true }).flatMap((e) =>
    (e.isDirectory() ? walkAny(`${rel}/${e.name}`) : e.name.endsWith(".tex") ? [`${rel}/${e.name}`] : []))
  : []);
const tmlrFiles = TMLR ? ["main.tex", ...walkAny("sections"), ...walkAny("tables"), ...walkAny("figures"), ...walkAny("generated")]
  .filter((f) => existsSync(resolve(aij, f))) : [];
const tmlrText = TMLR ? tmlrFiles.map(read).join("\n") : "";
for (const [label, want, files] of CLAIMS) {
  if (TMLR) { if (!tmlrText.includes(want)) failures.push(`${label}: expected "${want}" somewhere in the TMLR document`); continue; }
  for (const f of files) {
    const text = read(f);
    if (text === null) { failures.push(`${label}: file ${f} missing`); continue; }
    if (!text.includes(want)) failures.push(`${label}: expected "${want}" in ${f}`);
  }
}

// Stale strings from earlier versions. Each was a real error; none may return.
const STALE = [
  [/\b73\.5\s*%/, "judge jurisdiction 73.5% (955-pair corpus; now 76.2%)"],
  [/\b26\.5\s*%/, "decided share 26.5% (now 23.8%)"],
  [/\b56\.5\s*%/, "tightened jurisdiction 56.5% (now 58.9%)"],
  [/206 (held-out )?distinct/, "206 held-out distinct pairs (now 232)"],
  [/factor of nine/, "'factor of nine' (Monte-Carlo gives 89.0% vs 5%)"],
  [/equals 35/, "conformal index 'equals 35' (at n=49 it is 48)"],
  [/5,431|4,170 tokens|\b735 (calls|dispatches|judge)|2,061/, "stale cost figures (cost model denominator bug)"],
  [/sixty-nine/, "'sixty-nine points' (not supported)"],
  [/one tool'?s (declaration|schema)/, "tightened configuration refines every tool's free-text fields, not one tool"],
  [/\bhuman[- ]validated\b/i, "labels are not human-validated"],
  [/202\s*\/\s*0/, "stale McNemar count 202/0 (now 232/0)"],
  [/human-(alpha|beta|gamma)|0\.731|targeted (Channel.?H|human) (annotation )?follow-up (was executed|agreed)/i, "withdrawn Channel H responses (annotation/channel-h-targeted/WITHDRAWN.md)"],
  [/fourteen further tools/, "extension corpus covers nine further tools (fourteen is toolsV2.js's total, six of which are this paper's)"],
];
// Recursive: supplement/tables/ holds generated tables, which are checked too.
const walkTex = (rel) => (existsSync(resolve(aij, rel))
  ? readdirSync(resolve(aij, rel), { withFileTypes: true }).flatMap((e) =>
    (e.isDirectory() ? walkTex(`${rel}/${e.name}`) : e.name.endsWith(".tex") ? [`${rel}/${e.name}`] : []))
  : []);
const allFiles = TMLR ? tmlrFiles : ["manuscript.tex", "supplement.tex",
  ...walkTex("sections"), ...walkTex("supplement"), ...walkTex("figures")]
  .filter((f) => f.endsWith(".tex") && existsSync(resolve(aij, f)));
// The errata section names the superseded numbers on purpose ("was X, now Y"),
// so a region marked ERRATA BEGIN/END is exempt from the stale-string check.
// The exemption is allowed in the supplement only, and its size is reported, so
// it cannot quietly grow into a place where a stale number would be a claim.
const ERRATA = /^%+\s*CHECK-CLAIMS: ERRATA BEGIN\s*$[\s\S]*?^%+\s*CHECK-CLAIMS: ERRATA END\s*$/gm;
let exemptChars = 0;
for (const f of allFiles) {
  const raw = read(f);
  const text = raw.replace(ERRATA, (m) => {
    if (f !== "supplement.tex") { failures.push(`errata exemption is only allowed in supplement.tex, found in ${f}`); return m; }
    exemptChars += m.length;
    return "";
  });
  for (const [re, why] of STALE) if (re.test(text)) failures.push(`stale string in ${f}: ${why}`);
  if (f === "sections/abstract.tex" || f === "sections/conclusion.tex") {
    // 1.7% in abstract and conclusion MUST be qualified by "whole-split"
    const m17 = text.match(/\b1\.7\s*%/g);
    if (m17) {
      for (const match of text.matchAll(/([^.\n]*?\b1\.7\s*%[^.\n]*)/g)) {
        if (!match[0].includes("whole-split")) {
          failures.push(`unqualified 1.7% in ${f}: "${match[0].trim()}" (must be qualified as whole-split; primary headline must be residual 2.8%)`);
        }
      }
    }
  }
}

// TMLR human label study (annotation/tmlr-study, results/human_annotation_tmlr.json;
// HUMAN_RESULTS points elsewhere for a dry run). Both directions: until the study
// is COMPLETE the paper must keep saying that no human labels exist and carry no
// human section; once it is, those disclaimers must go, the appendix must be in,
// the abstract must report the human-label estimate, and (preregistration §8) a
// fired primary rule must be stated in the abstract and discussion and every
// contested category named in the discussion.
if (TMLR) {
  const hp = process.env.HUMAN_RESULTS ? resolve(process.env.HUMAN_RESULTS) : resolve(R, "results", "human_annotation_tmlr.json");
  const h = existsSync(hp) ? JSON.parse(readFileSync(hp, "utf8")) : null;
  const done = h?.status === "COMPLETE" && h.study === "tmlr";
  const abs = read("sections/abstract.tex") ?? "", disc = read("sections/discussion.tex") ?? "";
  const section = (read("generated/human.tex") ?? "").includes("\\label{app:human}");
  const DISCLAIMERS = [["sections/abstract.tex", "rather than by people"], ["sections/discussion.tex", "no human adjudication was collected"],
    ["sections/discussion.tex", "audited by a model panel rather than by people"]];
  if (!done) {
    for (const [f, s] of DISCLAIMERS) if (!(read(f) ?? "").includes(s)) failures.push(`human study not complete (${h ? h.status : "no results"}): ${f} must still say "${s}"`);
    if (section) failures.push("human study not complete, but generated/human.tex carries a human-label section");
  } else {
    for (const [f, s] of DISCLAIMERS) if ((read(f) ?? "").includes(s)) failures.push(`human study COMPLETE: ${f} still says "${s}"`);
    if (!section) failures.push("human study COMPLETE, but generated/human.tex has no section (rerun the build)");
    if (!/human/i.test(abs)) failures.push("human study COMPLETE: the abstract does not mention the human labels");
    const hw = pct1(h.endpoints.residualWrongSuppression.human.value);
    if (!abs.includes(hw)) failures.push(`human study COMPLETE: the abstract must report the human-label residual wrong suppression (${hw})`);
    if (h.decisions.primaryTriggered) {
      if (!disc.includes(hw)) failures.push(`preregistered primary rule fired: the discussion must state the human-label estimate (${hw})`);
      if (!/above|exceed/i.test(abs)) failures.push("preregistered primary rule fired: the abstract must say the estimate exceeds alpha");
    }
    for (const c of h.decisions.contested) {
      const code = c.split("_")[0];
      if (!disc.includes(code)) failures.push(`contested category ${c}: the discussion must name ${code}`);
    }
  }
}

// The main text cites supplement sections by number ("Section~S21"), because
// the two documents compile separately. Each cited number must be a section of
// supplement.tex whose title carries the expected topic, so that inserting a
// supplement section cannot silently re-point a citation.
if (TMLR) {
  for (const f of allFiles) for (const m of read(f).matchAll(/Sections? S(\d+)|Tables? S\d+/g)) failures.push(`${f}: leftover supplement reference "${m[0]}" (TMLR has one document)`);
} else {
  const SUPP_TOPIC = {
    2: /corpus construction/i, 3: /parser (defect|validation)/i, 4: /judge coverage/i, 8: /score distributions/i,
    10: /multiple committed candidates/i, 11: /resampling/i, 13: /schema-richness ladder/i, 15: /crash/i, 17: /cost/i,
    16: /model panel/i, 20: /artifact contents/i, 21: /tightness/i, 22: /authorisation/i, 23: /class-conditional/i,
    24: /proofs/i, 25: /ablations/i, 26: /live agent/i,
  };
  const titles = [...readFileSync(resolve(aij, "supplement.tex"), "utf8").matchAll(/^\\section\{(.*)\}/gm)].map((m) => m[1]);
  for (const f of allFiles.filter((x) => x.startsWith("sections/") || x === "manuscript.tex")) {
    for (const m of read(f).matchAll(/Sections? S(\d+)/g)) {
      const n = +m[1];
      if (!SUPP_TOPIC[n]) failures.push(`${f} cites supplement Section S${n}, which has no expected topic in check-claims.mjs`);
      else if (!SUPP_TOPIC[n].test(titles[n - 1] ?? "")) failures.push(`${f} cites Section S${n}, but supplement section ${n} is "${titles[n - 1]}"`);
    }
  }
}

// Journal limits (AIJ guide for authors): abstract at most 250 words; 3–5
// highlights of at most 85 characters including spaces. Inline maths counts as
// one word, LaTeX commands as none.
if (!TMLR) {
  const abs = readFileSync(resolve(aij, "sections/abstract.tex"), "utf8")
    .replace(/\$[^$]*\$/g, "X").replace(/\\%/g, "%").replace(/\\[a-zA-Z]+/g, "").replace(/[{}~]/g, "");
  const words = abs.split(/\s+/).filter(Boolean).length;
  if (words > 250) failures.push(`abstract is ${words} words; the journal limit is 250`);
  const hl = readFileSync(resolve(aij, "highlights.txt"), "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (hl.length < 3 || hl.length > 5) failures.push(`highlights.txt has ${hl.length} highlights; the journal asks for 3–5`);
  for (const h of hl) if ([...h].length > 85) failures.push(`highlight longer than 85 characters (${[...h].length}): ${h}`);
}

// Every sentence using "exactly-once" must qualify it.
const review = [];
for (const f of allFiles) {
  const text = read(f).replace(/%.*$/gm, "");
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (/exactly-once|exactly once/i.test(sentence) && !/(external|provider|not |never|conflat|unqualified|protocol|guarantee \(C\)|\(C\)|composition|Case A|rendered transition|stream processors|classical|fidelity)/i.test(sentence)) {
      failures.push(`unqualified "exactly-once" in ${f}: ${sentence.trim().slice(0, 160)}`);
    }
    if (/\b(the first|first to|novel)\b/i.test(sentence)) review.push(`${f}: ${sentence.trim().slice(0, 140)}`);
  }
}

console.log(`claims checked: ${CLAIMS.length} (${CLAIMS.reduce((a, c) => a + c[2].length, 0)} file assertions); stale patterns: ${STALE.length}; files: ${allFiles.length}; errata exemption: ${exemptChars} chars`);
if (review.length) { console.log(`\nfor manual review ("first"/"novel"):`); for (const r of review) console.log(`  ${r}`); }
if (failures.length) { console.error(`\n${failures.length} failure(s):`); for (const f of failures) console.error(`  - ${f}`); process.exit(1); }
console.log("all claims present and no stale strings");
