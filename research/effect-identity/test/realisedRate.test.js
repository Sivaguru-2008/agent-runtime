import { test } from "node:test";
import assert from "node:assert/strict";
import { betaBinomialPmf, reference } from "../src/experiments/realisedRate.js";
import { suppressionThreshold } from "../src/conformal.js";

test("Beta-Binomial pmf sums to one and has the Beta mean", () => {
  const p = betaBinomialPmf(144, 7, 136);
  assert.ok(Math.abs(p.reduce((s, v) => s + v, 0) - 1) < 1e-12);
  const mean = p.reduce((s, v, x) => s + v * x, 0) / 144;
  assert.ok(Math.abs(mean - 7 / 143) < 1e-9);
});

test("reference matches a direct simulation of split-conformal on continuous scores", () => {
  // LCG so the test is deterministic.
  let st = 12345;
  const u = () => ((st = (st * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const n = 142, N = 144, alpha = 0.05, R = 20000;
  let above = 0, total = 0;
  for (let r = 0; r < R; r++) {
    const t = suppressionThreshold(Array.from({ length: n }, u), alpha);
    let x = 0;
    for (let i = 0; i < N; i++) if (u() > t) x++;
    total += x;
    if (x / N > alpha) above++;
  }
  const ref = reference(n, N, alpha);
  assert.ok(Math.abs(above / R - ref.pAboveAlpha) < 0.015, `simulated ${above / R} vs exact ${ref.pAboveAlpha}`);
  assert.ok(Math.abs(total / (R * N) - ref.expectedRate) < 0.002);
  assert.ok(ref.expectedRate <= alpha);
});

test("budget: a pool too small to certify α is reported as such", () => {
  assert.equal(reference(18, 50, 0.05).certifiable, false);
  assert.equal(reference(19, 50, 0.05).certifiable, true);
});
