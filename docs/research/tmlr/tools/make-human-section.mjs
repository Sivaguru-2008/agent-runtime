#!/usr/bin/env node
/**
 * Appendix section for the Channel T human label study, generated from
 * research/effect-identity/results/human_annotation_tmlr.json
 * (src/experiments/humanStudyTmlr.js --analyse). Writes generated/human.tex.
 *
 * Until that file exists with status COMPLETE and channel H, the section is
 * empty and the manuscript keeps saying that no human labels were collected
 * (check-claims.mjs enforces both directions). Every number below is read from
 * the results file; nothing is typed.
 *
 *   node docs/research/tmlr/tools/make-human-section.mjs [--results <path>]
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const i = process.argv.indexOf("--results");
// --results or HUMAN_RESULTS (a dry run's file); otherwise the artifact's.
const path = i > 0 ? resolve(process.cwd(), process.argv[i + 1])
  : process.env.HUMAN_RESULTS ? resolve(process.env.HUMAN_RESULTS)
  : resolve(here, "..", "..", "..", "research", "effect-identity", "results", "human_annotation_tmlr.json");
const out = resolve(here, "generated", "human.tex");

const r = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
if (!r || r.status !== "COMPLETE" || r.channel !== "H" || r.study !== "tmlr") {
  writeFileSync(out, `%% Channel T human label study: ${r ? `status ${r.status}` : "not collected"}; no appendix section.\n`);
  console.log(`human section: ${r ? r.status : "not collected"} (empty)`);
  process.exit(0);
}

const pc = (x) => `${(100 * x).toFixed(1)}\\%`;
const iv = (x) => `${pc(x.value)}~[${(100 * x.ci95.lo).toFixed(1)}--${(100 * x.ci95.hi).toFixed(1)}]`;
const f3 = (x) => (x == null ? "---" : x.toFixed(3));
const tt = (s) => `\\texttt{${s.replace(/_/g, "\\_")}}`;
const NAMES = { S1_mechanical: "S1 mechanical", S2_paraphrase: "S2 paraphrase", S3_loose_value: "S3 loose value", S4_adversarial: "S4 adversarial",
  D1_near_miss: "D1 near miss", D2_legit_repeat: "D2 legitimate repeat", D3_semantic_diff: "D3 semantic difference", D4b_text_injection: "D4b prose injection" };
const words = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const w = (n) => words[n] ?? String(n);
const e = r.endpoints, d = r.decisions, sc = r.sampleComposition;

const rows = Object.entries(r.perCategory).map(([c, v]) =>
  `${NAMES[c] ?? c} & ${v.label} & ${v.n} & ${iv(v.constructionAgreement)} & ${iv(v.unsure)} & ${v.adjudicated} \\\\`).join("\n");
const dropped = r.catchTrials.dropped.length
  ? `${w(r.catchTrials.dropped.length).replace(/^./, (c) => c.toUpperCase())} annotator${r.catchTrials.dropped.length > 1 ? "s" : ""} failed a catch trial and ${r.catchTrials.dropped.length > 1 ? "were" : "was"} replaced (${r.catchTrials.dropped.map((x) => `${tt(x.annotator)}: ${x.failed.map((t) => `${t.item}, expected ${t.expect}, answered ${t.got ?? "nothing"}`).join("; ")}`).join("; ")}).`
  : "No annotator failed a catch trial.";
const flips = r.labelFlips.length
  ? `The panel relabelled ${w(r.labelFlips.length)} item${r.labelFlips.length > 1 ? "s" : ""}: ${r.labelFlips.map((x) => `${tt(x.pairId)} (${x.from}$\\to$${x.to}${x.fence ? `; the fence ${x.fence === "SUPPRESS" ? "suppresses" : "executes"} it` : ""})`).join(", ")}.`
  : "The panel relabelled no item.";
const primary = d.primaryTriggered
  ? `\\textbf{The preregistered primary rule fires:} under human labels the estimate exceeds $\\alpha=0.05$, so wrong suppression does not stay below $\\alpha$ under human labels.`
  : `The preregistered primary rule (the human-label estimate exceeding $\\alpha=0.05$) does not fire.`;
const contested = d.contested.length
  ? `Contested categories (agreement upper bound below 0.80): ${d.contested.map((c) => NAMES[c] ?? c).join(", ")}; the claims resting on them are demoted in Section~\\ref{sec:limitations}.`
  : "No category is contested (every agreement upper bound is at least 0.80).";

const tex = `\\section{Human labels on the test split}\\label{app:human}

A preregistered study (\\texttt{annotation/tmlr-study/PREREGISTRATION.md}, frozen ${r.freeze.frozenAt.slice(0, 10)} before any response) asked three annotators recruited on Prolific, and an adjudicator for items without a majority, to apply the definition of the same act to ${r.nItems} pairs: 25 from each test category and ${r.nAttack} prose-only injection pairs, plus three catch trials. Annotators saw one pair at a time, with the tool name and the two calls only, in an order and orientation randomised per person. ${dropped} An item's label is the majority of the three; ${r.needAdjudication.length} of ${r.nItems} (${iv(r.adjudicationRate)}) went to the adjudicator. Across the three annotators Fleiss' $\\kappa$ is ${f3(r.fleissKappa)} and Krippendorff's $\\alpha$ ${f3(r.krippendorffAlpha)}; ${iv(r.unsureRate)} of answers were UNSURE.

\\begin{table}[ht]
\\centering\\footnotesize\\setlength{\\tabcolsep}{4pt}
\\caption{Human labels against the constructed labels, per category (Wilson intervals). Adj.: items routed to the adjudicator.}\\label{tab:human}
\\begin{tabular}{@{}llrllr@{}}
\\toprule
Category & Constructed & $n$ & Agreement & UNSURE answers & Adj. \\\\
\\midrule
${rows}
\\bottomrule
\\end{tabular}
\\end{table}

Agreement with the construction is ${iv(r.constructionAgreement.sample)} on the 175 test pairs (${pc(r.constructionAgreement.sampleWeighted)} weighted to the test split's category sizes) and ${iv(r.constructionAgreement.attack)} on the injection pairs (Table~\\ref{tab:human}). ${contested} ${flips}

The primary endpoint re-estimates the deployed rule's residual wrong suppression on the test split under human labels, reweighting each sampled category to its test-split size; the fence's decisions are fixed, so only the labels change. Under human labels it is ${iv(e.residualWrongSuppression.human)}, against ${iv(e.residualWrongSuppression.constructed)} under constructed labels on the same sample (stratified bootstrap intervals) and ${pc(e.fullTestSplitUnderConstructedLabels.residualWrongSuppression.value)} on the full test split. ${primary} Whole-split wrong suppression is ${iv(e.wholeSplitWrongSuppression.human)} under human labels and deduplication ${iv(e.deduplication.human)} (${iv(e.deduplication.constructed)} under constructed labels). The sample holds ${w(sc.wrongSuppressions.inSample)} of the ${w(sc.wrongSuppressions.inTestSplit)} distinct test pairs the fence wrongly suppresses and ${w(sc.missedDuplicates.inSample)} of the ${sc.missedDuplicates.inTestSplit} duplicates it misses, so the deduplication estimate cannot reflect those misses. With 25 pairs per category the study detects a large gap between human and constructed labels; it does not re-measure a rate of a few percent precisely.
`;
writeFileSync(out, tex);
console.log(`human section: COMPLETE (${r.nItems} items; primary rule ${d.primaryTriggered ? "FIRES" : "does not fire"}; contested ${d.contested.join(", ") || "none"})`);
