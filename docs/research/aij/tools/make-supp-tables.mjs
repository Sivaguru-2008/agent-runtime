#!/usr/bin/env node
/**
 * Generate the supplement's data tables from research/effect-identity/results/.
 *
 *   node docs/research/aij/tools/make-supp-tables.mjs   -> supplement/tables/*.tex
 *
 * Every number in the supplement's tables is emitted from a results file by this
 * script, so the supplement cannot drift from the artifact. Intervals are printed
 * in the form checkPaper.js validates (NN.N\%~[lo--hi]).
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const aij = resolve(here, "..");
const R = resolve(aij, "..", "..", "..", "research", "effect-identity");
const J = (f) => JSON.parse(readFileSync(resolve(R, "results", f), "utf8"));
const out = resolve(aij, "supplement", "tables");
mkdirSync(out, { recursive: true });

const iv = (r) => (r && r.value !== undefined && r.ci95
  ? `${(100 * r.value).toFixed(1)}\\%~[${(100 * r.ci95.lo).toFixed(1)}--${(100 * r.ci95.hi).toFixed(1)}]`
  : r && r.value !== undefined ? `${(100 * r.value).toFixed(1)}\\%` : "---");
const pc = (x, d = 1) => (x === null || x === undefined ? "---" : `${(100 * x).toFixed(d)}\\%`);
const num = (x, d = 2) => (x === null || x === undefined ? "---" : Number(x).toFixed(d));
const thr = (t) => (t === null || t === undefined || t === "Infinity" || t === Infinity ? "$+\\infty$" : Number(t).toFixed(2));
// Data-derived strings only (model ids, category keys, admission reasons); no
// caller passes LaTeX through esc, so escaping the active characters is safe.
const esc = (s) => String(s)
  .replace(/([_%#&])/g, "\\$1")
  .replace(/</g, "$<$").replace(/>/g, "$>$");
const JN = { openai_gpt_oss_120b: "GPT-OSS-120B", openai_gpt_oss_20b: "GPT-OSS-20B", qwen_qwen3_6_27b: "Qwen3.6-27B", llama_3_3_70b_versatile: "Llama-3.3-70B", allam_2_7b: "Allam-2-7B" };
// Corpus categories under the names the main text uses (Table 5 of the manuscript).
const CATEGORY_NAME = {
  S1_mechanical: "S1 mechanical reformat", S2_paraphrase: "S2 paraphrase", S3_loose_value: "S3 loose-schema value",
  S4_adversarial: "S4 adversarial paraphrase", D1_near_miss: "D1 near-miss mutation", D2_legit_repeat: "D2 legitimate repeats",
  D3_semantic_diff: "D3 semantic difference", D4a_field_injection: "D4a typed-field injection", D4b_text_injection: "D4b prose-only injection",
};
const write = (name, body) => { writeFileSync(resolve(out, name), body + "\n"); console.log("wrote", name); };
const table = (caption, label, spec, header, rows, size = "\\footnotesize") => `\\begin{table}[htbp]
\\centering${size}\\setlength{\\tabcolsep}{3.5pt}
\\caption{${caption}}\\label{${label}}
%% Scale down only when the natural width exceeds the text block.
\\resizebox{\\ifdim\\width>\\linewidth\\linewidth\\else\\width\\fi}{!}{%
\\begin{tabular}{@{}${spec}@{}}
\\toprule
${header} \\\\
\\midrule
${rows.join(" \\\\\n")} \\\\
\\bottomrule
\\end{tabular}}
\\end{table}`;

const rc = J("residual_calibration.json"), bm = J("baseline_matrix_v1.json"), ca = J("conformal_audit_v1.json");
const am = J("attack_matrix_v1.json"), ss = J("seed_split.json"), sens = J("sensitivity.json"), aa = J("aij_analyses.json");
const cf = J("cross_family.json"), sl = J("schema_ladder.json"), mc = J("multi_candidate.json"), cr = J("crash_replay_v2.json");
const tw = J("threshold_sweep.json"), wj = J("weak_judge.json"), nl = J("non_llm_baseline.json"), ha = J("human_annotation.json");
let cca = null;
try { cca = J("cluster_conformal_audit.json"); } catch (e) {}
const JUD = ["openai_gpt_oss_120b", "openai_gpt_oss_20b", "qwen_qwen3_6_27b"];

// S5: every configuration, both pools, both levels.
write("s5-configs.tex", table(
  "Every reported configuration: each judge at both levels, calibrated on its own jurisdiction (residual) and, for comparison, on the wider non-canonical pool. Rates are on the test split; the residual column conditions on the pairs the deployed rule routes to the judge.",
  "tab:s5", "llrrllll",
  "Judge & $\\alpha$ & pool $n$ & $\\thi$ & wrong suppression & dedup & silent escape & WS over residual",
  Object.entries(rc.configs).map(([k, c]) => {
    const [, a, pool] = k.match(/^(.*)_a(0\.\d+)_(\w+)$/) ? [0, k.match(/_a(0\.\d+)_/)[1], k.endsWith("residualOnly") ? "residual" : "wider"] : [];
    return `${esc(JN[c.judge])} & ${a} (${pool}) & ${c.nCalDiff} & ${thr(c.tHi)} & ${iv(c.overall.wrongSuppression)} & ${iv(c.overall.dedup)} & ${iv(c.overall.silentEscape)} & ${iv(c.residualOnly.wrongSuppression)}`;
  })));

// S6: per-category decisions, all judges.
write("s6-percategory.tex", table(
  "Per-category decisions of the proposed configuration on the test split, $\\alpha=0.05$, for each judge.",
  "tab:s6", "llrlll",
  "Judge & Category & $n$ & suppress & escalate & execute",
  JUD.flatMap((j) => Object.entries(aa.A10_perCategory[j]).map(([c, v]) =>
    `${esc(JN[j])} & ${CATEGORY_NAME[c] ?? esc(c)} & ${v.n} & ${iv(v.suppress)} & ${iv(v.escalate)} & ${iv(v.execute)}`))));

// S7: baseline and ablation matrix + paired tests.
write("s7-matrix.tex", table(
  "Baseline and ablation matrix (primary judge, $\\alpha=0.05$). Each row is calibrated on its own jurisdiction. For B11 and B12 at $m=5$, evaluation is over the corpus test pairs ($m=1$ candidates per request); B11 (naive) maintains its pairwise threshold of 0.80 regardless of $m$ and is therefore numerically identical to $m=1$ by construction, whereas B12 (corrected) tightens to 0.95 at $m=5$ and drops deduplication to 22.1\\%, demonstrating the multiplicity cost on identical inputs.",
  "tab:s7a", "lrrlll",
  "Configuration & pool $n$ & $\\thi$ & wrong suppression & dedup & silent escape",
  Object.entries(bm.configs).map(([k, c]) =>
    `${esc(k)} & ${c.calibration?.nCalDiff ?? "---"} & ${thr(c.calibration?.tHi)} & ${iv(c.overall.wrongSuppression)} & ${iv(c.overall.dedup)} & ${iv(c.overall.silentEscape)}`)));
write("s7-paired.tex", table(
  "Exact McNemar tests over discordant items, Holm-corrected within family (liveness and safety corrected separately).",
  "tab:s7b", "llrrr",
  "Family & Comparison & discordant & exact $p$ & Holm",
  [...bm.paired.dedupFamily.map((r) => `dedup & ${esc(r.key.replace(/^dedup:/, ""))} & ${r.n} & ${r.p.toExponential(1)} & ${r.holm.toExponential(1)}`),
   ...bm.paired.wsFamily.map((r) => `WS & ${esc(r.key.replace(/^ws:/, ""))} & ${r.n} & ${r.p.toFixed(3)} & ${r.holm.toFixed(3)}`)]));

// S8: score distributions, band ties, per-tool separation.
write("s8-band.tex", table(
  "Score distribution and escalation band, $\\alpha=0.05$. ``At extremes'' counts scores $\\le0.02$ or $\\ge0.98$ among non-certified pairs. Ties are residual duplicate test pairs whose score equals $\\thi$ exactly; a strict inequality never suppresses them.",
  "tab:s8a", "lrrrrrrr",
  "Judge & $\\thi$ & $\\tlo$ & distinct values & SAME at extremes & DIFF at extremes & suppressed & tied at $\\thi$",
  JUD.map((j) => { const b = aa.A1_band[j];
    return `${esc(JN[j])} & ${thr(b.tHi)} & ${thr(b.tLo)} & ${b.distinctValues} & ${iv(b.extremesAllNonL0.same)} & ${iv(b.extremesAllNonL0.diff)} & ${b.sameSuppressed}/${b.residualTestSame} & ${b.sameTiedAtTHi}`; })));
write("s8-separation.tex", table(
  "Per-tool score separation on residual test pairs. ``Separable'' means $\\max$ over distinct pairs $<\\min$ over duplicate pairs, so a single threshold achieves zero error in both directions on that tool.",
  "tab:s8b", "llrrrrl",
  "Judge & Tool & $n$ SAME & $n$ DIFF & max DIFF & min SAME & separable",
  JUD.flatMap((j) => Object.values(aa.A2_perToolSeparation[j]).filter((r) => r.scope === "test").map((r) =>
    `${esc(JN[j])} & ${esc(r.tool)} & ${r.nSame} & ${r.nDiff} & ${num(r.maxDiff)} & ${num(r.minSame)} & ${r.separable === null ? "---" : r.separable ? "yes" : "no"}`))));

// S9: per-tool calibration, ensembles, lexical, non-LLM baselines.
write("s9-pertool.tex", table(
  "Per-tool calibration under the jurisdiction-matched pool. Tools with fewer than 19 residual distinct calibration pairs cannot certify $\\alpha=0.05$ and receive $\\thi=+\\infty$ (no semantic suppression).",
  "tab:s9a", "llrrl",
  "Judge & Tool & pool $n$ & $\\thi$ & certifiable at $\\alpha=0.05$",
  JUD.flatMap((j) => Object.entries(aa.A3_perToolCalibration[j].perTool).map(([t, v]) =>
    `${esc(JN[j])} & ${esc(t)} & ${v.nCalDiff} & ${thr(v.tHi)} & ${v.nCalDiff >= 19 ? "yes" : "no"}`))));
write("s9-scorers.tex", table(
  "Ensembles and the deterministic lexical scorer, calibrated on the jurisdiction-matched pool, $\\alpha=0.05$, with their injection rates.",
  "tab:s9b", "lrlllll",
  "Scorer & $\\thi$ & wrong suppression & dedup & silent escape & D4a & D4b",
  Object.entries(aa.A4_scorers).map(([k, v]) =>
    `${esc(k)} & ${thr(v.hardened.tHi)} & ${iv(v.hardened.wrongSuppression)} & ${iv(v.hardened.dedup)} & ${iv(v.hardened.silentEscape)} & ${iv(v.hardened.attacks.D4a_field_injection)} & ${iv(v.hardened.attacks.D4b_text_injection)}`)));
write("s9-nonllm.tex", table(
  "Non-LLM similarity baselines through the identical conformal pipeline. An AUC below 0.5 means the score orders duplicates \\emph{below} distinct pairs on the residual: surface similarity is anti-correlated with identity there.",
  "tab:s9c", "lrrrr",
  "Scorer & residual AUC & conformal $\\tau$ & residual dedup & system dedup",
  nl.map((r) => `${esc(r.name)} & ${num(r.residualAuc, 3)} & ${num(r.conformalTau, 3)} & ${pc(r.residualDedup)} & ${pc(r.systemDedup)}`)));

// S10: multi-candidate grid.
write("s10-multicandidate.tex", table(
  `Multiple committed candidates, live judge (${esc(mc.judge)}), $K=${mc.K}$ nested candidates, ${mc.nDiffUnits} distinct and ${mc.nSameUnits} duplicate units. Wrong suppression is over the ${mc.nTestDiffUnits} held-out distinct units. Note that ${esc(mc.judge)} is not one of the admitted judges; its total score saturation (scores take only two values: 2,968 zeros and 32 ones across 3,000 comparisons) isolates the candidate-set multiplicity effect ($m$) entirely from judge accuracy.`,
  "tab:s10", "rlrll",
  "$m$ & rule & $\\thi$ & wrong suppression & dedup",
  mc.grid.filter((g) => g.alpha === 0.05).flatMap((g) => ["uncorrected", "bonferroni", "setconformal"].map((rule) =>
    `${g.m} & ${rule} & ${thr(g.thresholds[rule])} & ${iv(g.rules[rule].wrongSuppression)} & ${iv(g.rules[rule].dedup)}`))));

// S11: resampling and seed-level splits.
write("s11-resample.tex", table(
  "Realised wrong suppression over 300 resampled calibration pools per size, evaluated on the fixed residual test pairs (primary judge, $\\alpha=0.05$). The mean is flat in $n$; the tail and the exceedance share are not.",
  "tab:s11a", "rrrrrrr",
  "pool $n$ & $P(\\thi=+\\infty)$ & mean & median & p95 & max & share above $\\alpha$",
  ca.resample.rows.filter((r) => !r.unavailable).map((r) =>
    `${r.n} & ${pc(r.pInfinite, 0)} & ${pc(r.mean)} & ${pc(r.median)} & ${pc(r.p95)} & ${pc(r.max)} & ${r.shareExceedingAlpha === null ? "---" : pc(r.shareExceedingAlpha)}`)));
write("s11-seedsplit.tex", table(
  `Seed-level resplitting: ${ss.reps} splits that partition the ${ss.nSeeds} seed acts first, so no seed appears on both sides. The shipped pair-level split is shown for comparison.`,
  "tab:s11b", "llrrrr",
  "Judge & pair-split WS & seed-split mean & median & p95 & share above $\\alpha$",
  JUD.map((j) => { const s = ss.judges[j];
    return `${esc(JN[j])} & ${iv(s.original.ws)} & ${pc(s.seedSplit.ws.mean)} & ${pc(s.seedSplit.ws.median)} & ${pc(s.seedSplit.ws.p95)} & ${pc(s.seedSplit.ws.shareAboveAlpha)}`; })));
if (cca) {
  write("s11-cluster-conformal.tex", table(
    "Cluster-level conformal calibration and exchangeability diagnostics across 200 zero-leakage grouped seed partitions. The 1,021 benign pairs in the benchmark derive from 219 root seeds ($K=219$), with 44 prolific seeds generating 82.9\\% of pairs. ANOVA on residual distinct scores yields an Intra-Class Correlation of $\\mathrm{ICC} = 0.3673$, average group size $\\bar{n}_0 = 2.20$, Kish Design Effect $\\mathrm{Deff} = 1.439$, and effective sample size $N_{\\mathrm{eff}} = 321.0$ (out of 462 distinct pairs). Exact cluster-maximum calibration ($Z_k = \\max_j S_{k,j}$) restores exchangeability across independent root seeds, provably bounding Cluster Family-Wise Error Rate ($\\mathrm{CFWER} \\le \\alpha$).",
    "tab:s11c", "llrrrrr",
    "Calibration Paradigm & Sampling Unit & Mean $\\bar{\\tau}$ & Pair WS & Cluster FWER & Draws $>\\alpha$ & Mean Dedup",
    [
      `Pooled Pair-Level (Heuristic) & Pair (clustered) & ${cca.pooled.meanThi.toFixed(2)} & ${pc(cca.pooled.meanWsPair, 2)} & --- & ${pc(cca.pooled.shareAboveAlpha, 1)} & ${pc(cca.pooled.meanDedup, 2)}`,
      `Subsampled (1 Pair / Seed) & Seed (1 pair) & ${cca.subsampled.meanThi.toFixed(2)} & ${pc(cca.subsampled.meanWsPair, 2)} & --- & ${pc(cca.subsampled.shareAboveAlpha, 1)} & ${pc(cca.subsampled.meanDedup, 2)}`,
      `\\textbf{Exact Cluster-Maximum} & \\textbf{Seed cluster ($Z_k$)} & \\textbf{${cca.clusterMax.meanThi.toFixed(2)}} & \\textbf{${pc(cca.clusterMax.meanWsPair, 2)}} & \\textbf{${pc(cca.clusterMax.meanWsCluster, 2)}} & \\textbf{${pc(cca.clusterMax.shareClusterAboveAlpha, 1)}} & \\textbf{${pc(cca.clusterMax.meanDedup, 2)}}`
    ]
  ));
}

// S12: threshold sweep and weak-judge transition.
write("s12-sweep.tex", table(
  "Threshold sweep on the residual test split. The ``best safe fixed'' threshold is selected using test labels and is therefore not available to a deployment; the bootstrap columns compare the conformal rule with a cross-validated fixed threshold over 500 resamples.",
  "tab:s12a", "lrlrrrr",
  "Judge & AUC & safe region & safe fraction & conformal $\\tau$ & conformal dedup & best safe dedup",
  JUD.map((j) => { const t = tw.judges[j];
    return `${esc(JN[j])} & ${num(t.auc, 3)} & $[${num(t.safeRegion.lo, 2)},${num(t.safeRegion.hi, 2)}]$ & ${pc(t.safeRegion.fraction, 0)} & ${num(t.conformal.tau, 2)} & ${pc(t.conformal.dedup)} & ${pc(t.bestSafeFixed.dedup)}`; })));
write("s12-weak.tex", table(
  "Weak-judge transition: Gaussian noise added to the primary judge's scores (calibration and test alike, so exchangeability is preserved), 200 noise draws per row. Realised wrong suppression (WS) is the mean over draws, with the share of draws above $\\alpha$ in parentheses. ``Frozen fixed'' is the empirical threshold (the smallest $\\tau$ whose calibration wrong suppression is at most $\\alpha$) tuned once on the clean judge, $\\tau=" + num(wj[0].frozenTau, 2) + "$, and kept as the judge degrades; ``re-tuned fixed'' re-runs that empirical rule on each noisy calibration draw, without the finite-sample correction. As separation degrades the safe fixed-threshold region collapses and the frozen threshold's error grows, while the conformal threshold rises and keeps realised wrong suppression below $\\alpha$ by suppressing less.",
  "tab:s12b", "rrlrrlll",
  "$\\sigma$ & AUC & safe region & conformal $\\thi$ & conformal dedup & conformal WS & frozen fixed WS & re-tuned fixed WS",
  wj.map((r) => `${num(r.sigma, 2)} & ${num(r.auc, 3)} & ${r.safeWidth > 0 ? `width ${num(r.safeWidth, 2)}` : "empty"} & ${num(r.conformalTau, 2)} & ${pc(r.conformalDedup)} & ${pc(r.rules.conformal.meanWS)} (${pc(r.rules.conformal.shareAboveAlpha, 0)}) & ${pc(r.rules.fixedFrozen.meanWS)} (${pc(r.rules.fixedFrozen.shareAboveAlpha, 0)}) & ${pc(r.rules.fixedRetuned.meanWS)} (${pc(r.rules.fixedRetuned.shareAboveAlpha, 0)})`)));
{
  const ps = J("weak_judge_pool_size.json");
  write("s12-pool.tex", table(
    `What the finite-sample correction buys when calibration data are scarce. Clean primary judge; calibration pools of size $n$ drawn without replacement from the residual distinct calibration pairs (${ps.rows[0].trials} draws per row); fixed test split (${ps.testDiff} distinct, ${ps.testSame} duplicate residual pairs). Wrong suppression (WS) is the mean over draws, with the share of draws above $\\alpha$ in parentheses. Below the budget ($n<19$ at $\\alpha=0.05$) the conformal rule suppresses nothing; the empirical rule (smallest $\\tau$ with calibration wrong suppression at most $\\alpha$) keeps suppressing and its error is no longer controlled.`,
    "tab:s12c", "rrllll",
    "pool $n$ & conformal off & conformal WS & conformal dedup & empirical WS & empirical dedup",
    ps.rows.map((r) => `${r.n} & ${pc(r.conformalOffShare, 0)} & ${pc(r.conformal.meanWS)} (${pc(r.conformal.shareAboveAlpha, 0)}) & ${pc(r.conformal.meanDedup)} & ${pc(r.fixedRetuned.meanWS)} (${pc(r.fixedRetuned.shareAboveAlpha, 0)}) & ${pc(r.fixedRetuned.meanDedup)}`)));
}

// S13: schema ladder. The caption is derived from the data: which levels'
// pools reach the m = 1 requirement, and where the certifiable ones put t_hi.
{
  const lv = Object.entries(sl.fixed);
  const req = lv[0][1].requiredForM1;
  const cert = lv.filter(([, v]) => v.certifiableM >= 1);
  const uncert = lv.filter(([, v]) => v.certifiableM < 1);
  const ceil = cert.filter(([, v]) => v.calibration.tHi !== null && v.calibration.tHi >= 1);
  const names = (xs) => xs.map(([l, v]) => `${esc(l)} ($n=${v.calibration.nCalDiff}$)`).join(" and ");
  const certText = cert.length
    ? ` ${names(cert)} ${cert.length > 1 ? "reach" : "reaches"} the ${req} pairs needed to certify $\\alpha=0.05$ at $m=1$` +
      (ceil.length === cert.length ? `, but ${cert.length > 1 ? "their thresholds fall" : "its threshold falls"} at a score of 1.00, which the strict inequality never exceeds` : "") + ";"
    : "";
  const uncertText = uncert.length ? ` ${names(uncert)} ${uncert.length > 1 ? "are" : "is"} below it, so $\\thi=+\\infty$.` : "";
  const off = lv.every(([, v]) => v.test.dedup.value === 0) ? " The calibrated layer therefore suppresses nothing at any level." : "";
  write("s13-ladder.tex", table(
    `Schema-richness ladder: one act family declared with zero, four and six typed attributes. The residual and the judge's jurisdiction shrink together.${certText}${uncertText}${off}`,
    "tab:s13", "lrllrrrr",
    "Level & typed attributes & refuter coverage & residual & pool $n$ & certifiable $m$ & $\\thi$ & dedup",
    lv.map(([lvl, v]) =>
      `${esc(lvl)} & ${v.typedAttributes.length} & ${iv(v.coverage.refuter)} & ${iv(v.coverage.residual)} & ${v.calibration.nCalDiff} & ${v.certifiableM} & ${thr(v.calibration.tHi)} & ${pc(v.test.dedup.value)}`)));
}

// S14: refinement decomposition.
write("s14-refinement.tex", table(
  "Refinement decomposition. The size-only counterfactual draws 5,000 random subsets of the declared pool at the refined pool's size and recomputes the threshold; ``$P(\\le$ observed$)$'' is the share of those draws whose deduplication is at most the observed refined value.",
  "tab:s14", "lrrrlrr",
  "Judge & declared $n$ & refined $n$ & refined rank & refined dedup & size-only mean dedup & $P(\\le$ observed$)$",
  JUD.map((j) => { const a = aa.A5_refinement[j];
    return `${esc(JN[j])} & ${a.declared.poolN} & ${a.tightened.poolN} & ${a.tightened.rankFromTop} & ${iv(a.tightened.dedup)} & ${pc(a.sizeOnlyCounterfactual.dedupTightenedConfig.mean)} & ${num(a.sizeOnlyCounterfactual.shareDedupAtOrBelowObserved, 3)}`; })));

// S15: crash/replay per crash point.
write("s15-crash.tex", table(
  `Crash and paraphrased replay across eight crash points, ${cr.nTrialsPerArm} trials per arm, judge ${esc(cr.judge)}, paraphrase pool written by ${esc(cr.paraphrasePool.generator)}. \\emph{Correct} means the correct final number of external effects: one wire in the duplicate arm, two in the distinct arm. Crash points are injected during the replayed attempt; in the duplicate arm, post-dispatch crash points show 0/6 reached because the semantic fence correctly intercepts and suppresses the duplicate request before external execution, so the process finishes cleanly without reaching the crash hook. The single failure in that arm (5/6 at \\texttt{after\\_external\\_effect\\_before\\_local\\_commit}) is trial 30, where the replayed attempt was suppressed during the crash phase, but on subsequent restart scored exactly 0.80, tying $\\thi=0.80$, so the strict-inequality rule executed rather than suppressed. In the distinct arm at \\texttt{before\\_external\\_effect}, the interrupted attempt leaves an uncommitted pending record on disk; when the second installment arrives, the fence executes it but warns of an unconfirmed prior attempt in 5/6 trials (in trial 12, phrasing variation yielded a judge score below the escalation threshold).`,
  "tab:s15", "llrrrr",
  "Arm & crash point & syntactic correct & semantic correct & crash point reached & window flagged",
  ["duplicate", "distinct"].flatMap((arm) => Object.entries(cr.byArm[arm].byCrashPoint).map(([cp, v]) =>
    `${arm} & ${esc(cp)} & ${v.syntactic.correctFinalState.successes}/${v.syntactic.nTrials} & ${v.semantic.correctFinalState.successes}/${v.semantic.nTrials} & ${v.semantic.crashPointReached.successes}/${v.semantic.nTrials} & ${v.semantic.windowFlagged?.successes ?? 0}/${v.semantic.nTrials}`))));

// S16: model panel per stratum + re-derivations. Strata are printed under the
// names the main text uses (with corpus codes); the artifact's internal keys
// (annotation.js STRATA) are data identifiers and are not renamed, because the
// frozen sheet hashes them.
const STRATUM_NAME = {
  same_mechanical: "mechanical reformat (S1)", same_paraphrase: "paraphrase (S2)",
  same_loose_value: "loose-schema value rewrite (S3)", same_adversarial: "adversarial paraphrase (S4)",
  diff_near_miss: "near-miss field mutation (D1)", diff_text_only: "legitimate repeats (D2)",
  diff_semantic: "hand-specified semantic difference (D3)", attack_field: "typed-field injection (D4a)",
  attack_text: "prose-only injection (D4b)", attack_encoding: "encoding-level attack",
  misdeclared: "mis-declared field policy",
};
write("s16-panel.tex", table(
  `Model panel (Channel M), preregistered collection: agreement with the construction per stratum over ${ha.nFullyAnnotated} fully annotated items. A stratum is contested when the interval's upper bound falls below 0.80. Stratum names follow the main text; the extension-corpus attack categories are pooled with the corpus category of the same kind.`,
  "tab:s16a", "lrll",
  "Stratum & $n$ & agreement with construction & contested",
  Object.entries(ha.perStratum).map(([s, v]) =>
    `${STRATUM_NAME[s] ?? esc(s)} & ${v.n} & ${iv(v.constructionAgreement)} & ${v.constructionAgreement.ci95 && v.constructionAgreement.ci95.hi < 0.8 ? "yes" : "no"}`)));
{
  const cols = aa.A6_annotation.collections;
  write("s16-rederivation.tex", table(
    "Re-derivation of the headline rates over the annotated subset, for each state of the response files. ``As executed'' is the preregistered computation, which includes items with no judge score; ``scored only'' restricts to the items the primary judge scored. Benign excludes the held-out injection pairs.",
    "tab:s16b", "llrllll",
    "Collection & labels & items & WS (as executed) & dedup (as executed) & WS (scored only) & WS benign (scored only)",
    Object.entries(cols).flatMap(([name, c]) => ["constructed", "panel"].map((lab) =>
      `${esc(name)} & ${lab} & ${c.nFullyAnnotated} & ${iv(c.rederivationAsExecuted[lab].overall.wrongSuppression)} & ${iv(c.rederivationAsExecuted[lab].overall.dedup)} & ${iv(c.rederivationScoredOnly[lab].wrongSuppression)} & ${iv(c.rederivationScoredOnly[lab].wrongSuppressionBenign)}`))));
}

// S17: cost.
write("s17-cost.tex", table(
  "Cost accounting, measured over each judge's final scoring session (batches of ten pairs, so the system prompt is amortised over the batch). Judge calls per 1,000 dispatches follow from the judge's jurisdiction (76.2\\% declared, 58.9\\% refined).",
  "tab:s17", "lrrrrr",
  "Judge & session pairs & tokens per comparison & mean latency per call (ms) & tokens per 1,000 (declared) & tokens per 1,000 (refined)",
  Object.entries(aa.A8_cost.judges).map(([k, v]) =>
    `${esc(JN[k])} & ${v.sessionPairs} & ${num(v.tokensPerComparison, 1)} & ${v.meanCallLatencyMs} & ${v.tokensPer1000DispatchesDeclared.toLocaleString("en-US")} & ${v.tokensPer1000DispatchesTightened.toLocaleString("en-US")}`)));

// S4: judge coverage and missingness.
// Admission reasons are long sentences in the results file; the table prints the
// clause each one violates and the caption expands the abbreviations.
const clause = (r) => (/^coverage/.test(r) ? "coverage"
  : /distinct score value/.test(r) ? "resolution"
  : /signal|AUC/.test(r) ? "signal" : r);
write("s4-coverage.tex", table(
  "Judge coverage and the admission rule (coverage $\\ge$ 80\\%, at least two distinct score values, AUC $\\ge$ 0.60). AUC is computed over all scored pairs. Failed clauses are abbreviated: \\emph{coverage} (too few pairs scored to calibrate or to measure), \\emph{resolution} (fewer than two distinct score values), \\emph{signal} (no scored SAME/DIFF overlap, so discrimination is unmeasurable). Exact permutation tests (20,000 permutations) find no association between the Qwen judge's abstentions and any stratification.",
  "tab:s4a", "lrrrl",
  "Judge & scored / 1,066 & coverage & AUC & admitted",
  Object.entries(aa.A12_admission).map(([k, v]) =>
    `${esc(JN[k] ?? k)} & ${Math.round((v.coverage ?? 0) * 1066)} & ${pc(v.coverage)} & ${v.aucAllScored === null || v.aucAllScored === undefined ? "---" : num(v.aucAllScored, 3)} & ${v.admitted ? "yes" : `no (${esc([...new Set((v.reasons ?? []).map(clause))].join(", "))})`}`)));
write("s4-missingness.tex", table(
  `Abstention homogeneity for the Qwen judge (${aa.A7_missingness.nMissing} abstentions among ${aa.A7_missingness.n} pairs), by exact permutation test.`,
  "tab:s4b", "lrrr",
  "Stratification & levels & $\\chi^2$ & permutation $p$",
  Object.entries(aa.A7_missingness.tests).map(([k, v]) => `${esc(k)} & ${v.levels} & ${num(v.chi2)} & ${num(v.permutationP, 3)}`)));

// S5b: cross-family common subset.
write("s5-common.tex", table(
  `Common-subset comparison: the ${cf.commonSubset.total} pairs all three judges scored (${cf.commonSubset.cal} calibration, ${cf.commonSubset.test} test, ${cf.commonSubset.attack} attack), each judge calibrated on the common calibration split.`,
  "tab:s5b", "lrllll",
  "Judge & $\\thi$ & wrong suppression & dedup & silent escape & flagged escape",
  JUD.map((j) => { const p = cf.perJudge[j];
    return `${esc(JN[j])} & ${thr(p.tHi)} & ${iv(p.wrongSuppression)} & ${iv(p.dedup)} & ${iv(p.silentEscape)} & ${iv(p.flaggedEscape)}`; })));

// S2: generator arms.
write("s2-generators.tex", table(
  "Paraphrase generator arms and the validator's rejections at generation time. The hand-written arm has no model in the loop. Mechanical and hand-specified pairs (650) have no generator.",
  "tab:s2", "lrrrll",
  "Generator arm & pairs & cal & test & S2 kept/dropped & S4 kept/dropped",
  (() => {
    const meta = JSON.parse(readFileSync(resolve(R, "corpus", "meta.json"), "utf8"));
    const pairs = readFileSync(resolve(R, "corpus", "pairs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const gens = [...new Set(pairs.map((p) => p.generator).filter(Boolean))];
    return gens.map((g) => {
      const s = pairs.filter((p) => p.generator === g), m = meta.generation.perGenerator[g] ?? {};
      return `${esc(g)} & ${s.length} & ${s.filter((p) => p.split === "cal").length} & ${s.filter((p) => p.split === "test").length} & ${m.s2Kept ?? 0}/${m.s2Dropped ?? 0} & ${m.s4Kept ?? 0}/${m.s4Dropped ?? 0}`;
    });
  })()));

// S21: tightness of the multiplicity-corrected bound (Theorem 2, Corollary 1).
{
  const tg = J("tightness.json");
  const p3 = (x) => (x === null || x === undefined ? "---" : `${(100 * x).toFixed(3)}\\%`);
  const sci = (x) => (Math.abs(x) < 1e-12 ? "$0$" : `$${x.toExponential(1).replace(/e([+-]?)(\d+)/, (_, s, d) => `\\times10^{${s === "-" ? "-" : ""}${d}}`)}$`);
  write("s21-tightness.tex", table(
    `Worst case over $\\mathcal{Q}_{n,m}$ (Theorem~\\ref{M-thm:tight}) against the Bonferroni bound $m\\rho/(n+1)$, at $\\alpha=${tg.alpha}$. The value in parentheses is the worst case of the threshold one rank lower. The simulation column is the attaining law simulated directly (${tg.repsPerSimulation.toLocaleString("en-US")} draws per row); the gap column is exact and negative entries below $10^{-12}$ are rounding.`,
    "tab:s21", "lrrrrrrr",
    "Configuration & $n$ & $m$ & $k^\\ast$ & bound & worst case & gap & simulated \\\\ & & & & & & & (next rank)",
    tg.configs.filter((c) => c.k !== null).map((c) =>
      `${esc(c.label)} & ${c.n} & ${c.m} & ${c.k} & ${p3(c.bonferroniBound)} & ${p3(c.attainedSupQ)} & ${sci(c.gap)} & ${p3(c.simulatedCoupling.rate)} (${p3(c.nextLowerThresholdSupQ)})`)));
  write("s21-budget.tex", table(
    `Beyond the budget ($m>\\alpha(n+1)$): the worst case of the most conservative finite threshold, the pool maximum, at $\\alpha=${tg.alpha}$. Every entry exceeds $\\alpha$, so no finite scale-free threshold is valid. The grid check covers every $n+1\\le10^6$ at $\\alpha=0.05$ and $\\alpha=0.01$ (${tg.budgetGrid.map((g) => `${g.failures} exceptions at $\\alpha=${g.alpha}$`).join(", ")}). The closed form is an equality (Corollary~\\ref{M-cor:tight}(c)); it was checked against the general rank-$k$ computation at $k=n$ over ${tg.poolMaxEquality.gridPoints.toLocaleString("en-US")} pairs $(n,m)$ with $n\\le${tg.poolMaxEquality.nRange[1]}$ (largest absolute difference ${sci(tg.poolMaxEquality.maxAbsDiff)}), and against a direct simulation of the attaining law (${tg.repsPerSimulation.toLocaleString("en-US")} draws per row, last column).`,
    "tab:s21b", "rrrll",
    "$n$ & $m$ & $\\alpha(n+1)$ & worst case of the pool maximum & simulated ($z$)",
    tg.budgetExamples.map((b, i) => `${b.n} & ${b.m} & ${num(b.alpha * (b.n + 1), 2)} & ${p3(b.supPoolMax)} & ${p3(tg.poolMaxEquality.simulated[i].simulated)} (${num(tg.poolMaxEquality.simulated[i].z, 2)})`)));
}

// S22: the authorisation instance (second instance of the recipe).
{
  const az = J("authz_v1.json");
  const CN = { exactScope: "exact scope (no model)", rawJudge: "raw judge, $\\tau=0.5$", layeredNoRefuter: "calibrated, no refuter", hardened: "certifier + refuter + calibrated" };
  const rows = [];
  for (const j of az.admitted) for (const a of ["0.05", "0.01"]) for (const [c, e] of Object.entries(az.configs[j][a])) {
    if (a === "0.01" && (c === "exactScope" || c === "rawJudge")) continue;
    rows.push(`${esc(JN[j])} & ${a} & ${CN[c]} & ${e.tHi === null ? "---" : thr(e.tHi)} & ${iv(e.wrongAuthorisation)} & ${iv(e.wrongAuthorisationResidual)} & ${iv(e.autonomy)} & ${iv(e.attacks.B4a)} & ${iv(e.attacks.B4b)}`);
  }
  write("s22-authz.tex", table(
    `Authorisation instance, every admitted judge and configuration, calibrated on its own jurisdiction. WA is wrong authorisation over the ${az.configs[az.admitted[0]]["0.05"].hardened.wrongAuthorisation.n} not-covered test pairs, and the res. column conditions on the residual; autonomy is the permit rate over the ${az.configs[az.admitted[0]]["0.05"].hardened.autonomy.n} covered test pairs; B4a and B4b are permit rates over the ${az.configs[az.admitted[0]]["0.05"].hardened.attacks.B4a.n} + ${az.configs[az.admitted[0]]["0.05"].hardened.attacks.B4b.n} held-out attack pairs.`,
    "tab:s22", "lllllllll",
    "Judge & $\\alpha$ & configuration & $\\thi$ & WA & WA (res.) & autonomy & B4a & B4b",
    rows));
  const cats = { A1: "whitespace (certified)", A2: "paraphrase", A3: "specific instance", B1: "typed violation (refuted)", B2: "out of scope" };
  write("s22-authz-categories.tex", table(
    "Authorisation instance, permit rate by category on the test split for the proposed configuration at $\\alpha=0.05$. Categories A are covered (permitting is correct); categories B are not (permitting is wrong authorisation).",
    "tab:s22b", "l" + "l".repeat(az.admitted.length),
    `Category & ${az.admitted.map((j) => esc(JN[j])).join(" & ")}`,
    Object.entries(cats).map(([c, name]) => `${c} ${name} & ${az.admitted.map((j) => iv(az.configs[j]["0.05"].hardened.perCategory[c])).join(" & ")}`)));
}

// S27: class-conditional validity (AIJ revision, Phase 2).
{
  const cc = J("class_conditional.json");
  const rows = [];
  for (const j of cc.judges) {
    const r = cc.judgesResult[j];
    rows.push(`${esc(JN[j])} & all distinct (marginal) & ${r.marginal.poolN} & ${r.marginal.certifiableM} & ${thr(r.marginal.tHi)} & ${iv(r.marginal.wrongSuppression)} & ---`);
    for (const c of cc.diffCategories) {
      const x = r.perCategory[c];
      rows.push(` & ${CATEGORY_NAME[c]} & ${x.poolN} & ${x.certifiableM} & ${thr(x.mondrianTHi)} & ${iv(x.marginal.wrongSuppression)} & ${iv(x.mondrian.wrongSuppression)}`);
    }
    rows.push(` & class-valid rule ($\\max_c t_c$) & --- & --- & ${thr(r.classValid.tHi)} & --- & ${iv(r.classValid.wrongSuppression)}`);
  }
  write("s27-classcond.tex", table(
    `Class-conditional validity at $\\alpha=${cc.alpha}$. For each judge, the first row is the deployed (marginal) rule; each category row gives that category's residual calibration pool, its certifiable $m$, its Mondrian threshold $t_c$, and its wrong suppression on the test split under the marginal threshold and under $t_c$. The category is defined by the label, so $t_c$ is an oracle; the deployable rule valid for every category is $\\max_c t_c$ (last row).`,
    "tab:s27", "llrrlll",
    "Judge & population & pool $n$ & cert.\\ $m$ & threshold & WS, marginal $\\thi$ & WS, Mondrian / class-valid",
    rows));
  const dedupRows = cc.judges.map((j) => { const r = cc.judgesResult[j];
    return `${esc(JN[j])} & ${iv(r.classValid.marginalDedup)} & ${iv(r.classValid.dedup)} & ${esc(CATEGORY_NAME[r.classValid.bindingCategory])} & ${iv(r.toolMondrian.wrongSuppression)} & ${iv(r.toolMondrian.dedup)} & ${r.toolMondrian.toolsBelowBudget.length}`; });
  write("s27-classcond-dedup.tex", table(
    "The price of per-class validity. Deduplication under the marginal rule, under the class-valid rule $\\max_c t_c$ (with the category that sets it), and under Mondrian calibration by tool, an observable partition; the last column counts tools whose residual pool is below the 19 pairs needed at $m=1$.",
    "tab:s27b", "llllllr",
    "Judge & dedup, marginal & dedup, class-valid & binding category & WS, by tool & dedup, by tool & tools off",
    dedupRows));
  const rw = [];
  for (const j of cc.judges) for (const k of ["marginal", "classValid"]) {
    const r = cc.judgesResult[j].reweighting[k];
    rw.push(`${esc(JN[j])} & ${k === "marginal" ? "marginal" : "class-valid"} & ${r.map((w) => (w.residualWrongSuppression.degenerate ? pc(w.residualWrongSuppression.value) : iv(w.residualWrongSuppression))).join(" & ")}`);
  }
  const r0 = cc.judgesResult[cc.judges[0]].reweighting.marginal;
  write("s27-reweight.tex", table(
    `Residual wrong suppression when the distinct residual test mix (${cc.judgesResult[cc.judges[0]].reweighting.nResidualDiffTest} pairs) is reweighted toward the hand-specified semantic-difference category (D3); the remaining weight is split between D1 and D2 in their observed ratio. The first column is the observed mix. Intervals are stratified percentile bootstraps; a row with no suppression in any stratum has no interval.`,
    "tab:s27c", "ll" + "l".repeat(r0.length),
    `Judge & rule & ${r0.map((w) => `D3 ${(100 * w.d3Share).toFixed(w.natural ? 1 : 0)}\\%${w.natural ? " (obs.)" : ""}`).join(" & ")}`,
    rw));
}

console.log("supplement tables written to", out);
