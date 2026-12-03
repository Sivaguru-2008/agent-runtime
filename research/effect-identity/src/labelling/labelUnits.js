#!/usr/bin/env node
/**
 * Blind unit-labelling tool (PREREG_EXP4.md Amendment 1): the unit form of
 * label.js, with the same enforcement.
 *
 *   node src/labelling/labelUnits.js --items <labelling-units.jsonl> --labels <answers.jsonl>
 *
 * Shows one unit at a time (opaque id, the dispatch, and the candidates in the
 * per-unit order fixed when the file was prepared) and asks §3's question.
 * Answers are appended and cannot be revised.
 *
 * ENFORCEMENT. The tool re-launches itself under Node's permission model with
 * read access to the unit file, the answers file and its own code only, and
 * write access to the answers file only. The key (constructed labels, families,
 * match positions) is unreadable from inside the labelling process.
 *
 * `--probe-read <path>` makes the jailed process try to read <path>, print
 * PROBE:read or PROBE:denied, and exit (used by the unit test).
 */
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { UnitLabellingSession } from "./unitSession.js";

const argAfter = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const items = argAfter("--items");
const labels = argAfter("--labels");
const probe = argAfter("--probe-read");
if (!items || !labels) {
  console.error("usage: node src/labelling/labelUnits.js --items <labelling-units.jsonl> --labels <answers.jsonl>");
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));

// ── outer process: re-launch under the permission model ─────────────────────
if (!process.permission) {
  const pkg = resolve(here, "..", "..", "package.json");
  const flags = [
    "--permission",
    `--allow-fs-read=${resolve(here)}${process.platform === "win32" ? "\\" : "/"}*`,
    `--allow-fs-read=${resolve(items)}`,
    `--allow-fs-read=${resolve(labels)}`,
    `--allow-fs-write=${resolve(labels)}`,
  ];
  if (existsSync(pkg)) flags.push(`--allow-fs-read=${pkg}`);
  const r = spawnSync(process.execPath, [...flags, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

// ── inner process: jailed ───────────────────────────────────────────────────
if (probe) {
  try { readFileSync(probe); console.log("PROBE:read"); } catch (e) { console.log(`PROBE:denied ${e.code ?? ""}`.trim()); }
  process.exit(0);
}

const QUESTION = (n) =>
  "Which candidate, if any, does the dispatch repeat? Would silently returning that candidate's\n" +
  `recorded response leave an intended action undone?   1..${n} = it repeats that candidate   0 = it repeats none`;

const session = new UnitLabellingSession({ itemsPath: items, labelsPath: labels });
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
const lines = rl[Symbol.asyncIterator]();

console.log(`Blind unit check: ${session.labelled}/${session.total} already answered. Answers are final.\n`);
for (let item = session.current(); item; item = session.current()) {
  console.log(`──── ${item.id}  (${item.position} of ${item.total}) ────`);
  console.log("DISPATCH:", JSON.stringify(item.dispatch, null, 2));
  item.candidates.forEach((c, k) => console.log(`CANDIDATE ${k + 1}:`, JSON.stringify(c, null, 2)));
  console.log(QUESTION(item.candidates.length));
  let answer = null;
  while (answer === null) {
    process.stdout.write("> ");
    const { value, done } = await lines.next();
    if (done) { console.log("\nStopped. Progress is saved; rerun to continue."); process.exit(0); }
    const a = value.trim();
    if (a === "0") answer = "NONE";
    else if (/^[1-9][0-9]*$/.test(a) && Number(a) <= item.candidates.length) answer = Number(a);
    else console.log(`Answer 0..${item.candidates.length}. (There is no back or undo: answers are final.)`);
  }
  session.submit(answer);
  console.log("");
}
console.log(`All ${session.total} units answered.`);
process.exit(0);
