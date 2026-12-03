/**
 * The spine database — the single source of truth.
 *
 * THE CONTRACT (Data Architecture): nine tables, all connected by `run_id`.
 * Every stage writes to its own table; nothing lives only in memory. At the end
 * of a run the orchestrator reads these nine tables back and re-assembles the
 * RunContext, and the panel renders THAT — so what you see on screen is exactly
 * what is persisted, not a live object that happened to be lying around.
 *
 *   1. runs                — one row per run (Stage 0)
 *   2. preflight_analyses  — Stage 1
 *   3. stream_signals      — Stage 2   (0..N per run)
 *   4. step_validations    — Stage 3   (0..N per run)
 *   5. fence_events        — Stage 4   (0..N per run)   ← the real one
 *   6. interventions       — Stage 6   (0..N per run)
 *   7. causal_chains       — Stage 5   (0..1 per run)
 *   8. final_evaluations   — Stage 8   (0..1 per run)   ← the real one
 *   9. run_faults          — Stage 7   (0..N per run)
 *
 * Plus three supporting tables that are NOT keyed by run_id: the cross-run
 * pattern_aggregates / preflight_scores (Stage 7's data moat) and agent-fence's
 * own committed-effects log (fence_committed_effects / fence_intents), which we
 * deliberately keep in the SAME database so a tool call and the fence decision
 * that governed it are one JOIN apart.
 *
 * The nine per-run tables are byte-for-byte the schema documented in
 * agent-runtime's README and used by db/database.ts — this is the same contract.
 */
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncHandle } from "node:sqlite";
import type {
  CausalChain,
  ExtractedIntent,
  FenceEvent,
  FinalEvaluation,
  Intervention,
  PatternIntelligence,
  PreFlightAnalysis,
  RunContext,
  StepValidation,
  StreamSignal,
} from "../types.js";

const SCHEMA = `
-- 1 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS runs (
  run_id        TEXT PRIMARY KEY,
  prompt        TEXT NOT NULL,
  intent        TEXT NOT NULL,
  started_at    TEXT NOT NULL,
  completed_at  TEXT,
  final_response TEXT,
  verdict       TEXT,
  total_cost_usd      REAL DEFAULT 0,
  damage_prevented_usd REAL DEFAULT 0,
  duration_ms   INTEGER DEFAULT 0,
  aborted       INTEGER DEFAULT 0,
  data          TEXT
);

-- 2 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS preflight_analyses (
  run_id      TEXT PRIMARY KEY,
  risk_score  INTEGER NOT NULL,
  complexity  TEXT NOT NULL,
  should_proceed INTEGER NOT NULL,
  predictions TEXT NOT NULL,
  data        TEXT NOT NULL
);

-- 3 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS stream_signals (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  token_index INTEGER NOT NULL,
  step        INTEGER NOT NULL,
  signal_type TEXT NOT NULL,
  severity    TEXT NOT NULL,
  evidence    TEXT NOT NULL,
  data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signals_run ON stream_signals(run_id);

-- 4 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS step_validations (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  step        INTEGER NOT NULL,
  tool        TEXT NOT NULL,
  input_hash  TEXT NOT NULL,
  quality     INTEGER NOT NULL,
  silent_failure INTEGER NOT NULL,
  fence_decision TEXT NOT NULL,
  data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_steps_run ON step_validations(run_id);

-- 5 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fence_events (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  step        INTEGER NOT NULL,
  tool        TEXT NOT NULL,
  decision    TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  recorded_response TEXT,
  reason      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fence_run ON fence_events(run_id);

-- 6 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS interventions (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  step        INTEGER NOT NULL,
  type        TEXT NOT NULL,
  action      TEXT NOT NULL,
  reason      TEXT NOT NULL,
  outcome     TEXT NOT NULL,
  data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interventions_run ON interventions(run_id);

-- 7 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS causal_chains (
  run_id        TEXT PRIMARY KEY,
  failure_type  TEXT NOT NULL,
  root_cause    TEXT NOT NULL,
  chain         TEXT NOT NULL,
  data          TEXT NOT NULL
);

-- 8 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS final_evaluations (
  run_id        TEXT PRIMARY KEY,
  verdict       TEXT NOT NULL,
  completeness  INTEGER NOT NULL,
  accuracy      INTEGER NOT NULL,
  confidence    INTEGER NOT NULL,
  prevented     TEXT NOT NULL,
  data          TEXT NOT NULL
);

-- 9 ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS run_faults (
  id                TEXT PRIMARY KEY,
  run_id            TEXT NOT NULL,
  fault_type        TEXT NOT NULL,
  prevented_by_fence INTEGER NOT NULL,
  cost_of_damage    REAL NOT NULL,
  cost_of_intervention REAL NOT NULL,
  pre_flight_predicted INTEGER NOT NULL,
  created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_faults_run ON run_faults(run_id);

-- supporting (cross-run) ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS pattern_aggregates (
  fault_type    TEXT PRIMARY KEY,
  occurrences   INTEGER NOT NULL,
  fence_help_rate REAL NOT NULL,
  avg_damage_usd REAL NOT NULL,
  avg_intervention_usd REAL NOT NULL,
  prediction_accuracy REAL NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS preflight_scores (
  run_id      TEXT PRIMARY KEY,
  predicted   INTEGER NOT NULL,
  hit         INTEGER NOT NULL,
  accuracy    REAL NOT NULL,
  created_at  TEXT NOT NULL
);

-- agent-fence's own log, in the SAME database (see db/fenceStore.ts) ───────────
CREATE TABLE IF NOT EXISTS fence_committed_effects (
  id            TEXT PRIMARY KEY,
  operation_id  TEXT NOT NULL,
  tool_name     TEXT NOT NULL,
  input_hash    TEXT NOT NULL,
  response      TEXT NOT NULL,
  committed_at  TEXT NOT NULL,
  UNIQUE(operation_id, tool_name, input_hash)
);
CREATE TABLE IF NOT EXISTS fence_intents (
  id           TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  tool_name    TEXT NOT NULL,
  input        TEXT NOT NULL,
  intended_at  TEXT NOT NULL,
  status       TEXT NOT NULL
);
`;

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as typeof import("node:sqlite");

let counter = 0;
function id(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter}`;
}

/** The nine tables, in contract order — used by the completeness join + intro. */
export const NINE_TABLES = [
  "runs",
  "preflight_analyses",
  "stream_signals",
  "step_validations",
  "fence_events",
  "interventions",
  "causal_chains",
  "final_evaluations",
  "run_faults",
] as const;

export class SpineDB {
  readonly handle: DatabaseSyncHandle;

  constructor(path = "agent-runtime-spine.db") {
    this.handle = new DatabaseSync(path);
    this.handle.exec("PRAGMA journal_mode = WAL;");
    this.handle.exec(SCHEMA);
  }

  close(): void {
    this.handle.close();
  }

  // ── writes ─────────────────────────────────────────────────────────────────

  startRun(runId: string, prompt: string, intent: ExtractedIntent, startedAt: string): void {
    this.handle
      .prepare(`INSERT OR REPLACE INTO runs (run_id, prompt, intent, started_at) VALUES (?, ?, ?, ?)`)
      .run(runId, prompt, JSON.stringify(intent), startedAt);
  }

  storePreflight(runId: string, pf: PreFlightAnalysis): void {
    this.handle
      .prepare(
        `INSERT OR REPLACE INTO preflight_analyses
         (run_id, risk_score, complexity, should_proceed, predictions, data)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(runId, pf.riskScore, pf.complexity, pf.shouldProceed ? 1 : 0, JSON.stringify(pf.predictedFailures), JSON.stringify(pf));
  }

  storeSignal(s: StreamSignal): void {
    this.handle
      .prepare(
        `INSERT INTO stream_signals (id, run_id, token_index, step, signal_type, severity, evidence, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id("sig"), s.runId, s.tokenIndex, s.detectedAtStep, s.type, s.severity, s.evidence, JSON.stringify(s));
  }

  storeStepValidation(runId: string, v: StepValidation): void {
    this.handle
      .prepare(
        `INSERT INTO step_validations (id, run_id, step, tool, input_hash, quality, silent_failure, fence_decision, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id("step"), runId, v.stepNumber, v.toolCalled, v.inputHash, v.dataQualityScore, v.silentFailureDetected ? 1 : 0, v.fenceDecision, JSON.stringify(v));
  }

  /** Stage 4's sink. Wired straight into the real FenceEnforcer's onEvent. */
  storeFenceEvent(e: FenceEvent): void {
    this.handle
      .prepare(
        `INSERT INTO fence_events (id, run_id, step, tool, decision, operation_id, recorded_response, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id("fe"), e.runId, e.step, e.tool, e.decision, e.operationId, e.recordedResponse ?? null, e.reason);
  }

  storeIntervention(iv: Intervention): void {
    this.handle
      .prepare(`INSERT INTO interventions (id, run_id, step, type, action, reason, outcome, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id("iv"), iv.runId, iv.step, iv.type, iv.action, iv.reason, iv.outcome, JSON.stringify(iv));
  }

  storeCausalChain(runId: string, c: CausalChain): void {
    this.handle
      .prepare(`INSERT OR REPLACE INTO causal_chains (run_id, failure_type, root_cause, chain, data) VALUES (?, ?, ?, ?, ?)`)
      .run(runId, c.failureType, JSON.stringify(c.rootCause), JSON.stringify(c.chain), JSON.stringify(c));
  }

  storeFinalEvaluation(runId: string, e: FinalEvaluation): void {
    this.handle
      .prepare(
        `INSERT OR REPLACE INTO final_evaluations (run_id, verdict, completeness, accuracy, confidence, prevented, data)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(runId, e.overallVerdict, e.completenessScore, e.accuracyScore, e.confidenceScore, JSON.stringify(e.damagePrevented), JSON.stringify(e));
  }

  recordFault(args: {
    runId: string;
    faultType: string;
    preventedByFence: boolean;
    costOfDamage: number;
    costOfIntervention: number;
    preFlightPredicted: boolean;
  }): void {
    this.handle
      .prepare(
        `INSERT INTO run_faults (id, run_id, fault_type, prevented_by_fence, cost_of_damage, cost_of_intervention, pre_flight_predicted, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id("flt"),
        args.runId,
        args.faultType,
        args.preventedByFence ? 1 : 0,
        args.costOfDamage,
        args.costOfIntervention,
        args.preFlightPredicted ? 1 : 0,
        new Date().toISOString()
      );
  }

  recordPreflightScore(runId: string, predicted: number, hit: number, accuracy: number): void {
    this.handle
      .prepare(`INSERT OR REPLACE INTO preflight_scores (run_id, predicted, hit, accuracy, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(runId, predicted, hit, accuracy, new Date().toISOString());
  }

  /** Recompute the cross-run aggregates from run_faults (Stage 7's data moat). */
  rebuildPatternAggregates(): void {
    const rows = this.handle
      .prepare(
        `SELECT fault_type,
                COUNT(*) AS occurrences,
                AVG(prevented_by_fence) AS fence_help_rate,
                AVG(cost_of_damage) AS avg_damage_usd,
                AVG(cost_of_intervention) AS avg_intervention_usd,
                AVG(pre_flight_predicted) AS prediction_accuracy
         FROM run_faults GROUP BY fault_type`
      )
      .all() as Array<Record<string, number | string>>;
    for (const r of rows) {
      this.handle
        .prepare(
          `INSERT OR REPLACE INTO pattern_aggregates
           (fault_type, occurrences, fence_help_rate, avg_damage_usd, avg_intervention_usd, prediction_accuracy, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          String(r.fault_type),
          Number(r.occurrences),
          Number(r.fence_help_rate),
          Number(r.avg_damage_usd),
          Number(r.avg_intervention_usd),
          Number(r.prediction_accuracy),
          new Date().toISOString()
        );
    }
  }

  finishRun(runId: string, fields: {
    completedAt: string;
    finalResponse: string;
    verdict: string;
    totalCostUSD: number;
    damagePreventedUSD: number;
    durationMs: number;
    aborted: boolean;
  }): void {
    this.handle
      .prepare(
        `UPDATE runs SET completed_at = ?, final_response = ?, verdict = ?,
           total_cost_usd = ?, damage_prevented_usd = ?, duration_ms = ?, aborted = ?
         WHERE run_id = ?`
      )
      .run(
        fields.completedAt,
        fields.finalResponse,
        fields.verdict,
        fields.totalCostUSD,
        fields.damagePreventedUSD,
        fields.durationMs,
        fields.aborted ? 1 : 0,
        runId
      );
  }

  // ── reads by runId (what Stages 5/6/7/8 consume — never a passed-in object) ──

  getStreamSignals(runId: string): StreamSignal[] {
    return (this.handle.prepare(`SELECT data FROM stream_signals WHERE run_id = ? ORDER BY token_index`).all(runId) as Array<{ data: string }>).map(
      (r) => JSON.parse(r.data) as StreamSignal
    );
  }

  getStepValidations(runId: string): StepValidation[] {
    return (this.handle.prepare(`SELECT data FROM step_validations WHERE run_id = ? ORDER BY step`).all(runId) as Array<{ data: string }>).map(
      (r) => JSON.parse(r.data) as StepValidation
    );
  }

  getFenceEvents(runId: string): FenceEvent[] {
    const rows = this.handle
      .prepare(`SELECT run_id, step, tool, decision, operation_id, recorded_response, reason FROM fence_events WHERE run_id = ? ORDER BY step`)
      .all(runId) as Array<Record<string, string | null>>;
    return rows.map((r) => ({
      runId: r.run_id as string,
      step: Number(r.step),
      tool: r.tool as string,
      decision: r.decision as FenceEvent["decision"],
      operationId: r.operation_id as string,
      ...(r.recorded_response != null ? { recordedResponse: r.recorded_response } : {}),
      reason: r.reason as string,
    }));
  }

  getInterventions(runId: string): Intervention[] {
    return (this.handle.prepare(`SELECT data FROM interventions WHERE run_id = ? ORDER BY step`).all(runId) as Array<{ data: string }>).map(
      (r) => JSON.parse(r.data) as Intervention
    );
  }

  getPreflight(runId: string): PreFlightAnalysis | null {
    const row = this.handle.prepare(`SELECT data FROM preflight_analyses WHERE run_id = ?`).get(runId) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as PreFlightAnalysis) : null;
  }

  // ── assemble the whole RunContext FROM the nine tables (the panel's source) ──

  assembleRunContext(runId: string): RunContext | null {
    const run = this.handle
      .prepare(
        `SELECT run_id, prompt, intent, started_at, completed_at, final_response, verdict,
                total_cost_usd, damage_prevented_usd, duration_ms, aborted
         FROM runs WHERE run_id = ?`
      )
      .get(runId) as Record<string, unknown> | undefined;
    if (!run) return null;

    const causalRow = this.handle.prepare(`SELECT data FROM causal_chains WHERE run_id = ?`).get(runId) as { data: string } | undefined;
    const evalRow = this.handle.prepare(`SELECT data FROM final_evaluations WHERE run_id = ?`).get(runId) as { data: string } | undefined;
    const pf = this.getPreflight(runId);
    if (!pf || !evalRow) return null; // a complete run always has both

    return {
      runId: run.run_id as string,
      prompt: run.prompt as string,
      intent: JSON.parse(run.intent as string) as ExtractedIntent,
      preFlight: pf,
      streamSignals: this.getStreamSignals(runId),
      stepValidations: this.getStepValidations(runId),
      fenceEvents: this.getFenceEvents(runId),
      interventions: this.getInterventions(runId),
      causalChain: causalRow ? (JSON.parse(causalRow.data) as CausalChain) : null,
      finalEvaluation: JSON.parse(evalRow.data) as FinalEvaluation,
      finalResponse: (run.final_response as string) ?? "",
      totalCostUSD: Number(run.total_cost_usd ?? 0),
      damagePreventedUSD: Number(run.damage_prevented_usd ?? 0),
      durationMs: Number(run.duration_ms ?? 0),
      startedAt: (run.started_at as string) ?? "",
      completedAt: (run.completed_at as string) ?? "",
      aborted: Number(run.aborted ?? 0) === 1,
      abortReason: "",
    };
  }

  /** Cross-run intelligence for the panel — read straight from the aggregates. */
  assembleIntelligence(): PatternIntelligence {
    const aggs = this.handle
      .prepare(`SELECT * FROM pattern_aggregates ORDER BY occurrences DESC`)
      .all() as Array<Record<string, number | string>>;
    const patterns = aggs.map((a) => ({
      faultType: a.fault_type as PatternIntelligence["patterns"][number]["faultType"],
      occurrences: Number(a.occurrences),
      fenceHelpRate: Number(a.fence_help_rate),
      avgDamageUSD: Number(a.avg_damage_usd),
      avgInterventionUSD: Number(a.avg_intervention_usd),
      predictionAccuracy: Number(a.prediction_accuracy),
      trend: "FLAT" as const,
    }));
    const fence = this.fenceCounts();
    const acc = this.handle.prepare(`SELECT AVG(accuracy) AS a FROM preflight_scores`).get() as { a: number | null };
    return {
      patterns,
      preFlightAccuracy: acc.a ?? 0,
      preFlightAccuracyTrend: "FLAT",
      fenceSaveRate: fence.saveRate,
      fenceCommitted: fence.committed,
      fenceSuppressed: fence.suppressed,
      totalRuns: this.countRuns(),
    };
  }

  fenceCounts(): { committed: number; suppressed: number; total: number; saveRate: number } {
    const row = this.handle
      .prepare(
        `SELECT SUM(CASE WHEN decision='SUPPRESSED' THEN 1 ELSE 0 END) AS suppressed,
                SUM(CASE WHEN decision='COMMITTED' THEN 1 ELSE 0 END) AS committed,
                COUNT(*) AS total
         FROM fence_events`
      )
      .get() as { suppressed: number | null; committed: number | null; total: number | null };
    const total = row.total ?? 0;
    const suppressed = row.suppressed ?? 0;
    return { committed: row.committed ?? 0, suppressed, total, saveRate: total ? suppressed / total : 0 };
  }

  countRuns(): number {
    return Number((this.handle.prepare(`SELECT COUNT(*) AS n FROM runs`).get() as { n: number }).n);
  }

  // ── proofs ───────────────────────────────────────────────────────────────

  /**
   * THE non-negotiable proof: one query joining all nine tables on run_id,
   * returning a single row = a complete run. LEFT JOINs + COUNT(DISTINCT …) so
   * the one-to-many tables collapse back to one row per run.
   */
  completeRunRow(runId: string): Record<string, unknown> | undefined {
    return this.handle
      .prepare(
        `SELECT
           r.run_id,
           substr(r.prompt, 1, 40)            AS prompt,
           pf.risk_score                      AS preflight_risk,
           COUNT(DISTINCT ss.id)              AS stream_signals,
           COUNT(DISTINCT sv.id)              AS step_validations,
           COUNT(DISTINCT fe.id)              AS fence_events,
           COUNT(DISTINCT iv.id)              AS interventions,
           cc.failure_type                    AS causal_chain,
           fv.verdict                         AS final_verdict,
           COUNT(DISTINCT rf.id)              AS run_faults
         FROM runs r
         LEFT JOIN preflight_analyses pf ON pf.run_id = r.run_id
         LEFT JOIN stream_signals    ss ON ss.run_id = r.run_id
         LEFT JOIN step_validations  sv ON sv.run_id = r.run_id
         LEFT JOIN fence_events      fe ON fe.run_id = r.run_id
         LEFT JOIN interventions     iv ON iv.run_id = r.run_id
         LEFT JOIN causal_chains     cc ON cc.run_id = r.run_id
         LEFT JOIN final_evaluations fv ON fv.run_id = r.run_id
         LEFT JOIN run_faults        rf ON rf.run_id = r.run_id
         WHERE r.run_id = ?
         GROUP BY r.run_id`
      )
      .get(runId) as Record<string, unknown> | undefined;
  }

  /** `SELECT * FROM fence_events` (optionally scoped to a set of runs). */
  allFenceEvents(runIds?: string[]): Array<Record<string, unknown>> {
    if (runIds && runIds.length) {
      const placeholders = runIds.map(() => "?").join(", ");
      return this.handle
        .prepare(`SELECT id, run_id, step, tool, decision, operation_id, recorded_response, reason FROM fence_events WHERE run_id IN (${placeholders}) ORDER BY run_id, step`)
        .all(...runIds) as Array<Record<string, unknown>>;
    }
    return this.handle
      .prepare(`SELECT id, run_id, step, tool, decision, operation_id, recorded_response, reason FROM fence_events ORDER BY run_id, step`)
      .all() as Array<Record<string, unknown>>;
  }
}
