#!/usr/bin/env node
/**
 * Turn the collector's sheet into the files the preregistered analysis reads.
 *
 *   node annotation/prolific/export-responses.mjs <sheet-download.csv> [--expect-source <sha256>]
 *
 * Input: the "responses" sheet downloaded unchanged (File > Download > CSV).
 * Keep that download private: it holds Prolific IDs.
 *
 * Output (publishable; no Prolific ID or session ID):
 *   annotation/responses-<pseudonym>.csv            one per accepted annotator
 *   annotation/responses-adjudicator-<pseudonym>.csv one per accepted adjudicator
 *   annotation/prolific/provenance.json             one record per submission
 *
 * Checks, each reported: instructions and sheet hashes equal FREEZE.json; the
 * instrument source hash equals --expect-source when given; the CSV's items are
 * frozen item ids; an annotator answered all 154 items. Catch-trial results are
 * reported per annotator so a failed annotator can be replaced (preregistration
 * §4); the analysis itself applies the drop rule, not this script.
 * A pseudonym that submitted more than once keeps its FIRST complete submission;
 * the others are recorded as duplicates and not exported.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ann = resolve(here, "..");
const input = process.argv[2];
if (!input) throw new Error("usage: export-responses.mjs <sheet-download.csv> [--expect-source <sha256>]");
const i = process.argv.indexOf("--expect-source");
const expectSource = i > 0 ? process.argv[i + 1] : null;

function parseCsv(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (q) { if (c === '"') { if (text[k + 1] === '"') { f += '"'; k++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[k + 1] === "\n") k++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f.length || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== "");
}

// --study tmlr: Channel T (annotation/tmlr-study). Its FREEZE.json, catch trials
// and items are used, and files go to annotation/tmlr-study/responses/ and
// annotation/tmlr-study/provenance.json.
const s = process.argv.indexOf("--study");
const STUDY = s > 0 ? process.argv[s + 1] : "channel-h";
if (!["channel-h", "tmlr"].includes(STUDY)) throw new Error("--study must be channel-h or tmlr");
const studyDir = STUDY === "tmlr" ? resolve(ann, "tmlr-study") : ann;
const outDir = STUDY === "tmlr" ? resolve(studyDir, "responses") : ann;
const provPath = STUDY === "tmlr" ? resolve(studyDir, "provenance.json") : resolve(here, "provenance.json");
mkdirSync(outDir, { recursive: true });
const freeze = JSON.parse(readFileSync(resolve(studyDir, "FREEZE.json"), "utf8"));
const itemIds = new Set(Object.keys(freeze.items));
const catches = JSON.parse(readFileSync(resolve(studyDir, "catch-trials.json"), "utf8")).trials;
const sha = (s) => createHash("sha256").update(s).digest("hex");

const rows = parseCsv(readFileSync(resolve(process.cwd(), input), "utf8"));
const H = rows[0];
for (const need of ["receipt", "role", "pseudonym", "csv", "instructionsSha256", "sheetSha256"])
  if (!H.includes(need)) throw new Error(`sheet has no column ${need}: is this the collector's "responses" sheet?`);
const records = rows.slice(1).map((r) => Object.fromEntries(H.map((h, c) => [h, r[c] ?? ""])));

const seen = new Map();
const provenance = [];
let problems = 0;
for (const r of records) {
  const answers = parseCsv(r.csv);
  const head = answers[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  const iItem = head.indexOf("item"), iLabel = head.indexOf("label"), iMs = head.indexOf("ms");
  const body = answers.slice(1);
  const items = body.map((a) => a[iItem]);
  const checks = {
    instructionsMatchFreeze: r.instructionsSha256 === freeze.files["INSTRUCTIONS.md"],
    sheetMatchesFreeze: r.sheetSha256 === freeze.files["sheet.jsonl"],
    instrumentSourceMatches: expectSource ? r.instrumentSourceSha256 === expectSource : null,
    itemsAreFrozen: items.every((it) => itemIds.has(it)),
    pseudonymMatchesRows: body.every((a) => a[head.indexOf("annotator")] === r.pseudonym),
    complete: r.role === "annotator" ? new Set(items).size === itemIds.size : body.length > 0,
  };
  const ok = Object.values(checks).every((v) => v !== false);
  const label = new Map(body.map((a) => [a[iItem], (a[iLabel] || "").toUpperCase()]));
  const catchResults = r.role === "annotator"
    ? catches.map((t) => ({ item: t.item, expect: t.expect, got: label.get(t.item) ?? null, pass: label.get(t.item) === t.expect }))
    : null;
  const ms = body.map((a) => Number(a[iMs])).filter(Number.isFinite).sort((a, b) => a - b);
  // Adjudicator pseudonyms already start "adjudicator-", which is how the
  // analysis tells adjudication files apart.
  const fileName = `responses-${r.pseudonym}.csv`;
  // Researcher's own dry runs use a PROLIFIC_PID starting "TEST" (real Prolific
  // IDs are 24 hex characters, so they cannot). They are listed, never exported.
  const isTest = /^TEST/i.test(r.prolificPid ?? "");
  let status = isTest ? "researcher test run; not exported"
    : ok ? "exported" : "rejected: " + Object.entries(checks).filter(([, v]) => v === false).map(([k]) => k).join(", ");
  if (!isTest && ok && seen.has(r.pseudonym)) status = `duplicate of receipt ${seen.get(r.pseudonym)}; not exported`;
  if (!isTest && ok && !seen.has(r.pseudonym)) {
    if (!/^(adjudicator-)?h[0-9a-f]{8}$/.test(r.pseudonym)) throw new Error(`unexpected pseudonym ${r.pseudonym}`);
    writeFileSync(resolve(outDir, fileName), r.csv.endsWith("\n") ? r.csv : r.csv + "\n");
    seen.set(r.pseudonym, r.receipt);
  }
  if (!ok && !isTest) problems += 1;
  provenance.push({
    pseudonym: r.pseudonym, role: r.role, status, receipt: r.receipt, payloadSha256: r.payloadSha256,
    receivedAt: r.receivedAt, consentAt: r.consentAt, startedAt: r.startedAt, finishedAt: r.finishedAt,
    nAnswers: body.length, medianMsPerItem: ms.length ? ms[Math.floor(ms.length / 2)] : null,
    csvSha256: sha(r.csv), studyIdSha256: r.studyId ? sha(r.studyId) : null, sessionIdSha256: r.sessionId ? sha(r.sessionId) : null,
    instrumentSourceSha256: r.instrumentSourceSha256, checks, catchTrials: catchResults,
  });
}

writeFileSync(provPath, JSON.stringify({
  generatedAt: new Date().toISOString(), input: "collector sheet export (kept private; holds Prolific IDs)",
  expectedInstrumentSourceSha256: expectSource, submissions: provenance,
}, null, 2) + "\n");

for (const p of provenance) {
  const c = p.catchTrials ? (p.catchTrials.every((t) => t.pass) ? "catch trials passed" : "CATCH TRIAL FAILED: " + p.catchTrials.filter((t) => !t.pass).map((t) => `${t.item} (${t.got ?? "no answer"})`).join(", ") + " — recruit a replacement") : "";
  console.log(`${p.pseudonym.padEnd(22)} ${p.role.padEnd(11)} ${String(p.nAnswers).padStart(3)} answers  ${p.status}${c ? "  |  " + c : ""}`);
}
console.log(`wrote ${STUDY === "tmlr" ? "annotation/tmlr-study/provenance.json" : "annotation/prolific/provenance.json"} (${provenance.length} submissions${problems ? `, ${problems} rejected` : ""})`);
if (problems) process.exitCode = 1;
