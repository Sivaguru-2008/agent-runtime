# Submitting to TMLR

TMLR reviews on OpenReview, double-blind: nothing uploaded may identify the
author. This version replaces the AIJ submission; submit it to TMLR only, and
do not submit the AIJ version anywhere while it is under review.

## Build and check

```bash
node docs/research/tmlr/build.mjs
node docs/research/tmlr/tools/package-anonymous.mjs
```

`build.mjs` regenerates figures and tables from the results, checks every
quoted interval and headline claim, runs the artifact verifier and an
anonymity scan, then compiles `main.pdf`. Last build (2026-12-02): 57 pages,
main text about 15 pages (references start on p. 16), the rest appendices;
0 undefined references, 0 overfull lines, no identifying strings, empty PDF
metadata.

`package-anonymous.mjs` writes `submission/supplementary-code-anonymous.zip`
(about 2.7 MB): `research/effect-identity` at HEAD, without the citation
metadata, with an anonymous MIT licence. It refuses to write the zip if any
file still contains an identifying string.

## Upload on OpenReview

1. Sign in at <https://openreview.net> (your own account, with your real name
   and your conflicts of interest filled in; reviewers do not see these).
2. Go to the TMLR venue (<https://openreview.net/group?id=TMLR>) and choose
   **Submission**.
3. **Title:** *The Schema Decides: What an LLM Judge Can Guarantee About
   Irreversible Agent Actions*. **Abstract:** paste from
   `sections/abstract.tex` with the LaTeX removed.
4. **PDF:** `docs/research/tmlr/main.pdf`.
5. **Supplementary material:** `submission/supplementary-code-anonymous.zip`.
6. **Submission length:** the main text is longer than 12 pages, so select the
   long-submission option. TMLR gives reviewers 4 weeks instead of 2 for these.
7. **Competing interests:** declare in the form, not in the PDF, that the
   author develops an agent-runtime project containing a content-addressed
   effect fence of the kind used as the canonical-key baseline.
8. Confirm the TMLR submission checklist (anonymity, no concurrent
   submission, code of conduct).

## Do not

- Link the GitHub repository or the Zenodo record in the PDF or the
  OpenReview fields while under review. After acceptance, the camera-ready
  version (`\usepackage[accepted]{tmlr}`) adds the author, the repository and
  the DOI.
- Post the paper as a non-anonymous preprint in a way that names it identically
  during review unless you accept that reviewers may find it (TMLR permits
  preprints, but anonymity is then weaker).

## Known gaps a reviewer may raise

- No human annotation of the labels (the Prolific study in
  `research/effect-identity/annotation/prolific/` can run during review).
- The main text is about 15 pages, a little over TMLR's 12-page norm, so it is
  reviewed as a long submission; detail lives in appendices D–K.
