#!/usr/bin/env node
// Adds the real dense-embedding baseline (src/experiments/embeddingBaseline.js,
// results/embedding_baseline.json) to the TMLR manuscript. Run once from docs/research/tmlr.
import fs from "node:fs";
const files = {};
const get = (p) => (files[p] ??= fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n"));
const rep = (p, from, to) => {
  const s = get(p); const i = s.indexOf(from);
  if (i < 0 || s.indexOf(from, i + 1) >= 0) throw new Error(`${i < 0 ? "not found" : "ambiguous"} in ${p}: ${from.slice(0, 70)}`);
  files[p] = s.slice(0, i) + to + s.slice(i + from.length);
};
const R = "sections/results.tex", AR = "sections/appendix-results.tex", AP = "sections/appendix.tex";

// Main table rows.
rep(R, "layered (no refuter) & 230 & 0.20 & 4.9\\%~[2.4--9.7] & 100.0\\%~[98.7--100.0] & 0.0\\%~[0.0--1.3] \\\\\n",
  "layered (no refuter) & 230 & 0.20 & 4.9\\%~[2.4--9.7] & 100.0\\%~[98.7--100.0] & 0.0\\%~[0.0--1.3] \\\\\n" +
  "embedding cosine $>0.85$ & --- & 0.85 & 100.0\\%~[97.4--100.0] & 100.0\\%~[98.7--100.0] & 0.0\\%~[0.0--1.3] \\\\\n" +
  "embedding in the fence (calibrated) & 142 & 0.999 & 3.5\\%~[1.5--7.9] & 12.5\\%~[9.1--16.8] & 2.5\\%~[1.2--5.1] \\\\\n");
// One sentence in the main results.
rep(R, "what calibration adds is a threshold chosen without test labels, a correction valid at $m>1$, and a safe fallback when calibration data run out.",
  "what calibration adds is a threshold chosen without test labels, a correction valid at $m>1$, and a safe fallback when calibration data run out. A dense-embedding scorer is no substitute for the judge: on serialised calls its cosine similarity ranks duplicates below distinct acts (AUC 0.404), so a fixed threshold of 0.85 suppresses every distinct pair, and calibrated inside the fence it catches one duplicate more than canonical keys (Appendix~\\ref{app:acrfence-eval}).");
rep(R, "across a seven-tier ablation hierarchy", "across an eight-tier ablation hierarchy");
rep(R, "The full seven-tier ablation", "The full eight-tier ablation");

// Ablation list.
rep(AR, "we evaluate a seven-tier ablation", "we evaluate an eight-tier ablation");
rep(AR, "\\item \\emph{Baseline 4: ACRFence-Style Analyzer",
  "\\item \\emph{Baseline 3: Dense Embedding Similarity:} Cosine similarity of \\texttt{gemini-embedding-001} embeddings of the serialised calls. A fixed threshold of 0.85 suppresses every pair, distinct or not (100.0\\% wrong suppression, 232 of 232); calibrated inside the fence the threshold rises to 0.999 and deduplication falls to 12.5\\% (35 of 281), one pair above canonical keys, because the embedding ranks duplicates below distinct acts (AUC 0.404);\n" +
  "\\item \\emph{Baseline 4: ACRFence-Style Analyzer");

// Appendix: the full description.
rep(AP, "\\subsection{Comparative Baselines: ACRFence-Style Analyzer and Argument Logging}", "\\subsection{Comparative Baselines: ACRFence-Style Analyzer, Dense Embeddings and Argument Logging}");
rep(AP, "against recent execution-layer monitors and argument logging:", "against recent execution-layer monitors, dense-embedding similarity and argument logging:");
rep(AP, "\\paragraph{Write-Ahead Argument Logging (WAL): Operational Design Assumption}",
  `\\paragraph{Dense embedding similarity}
Each call is serialised as its tool name and JSON arguments and embedded with \\texttt{gemini-embedding-001} (Google; task type \\texttt{SEMANTIC\\_SIMILARITY}, 768 dimensions, L2-normalised), a model from a different provider and family than every judge. A pair's score is the cosine similarity of its two calls, and it goes through exactly the pipeline the judges use: the same splits, calibration and attack sets (\\texttt{src/experiments/embeddingBaseline.js}; scores in \\texttt{corpus/scores-embedding.jsonl}; results in \\texttt{results/embedding\\_baseline.json}). The embedding does not separate the classes: on the test split its AUC is 0.404, below chance. Serialised calls of one tool look alike to it whatever they mean, so a near-miss that changes one value (median cosine 0.993) or a legitimate repeat (0.995) scores higher than a reworded duplicate (0.990). Three configurations follow. A fixed threshold of 0.85, the usual heuristic, suppresses every test pair: 100.0\\%~[98.4--100.0] wrong suppression and 100.0\\%~[98.7--100.0] deduplication, and every injection attack succeeds. Calibrated conformally on all distinct calibration pairs, the threshold rises to 0.999: wrong suppression falls to 2.2\\%~[0.9--4.9] but deduplication collapses to 1.4\\%~[0.6--3.6]. Inside the fence (certifier, refuter and a residual-calibrated threshold, again 0.999) it deduplicates 12.5\\%~[9.1--16.8], one pair more than canonical keys, at 3.5\\%~[1.5--7.9] residual wrong suppression. The serialisation is the obvious one; an embedding of argument values alone, or a model fine-tuned for the task, might do better, and we have not tried either.

\\paragraph{Write-Ahead Argument Logging (WAL): Operational Design Assumption}`);

for (const [p, s] of Object.entries(files)) fs.writeFileSync(p, s);
console.log(`ok: ${Object.keys(files).length} files`);
