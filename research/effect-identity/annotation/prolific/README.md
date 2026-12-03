# Running Channel H on Prolific

This folder turns the preregistered Channel H study
(`annotation/CHANNEL-H-PROTOCOL.md`) into a Prolific study. Items, definition
text, answer choices and per-person randomisation are the preregistered ones;
only how people arrive and how answers come back changes (protocol Amendment 1).

> **For the TMLR paper, run Channel T instead** (`annotation/tmlr-study/README.md`):
> same instrument, instructions and collector, but a stratified sample of the
> 1,066-pair corpus's test split that the paper's numbers are computed on. Each
> script here takes `--study tmlr` for it. Channel H remains preregistered for
> the AIJ package and is unchanged.

| file | what it does |
| --- | --- |
| `build-instrument.mjs` | builds `site/index.html` from the **preregistered** instrument after checking it against `FREEZE.json` |
| `collector.gs` | Google Apps Script that receives each submission into a private Google Sheet |
| `export-responses.mjs` | turns the downloaded Sheet into `annotation/responses-*.csv` plus `provenance.json`, and reports catch trials |
| `adjudication-link.mjs` | builds the adjudicator's study link from the ingest |

Budget: 3 annotators + 1 adjudicator (+ replacements for anyone failing a
catch trial). About 60 minutes each for annotators, 15 for the adjudicator.

## 1. Set up the collector (once, about 10 minutes)

1. Create a new Google Sheet in your own Google account, e.g. "EIA Channel H
   responses". Keep it private.
2. In the Sheet: **Extensions → Apps Script**. Delete the sample code, paste all
   of `collector.gs`, and save.
3. **Deploy → New deployment →** type *Web app*. *Execute as:* **Me**. *Who has
   access:* **Anyone**. Deploy and authorise when Google asks.
4. Copy the web-app URL (it ends in `/exec`). Opening it in a browser should
   show `{"ok":true,"service":"eia channel H collector"}`.

"Anyone" lets participants' browsers send answers; only you can read the Sheet.

## 2. Create the Prolific study (draft)

1. New study on <https://app.prolific.com>. Data collection: **external
   study link**. Turn on **URL parameters** (Prolific adds `PROLIFIC_PID`,
   `STUDY_ID`, `SESSION_ID`).
2. Completion: **redirect URL**. Note the completion code Prolific shows
   (e.g. `C1A2B3C4`).
3. Places: **3**. Estimated time: **60 minutes**. Reward: at least Prolific's
   recommended hourly rate for 60 minutes.
4. Screeners: fluent English; approval rate ≥ 95%; desktop devices. Describe it
   as judging whether pairs of software requests describe the same action.

## 3. Build and host the page

```bash
node research/effect-identity/annotation/prolific/build-instrument.mjs \
  --collector "https://script.google.com/macros/s/<id>/exec" \
  --completion <PROLIFIC_CODE>
```

This writes `annotation/prolific/site/index.html` and prints its **source
sha256**; keep that hash for step 6. Host `site/index.html` at any https
address, for example:

- **Netlify Drop:** drag the `site` folder onto <https://app.netlify.com/drop>.
- **GitHub Pages:** put `index.html` in a new public repository and enable Pages.

Paste the page's https URL into the Prolific study as the study link.

## 4. Dry run before publishing (do not skip)

Open the hosted page yourself with a test ID:

```
https://<your-page>/?PROLIFIC_PID=TEST-dryrun-1&STUDY_ID=test&SESSION_ID=test
```

Answer a few pairs, use Back, reload (progress must resume), finish, and check
that a row appears in the Sheet and that you are sent to Prolific. Rows whose
Prolific ID starts with `TEST` are listed by the exporter but never exported.
You are excluded from the study itself, so never submit a real-looking ID.

## 5. Publish and pay

Publish the study. **Approve every completed submission**, including anyone
who fails a catch trial: the protocol pays regardless of answers. Do not message
annotators about their answers, and never let anyone see others' answers.

## 6. Export and check

Download the Sheet unchanged: **File → Download → CSV** (the "responses"
tab). Keep that file private, outside the repository: it holds Prolific IDs.

```bash
cd research/effect-identity
node annotation/prolific/export-responses.mjs <path/to/download.csv> --expect-source <source sha256 from step 3>
```

For each submission it prints whether it was exported and whether its catch
trials passed. **A failed catch trial means recruit a replacement**: add one
place to the Prolific study. The analysis drops the failed annotator in full.
Continue until three annotators pass.

## 7. Adjudication

```bash
node src/experiments/annotation.js --ingest --channel H
node annotation/prolific/adjudication-link.mjs --site https://<your-page>/
```

If items need adjudication, create a second Prolific study (1 place, about 15
minutes) whose study link is the printed URL. Exclude the first study's
participants (Prolific: *previous studies* screener). When it completes,
download the Sheet again and rerun step 6, then the ingest.

## 8. Final analysis

```bash
node src/experiments/annotation.js --ingest --channel H
```

writes `results/human_annotation_channelH.json`. The decision rules in
`CHANNEL-H-PROTOCOL.md` §9 apply as written, whatever the result. Commit the
`annotation/responses-*.csv` files, `annotation/prolific/provenance.json` and the
results, and record the Prolific study IDs and dates in
`annotation/RESPONSE-PROVENANCE.md`. Then the paper is updated from the results.
