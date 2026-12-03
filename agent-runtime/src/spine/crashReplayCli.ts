/**
 * The whole pitch in one command:
 *
 *   npm run crash      # (from agent-runtime/)
 *
 * Kill the agent mid-charge, restart it, the card is still charged exactly once.
 *
 * Two MODES, one file:
 *   • DRIVER (default) — spawns the two workers below as REAL child processes:
 *       process A (charges, then crashes) → process B (replays). It does this
 *       twice, fence ON then fence OFF, into two separate on-disk db files, then
 *       reads both dbs back and prints the proof + a fence-on-vs-off diff.
 *   • WORKER (`--worker A|B`) — runs ONE process's phase against the on-disk db.
 *       Phase A calls process.exit(1) right after its commit is durable: a real
 *       OS-level crash, not a try/catch.
 *
 * Nothing is shared between A and B except the SQLite file on disk.
 */
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CHARGE,
  EMAIL,
  fenceEventRows,
  ledgerCount,
  openDb,
  runPhase,
  type FenceRow,
} from "./crashReplay.js";

// Quiet only node:sqlite's "experimental feature" notice so the proof reads
// cleanly; every other warning still prints. Inherited by the spawned workers.
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (w.name === "ExperimentalWarning" && /SQLite/i.test(w.message)) return;
  console.warn(w.stack ?? w.message);
});

const SELF = fileURLToPath(import.meta.url);
const RUN_ID = "run_crash_42";
const FENCED_DB = "crash-replay.fenced.db";
const UNFENCED_DB = "crash-replay.unfenced.db";

// ── WORKER: one OS process, one phase ─────────────────────────────────────────
async function worker(argv: string[]): Promise<void> {
  const phase = (flag(argv, "--worker") ?? "A") as "A" | "B";
  const runId = flag(argv, "--run") ?? RUN_ID;
  const dbPath = flag(argv, "--db") ?? FENCED_DB;
  const fenceEnabled = !argv.includes("--no-fence");
  const tag = `[pid ${process.pid}] PROCESS ${phase}`;

  const handle = openDb(dbPath);

  if (phase === "A") {
    const res = await runPhase({ handle, runId, phase: "A", fenceEnabled });
    console.log(`${tag}  charge_card → ${res.charge.decision.padEnd(10)} op=${short(res.charge.operationId)}  (commit is durable on disk)`);
    console.log(`${tag}  💥 process.exit(1) — receipt UNSENT, run NOT marked complete. This is the crash.`);
    handle.close();
    process.exit(1); // a real, hard crash: a separate OS process dies non-zero
  }

  console.log(`${tag}  loaded in-flight run ${runId} from disk → replaying from the start`);
  const res = await runPhase({ handle, runId, phase: "B", fenceEnabled });
  const c = res.charge;
  if (c.decision === "SUPPRESSED") {
    console.log(`${tag}  charge_card → SUPPRESSED op=${short(c.operationId)}  replayed recorded response, exec() never ran → NO re-charge`);
  } else {
    console.log(`${tag}  charge_card → ${c.decision} op=${short(c.operationId)}  (no fence: it charged AGAIN)`);
  }
  console.log(`${tag}  send_email  → ${res.email!.decision.padEnd(10)} op=${short(res.email!.operationId)}  → run marked complete`);
  handle.close();
}

// ── DRIVER: spawn the workers, then read the disk and prove it ────────────────
async function driver(): Promise<void> {
  console.log("\n" + "═".repeat(74));
  console.log("DURABLE CRASH / REPLAY — Stage 4 across two separate OS processes");
  console.log("═".repeat(74));
  console.log(`runId: ${RUN_ID}`);
  console.log(`flow:  ${CHARGE.tool}($${CHARGE.input.amountUsd}, ${CHARGE.input.customer}) → ${EMAIL.tool}(receipt → ${EMAIL.input.to})`);

  await scenario("WITH agent-fence  (Stage 4 ON)", FENCED_DB, true);
  await scenario("WITHOUT fence     (control)", UNFENCED_DB, false);

  const fenced = openDb(FENCED_DB);
  const unfenced = openDb(UNFENCED_DB);

  printFenceEvents(fenceEventRows(fenced));
  printRecordedResponse(fenceEventRows(fenced));
  printLedgerDiff(fenced, unfenced);
  const ok = printAssertions(fenced, unfenced);

  fenced.close();
  unfenced.close();
  console.log("");
  process.exit(ok ? 0 : 1);
}

async function scenario(title: string, dbPath: string, fenceEnabled: boolean): Promise<void> {
  resetDb(dbPath);
  console.log("\n" + "▶ " + title + "   db: " + dbPath);
  const fenceFlag = fenceEnabled ? [] : ["--no-fence"];
  const a = await spawnWorker(["--worker", "A", "--run", RUN_ID, "--db", dbPath, ...fenceFlag]);
  if (a !== 1) console.warn(`  ⚠ expected process A to crash with exit(1), got ${a}`);
  const b = await spawnWorker(["--worker", "B", "--run", RUN_ID, "--db", dbPath, ...fenceFlag]);
  if (b !== 0) console.warn(`  ⚠ expected process B to finish with exit(0), got ${b}`);
}

/** Spawn a fresh OS process running THIS file in worker mode. process.execArgv
 *  carries the tsx loader flags in dev, and is empty for the compiled build, so
 *  this reproduces the runtime in both. */
function spawnWorker(args: string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...process.execArgv, SELF, ...args], { stdio: "inherit" });
    child.on("exit", (code) => resolve(code));
  });
}

// ── proof printers (read ONLY from the on-disk db) ────────────────────────────
function printFenceEvents(rows: FenceRow[]): void {
  console.log("\n" + "─".repeat(74));
  console.log("SELECT * FROM fence_events;   (fenced db — same operation_id, different pids)");
  console.log("─".repeat(74));
  console.log(`${"step".padEnd(5)} ${"tool".padEnd(13)} ${"decision".padEnd(11)} ${"pid".padEnd(8)} operation_id`);
  for (const r of rows) {
    const note = r.decision === "SUPPRESSED" ? "  ← same op as the COMMIT, different pid" : "";
    console.log(`${String(r.step).padEnd(5)} ${r.tool.padEnd(13)} ${r.decision.padEnd(11)} ${String(r.pid).padEnd(8)} ${short(r.operation_id)}${note}`);
  }
}

function printRecordedResponse(rows: FenceRow[]): void {
  const suppressed = rows.find((r) => r.decision === "SUPPRESSED");
  const committed = rows.find((r) => r.decision === "COMMITTED" && r.tool === CHARGE.tool);
  console.log("\nrecorded response PROCESS B replayed WITHOUT re-charging:");
  console.log("  " + (suppressed?.recorded_response ?? "(none)"));
  if (suppressed && committed) {
    console.log(`  → returned by pid ${suppressed.pid}, but the charge was only ever EXECUTED by pid ${committed.pid} (process A).`);
  }
}

function printLedgerDiff(fenced: ReturnType<typeof openDb>, unfenced: ReturnType<typeof openDb>): void {
  const onChg = ledgerCount(fenced, CHARGE.tool);
  const offChg = ledgerCount(unfenced, CHARGE.tool);
  const onEmail = ledgerCount(fenced, EMAIL.tool);
  const offEmail = ledgerCount(unfenced, EMAIL.tool);
  console.log("\n" + "─".repeat(74));
  console.log("side-effect ledger — times each effect ACTUALLY fired (crash + replay):");
  console.log("─".repeat(74));
  console.log(`${"".padEnd(24)} ${"fence ON".padEnd(10)} fence OFF`);
  console.log(`${"charge_card fired".padEnd(24)} ${String(onChg).padEnd(10)} ${offChg}   ${onChg === 1 && offChg === 2 ? "← exactly-once vs DOUBLE-CHARGE" : ""}`);
  console.log(`${"send_email fired".padEnd(24)} ${String(onEmail).padEnd(10)} ${offEmail}`);
  console.log(`${"total charged".padEnd(24)} ${("$" + onChg * CHARGE.input.amountUsd).padEnd(10)} $${offChg * CHARGE.input.amountUsd}`);
}

function printAssertions(fenced: ReturnType<typeof openDb>, unfenced: ReturnType<typeof openDb>): boolean {
  const rows = fenceEventRows(fenced);
  const commit = rows.find((r) => r.tool === CHARGE.tool && r.decision === "COMMITTED");
  const suppress = rows.find((r) => r.tool === CHARGE.tool && r.decision === "SUPPRESSED");
  const checks: Array<[boolean, string]> = [
    [ledgerCount(fenced, CHARGE.tool) === 1, "charge_card executed exactly once across both processes (fence ON)"],
    [ledgerCount(fenced, EMAIL.tool) === 1, "send_email executed exactly once (fence ON)"],
    [
      !!commit && !!suppress && commit.operation_id === suppress.operation_id && commit.pid !== suppress.pid,
      `COMMIT & SUPPRESS share operation_id ${short(commit?.operation_id ?? "")} from different pids (${commit?.pid} ≠ ${suppress?.pid})`,
    ],
    [ledgerCount(unfenced, CHARGE.tool) === 2, "control: fence OFF double-charged (charge_card fired 2×)"],
  ];
  console.log("\n" + "─".repeat(74));
  let ok = true;
  for (const [pass, label] of checks) {
    console.log(`  ${pass ? "✓" : "✗"} ${label}`);
    ok = ok && pass;
  }
  console.log("─".repeat(74));
  console.log(ok ? "  PASS — killed mid-charge, restarted, card still charged once." : "  FAIL");
  return ok;
}

// ── helpers ───────────────────────────────────────────────────────────────────
function flag(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : null;
}
function short(id: string): string {
  return id ? id.slice(0, 10) + "…" : "(none)";
}
function resetDb(path: string): void {
  for (const f of [path, `${path}-wal`, `${path}-shm`]) {
    if (existsSync(f)) {
      try {
        rmSync(f);
      } catch {
        /* ignore */
      }
    }
  }
}

const argv = process.argv.slice(2);
const run = argv.includes("--worker") ? worker(argv) : driver();
run.catch((err) => {
  console.error(err);
  process.exit(1);
});
