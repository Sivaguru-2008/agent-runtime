# Channel T — human labels on the TMLR test split (preregistration)

Written and frozen on 2026-12-03, before any response exists. `FREEZE.json`
holds the SHA-256 of this file, the sheet, the key and the catch trials; the
commit that adds `FREEZE.json` is the public timestamp. The analysis script
(`src/experiments/humanStudyTmlr.js --analyse`) refuses to run if any frozen
file, the corpus or the persisted judge scores have changed.

## 1. Why this study, and why not the frozen Channel H sheet

Every headline rate in the TMLR manuscript is measured on the test split of
`corpus/pairs.jsonl` (1,066 pairs, six tools), with labels fixed by
counterfactual construction. The question a reader needs answered is whether
people applying the paper's definition of "the same act" agree with those
labels, and whether the headline rates survive their labels.

The earlier preregistered Channel H study (`annotation/CHANNEL-H-PROTOCOL.md`)
cannot answer it. Its frozen 154-item sheet was built for the AIJ manuscript's
extended corpus: 93 of its items come from tools that are not in the TMLR
corpus and carry no judge scores, and only 61 come from the TMLR corpus. On
that sheet the deployed rule's wrong suppression is already 9.6% under the
constructed labels, so its primary rule (human-label rate above both the
constructed rate and α) fires on almost any disagreement. A dry run with
simulated annotators agreeing 99.3% with the construction triggered it. Channel
H remains uncollected and is not reported as run; this study replaces it for
the TMLR manuscript. Nothing in this study has been run before this file was
frozen.

## 2. Materials (frozen)

- **Sample.** Drawn by `humanStudyTmlr.js --sample` (seed 20261203) from the
  test split: 25 pairs from each of the seven test categories (S1 mechanical,
  S2 paraphrase, S3 loose value, S4 adversarial paraphrase; D1 near miss, D2
  legitimate repeat, D3 semantic difference) = 175 pairs; 15 of the 25
  prose-only injection pairs (D4b), the attack set behind the paper's 84%
  injection figure; and 3 catch trials. 193 items, ids `T001`–`T193`, in a
  seeded random order, with which call is shown as A randomised per item.
- **Catch trials** (from test pairs not in the sample): two presentation-only
  duplicates whose canonical forms are identical (expected SAME) and one pair
  whose single numeric difference is a factor of at least two (expected DIFF).
  Listed in `catch-trials.json`. They are excluded from every analysis.
- **Key.** `key.jsonl` maps item ids to corpus pair ids, categories and
  constructed labels. It is never shown to annotators.
- **Instructions.** The preregistered Channel H `INSTRUCTIONS.md`, unchanged
  (its hash is recorded in `FREEZE.json`). Its definition of the same act,
  its guidance and its answer choices (SAME, DIFF, UNSURE) apply as written.
- **Instrument.** The Prolific build of the preregistered instrument
  (`annotation/prolific/build-instrument.mjs --study tmlr`), with its item list
  replaced by this sheet. Presentation, per-annotator order and side
  randomisation, consent text, collector and adjudicator mode are those of
  Channel H Amendment 1.

## 3. Annotators

Three annotators and one adjudicator, recruited on Prolific (fluent English,
approval rate ≥ 95%, desktop), paid at least Prolific's recommended hourly rate
for the estimated time, regardless of their answers and regardless of whether
they are later dropped. The adjudicator is recruited in a separate study that
excludes the annotators. Exclusions, consent and compensation follow Channel H
§3 and Amendment 1. Estimated time: about 60 minutes for an annotator, 10–20
for the adjudicator.

## 4. Blinding

As Channel H §4: one pair at a time, tool name and the two calls only, no
category, label or provenance; order and side re-randomised per annotator from
the pseudonym; the adjudicator sees only routed items with unattributed vote
counts.

## 5. Catch trials and replacement

An annotator who fails **any** catch trial (UNSURE counts as a failure) is
dropped in full and replaced by recruiting another; payment is unaffected.
Every drop is reported with the trial failed. If more than three annotators
pass, the three whose submissions the collector received first are used; the
others are reported and not analysed.

## 6. Panel label and adjudication

As Channel H §7: an item's panel label is SAME or DIFF when at least two of the
three annotators give it. Every other item (a three-way split, or UNSURE
blocking a majority) goes to the adjudicator, whose SAME or DIFF becomes the
panel label. An item the adjudicator leaves UNSURE or unanswered has no panel
label and is excluded from label-dependent quantities, and is counted in the
adjudication rate. No item is resolved by the author.

## 7. Endpoints

**Primary.** Residual wrong suppression of the deployed rule on the test split
(certifier, refuter, primary judge `openai/gpt-oss-120b` at the conformal
threshold calibrated on the full calibration split under constructed labels:
$\tau = 0.80$; on the full test split under constructed labels 4 of 144),
re-estimated under panel labels. The estimate reweights each sampled category
to its size in the test split; the fence's decision for each pair is fixed in
advance (it does not depend on any label), so only the labels change. The 95%
interval is a stratified bootstrap (10,000 resamples within categories, fixed
seed). The same estimate under constructed labels on the same sample is
reported beside it.

**Secondary.**
1. Agreement of the panel label with the constructed label, per category and
   overall (unweighted and weighted to test-split category sizes), with Wilson
   intervals.
2. Whole-split wrong suppression and deduplication under both label sets,
   estimated the same way.
3. Fleiss' κ and Krippendorff's α across the three annotators; pairwise Cohen's
   κ; the UNSURE rate per category; the adjudication rate.
4. Every label flip (constructed → panel), with the fence's decision on it.
5. Agreement on the 15 prose-only injection pairs (all constructed DIFF).

## 8. Decision rules, fixed now

- **Primary.** If the point estimate of residual wrong suppression under panel
  labels exceeds α = 0.05, the manuscript's abstract and conclusion state that
  wrong suppression does not stay below α under human labels, with the
  estimate and interval, and the claim is not explained away.
- **Contested category.** A category whose agreement Wilson upper bound is
  below 0.80 is contested: it is named, its flips are listed, and every claim
  resting on it is demoted. D2 (legitimate repeats) is pre-declared as the
  category most likely to be contested; the model panel contested it.
- **Injection labels.** If the D4b agreement upper bound is below 0.80, the
  84% injection figure is reported as resting on a contested label.
- **Always reported**, whatever the outcome: the per-category table with
  intervals, the primary estimate under both label sets, the adjudication and
  UNSURE rates, every flip, and every dropped annotator. The manuscript's build
  fails if its abstract or limitations still say no human labels were collected
  once `results/human_annotation_tmlr.json` exists, or if it omits a triggered
  decision rule.

## 9. What the sample can establish

25 items per category: 25 of 25 agreeing bounds that category's agreement
below by 86.7% (95% Wilson); 22 of 25 gives [70.0, 95.8], so a category with
three disagreements is close to contested. The primary estimate rests on about
75 sampled distinct pairs, of which roughly 45 are residual, so its interval
will be several points wide; the study is powered to detect a large human/
construction gap in wrong suppression, not to re-measure 2.8% precisely.

## 10. Analysis

```bash
node annotation/prolific/export-responses.mjs <sheet.csv> --study tmlr --expect-source <sha256>
node src/experiments/humanStudyTmlr.js --analyse
```

writes `results/human_annotation_tmlr.json`. The responses and
`annotation/tmlr-study/provenance.json` are committed before the analysis is
run, and the Prolific study ids and dates are recorded in
`annotation/tmlr-study/README.md`.
