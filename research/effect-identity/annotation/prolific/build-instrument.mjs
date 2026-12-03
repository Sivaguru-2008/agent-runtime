#!/usr/bin/env node
/**
 * Build the Prolific deployment of the Channel H instrument.
 *
 *   node annotation/prolific/build-instrument.mjs \
 *     --collector <Apps Script web-app URL> --completion <Prolific completion code> \
 *     [--out annotation/prolific/site/index.html]
 *
 * Source of truth is the PREREGISTERED instrument
 * (annotation/preregistered-collection/instrument.html) and the frozen
 * INSTRUCTIONS.md, not the working copies, which were edited after the freeze.
 * The build refuses to run unless:
 *   - preregistered INSTRUCTIONS.md and sheet.jsonl match annotation/FREEZE.json, and
 *   - every item embedded in the instrument equals the frozen sheet.
 * Presentation is unchanged: same items, same definition text, same choices,
 * same per-annotator order/side randomisation (seeded by the pseudonym). Only
 * the entry and exit change: consent + full instructions, Prolific IDs, an
 * adjudicator mode, and submission to the collector with the completion redirect.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ann = resolve(here, "..");
const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const collector = arg("--collector");
const completion = arg("--completion");
const out = resolve(process.cwd(), arg("--out", resolve(here, "site", "index.html")));
if (!collector || !/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(collector))
  throw new Error("--collector must be the Apps Script web-app URL (https://script.google.com/macros/s/<id>/exec)");
if (!completion || !/^[A-Z0-9]{4,16}$/i.test(completion)) throw new Error("--completion must be the Prolific completion code");

const sha = (s) => createHash("sha256").update(s).digest("hex");
const freeze = JSON.parse(readFileSync(resolve(ann, "FREEZE.json"), "utf8"));
const instructions = readFileSync(resolve(ann, "preregistered-collection", "INSTRUCTIONS.md"), "utf8");
if (sha(instructions) !== freeze.files["INSTRUCTIONS.md"]) throw new Error("preregistered INSTRUCTIONS.md does not match FREEZE.json");
const sheetText = readFileSync(resolve(ann, "sheet.jsonl"), "utf8");
if (sha(sheetText) !== freeze.files["sheet.jsonl"]) throw new Error("sheet.jsonl does not match FREEZE.json");
const sheet = new Map(sheetText.trim().split("\n").map((l) => JSON.parse(l)).map((s) => [s.item, s]));

const srcPath = resolve(ann, "preregistered-collection", "instrument.html");
let html = readFileSync(srcPath, "utf8");
const srcHash = sha(html);
let items = JSON.parse(html.match(/const ITEMS = (\[.*\]);/)[1]);
const bad = items.filter((it) => { const s = sheet.get(it.item);
  return !s || s.tool !== it.tool || JSON.stringify(s.callA) !== JSON.stringify(it.x) || JSON.stringify(s.callB) !== JSON.stringify(it.y); });
if (items.length !== freeze.nItems || bad.length) throw new Error(`instrument items differ from the frozen sheet (${bad.length} mismatches)`);

// --study tmlr: Channel T (annotation/tmlr-study/PREREGISTRATION.md). The same
// verified instrument and frozen instructions, with the item list replaced by
// the Channel T sheet, which must match annotation/tmlr-study/FREEZE.json.
const STUDY = arg("--study", "channel-h");
if (!["channel-h", "tmlr"].includes(STUDY)) throw new Error("--study must be channel-h or tmlr");
let sheetSha = freeze.files["sheet.jsonl"];
if (STUDY === "tmlr") {
  const dirT = resolve(ann, "tmlr-study");
  const freezeT = JSON.parse(readFileSync(resolve(dirT, "FREEZE.json"), "utf8"));
  if (freezeT.files["INSTRUCTIONS.md"] !== freeze.files["INSTRUCTIONS.md"]) throw new Error("Channel T must use the frozen Channel H instructions");
  const textT = readFileSync(resolve(dirT, "sheet.jsonl"), "utf8");
  if (sha(textT) !== freezeT.files["sheet.jsonl"]) throw new Error("tmlr-study/sheet.jsonl does not match its FREEZE.json");
  const sheetT = textT.trim().split("\n").map((l) => JSON.parse(l));
  if (sheetT.length !== freezeT.nItems || sheetT.some((s) => freezeT.items[s.item] !== sha(JSON.stringify(s)))) throw new Error("tmlr-study items differ from FREEZE.json");
  items = sheetT.map((s) => ({ item: s.item, tool: s.tool, x: s.callA, y: s.callB }));
  const at = html.indexOf("const ITEMS = ["), end = html.indexOf("];\n", at);
  if (at < 0 || end < 0) throw new Error("instrument structure changed: ITEMS");
  html = html.slice(0, at) + "const ITEMS = " + JSON.stringify(items).replace(/<\//g, "<\\/") + html.slice(end + 1);
  sheetSha = freezeT.files["sheet.jsonl"];
}

// Minimal Markdown for the frozen instructions: headings, lists, bold, code, paragraphs.
const escH = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const inline = (s) => escH(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*([^*]+)\*/g, "<em>$1</em>");
const md = (text) => {
  const html = []; let para = []; let list = null; let lis = []; let quote = null;
  const endPara = () => { if (para.length) html.push(`<p>${inline(para.join(" "))}</p>`); para = []; };
  const endList = () => { if (list) html.push(`<${list}>${lis.map((i) => `<li>${inline(i)}</li>`).join("")}</${list}>`); list = null; lis = []; };
  const endQuote = () => { if (quote) html.push(`<blockquote>${md(quote.join("\n"))}</blockquote>`); quote = null; };
  for (const l of text.split(/\r?\n/)) {
    const bq = l.match(/^\s*>\s?(.*)/);
    if (bq) { endPara(); endList(); (quote ??= []).push(bq[1]); continue; }
    endQuote();
    const h = l.match(/^(#{1,4})\s+(.*)/), ul = l.match(/^\s*[-*]\s+(.*)/), ol = l.match(/^\s*\d+\.\s+(.*)/);
    if (h) { endPara(); endList(); const n = Math.min(4, h[1].length + 2); html.push(`<h${n}>${inline(h[2])}</h${n}>`); }
    else if (ul || ol) { endPara(); const kind = ul ? "ul" : "ol"; if (list !== kind) endList(); list = kind; lis.push((ul ?? ol)[1]); }
    else if (!l.trim()) { endPara(); endList(); }
    else if (list && /^\s{2,}/.test(l)) lis[lis.length - 1] += " " + l.trim();
    else { endList(); para.push(l.trim()); }
  }
  endPara(); endList(); endQuote();
  return html.join("\n");
};

const replaceBetween = (start, end, replacement) => {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`instrument structure changed: cannot find ${start.slice(0, 40)}`);
  html = html.slice(0, a) + replacement + html.slice(b);
};

const config = `
// ── Prolific deployment (generated by annotation/prolific/build-instrument.mjs) ──
const CONFIG = ${JSON.stringify({ collector, completion, study: STUDY, source: "annotation/preregistered-collection/instrument.html", sourceSha256: srcHash, instructionsSha256: freeze.files["INSTRUCTIONS.md"], sheetSha256: sheetSha })};
const QS = new URLSearchParams(location.search);
const PID = QS.get("PROLIFIC_PID"), STUDY = QS.get("STUDY_ID"), SESSION = QS.get("SESSION_ID");
const ROLE = QS.get("role") === "adjudicator" ? "adjudicator" : "annotator";
// Adjudicator links carry the contested items and their anonymised vote counts:
// ?role=adjudicator&items=IT003:SDU,IT045:SSU  (S/D/U = one vote each, unordered).
const ADJ = new Map((QS.get("items") || "").split(",").filter(Boolean).map((t) => {
  const [it, v = ""] = t.split(":"); return [it, { S: (v.match(/S/g) || []).length, D: (v.match(/D/g) || []).length, U: (v.match(/U/g) || []).length }];
}));
const INSTRUCTIONS_HTML = ${JSON.stringify(md(instructions)).replace(/<\//g, "<\\/")};
`;
html = html.replace("<script>\n", () => "<script>\n" + config);

// start(): same seeded order/side as the frozen instrument; adjudicators see only their items.
replaceBetween("function start(name) {", "function save()", `function start(name) {
  const stored = localStorage.getItem(saveKey(name));
  if (stored) { state = JSON.parse(stored); render(); return; }
  const rnd = mulberry32(hash32(name));
  const keep = (i) => ROLE !== "adjudicator" || ADJ.has(ITEMS[i].item);
  const order = ITEMS.map((it, i) => ({ i, r: rnd() })).sort((a, b) => a.r - b.r).map((o) => o.i).filter(keep);
  // side=0 -> left is x, right is y;  side=1 -> swapped.
  const side = ITEMS.map(() => (rnd() < 0.5 ? 0 : 1));
  state = { name, order, side, at: 0, answers: {}, started: Date.now(), shownAt: Date.now() };
  save(); render();
}
`);

// gate(): Prolific ID required; pseudonym derived from it; consent + full frozen instructions.
replaceBetween("function gate() {", "const CHOICES", `function gate() {
  if (!PID) {
    app.innerHTML = '<p>Please open this study from Prolific. The link must carry your Prolific ID.</p>';
    return;
  }
  if (ROLE === "adjudicator" && !ADJ.size) { app.innerHTML = '<p>This adjudication link has no items. Please contact the researcher through Prolific.</p>'; return; }
  // The pseudonym seeds the per-person order and names the published file; the
  // raw Prolific ID is sent only to the researcher's private collector.
  const pseudo = (ROLE === "adjudicator" ? "adjudicator-h" : "h") + hash32("eia-prolific:" + PID).toString(16).padStart(8, "0");
  const n = ROLE === "adjudicator" ? ADJ.size : ITEMS.length;
  app.innerHTML =
    '<h2>Before you begin</h2>' +
    '<p>This study is for a research paper on how software agents avoid performing the same action twice. ' +
    'You will judge <strong>' + n + '</strong> pairs of software requests' + (ROLE === "adjudicator" ? ' on which earlier annotators disagreed (their votes are shown, without names)' : '') + '. It takes about ' + (ROLE === "adjudicator" ? '10&ndash;20' : '45&ndash;60') + ' minutes.</p>' +
    '<ul><li>Your answers and the time you take per pair are recorded.</li>' +
    '<li>Your answers will be published as an anonymous file under the code <code>' + pseudo + '</code>. Your Prolific ID is kept privately by the researcher for payment and record keeping, and is never published.</li>' +
    '<li>A few pairs check attention. You are paid for completing the study whatever your answers are.</li>' +
    '<li>You may stop at any time. Your progress is saved in this browser.</li></ul>' +
    '<p class="sub">The instructions below were written for a spreadsheet version of this task. Here you answer in the page instead: ignore the steps about filling in <code>sheet.csv</code> and saving a file. Your answers are sent automatically when you finish.</p>' +
    '<details open><summary>Instructions &mdash; please read them in full</summary><div class="instr">' + INSTRUCTIONS_HTML + '</div></details>' +
    '<p><label><input type="checkbox" id="ok"> I have read the instructions and agree to take part.</label></p>' +
    '<div class="nav"><button id="go" disabled>Begin</button></div>';
  const ok = document.getElementById("ok"), go = document.getElementById("go");
  ok.onchange = () => { go.disabled = !ok.checked; };
  go.onclick = () => { if (ok.checked) { CONSENT_AT = new Date().toISOString(); start(pseudo); } };
}
let CONSENT_AT = null;

`);

// Adjudicators see the anonymised vote counts above each pair.
const toolLine = `'<p class="tool">Tool: <code>' + esc(it.tool) + '</code></p>' +`;
if (!html.includes(toolLine)) throw new Error("instrument structure changed: tool line");
html = html.replace(toolLine, () => `'<p class="tool">Tool: <code>' + esc(it.tool) + '</code></p>' +
    (ROLE === "adjudicator" && ADJ.has(it.item) ? '<p class="tool">Earlier annotators: ' + ADJ.get(it.item).S + ' same, ' + ADJ.get(it.item).D + ' different, ' + ADJ.get(it.item).U + ' unsure</p>' : '') +`);

// finish(): submit to the collector, then send the participant back to Prolific.
replaceBetween("function finish() {", "function fmt(o)", `function finish() {
  const rows = [["item", "label", "orientation", "ms", "annotator"]];
  for (const it of ITEMS) {
    const a = state.answers[it.item];
    if (a) rows.push([it.item, a.label, a.orientation, String(a.ms), state.name]);
  }
  const csv = rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(",")).join("\\n") + "\\n";
  const payload = { role: ROLE, pseudonym: state.name, prolificPid: PID, studyId: STUDY, sessionId: SESSION,
    consentAt: CONSENT_AT, startedAt: new Date(state.started).toISOString(), finishedAt: new Date().toISOString(),
    nAnswers: rows.length - 1, instrument: { source: CONFIG.source, sourceSha256: CONFIG.sourceSha256, instructionsSha256: CONFIG.instructionsSha256, sheetSha256: CONFIG.sheetSha256 },
    userAgent: navigator.userAgent, csv };
  const back = "https://app.prolific.com/submissions/complete?cc=" + encodeURIComponent(CONFIG.completion);
  app.innerHTML = '<div class="done"><h2>Sending your answers&hellip;</h2><p>Please keep this page open.</p></div>';
  const done = (receipt) => {
    state.submitted = receipt || "sent"; save();
    app.innerHTML = '<div class="done"><h2>Thank you &mdash; your answers were received.</h2>' +
      '<p>Returning you to Prolific&hellip; If nothing happens, <a href="' + back + '">click here</a> or enter the completion code <code>' + esc(CONFIG.completion) + '</code>.</p></div>';
    setTimeout(() => { location.href = back; }, 2500);
  };
  const fail = () => {
    app.innerHTML = '<div class="done"><h2>We could not send your answers.</h2>' +
      '<p>Please check your connection and press Try again. Your answers are saved in this browser.</p>' +
      '<button id="retry">Try again</button>' +
      '<p style="margin-top:26px;color:var(--muted);font-size:.9rem">If it keeps failing, your completion code is <code>' + esc(CONFIG.completion) + '</code>. ' +
      'Please also message the researcher on Prolific and paste the text below into the message.</p></div>' +
      '<textarea readonly>' + esc(csv) + '</textarea>';
    document.getElementById("retry").onclick = send;
  };
  async function send() {
    const body = JSON.stringify(payload);
    try {
      // text/plain keeps this a simple request, which Apps Script accepts cross-origin.
      const r = await fetch(CONFIG.collector, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body });
      const j = await r.json();
      if (j && j.ok) return done(j.receipt);
      return fail();
    } catch (e) {
      // Some browsers block reading the reply; send blind and treat a delivered request as received.
      try { await fetch(CONFIG.collector, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain;charset=utf-8" }, body }); return done("unconfirmed"); }
      catch (e2) { return fail(); }
    }
  }
  if (state.submitted) return done(state.submitted);
  send();
}

`);

html = html.replace("</style>", () => `  .instr { max-height: 50vh; overflow-y: auto; padding-right: 8px; }
  .instr h3, .instr h4 { margin: 16px 0 6px; font-size: 1rem; }
  .instr blockquote { margin: 10px 0; padding: 2px 14px; border-left: 3px solid var(--accent); }
  label { cursor: pointer; }
</style>`);
html = html.replace("<title>Effect-identity annotation</title>", () =>
  `<title>Effect-identity annotation</title>\n<meta name="robots" content="noindex">\n<!-- Built from annotation/preregistered-collection/instrument.html (sha256 ${srcHash}) by annotation/prolific/build-instrument.mjs -->`);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`wrote ${out}\n  study ${STUDY}\n  source sha256 ${srcHash}\n  output sha256 ${sha(html)}\n  ${items.length} items verified against ${STUDY === "tmlr" ? "tmlr-study/" : ""}FREEZE.json`);
