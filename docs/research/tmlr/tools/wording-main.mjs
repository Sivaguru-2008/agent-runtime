#!/usr/bin/env node
// Wording pass, main text: remove overclaiming, keep meaning and numbers.
// Each replacement must match exactly once. Run from docs/research/tmlr.
import fs from "node:fs";
const files = {};
const get = (p) => (files[p] ??= fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n"));
let n = 0;
const rep = (p, from, to) => {
  const s = get(p); const i = s.indexOf(from);
  if (i < 0 || s.indexOf(from, i + 1) >= 0) throw new Error(`${i < 0 ? "not found" : "ambiguous"} in ${p}: ${from.slice(0, 80)}`);
  files[p] = s.slice(0, i) + to + s.slice(i + from.length); n++;
};
const I = "sections/introduction.tex", RW = "sections/related.tex", T = "sections/theory.tex", M = "sections/method.tex", R = "sections/results.tex", D = "sections/discussion.tex";

rep(I, "Crucially, the operational loss is fundamentally asymmetric:", "The two errors are not equally costly:");
rep(I, "However, existing approaches rely on uncalibrated heuristic thresholds that offer no formal bounds on safety-critical error.", "The approaches we know of rely on uncalibrated thresholds that give no bound on this error.");
rep(I, "We resolve this challenge by demonstrating that", "We show that");
rep(I, "the runtime eliminates obvious duplicates and distinct operations without invoking an LLM.", "the runtime settles clear duplicates and clearly distinct operations without invoking an LLM.");
rep(I, "This design guarantees that expected wrong suppression satisfies $\\mathbb{E}[\\WS] \\le \\alpha$ (and $\\mathbb{E}[\\mathrm{CFWER}] \\le \\alpha$) across calibration draws.", "If the residual scores are exchangeable (A6) and the pool is drawn from the rule's own jurisdiction, expected wrong suppression satisfies $\\mathbb{E}[\\WS] \\le \\alpha$ across calibration draws (and, with cluster-level calibration, $\\mathbb{E}[\\mathrm{CFWER}] \\le \\alpha$).");

rep(RW, "a typed refuter that deterministically eliminates field prompt injections,", "a typed refuter that rejects injections confined to declared typed fields,");
rep(RW, "We extend beyond heuristic matching by establishing a complete tripartite architecture:", "We add to heuristic matching a three-part architecture:");
rep(RW, "our contribution lies in their theoretical formulation and principled architectural synthesis:", "our contribution lies in their formulation and composition:");

rep(T, "establishing exact finite-sample safety bounds under stochastic judging and proving the conditions under which these guarantees hold.", "deriving finite-sample bounds on wrong suppression under stated assumptions, and the conditions under which they hold.");
rep(T, "Theorem~\\ref{thm:tight} establishes that the deployed Bonferroni threshold is minimax sharp: an explicit extremal circular-shift copula attains the Fr\\'echet upper bound with zero defect, demonstrating that the standard bound cannot be improved without restrictive distributional assumptions.", "Theorem~\\ref{thm:tight} shows that the bound is attained by the deployed statistic: an explicit circular-shift dependence among the candidate scores reaches the upper Fr\\'echet bound, so no scale-free rule improves on it without further assumptions about that dependence.");

rep(M, "yields a clean, strictly non-overlapping test set of 505 pairs", "yields a non-overlapping test set of 505 pairs");
rep(M, "the calibration pool of unrefuted distinct pairs is strictly invariant at $n=142$", "the calibration pool of unrefuted distinct pairs stays at $n=142$");

rep(R, "while provably bounding silent wrong suppression?", "while bounding silent wrong suppression in expectation?");
rep(R, "\\paragraph{Interpretation} While safety-critical risk remains strictly controlled across model families, error locations are oracle-dependent: different models make disjoint residual errors, confirming that the residual isolates semantic ambiguity rather than model-specific artifacts.", "\\paragraph{Interpretation} Residual wrong suppression stays below $\\alpha$ on all three judges, but where the errors fall depends on the judge: the three make disjoint residual errors, consistent with the residual holding the semantically ambiguous pairs rather than one model's blind spots.");
rep(R, "\\paragraph{Takeaway and Security Boundary} The adversarial guarantee extends exactly as far as the typed fields on the evaluated attack templates;", "\\paragraph{Takeaway and Security Boundary} Protection against injection extends as far as the typed fields, on the evaluated attack templates;");
rep(R, "\\paragraph{Interpretation} Schema refinement eliminates prompt injection and false suppression deterministically, but concentrates residual ambiguity into a smaller pool,", "\\paragraph{Interpretation} On this corpus, schema refinement removes prose-only injection and benign wrong suppression, but concentrates residual ambiguity into a smaller pool,");

rep(D, "provide sound, deterministic guarantees against both benign duplicates and field prompt injection without spending model calls or risking wrong suppression.", "decide pairs exactly under the declared policies (A5, A5$'$) and reject injections confined to typed fields, without model calls.");
rep(D, "use the calibrated judge sized strictly to the candidate budget", "use the calibrated judge, with the pool sized to the candidate budget");
rep(D, "an adversary controlling unstructured context easily circumvents stochastic judges.", "an adversary who controls free text can steer the judge.");

for (const [p, s] of Object.entries(files)) fs.writeFileSync(p, s);
console.log(`ok: ${n} replacements in ${Object.keys(files).length} files`);
