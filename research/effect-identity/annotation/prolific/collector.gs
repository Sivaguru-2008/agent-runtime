/**
 * Channel H response collector (Google Apps Script, runs in the researcher's
 * own Google account). Deploy as a web app: Execute as "Me", access "Anyone".
 * See annotation/prolific/README.md.
 *
 * Every submission is appended, never overwritten, to the "responses" sheet of
 * the spreadsheet this script is bound to, with a server timestamp and the
 * SHA-256 of the exact payload received. That append-only log is the
 * provenance record: export it unchanged with File > Download > CSV.
 */
const SHEET = "responses";
const HEADER = ["receivedAt", "receipt", "payloadSha256", "role", "pseudonym", "prolificPid",
  "studyId", "sessionId", "consentAt", "startedAt", "finishedAt", "nAnswers",
  "instrumentSourceSha256", "instructionsSha256", "sheetSha256", "userAgent", "csv"];

function sheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET);
  if (!sh) { sh = ss.insertSheet(SHEET); sh.appendRow(HEADER); sh.setFrozenRows(1); }
  return sh;
}

function hex_(bytes) {
  return bytes.map(function (b) { return ((b < 0 ? b + 256 : b).toString(16)).padStart(2, "0"); }).join("");
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const raw = e && e.postData ? e.postData.contents : "";
    const p = JSON.parse(raw);
    if (!p || !p.prolificPid || !p.pseudonym || !p.csv) return json_({ ok: false, error: "missing fields" });
    const digest = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8));
    const receipt = digest.slice(0, 12);
    const ins = p.instrument || {};
    const row = [new Date().toISOString(), receipt, digest, p.role, p.pseudonym, p.prolificPid,
      p.studyId, p.sessionId, p.consentAt, p.startedAt, p.finishedAt, p.nAnswers,
      ins.sourceSha256, ins.instructionsSha256, ins.sheetSha256, p.userAgent, p.csv]
      .map(function (v) { return v === undefined || v === null ? "" : String(v); });
    // Plain-text cells: Sheets must not reinterpret timestamps, IDs or the CSV.
    const sh = sheet_();
    const r = sh.getLastRow() + 1;
    sh.getRange(r, 1, 1, row.length).setNumberFormat("@").setValues([row]);
    return json_({ ok: true, receipt: receipt });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return json_({ ok: true, service: "eia channel H collector" });
}
