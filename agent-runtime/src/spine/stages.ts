/**
 * The stubbed stages of the spine: 1 (pre-flight), 2 (stream analyzer),
 * 3 (step validator), 5 (causal), 6 (intervention), 7 (pattern learner).
 *
 * Each one is TYPED against the real interface, returns a valid object, and
 * INSERTS A ROW — so the nine-table schema and the panel are exercised end to
 * end from day one. The real implementations already live next door in
 * src/stages/*.ts; each stub points at its replacement with a TODO.
 *
 * Stages 5 and 6 read their inputs FROM THE DATABASE by runId — never from a
 * passed-in object. That is the spine's whole point: the database is the bus.
 */
import type { SpineDB } from "./db.js";
import { TOOLS } from "../tools/registry.js";
import type {
  CausalChain,
  ExtractedIntent,
  Intervention,
  PreFlightAnalysis,
  StreamSignal,
} from "../types.js";

// ── Stage 0: intent (stub — no LLM call; the real one is stages/preflight.ts) ─
export function stubIntent(prompt: string): ExtractedIntent {
  // TODO(stage 0): real intent extraction is extractIntent() in stages/preflight.ts.
  const words = prompt.toLowerCase().match(/[a-z0-9@._$]+/g) ?? [];
  const requiredElements = Array.from(new Set(words.filter((w) => w.length > 3))).slice(0, 6);
  return {
    goal: prompt.trim(),
    successCriteria: "the requested action is carried out exactly once and the answer states the outcome",
    requiredElements,
    expectedFormat: "text",
  };
}

// ── Stage 1: pre-flight ───────────────────────────────────────────────────────
export function stagePreflight(db: SpineDB, runId: string, prompt: string, intent: ExtractedIntent): PreFlightAnalysis {
  // TODO(stage 1): real second-LLM prediction lives in stages/preflight.ts (runPreFlight).
  // Stub: detect which IRREVERSIBLE tools the prompt implies, so the fence config
  // is sensible, and emit a placeholder risk profile.
  const p = prompt.toLowerCase();
  const irreversible = Object.values(TOOLS)
    .filter((t) => t.effect === "IRREVERSIBLE" && t.name.split("_").some((w) => p.includes(w)))
    .map((t) => t.name);
  const recommendedFenceConfig: Record<string, "IRREVERSIBLE" | "IDEMPOTENT"> = {};
  for (const name of irreversible) recommendedFenceConfig[name] = "IRREVERSIBLE";

  const pf: PreFlightAnalysis = {
    riskScore: irreversible.length ? 60 : 20,
    complexity: irreversible.length ? "MEDIUM" : "SIMPLE",
    predictedFailures: irreversible.length
      ? [
          {
            type: "FENCE_SUPPRESSED",
            probability: 0.5,
            atStep: 1,
            reason: "[STUB] prompt implies an irreversible effect that a retry could double-fire",
            prevention: "route the effect through the fence (Stage 4)",
          },
        ]
      : [],
    irreversibleActionsDetected: irreversible,
    loopRiskFactors: [],
    hallucinationRiskFactors: [],
    recommendedFenceConfig,
    estimatedSteps: 2,
    estimatedCostUSD: 0,
    shouldProceed: true,
    proceedWithWarnings: [],
  };
  db.storePreflight(runId, pf);
  return pf;
}

// ── Stage 2: stream analyzer ──────────────────────────────────────────────────
export function stageStreamAnalyzer(db: SpineDB, runId: string, tokenCount: number): StreamSignal[] {
  // TODO(stage 2): real per-token pattern matching lives in stages/streamAnalyzer.ts.
  // Stub: record one benign placeholder signal so stream_signals is exercised.
  const signal: StreamSignal = {
    runId,
    type: "OVERCONFIDENCE",
    tokenIndex: 0,
    detectedAtStep: 1,
    severity: "LOW",
    evidence: `[STUB] stream analyzer not yet wired; observed ${tokenCount} tokens this run`,
  };
  db.storeSignal(signal);
  return [signal];
}

// ── Stage 5: causal attribution (READS FROM DB BY runId) ──────────────────────
export function stageCausal(db: SpineDB, runId: string): CausalChain | null {
  // TODO(stage 5): real evidence-grounded chain build lives in stages/causalAttribution.ts.
  // Reads its inputs from the database, never from a passed-in object.
  const fenceEvents = db.getFenceEvents(runId);
  const steps = db.getStepValidations(runId);

  const suppressed = fenceEvents.find((e) => e.decision === "SUPPRESSED");
  const silent = steps.find((s) => s.silentFailureDetected);

  if (!suppressed && !silent) return null; // no failure → no chain (table left empty for this run)

  const tool = suppressed?.tool ?? silent?.toolCalled ?? "unknown";
  const damage = TOOLS[tool]?.damageIfWrongUSD ?? 0;
  const chain: CausalChain = suppressed
    ? {
        failureType: "FENCE_SUPPRESSED",
        rootCause: { at: { step: suppressed.step }, label: `${tool} retried with an identical input — a duplicate irreversible effect` },
        chain: [
          { at: { step: suppressed.step }, label: `${tool} retried with an identical input` },
          { at: { step: suppressed.step }, label: "fence checked the committed-effects log and found a prior commit" },
          { at: { step: suppressed.step }, label: "re-execution suppressed; recorded response replayed" },
        ],
        preventableAt: { at: { step: suppressed.step }, label: "at the fence, before the effect re-ran" },
        fenceCouldHaveHelped: true,
        totalDamageUSD: damage,
        damagePreventedUSD: damage,
      }
    : {
        failureType: "SILENT_FAILURE",
        rootCause: { at: { step: silent!.stepNumber }, label: `${tool} returned an empty/error result` },
        chain: [{ at: { step: silent!.stepNumber }, label: `${tool} returned no usable data` }],
        preventableAt: { at: { step: silent!.stepNumber }, label: "at the tool boundary" },
        fenceCouldHaveHelped: false,
        totalDamageUSD: 0,
        damagePreventedUSD: 0,
      };

  db.storeCausalChain(runId, chain);
  return chain;
}

// ── Stage 6: intervention (READS FROM DB BY runId) ────────────────────────────
export function stageIntervention(db: SpineDB, runId: string): Intervention[] {
  // TODO(stage 6): real-time WARN/REDIRECT/ABORT/FENCE engine lives in stages/intervention.ts.
  // Reads its inputs from the database, never from a passed-in object.
  const fenceEvents = db.getFenceEvents(runId);
  const out: Intervention[] = [];

  for (const e of fenceEvents) {
    if (e.decision !== "SUPPRESSED") continue;
    out.push({
      runId,
      step: e.step,
      type: "FENCE",
      action: `held the duplicate ${e.tool} call — the fence replayed the recorded response instead of re-firing`,
      reason: e.reason,
      fenceAction: "SUPPRESS",
      outcome: "RESOLVED",
    });
  }

  if (out.length === 0) {
    // No suppression this run — record a baseline monitor so the table is exercised.
    out.push({
      runId,
      step: 1,
      type: "WARN",
      action: "[STUB] monitored the run; no real-time intervention was required",
      reason: "no high-severity signal and no duplicate irreversible effect",
      outcome: "RESOLVED",
    });
  }

  for (const iv of out) db.storeIntervention(iv);
  return out;
}

// ── Stage 7: pattern learner (READS FROM DB BY runId) ─────────────────────────
export function stagePatternLearner(db: SpineDB, runId: string): void {
  // TODO(stage 7): real cross-run model lives in stages/patternLearner.ts.
  // Records this run's faults from the database, then rebuilds the aggregates.
  const fenceEvents = db.getFenceEvents(runId);
  const steps = db.getStepValidations(runId);
  const pf = db.getPreflight(runId);

  const predictedTypes = new Set((pf?.predictedFailures ?? []).map((f) => f.type));
  let predicted = predictedTypes.size;
  let hit = 0;

  for (const e of fenceEvents) {
    if (e.decision !== "SUPPRESSED") continue;
    if (predictedTypes.has("FENCE_SUPPRESSED")) hit += 1;
    db.recordFault({
      runId,
      faultType: "FENCE_SUPPRESSED",
      preventedByFence: true,
      costOfDamage: TOOLS[e.tool]?.damageIfWrongUSD ?? 0,
      costOfIntervention: 0,
      preFlightPredicted: predictedTypes.has("FENCE_SUPPRESSED"),
    });
  }
  for (const s of steps) {
    if (!s.silentFailureDetected) continue;
    db.recordFault({
      runId,
      faultType: "SILENT_FAILURE",
      preventedByFence: false,
      costOfDamage: 0,
      costOfIntervention: 0.1,
      preFlightPredicted: predictedTypes.has("SILENT_FAILURE"),
    });
  }

  const accuracy = predicted ? hit / predicted : 0;
  db.recordPreflightScore(runId, predicted, hit, accuracy);
  db.rebuildPatternAggregates();
}
