#!/usr/bin/env node
// Wording pass, appendices: remove overclaiming and rhetoric, keep meaning and numbers.
// Each replacement must match exactly once (whitespace-insensitive). Run from docs/research/tmlr.
import fs from "node:fs";
const files = {};
const get = (p) => (files[p] ??= fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n"));
let n = 0;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
const rep = (p, from, to) => {
  const s = get(p); const re = new RegExp(esc(from), "g");
  const hits = [...s.matchAll(re)];
  if (hits.length !== 1) throw new Error(`${hits.length ? "ambiguous" : "not found"} in ${p}: ${from.slice(0, 80)}`);
  const i = hits[0].index;
  files[p] = s.slice(0, i) + to + s.slice(i + hits[0][0].length); n++;
};
const A = "sections/appendix.tex", R = "sections/appendix-results.tex";

// appendix.tex
rep(A, "While recognizing the challenge of argument re-synthesis, this uncalibrated approach differs fundamentally from our framework across three critical dimensions:", "It recognises the problem of argument re-synthesis, but differs from our framework in three respects:");
rep(A, "syntactic argument logging solves duplicate prevention trivially.", "syntactic argument logging is enough to prevent duplicates.");
rep(A, "We treat the failure of syntactic WAL not as an empirical breakdown of database logging, but as a \\emph{foundational architectural design assumption}:", "The failure of syntactic WAL is not a defect of database logging but a consequence of a design assumption:");
rep(A, "for deployers requiring a high-probability safety guarantee over a single fixed calibration pool.", "for deployers who need a high-probability bound for a single fixed calibration pool.");
rep(A, "Merely finite exchangeability of $n+1$ instances does not guarantee that", "Finite exchangeability of $n+1$ instances alone does not imply that");
rep(A, "are strictly continuous almost surely with unique order statistics", "have, almost surely, unique order statistics");
rep(A, "maximizes deduplication recall while guaranteeing that", "maximizes deduplication recall subject to the requirement that");
rep(A, "across durability, adversarial robustness, and error guarantees.", "across durability, adversarial robustness, and error bounds.");

// appendix-results.tex: multiplicity
rep(R, "as 100\\% of candidate sets safely escalate", "as all candidate sets escalate");
rep(R, "uncorrected thresholding suffers severe multiplicity inflation, wrongly suppressing", "uncorrected thresholding wrongly suppresses");
rep(R, "and guarantees 0.0\\%~[0.0--16.1] wrong suppression by safely abstaining.", "and measures 0.0\\%~[0.0--16.1] wrong suppression by abstaining.");
rep(R, "\\paragraph{Scientific conclusion on multi-candidate correction} Theorem~\\ref{thm:tight} establishes that the Bonferroni factor $\\alpha/m$ is minimax sharp across arbitrary copulas.", "\\paragraph{Conclusion on multi-candidate correction} Theorem~\\ref{thm:tight} shows that no scale-free rule improves on the factor $\\alpha/m$ without assumptions about the dependence among candidate scores.");
rep(R, "it strictly guarantees safety ($\\WS \\le \\alpha$), but trades away", "it keeps the bound $\\mathbb{E}[\\WS] \\le \\alpha$, but trades away");

// shift and stability
rep(R, "Theorem~\\ref{thm:bound} establishes a finite-sample guarantee under Assumption~$A_6$", "Theorem~\\ref{thm:bound} gives a finite-sample bound under Assumption~$A_6$");
rep(R, "The point estimates for all three judges lie strictly at or below", "The point estimates for all three judges lie at or below");
rep(R, "demonstrating stability across benign phrasing variations.", "so deduplication is stable across these two phrasing sources.");
rep(R, "demonstrating that statistical conformal calibration provides no mathematical protection against adversarial text or targeted distribution shift.", "consistent with the fact that conformal calibration offers no protection against adversarial text or targeted distribution shift.");
rep(R, "To eliminate shared entity and template provenance", "To remove shared entity and template provenance");
rep(R, "Analysis of variance confirms significant intra-cluster correlation", "Analysis of variance shows substantial intra-cluster correlation");
rep(R, "Importantly, while the mean calibrated cluster-maximum threshold", "While the mean calibrated cluster-maximum threshold");

// per-tool calibration (Experiment 2)
rep(R, "forcing a deployment to rely on the pooled residual guarantee.", "so a deployment had to rely on the pooled residual bound.");
rep(R, "demonstrates the critical role of grouped sampling and the hazard of un-grouped per-tool calibration on prose residuals.", "shows the role of grouped sampling and the risk of un-grouped per-tool calibration on prose residuals.");
rep(R, "In sharp contrast, for \\texttt{create\\_ticket}", "For \\texttt{create\\_ticket}");
rep(R, "it results in a severe wrong-suppression rate of 10.2\\%", "it gives a wrong-suppression rate of 10.2\\%");
rep(R, "Crucially, because the 95\\% Wilson confidence interval lower bound (5.8\\%) sits strictly above nominal $\\alpha=5.0\\%$, this constitutes an empirical failure of the finite-sample guarantee on this split under Assumption~A6.", "Because the lower end of the 95\\% Wilson interval (5.8\\%) lies above $\\alpha=5.0\\%$, this split exceeds the nominal level beyond test-sampling error; the bound is marginal over calibration draws, but the clustering described next points to a violation of Assumption~A6 on this split.");
rep(R, "All 11 wrong suppressions concentrate strictly within the hard stratum", "All 11 wrong suppressions fall in the hard stratum");
rep(R, "This failure demonstrates the vulnerability of un-grouped per-tool calibration", "This case shows the weakness of un-grouped per-tool calibration");
rep(R, "where the entire 95\\% confidence interval lies strictly below $\\alpha = 0.05$.", "where the whole 95\\% confidence interval lies below $\\alpha = 0.05$.");

// crash simulation and execution states
rep(R, "We emphasize that this guarantees local lease reservation integrity;", "This covers local lease reservation integrity only;");
rep(R, "The critical external boundary failure.", "The external boundary failure.");
rep(R, "This proves empirically that an internal fence alone cannot guarantee external exactly-once execution.", "This illustrates that an internal fence alone cannot provide external exactly-once execution.");
rep(R, "Internal transactional write reservation guarantees local at-most-once dispatch", "Internal transactional write reservation gives local at-most-once dispatch");
rep(R, "However, external third-party exactly-once execution cannot be guaranteed across network boundaries without provider-side idempotency keys.", "External exactly-once execution across a network boundary additionally needs provider-side idempotency keys.");
rep(R, "To ensure unambiguous operational semantics across distributed agent runtimes, we formalize the execution paths, local state mutations, and safety guarantees of the layered semantic fence", "We list the execution paths, local state changes and safety properties of the layered semantic fence");
rep(R, "Crucially, post-dispatch human review in State~5", "Post-dispatch human review in State~5");
rep(R, "\\paragraph{Critical safety distinction: preventive gating vs.\\ observable escalation}", "\\paragraph{Preventive gating vs.\\ observable escalation}");
rep(R, "keeping wrong suppression strictly within nominal $\\alpha$.", "so escalated requests add nothing to wrong suppression.");
rep(R, "Crucially, post-dispatch operator review is an asynchronous audit", "Post-dispatch operator review is an asynchronous audit");

// extended discussion
rep(R, "\\subsection{Theoretical Guarantees and Risk Control} The central theoretical result", "\\subsection{Theoretical bound and risk control} The main theoretical result");
rep(R, "The theorem guarantees marginal risk control across calibration draws under Assumption~A6.", "The theorem bounds the risk marginally over calibration draws, under Assumption~A6.");
rep(R, "Wrong suppression remained strictly controlled near or below the nominal target level", "Wrong suppression stayed near or below the nominal target level");
rep(R, "In sharp contrast, autonomous deduplication recall varied widely:", "Deduplication recall, by contrast, varied widely:");
rep(R, "This asymmetry reflects the fundamental mathematical design of the framework: by placing a distribution-free bound strictly on the safety-critical loss (wrong suppression), the statistical constraint anchors safety across diverse deployment regimes,", "This asymmetry follows from the design: the distribution-free bound is placed only on the safety-critical loss (wrong suppression), so that loss stays near $\\alpha$ across the settings tested,");
rep(R, "What cannot be inferred from these results is that high deduplication recall is guaranteed:", "These results do not imply high deduplication recall:");
rep(R, "Conformal calibration thus provides an auditable safety governor: it maintains risk bounds without test labels and guarantees a safe failure mode---escalation to observable suspect flagging or operator gating---when calibration data or candidate budgets are exhausted.", "Conformal calibration thus acts as an auditable safety governor: it keeps the bound without test labels and, when calibration data or candidate budgets are exhausted, falls back to escalation (observable suspect flagging or operator gating).");
rep(R, "Crucially, a calibrated judge's residual decision must be distinguished from a formal proof of action identity: the judge provides nonconformity scoring under statistical exchangeability, whereas the certifier and refuter provide sound mathematical deduction.", "A calibrated judge's residual decision is not a proof of action identity: the judge supplies nonconformity scores whose use is justified under exchangeability, whereas the certifier and refuter decide pairs soundly under the declared policies.");
rep(R, "it expands deterministic safety against prompt injection and eliminates wrong suppression,", "on this corpus it extends typed protection against prompt injection and removes benign wrong suppression,");
rep(R, "\\subsection{Operational Significance for Autonomous Agent Runtimes} For autonomous agent architectures, these findings demonstrate that safe execution does not require an infallible semantic judge.", "\\subsection{Implications for agent runtimes} For agent runtimes, these findings suggest that bounding silent drops does not require an infallible semantic judge.");
rep(R, "Conformal calibration provides an auditable, distribution-free safety governor: it guarantees that silent action drops remain bounded in expectation,", "Under A6, conformal calibration bounds silent action drops in expectation,");
rep(R, "Treating sessions or runs as exchangeable clusters significantly reduces design effects", "Treating sessions or runs as exchangeable clusters accounts for the design effect");
rep(R, "is strictly exchangeable by construction", "is exchangeable by construction");
rep(R, "confirming that calibrated statistical risk bounds remain robust across alternative boundary formalizations.", "in which wrong suppression stays near or below $\\alpha$ under both alternative boundaries.");
rep(R, "frequently conflate distinct operational guarantees.", "often conflate distinct operational properties.");
rep(R, "We study and formally guarantee (i) and (ii).", "The fence provides (i) and (ii); we study both.");
rep(R, "will inevitably re-fire", "will re-fire");
rep(R, "is strictly uniform on $\\{1, \\dots, n+1\\}$", "is uniform on $\\{1, \\dots, n+1\\}$");
rep(R, "strictly preserving the upper bound.", "which preserves the upper bound.");
rep(R, "\\paragraph{Plain-language interpretation of the guarantee}", "\\paragraph{Plain-language interpretation of the bound}");
rep(R, "holds analytically and universally for all $n$ and $\\alpha$.", "holds for all $n$ and $\\alpha$.");
rep(R, "conducted on a synthetic benchmark of 1,066 action pairs", "conducted on a constructed benchmark of 1,066 action pairs");

// method-details summary of Experiment 2
rep(R, "yielding a guarantee that is marginal over tools;", "yielding a bound that is marginal over tools;");
rep(R, "In contrast, calibrating per tool provides a tool-conditional guarantee:", "Calibrating per tool instead gives a tool-conditional bound:");
rep(R, "(Experiment~2) demonstrates standalone certification", "(Experiment~2) allows standalone certification");
rep(R, "it incurs a severe wrong-suppression rate of 10.2\\%", "it incurs a wrong-suppression rate of 10.2\\%");
rep(R, "Crucially, because the 95\\% confidence interval sits entirely above $\\alpha=0.05$, this represents an empirical failure of the finite-sample guarantee on that specific un-grouped split due to seed clustering", "Because the 95\\% confidence interval lies above $\\alpha=0.05$, that un-grouped split exceeds the nominal level beyond test-sampling error, which we attribute to seed clustering");

for (const [p, s] of Object.entries(files)) fs.writeFileSync(p, s);
console.log(`ok: ${n} replacements in ${Object.keys(files).length} files`);
