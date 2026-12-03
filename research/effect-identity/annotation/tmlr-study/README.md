# Channel T: human labels on the TMLR test split

Preregistered in [`PREREGISTRATION.md`](PREREGISTRATION.md) and frozen in
[`FREEZE.json`](FREEZE.json). The commit that adds `FREEZE.json` is the public
timestamp of the preregistration; no response existed then.

**Status: not collected.** No human has labelled any item yet. Until
`results/human_annotation_tmlr.json` exists with status `COMPLETE`, the paper
says its labels are constructed and audited by a model panel, not by people, and
the TMLR build fails if that sentence is removed.

| file | what it is |
| --- | --- |
| `sheet.jsonl` | the 193 items annotators see (T001–T193): tool name and two calls, nothing else |
| `key.jsonl` | item → pair id, category, constructed label, role (sample / attack / catch); never shown to annotators |
| `catch-trials.json` | T133 and T174 (SAME, calls differ only in presentation), T192 (DIFF, one amount differs by at least a factor of two) |
| `PREREGISTRATION.md` | design, endpoints, decision rules, power |
| `FREEZE.json` | sha256 of every file above, of each item, of the corpus and scores; the deployed rule's numbers it reproduces |
| `responses/` | created by the exporter: one CSV per accepted annotator or adjudicator (pseudonyms only) |
| `provenance.json` | created by the exporter: one record per submission |

The instrument, instructions, definition text and collector are Channel H's
(`annotation/prolific/`), unchanged; only the items differ. `--study tmlr` on
each script selects this study.

## Sample composition (disclose with any result)

The sample was drawn once with seed 20261203 and frozen before anyone looked at
how it relates to the fence's errors. It holds **2 of the 4** distinct test pairs
the deployed rule wrongly suppresses and **0 of the 15** duplicates it misses
(the misses are 9 in S2 and 6 in S4; with 25 of each category sampled, drawing
none of them has a probability of about 1.5%). It was not redrawn: choosing a
sample after seeing its relation to outcomes is selection. Consequently the
human-label deduplication estimate cannot reflect those misses, which the
generated appendix states.

## Running it

Budget: 3 annotators (about 60 minutes each) + 1 adjudicator (about 15
minutes) + one replacement per annotator who fails a catch trial. Pay at least
Prolific's recommended hourly rate; cost ≈ rate × (3 × 1 h + 0.25 h) plus
Prolific's service fee and VAT. Check Prolific's own cost calculator for the
current figure before publishing.

Commands run from `research/effect-identity`.

1. **Collector.** Follow `annotation/prolific/README.md` §1. A new Sheet (e.g.
   "EIA Channel T responses") keeps the two studies apart.
2. **Prolific study (draft).** As `annotation/prolific/README.md` §2: external
   link with URL parameters, redirect completion, 3 places, 60 minutes, fluent
   English, approval rate ≥ 95%, desktop. Exclude anyone who took part in any
   earlier study from this project.
3. **Build the page.**
   ```bash
   node annotation/prolific/build-instrument.mjs --study tmlr \
     --collector "https://script.google.com/macros/s/<id>/exec" \
     --completion <PROLIFIC_CODE>
   ```
   It refuses unless `FREEZE.json`, the sheet and every item hash match, and
   prints the source sha256 (the preregistered instrument's,
   `71238f0a…c201`). Host `annotation/prolific/site/index.html` over https
   (Netlify Drop or GitHub Pages) and paste its URL into Prolific.
4. **Dry run.** Open the page with `?PROLIFIC_PID=TEST-dryrun-1&STUDY_ID=test&SESSION_ID=test`,
   answer a few, reload (progress must resume), finish, and check a row appears
   in the Sheet. `TEST` rows are listed by the exporter and never exported.
5. **Publish and pay.** Approve every completed submission, including catch-trial
   failures (preregistration §5). Never discuss answers with annotators.
6. **Export.** Download the Sheet as CSV (keep it private, outside the repository).
   ```bash
   node annotation/prolific/export-responses.mjs <download.csv> --study tmlr --expect-source <sha256 from step 3>
   ```
   A failed catch trial means add one place to the study; repeat until three
   annotators pass. The first three passers by arrival time are analysed;
   later passers are listed and not analysed.
7. **Commit the responses before analysing.** `git add annotation/tmlr-study/responses annotation/tmlr-study/provenance.json`
   and commit. Record the Prolific study ids and dates in the table below.
8. **Analyse.**
   ```bash
   node src/experiments/humanStudyTmlr.js --analyse
   ```
   Status `AWAITING_ADJUDICATION` lists items with no majority. Build the
   adjudicator's link and run a second Prolific study (1 place, about 15
   minutes, excluding the first study's participants):
   ```bash
   node annotation/prolific/adjudication-link.mjs --site https://<your-page>/ --results results/human_annotation_tmlr.json
   ```
   Then export again (step 6), commit, and rerun the analysis until it reports
   `COMPLETE`.
9. **Paper.** `node docs/research/tmlr/build.mjs` now generates Appendix
   "Human labels on the test split" from the results and fails until the
   abstract and the limitations agree with them: the "rather than by people"
   and "no human adjudication was collected" sentences must go, the abstract
   must report the human-label residual wrong suppression, and, if the
   preregistered primary rule fired, the abstract and discussion must say so;
   every contested category must be named in the discussion. The decision
   rules in `PREREGISTRATION.md` §8 apply whatever the result.

## Record

| study | Prolific study id | published | completed | places | notes |
| --- | --- | --- | --- | --- | --- |
| annotators | | | | | |
| adjudicator | | | | | |
