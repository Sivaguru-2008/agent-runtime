#!/usr/bin/env node
// Apply the 2026-12-03 claim audit to the TMLR manuscript (see AUDIT-2026-12-03.md).
// Every replacement must match exactly once, or the script stops without writing.
import fs from "node:fs";
const r = (p) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const files = {};
const get = (p) => (files[p] ??= r(p));
const rep = (p, from, to) => {
  const s = get(p); const i = s.indexOf(from);
  if (i < 0) throw new Error(`not found in ${p}: ${from.slice(0, 80)}`);
  if (s.indexOf(from, i + 1) >= 0) throw new Error(`ambiguous in ${p}: ${from.slice(0, 80)}`);
  files[p] = s.slice(0, i) + to + s.slice(i + from.length);
};
const cut = (p, start, end) => { // remove from start (inclusive) to end (exclusive)
  const s = get(p); const a = s.indexOf(start); const b = s.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`cut not found in ${p}: ${start.slice(0, 60)}`);
  files[p] = s.slice(0, a) + s.slice(b);
};
const R = "sections/results.tex", AR = "sections/appendix-results.tex", AP = "sections/appendix.tex", D = "sections/discussion.tex";

// 1. Dense-embedding baseline: no code, no results file.
rep(R, "dense embedding ($\\tau=0.85$) & --- & 0.85 & 4.3\\%~[2.4--7.8] & 68.4\\% & 18.2\\% \\\\\n", "");
rep(AR, "\\item \\emph{Baseline 3: Dense Vector Embedding Similarity:} Thresholding cosine distance on \\texttt{text-embedding-3-large} representations ($\\tau_{\\cos} = 0.85$) recovers 68.4\\% deduplication (192 of 281) but incurs 4.3\\% wrong suppression (10 of 232) without distribution-free bounds, conflating subtle numeric/negation differences with high topical proximity;\n", "");
rep(AR, "we evaluate an eight-tier ablation", "we evaluate a seven-tier ablation");
rep(R, "The full eight-tier ablation", "The full seven-tier ablation");
rep(R, "across an eight-tier ablation hierarchy", "across a seven-tier ablation hierarchy");
rep(AP, "\\subsection{Comparative Baselines: ACRFence-Style Analyzer, Dense Vector Embeddings, and Argument Logging}", "\\subsection{Comparative Baselines: ACRFence-Style Analyzer and Argument Logging}");
cut(AP, "\\paragraph{Dense Vector Embedding Cosine Similarity}", "\\paragraph{Write-Ahead Argument Logging (WAL): Operational Design Assumption}");
rep(AP, "against recent execution-layer monitors and dense representation baselines:", "against recent execution-layer monitors and argument logging:");

// 2. ACRFence row duplicated the raw-judge row; raw-judge whole-split count was wrong.
rep(R, "ACRFence-style analyzer \\citep{zheng2026acrfence} & --- & 0.50 & 3.5\\%~[1.5--7.9] & 99.6\\%~[98.0--99.9] & 0.4\\%~[0.1--2.0] \\\\\nraw judge $\\tau=0.5$ &", "raw judge $\\tau=0.5$ (ACRFence-style) &");
rep(AR, "achieves 99.6\\% deduplication (280 of 281), but incurs 3.5\\% whole-split wrong suppression (8 of 232)", "achieves 99.6\\% deduplication (280 of 281), but incurs 3.5\\% residual wrong suppression (5 of 144; 2.2\\% whole-split, 5 of 232)");
rep(AP, "(3.5\\% whole-split error, 8 of 232)", "(3.5\\% on the residual, 5 of 144; 2.2\\% whole-split, 5 of 232)");
rep(AP, "As candidate set size grows ($m \\ge 2$), the uncorrected error compounds, yielding 65.0\\% false suppression at $m=50$.", "As candidate set size grows ($m \\ge 2$), an uncorrected pairwise rule compounds error: on a saturated judge it wrongly suppresses 65.0\\% of distinct units at $m=50$ (Section~\\ref{sec:res-multicandidate}).");

// 3. PAC: the nominal-split result is reproduced by src/experiments/pacThreshold.js; the
//    200-resplit PAC table and the cluster-level PAC rates have no producing code.
rep(R, "\\textbf{proposed}, PAC bound ($\\delta=0.05$) & 142 & 0.85 & 1.4\\%~[0.4--4.9] & 85.0\\% & 8.5\\%~[5.8--12.4] \\\\", "\\textbf{proposed}, PAC bound ($\\delta=0.05$) & 142 & 0.85 & 1.4\\%~[0.4--4.9] & 86.8\\%~[82.4--90.3] & 13.2\\%~[9.7--17.6] \\\\");
rep(R, "cuts residual wrong suppression to 1.4\\%~[0.4--4.9] at 85.0\\% deduplication.", "cuts residual wrong suppression to 1.4\\%~[0.4--4.9] at 85.0\\% residual deduplication.");
rep(AR, "eliminating 50\\% of the false suppressions of the marginal rule with 97.5\\% conditional safety confidence.", "halving the marginal rule's residual false suppressions (4 to 2), at confidence $1-\\delta=0.95$ that the conditional risk is at most $\\alpha$.");
rep(AR, "\\paragraph{Calibration-conditional PAC-style bound evaluation across 200 grouped resplits}", "\\paragraph{Calibration-conditional (PAC-style) threshold on the nominal split}");
rep(AR, "relative to the marginal rule (from 4 to 2). ", "relative to the marginal rule (from 4 to 2); whole-split deduplication is 86.8\\%~[82.4--90.3] and 13.2\\%~[9.7--17.6] of duplicates execute silently (\\texttt{src/experiments/pacThreshold.js}, \\texttt{results/pac\\_threshold.json}). We have not evaluated the PAC rule across resplits.");
cut(AR, "To test whether the high-probability claim of Proposition~\\ref{prop:pac} holds empirically", "\\paragraph{Practical deployment protocol}");
rep(AR, "provably restricting the share of realized splits with error exceeding $\\alpha$ to at most $\\delta = 5.0\\%$ (empirically 1.0\\% on GPT-OSS-120B and 3.0\\% on Qwen-27B at the cluster level, alongside 5.5\\% on 20B with 95\\% Wilson interval [2.8--9.6]\\%; Section~\\ref{sec:res-stability}).", "so that the conditional risk of the realised pool exceeds $\\alpha$ with probability at most $\\delta$; on the nominal split this halves residual wrong suppression at a cost in deduplication (Section~\\ref{sec:res-stability}).");

// 4. Residual-level seed-split figures (4.37%, 40.0% of draws, 39.5% reference) have no producing code.
rep(AR, "On the unrefuted schema residual (with refuter filtering), pooled calibration sets mean $\\bar{\\tau} = 0.567$, yielding mean residual pair wrong suppression of 4.37\\% with 40.0\\% of draws exceeding 0.05 (whole-split error 2.71\\%, 10.5\\% exceeding 0.05; Table~\\ref{tab:pac-resplit}). ", "On the primary judge 10.5\\% of whole-split draws exceed 0.05 (Table~\\ref{tab:s11b}). ");
rep(AR, " (We note that the continuous Beta-Binomial reference of 39.5\\% was derived for pair-level counts with $n=142, N=144$ where observed residual exceedance is 40.0\\%, rather than cluster counts.)", "");
rep(AR, " (Note that the continuous Beta-Binomial reference of 39.5\\% derived below applies to pair-level residual traffic with $n=142, N=144$, where observed exceedance is 40.0\\%, rather than cluster counts.)", "");
rep(AR, "(and 40.0\\% of pair-level residual splits, closely matching the exact theoretical continuous Beta-Binomial reference of 39.5\\% [\\rrPAbove]; 10.5\\% on whole-split traffic against an 11.1\\% reference; Section~\\ref{sec:res-stability})", "(and 10.5\\% of whole-split draws, against an 11.1\\% reference; Section~\\ref{sec:res-stability})");
rep(D, "33.5\\% of grouped resplits at the cluster level, 40.0\\% of pair-level residual splits against a 39.5\\% reference, 10.5\\% of whole-split draws against 11.1\\%", "33.5\\% of grouped resplits at the cluster level and 10.5\\% of whole-split draws, against a reference of 11.1\\% for the latter");

// 5. Cite tracked files, not the ignored audit/ folder.
rep(AR, "(\\texttt{audit/run\\_grouped\\_split\\_audit.mjs}; Table~\\ref{tab:s11c})", "(\\texttt{src/experiments/clusterConformalAudit.mjs}; Table~\\ref{tab:s11c})");
rep(AR, "(\\texttt{audit/cluster\\_conformal\\_results.json})", "(\\texttt{results/cluster\\_conformal\\_audit.json})");

// 6. Crash simulation: describe what it is; process restart is in-process; timings re-measured.
rep(AR, "We evaluated 1,000 automated fault-injection trials against an ACID write-ahead-logged (WAL) SQLite storage layer across ten distinct fault regimes (\\texttt{run\\_concurrency\\_crash\\_eval.py}):", "We ran 1,000 fault-injection trials, ten regimes of 100, against a Python re-implementation of the fence's reservation protocol on SQLite in write-ahead-log mode, with a simulated provider (\\texttt{src/experiments/run\\_concurrency\\_crash\\_eval.py}, \\texttt{results/concurrency\\_crash\\_eval.json}; rerunning reproduces every count). This is a simulation of the storage protocol; the real multi-process crash experiment is in Appendix~\\ref{app:s15}:");
rep(AR, "\\item \\emph{Process restart recovery across OS boundaries:} In cross-process crash replay tests, a freshly spawned OS process with zero shared memory linked strictly via disk successfully loaded committed state and suppressed replayed actions (100\\% state consistency).", "\\item \\emph{Restart recovery:} A second fence instance opened on the same database file after a commit found the committed state and suppressed the replayed action in 100 of 100 trials. Both instances run in one process; process death across operating-system processes is tested separately (Appendix~\\ref{app:s15}).");
rep(AR, "\\paragraph{Latency and cost overhead} Benchmarking 1,000 iterations confirms the efficiency of the layered fence: Tier 1 canonical hashing requires median latency of $20.0\\,\\mu\\text{s}$ (p99: $83.6\\,\\mu\\text{s}$); Tier 2 refuter projection requires $6.1\\,\\mu\\text{s}$ (p99: $20.7\\,\\mu\\text{s}$); and full SQLite WAL atomic reservation requires median $0.68\\,\\text{ms}$ (p99: $2.03\\,\\text{ms}$), as recorded in \\texttt{audit/concurrency\\_crash\\_empirical\\_results.json}. Model judge invocations (Tier 3) averaged $959\\,\\text{ms}$ at about 184 tokens per comparison in batches of ten, demonstrating that the decidable layers bypass model latency and cost on 23.8\\% of calls in the primary benchmark.", "\\paragraph{Latency and cost overhead} In the same simulation, canonical hashing and refuter projection take tens of microseconds per call and the SQLite reservation a few milliseconds; timings vary between runs and machines (\\texttt{results/concurrency\\_crash\\_eval.json}). A single-pair call to the primary judge takes about 960\\,ms (median of five, \\texttt{results/latency\\_benchmark.json}), and batched scoring costs about 184 tokens per comparison. The decidable layers avoid the judge on 23.8\\% of calls in the primary benchmark.");

// 7. Experiment 2 used GPT-OSS-20B.
rep(AR, "Expanding both calibration pools to $n \\ge 60$ residual distinct pairs (Experiment~2)", "Expanding both calibration pools to $n \\ge 60$ residual distinct pairs (Experiment~2, scored by GPT-OSS-20B)");

// 8. Deployment specification table: match the code.
rep(AR, "Strict null on parse failure; timeout $>4.0\\text{s}$ fails open to human review \\\\", "A missing or unparseable score is an abstention, which escalates and never suppresses; request timeout 90\\,s with retries \\\\");
rep(AR, "Identical 5-step semantic equivalence rubric; strict JSON extraction \\\\", "Same prompt (three rules; integer score 0--100); strict JSON parsing \\\\");

for (const [p, s] of Object.entries(files)) fs.writeFileSync(p, s);
console.log(`ok: ${Object.keys(files).length} files updated`);
