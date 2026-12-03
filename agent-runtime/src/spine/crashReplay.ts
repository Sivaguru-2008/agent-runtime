/**
 * Stage 4, FOR REAL — a durable crash/replay across two separate OS processes.
 *
 * The spine's orchestrator demonstrates exactly-once by dispatching the same
 * effect through the fence TWICE in one process (`first` COMMITs, `retry` is
 * SUPPRESSed). That proves the algorithm, but a doubter can say "of course it
 * dedupes — it never left memory." This module removes that objection: the
 * committed-effects log is the ONLY thing that crosses the process boundary.
 *
 *   PROCESS A  start run → charge_card($120, cust_42) → COMMIT to disk → CRASH
 *              (process.exit(1) after the commit row is durable, before email
 *               and before the run is marked complete)
 *   PROCESS B  fresh process → load the in-flight run from disk → replay:
 *              charge_card dispatched AGAIN → fence finds the committed
 *              operation_id ON DISK → SUPPRESS, replay recorded response →
 *              send_email runs for the first time → COMMIT → mark complete
 *
 * Everything below is exercised by `crashReplayCli.ts`, which spawns A and B as
 * real child processes. This file is just the per-process logic + the on-disk
 * schema + the read helpers the driver uses to prove the claim.
 *
 * What's real here: the agent-fence `Fence` engine (via `FenceEnforcer`), its
 * `SharedSqliteFenceStorage` committed-effects log, the `TOOLS` registry's real
 * effect functions, and one node:sqlite db file. The only thing invented for
 * the proof is the `ledger` table — a fake "outside world" that records one row
 * per side effect that ACTUALLY fired, so "charged once" is a literal COUNT(*).
 */
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncHandle } from "node:sqlite";
import { hashInput, makeOperationId } from "../../../agent-fence/dist/index.js";
import { FenceEnforcer } from "../stages/fenceEnforcement.js";
import { TOOLS } from "../tools/registry.js";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as typeof import("node:sqlite");

/** The fixed flow. Identical inputs across both processes → identical operation_ids. */
export const CHARGE = { tool: "charge_card", input: { customer: "cust_42", amountUsd: 120 } } as const;
export const EMAIL = {
  tool: "send_email",
  input: { to: "cust_42@acme.com", subject: "Your receipt", body: "Thanks — $120 charged to cust_42." },
} as const;

const SCHEMA = `
-- The run, so PROCESS B can load in-flight state from disk and prove it isn't done.
CREATE TABLE IF NOT EXISTS crash_runs (
  run_id        TEXT PRIMARY KEY,
  started_at    TEXT NOT NULL,
  started_pid   INTEGER NOT NULL,
  completed_at  TEXT,
  completed_pid INTEGER
);
-- Stage 4's decision log, EXTENDED with the OS pid that recorded each decision —
-- so COMMIT (process A) and SUPPRESS (process B) are visibly from different pids.
CREATE TABLE IF NOT EXISTS fence_events (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id            TEXT NOT NULL,
  pid               INTEGER NOT NULL,
  step              INTEGER NOT NULL,
  tool              TEXT NOT NULL,
  decision          TEXT NOT NULL,
  operation_id      TEXT NOT NULL,
  recorded_response TEXT,
  reason            TEXT NOT NULL,
  at                TEXT NOT NULL
);
-- The fake outside world: ONE row per side effect that actually fired. A
-- suppressed call never reaches exec(), so it never lands here. This is the
-- ground truth the whole proof rests on.
CREATE TABLE IF NOT EXISTS ledger (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  pid       INTEGER NOT NULL,
  tool      TEXT NOT NULL,
  input     TEXT NOT NULL,
  response  TEXT NOT NULL,
  fired_at  TEXT NOT NULL
);
`;

/** Open the on-disk db. synchronous=FULL so the commit row is fsync'd BEFORE we
 *  can crash — the durability the whole claim depends on. */
export function openDb(path: string): DatabaseSyncHandle {
  const handle = new DatabaseSync(path);
  handle.exec("PRAGMA journal_mode = WAL;");
  handle.exec("PRAGMA synchronous = FULL;");
  handle.exec(SCHEMA);
  return handle;
}

export type Decision = "COMMITTED" | "SUPPRESSED" | "EXECUTED";
export interface StepResult {
  tool: string;
  decision: Decision;
  operationId: string;
  recordedResponse: string | null;
  result: unknown;
}
export interface PhaseResult {
  phase: "A" | "B";
  pid: number;
  charge: StepResult;
  email?: StepResult;
}

interface Ctx {
  handle: DatabaseSyncHandle;
  runId: string;
  pid: number;
  enforcer: FenceEnforcer | null;
}

/** The real effect, wrapped so each ACTUAL firing appends one ledger row. The
 *  fence calls this only on a miss; on a suppress it is never invoked. */
function durableEffect(ctx: Ctx, tool: string, input: Record<string, unknown>): () => unknown {
  return () => {
    const def = TOOLS[tool];
    if (!def) throw new Error(`unknown tool ${tool}`);
    const result = def.run(input); // ← real money / real email happens here
    ctx.handle
      .prepare(`INSERT INTO ledger (pid, tool, input, response, fired_at) VALUES (?, ?, ?, ?, ?)`)
      .run(ctx.pid, tool, JSON.stringify(input), JSON.stringify(result), new Date().toISOString());
    return result;
  };
}

function logFenceEvent(ctx: Ctx, step: number, e: { tool: string; decision: Decision; operationId: string; recordedResponse: string | null; reason: string }): void {
  ctx.handle
    .prepare(
      `INSERT INTO fence_events (run_id, pid, step, tool, decision, operation_id, recorded_response, reason, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(ctx.runId, ctx.pid, step, e.tool, e.decision, e.operationId, e.recordedResponse, e.reason, new Date().toISOString());
}

/** Dispatch one effect. fenceEnabled → through the REAL fence (COMMIT or SUPPRESS).
 *  Disabled (the control) → run it unconditionally, every single time. */
async function dispatch(ctx: Ctx, step: number, tool: string, input: Record<string, unknown>): Promise<StepResult> {
  const exec = durableEffect(ctx, tool, input);

  if (ctx.enforcer) {
    const r = await ctx.enforcer.dispatch(step, tool, input, exec);
    const ev = r.event!; // non-null for IRREVERSIBLE tools (PASSTHROUGH only for idempotent)
    const out: StepResult = {
      tool,
      decision: ev.decision,
      operationId: ev.operationId,
      recordedResponse: ev.recordedResponse ?? null,
      result: r.result,
    };
    logFenceEvent(ctx, step, { ...out, reason: ev.reason });
    return out;
  }

  // Fence disabled: no committed-effects log is consulted — the effect just runs.
  const result = await exec();
  const operationId = makeOperationId(ctx.runId, tool, hashInput(input));
  const out: StepResult = { tool, decision: "EXECUTED", operationId, recordedResponse: null, result };
  logFenceEvent(ctx, step, { ...out, reason: "fence disabled (control) — effect executed unconditionally" });
  return out;
}

function newEnforcer(handle: DatabaseSyncHandle, runId: string): FenceEnforcer {
  return new FenceEnforcer({
    db: handle,
    runId,
    effects: { charge_card: "IRREVERSIBLE", send_email: "IRREVERSIBLE" },
    onEvent: () => {}, // we persist from the returned event ourselves, with the pid
  });
}

/**
 * Run ONE process's worth of the flow.
 *   phase A → start the run + charge, then RETURN (the caller crashes the process).
 *   phase B → load the in-flight run, replay charge (suppressed), send email, complete.
 */
export async function runPhase(opts: {
  handle: DatabaseSyncHandle;
  runId: string;
  phase: "A" | "B";
  fenceEnabled: boolean;
  pid?: number;
}): Promise<PhaseResult> {
  const pid = opts.pid ?? process.pid;
  const ctx: Ctx = { handle: opts.handle, runId: opts.runId, pid, enforcer: opts.fenceEnabled ? newEnforcer(opts.handle, opts.runId) : null };

  if (opts.phase === "A") {
    opts.handle
      .prepare(`INSERT OR REPLACE INTO crash_runs (run_id, started_at, started_pid) VALUES (?, ?, ?)`)
      .run(opts.runId, new Date().toISOString(), pid);
    const charge = await dispatch(ctx, 1, CHARGE.tool, CHARGE.input);
    if (ctx.enforcer) await ctx.enforcer.close();
    return { phase: "A", pid, charge }; // ← caller now process.exit(1): no email, run never completed
  }

  // PROCESS B — fresh process. The run must already exist on disk and be unfinished.
  const run = opts.handle.prepare(`SELECT completed_at FROM crash_runs WHERE run_id = ?`).get(opts.runId) as
    | { completed_at: string | null }
    | undefined;
  if (!run) throw new Error(`run ${opts.runId} not found on disk — nothing to replay`);
  if (run.completed_at) throw new Error(`run ${opts.runId} already complete — replay would be a no-op`);

  const charge = await dispatch(ctx, 1, CHARGE.tool, CHARGE.input); // SUPPRESSED if fenced
  const email = await dispatch(ctx, 2, EMAIL.tool, EMAIL.input); // first time → COMMIT
  opts.handle.prepare(`UPDATE crash_runs SET completed_at = ?, completed_pid = ? WHERE run_id = ?`).run(new Date().toISOString(), pid, opts.runId);
  if (ctx.enforcer) await ctx.enforcer.close();
  return { phase: "B", pid, charge, email };
}

// ── read helpers (the proof reads ONLY from the on-disk db) ────────────────────

export interface LedgerRow {
  seq: number;
  pid: number;
  tool: string;
  input: string;
  response: string;
  fired_at: string;
}
export interface FenceRow {
  id: number;
  run_id: string;
  pid: number;
  step: number;
  tool: string;
  decision: string;
  operation_id: string;
  recorded_response: string | null;
  reason: string;
  at: string;
}

export function ledgerRows(handle: DatabaseSyncHandle): LedgerRow[] {
  return handle.prepare(`SELECT seq, pid, tool, input, response, fired_at FROM ledger ORDER BY seq`).all() as unknown as LedgerRow[];
}

export function ledgerCount(handle: DatabaseSyncHandle, tool: string): number {
  return Number((handle.prepare(`SELECT COUNT(*) AS n FROM ledger WHERE tool = ?`).get(tool) as { n: number }).n);
}

export function fenceEventRows(handle: DatabaseSyncHandle): FenceRow[] {
  return handle.prepare(`SELECT * FROM fence_events ORDER BY id`).all() as unknown as FenceRow[];
}
