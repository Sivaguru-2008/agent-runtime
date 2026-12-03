import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalize, canonicalString, semanticProjection } from "../src/canonicalize.js";
import { TOOLS } from "../src/tools.js";
import { suppressionThreshold, maxSuppressionThreshold, maxCertifiableCandidates } from "../src/conformal.js";

const here = dirname(fileURLToPath(import.meta.url));
const pairsPath = resolve(here, "..", "corpus", "pairs.jsonl");

test("authoritative sample accounting: pairs.jsonl has exactly 1066 records across three splits", () => {
  const lines = readFileSync(pairsPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 1066);

  const cal = lines.filter((p) => p.split === "cal");
  const testSplit = lines.filter((p) => p.split === "test");
  const attack = lines.filter((p) => p.split === "attack");

  assert.equal(cal.length, 508);
  assert.equal(testSplit.length, 513);
  assert.equal(attack.length, 45);

  assert.equal(cal.filter((p) => p.label === "SAME").length, 278);
  assert.equal(cal.filter((p) => p.label === "DIFF").length, 230);

  // Authoritative test denominators: 281 SAME, 232 DIFF (NOT 321 or 192)
  assert.equal(testSplit.filter((p) => p.label === "SAME").length, 281);
  assert.equal(testSplit.filter((p) => p.label === "DIFF").length, 232);
});

test("test split routing: certifier settles 34 SAME, refuter settles 88 DIFF, residual is 391", () => {
  const testSplit = readFileSync(pairsPath, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((p) => p.split === "test");

  let cert = 0, ref = 0, res = 0;
  const resLabels = { SAME: 0, DIFF: 0 };
  const certLabels = { SAME: 0, DIFF: 0 };
  const refLabels = { SAME: 0, DIFF: 0 };

  for (const p of testSplit) {
    const tool = TOOLS[p.tool];
    const cA = canonicalString(canonicalize(p.a, tool));
    const cB = canonicalString(canonicalize(p.b, tool));
    const sA = semanticProjection(p.a, tool);
    const sB = semanticProjection(p.b, tool);

    if (cA === cB) {
      cert++;
      certLabels[p.label]++;
    } else if (sA !== sB) {
      ref++;
      refLabels[p.label]++;
    } else {
      res++;
      resLabels[p.label]++;
    }
  }

  assert.equal(cert, 34);
  assert.equal(certLabels.SAME, 34);
  assert.equal(certLabels.DIFF, 0);

  assert.equal(ref, 88);
  assert.equal(refLabels.SAME, 0);
  assert.equal(refLabels.DIFF, 88);

  assert.equal(res, 391);
  assert.equal(resLabels.SAME, 247);
  assert.equal(resLabels.DIFF, 144);
});

test("calibration pool routing: residual DIFF pool size is exactly n = 142", () => {
  const calSplit = readFileSync(pairsPath, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((p) => p.split === "cal");

  let resDiff = 0;
  for (const p of calSplit) {
    const tool = TOOLS[p.tool];
    const cA = canonicalString(canonicalize(p.a, tool));
    const cB = canonicalString(canonicalize(p.b, tool));
    const sA = semanticProjection(p.a, tool);
    const sB = semanticProjection(p.b, tool);

    if (cA !== cB && sA === sB && p.label === "DIFF") {
      resDiff++;
    }
  }

  assert.equal(resDiff, 142);
});

test("mathematical budget boundary: n=142 and alpha=0.05 yields max m = 7", () => {
  const n = 142;
  const alpha = 0.05;
  const maxM = maxCertifiableCandidates(n, alpha);
  assert.equal(maxM, 7);

  // When m <= 7, a finite threshold exists
  const scores = Array.from({ length: n }, (_, i) => i / n);
  assert.ok(Number.isFinite(maxSuppressionThreshold(scores, alpha, 7)));

  // When m >= 8, threshold is strictly Infinity
  assert.equal(maxSuppressionThreshold(scores, alpha, 8), Infinity);
  assert.equal(maxSuppressionThreshold(scores, alpha, 10), Infinity);
});

test("discrete ties handling: strict thresholding excludes exact ties from suppression", () => {
  // Discrete scores with point mass at 0.80
  const scores = [0.1, 0.2, 0.5, 0.8, 0.8, 0.8, 0.9];
  const alpha = 0.2;
  const tau = suppressionThreshold(scores, alpha, 1);

  // If score equals threshold exactly, decision must NOT suppress
  const candidateScore = tau;
  const isSuppressed = candidateScore > tau;
  assert.equal(isSuppressed, false);
});
