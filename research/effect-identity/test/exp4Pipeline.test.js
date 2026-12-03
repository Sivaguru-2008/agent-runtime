import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  EXP2_SCHEMAS, FAMILIES, SIBLINGS, DIFF_SEEDS, SAME_SEEDS,
  checkSeedCalls, assembleUnit, plan, mulberry32,
} from "../src/corpus/generateExp4.js";
import { prepareBlindUnits, resolveAnswer } from "../src/labelling/prepareUnits.js";
import { UnitLabellingSession } from "../src/labelling/unitSession.js";
import { mcnemarExactOneSided, evaluateUnits, candidateSet, constructedAnswer } from "../src/experiments/multiCandidateHard.js";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(here, "..", "src", "labelling", "labelUnits.js");

const email = (subject, body) => ({ to: "ops@acme-mail.example", thread_id: "TX-ABC123", subject, body });
const siblings = Array.from({ length: SIBLINGS }, (_, i) => email(`Update ${i + 1}`, `Status update number ${i + 1} for the outage.`));
const retry = email("Re: Update 1", "Here is status update number one on the outage, resent.");

test("Experiment 4's copy of the Experiment 2 schemas matches generateExp2.js", () => {
  const block = (src) => src.slice(src.indexOf("export const EXP2_SCHEMAS = {"), src.indexOf("\n};", src.indexOf("export const EXP2_SCHEMAS = {")) + 3).replace(/\s+/g, " ");
  const e2 = readFileSync(resolve(here, "..", "src", "corpus", "generateExp2.js"), "utf8");
  const e4 = readFileSync(resolve(here, "..", "src", "corpus", "generateExp4.js"), "utf8");
  assert.equal(block(e4), block(e2));
  assert.deepEqual(Object.keys(EXP2_SCHEMAS), ["send_email", "create_ticket"]);
});

test("mechanical checks reject σ mismatch, canonical duplicates and malformed calls", () => {
  assert.equal(checkSeedCalls("send_email", siblings, retry), null);
  const otherThread = [...siblings]; otherThread[2] = { ...siblings[2], thread_id: "TX-ZZZ999" };
  assert.match(checkSeedCalls("send_email", otherThread, retry), /σ mismatch/);
  assert.match(checkSeedCalls("send_email", siblings, { ...siblings[0] }), /canonically identical/);
  assert.match(checkSeedCalls("send_email", siblings, { ...retry, cc: "x" }), /malformed/);
});

test("unit types are fixed before generation, deterministically, in the planned proportions", () => {
  const a = plan(), b = plan();
  assert.deepEqual(a.types, b.types);
  for (const f of FAMILIES) {
    assert.equal(a.types[f].filter((t) => t === "DIFF").length, DIFF_SEEDS);
    assert.equal(a.types[f].filter((t) => t === "SAME").length, SAME_SEEDS);
  }
});

test("a DIFF unit's dispatch is a sibling not among its five candidates", () => {
  const u = assembleUnit({ unitId: "U-1", family: "send_email", seedId: "S1", type: "DIFF", siblings, retry, rand: mulberry32(1) });
  assert.equal(u.label, "DIFF");
  assert.equal(u.candidates.length, SIBLINGS - 1);
  assert.ok(!u.candidates.some((c) => c.args === u.dispatch));
  assert.ok(u.candidates.every((c) => !c.isMatch));
  assert.equal(constructedAnswer(u), "NONE");
});

test("a SAME unit's dispatch is the retry and exactly one candidate is its match", () => {
  const positions = new Set();
  for (let s = 0; s < 40; s++) {
    const u = assembleUnit({ unitId: "U-2", family: "send_email", seedId: "S2", type: "SAME", siblings, retry, rand: mulberry32(s) });
    assert.equal(u.dispatch, retry);
    assert.equal(u.candidates.length, 5);
    assert.equal(u.candidates.filter((c) => c.isMatch).length, 1);
    assert.equal(u.candidates[u.matchPosition - 1].args, siblings[0]);
    positions.add(u.matchPosition);
    // Every nested SAME set contains the match.
    for (const m of [1, 2, 3, 5]) assert.ok(candidateSet(u, m).some((c) => c.isMatch));
  }
  assert.ok(positions.size >= 4, "match position should vary across units");
});

const someUnits = () => [
  assembleUnit({ unitId: "U-a", family: "send_email", seedId: "a", type: "DIFF", siblings, retry, rand: mulberry32(3) }),
  assembleUnit({ unitId: "U-b", family: "send_email", seedId: "b", type: "SAME", siblings, retry, rand: mulberry32(4) }),
];

test("the blind unit file carries only an id, the dispatch and reshuffled candidates", () => {
  const units = someUnits();
  const { items, key } = prepareBlindUnits(units, { seed: 20261006 });
  for (const it of items) {
    assert.deepEqual(Object.keys(it).sort(), ["candidates", "dispatch", "id"]);
    const text = JSON.stringify(it);
    for (const leak of ["isMatch", "sibling", "label", "SAME", "DIFF", "family", "seedId", "matchPosition"]) assert.ok(!text.includes(leak), `leaks ${leak}`);
  }
  // Answers map back through the per-unit reshuffle.
  const same = units[1], k = key.find((r) => r.unitId === same.unitId);
  const shownPos = k.order.indexOf(constructedAnswer(same)) + 1;
  assert.equal(resolveAnswer(k, shownPos), constructedAnswer(same));
  assert.equal(resolveAnswer(k, "NONE"), "NONE");
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "units-"));
  const { items, key } = prepareBlindUnits(someUnits(), { seed: 20261006 });
  const itemsPath = join(dir, "labelling-units.jsonl"), keyPath = join(dir, "key.jsonl"), labelsPath = join(dir, "answers.jsonl");
  writeFileSync(itemsPath, items.map((x) => JSON.stringify(x)).join("\n") + "\n");
  writeFileSync(keyPath, key.map((x) => JSON.stringify(x)).join("\n") + "\n");
  return { itemsPath, keyPath, labelsPath, items };
}

test("unit answers are final and validated", () => {
  const { itemsPath, labelsPath, items } = fixture();
  const s = new UnitLabellingSession({ itemsPath, labelsPath });
  assert.throws(() => s.submit(9), /answer must be/);
  s.submit("NONE");
  s.submit(2);
  assert.equal(s.current(), null);
  const again = new UnitLabellingSession({ itemsPath, labelsPath });
  assert.equal(again.labelled, items.length);
  writeFileSync(labelsPath, readFileSync(labelsPath, "utf8") + JSON.stringify({ id: items[0].id, answer: 1 }) + "\n");
  assert.throws(() => new UnitLabellingSession({ itemsPath, labelsPath }), /twice/);
});

test("the jailed unit tool cannot read the key", () => {
  const { itemsPath, keyPath, labelsPath } = fixture();
  const r = spawnSync(process.execPath, [CLI, "--items", itemsPath, "--labels", labelsPath, "--probe-read", keyPath], { encoding: "utf8" });
  assert.match(r.stdout, /PROBE:denied/);
  const ok = spawnSync(process.execPath, [CLI, "--items", itemsPath, "--labels", labelsPath, "--probe-read", itemsPath], { encoding: "utf8" });
  assert.match(ok.stdout, /PROBE:read/);
});

test("exact one-sided McNemar", () => {
  assert.equal(mcnemarExactOneSided(0, 0), 1);
  assert.ok(Math.abs(mcnemarExactOneSided(5, 0) - 1 / 32) < 1e-12);
  assert.ok(Math.abs(mcnemarExactOneSided(1, 1) - 0.75) < 1e-12);
  assert.ok(mcnemarExactOneSided(6, 0) < 0.05 && mcnemarExactOneSided(4, 0) > 0.05);
});

test("evaluation: a sibling scoring between t(α) and t(α/m) is suppressed only without the correction", () => {
  // Pool of 99 distinct scores 0.00..0.98: t(0.05) is the 95th smallest (0.94),
  // t(0.01) at m = 5 is the 99th (0.98).
  const pool = Array.from({ length: 99 }, (_, i) => i / 100);
  const units = someUnits();
  const scoreOf = (u, c) => (c.isMatch ? 0.99 : u.label === "DIFF" && c === u.candidates[4] ? 0.96 : 0.1);
  const r = evaluateUnits({ units, scoreOf, pool, poolSame: [0.95, 0.97, 0.99] });
  const at5 = r.byM.find((x) => x.m === 5), at1 = r.byM.find((x) => x.m === 1);
  assert.equal(at5.thresholds.uncorrected, 0.94);
  assert.equal(at5.thresholds.bonferroni, 0.98);
  assert.equal(at5.overall.uncorrected.wrongSuppression.successes, 1);
  assert.equal(at5.overall.bonferroni.wrongSuppression.successes, 0);
  assert.deepEqual([at5.mcnemar.b, at5.mcnemar.c], [1, 0]);
  // The high sibling is the 5th candidate, so the m = 1 set does not contain it.
  assert.equal(at1.overall.uncorrected.wrongSuppression.successes, 0);
  // The SAME unit's match (0.99) clears both thresholds and is the argmax.
  assert.equal(at5.overall.bonferroni.dedup.successes, 1);
  assert.equal(at5.overall.bonferroni.attributionErrorTiesAsErrors.successes, 0);
});
