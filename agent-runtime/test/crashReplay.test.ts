/**
 * Stage 4 — durable crash/replay. Two layers of proof:
 *
 *  1. In-process behavioural test of `runPhase` (fast, deterministic): phase A
 *     commits the charge, phase B replays and the fence SUPPRESSES it, the
 *     ledger shows the side effect fired exactly once, and COMMIT/SUPPRESS share
 *     an operation_id but carry different pids. Fence OFF double-fires.
 *
 *  2. A REAL cross-process test: the CLI worker is spawned as two separate OS
 *     processes — process A hard-exits(1) mid-run, process B is a fresh process
 *     whose only link to A is the db file on disk — and the charge still fires
 *     exactly once. This is the guarantee the product actually sells.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { CHARGE, EMAIL, fenceEventRows, ledgerCount, openDb, runPhase } from "../src/spine/crashReplay.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../src/spine/crashReplayCli.ts");

function tmpDb(tag: string): string {
  return path.join(tmpdir(), `crash-${tag}-${process.pid}-${Date.now()}.db`);
}
function cleanup(dbPath: string): void {
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) if (existsSync(f)) rmSync(f, { force: true });
}

describe("Stage 4: durable crash/replay (in-process behaviour)", () => {
  it("fence ON: charge commits once, replay is suppressed, side effect fires exactly once", async () => {
    const dbPath = tmpDb("on");
    cleanup(dbPath);
    const handle = openDb(dbPath);
    try {
      // Two distinct "processes" → two distinct pids logged.
      const a = await runPhase({ handle, runId: "run_x", phase: "A", fenceEnabled: true, pid: 1001 });
      const b = await runPhase({ handle, runId: "run_x", phase: "B", fenceEnabled: true, pid: 1002 });

      expect(a.charge.decision).toBe("COMMITTED");
      expect(b.charge.decision).toBe("SUPPRESSED");
      expect(b.email!.decision).toBe("COMMITTED");

      // The fake outside world saw the charge fire exactly once, the email once.
      expect(ledgerCount(handle, CHARGE.tool)).toBe(1);
      expect(ledgerCount(handle, EMAIL.tool)).toBe(1);

      const rows = fenceEventRows(handle);
      const commit = rows.find((r) => r.tool === CHARGE.tool && r.decision === "COMMITTED")!;
      const suppress = rows.find((r) => r.tool === CHARGE.tool && r.decision === "SUPPRESSED")!;
      expect(commit).toBeTruthy();
      expect(suppress).toBeTruthy();
      expect(commit.operation_id).toBe(suppress.operation_id); // same effect identity
      expect(commit.pid).toBe(1001);
      expect(suppress.pid).toBe(1002); // recorded by a different process
      expect(suppress.recorded_response).toContain("chargeId"); // the replayed response
    } finally {
      handle.close();
      cleanup(dbPath);
    }
  });

  it("fence OFF (control): the same crash/replay double-charges", async () => {
    const dbPath = tmpDb("off");
    cleanup(dbPath);
    const handle = openDb(dbPath);
    try {
      await runPhase({ handle, runId: "run_y", phase: "A", fenceEnabled: false, pid: 2001 });
      await runPhase({ handle, runId: "run_y", phase: "B", fenceEnabled: false, pid: 2002 });
      expect(ledgerCount(handle, CHARGE.tool)).toBe(2); // charged twice — the bug the fence prevents
      expect(ledgerCount(handle, EMAIL.tool)).toBe(1);
    } finally {
      handle.close();
      cleanup(dbPath);
    }
  });

  it("PROCESS B refuses to replay a run that isn't on disk", async () => {
    const dbPath = tmpDb("missing");
    cleanup(dbPath);
    const handle = openDb(dbPath);
    try {
      await expect(runPhase({ handle, runId: "nope", phase: "B", fenceEnabled: true })).rejects.toThrow(/not found on disk/);
    } finally {
      handle.close();
      cleanup(dbPath);
    }
  });
});

describe("Stage 4: durable crash/replay (REAL separate OS processes)", () => {
  const require_ = createRequire(import.meta.url);
  function resolveTsxCli(): string {
    for (const id of ["tsx/dist/cli.mjs", "tsx/package.json"]) {
      try {
        const p = require_.resolve(id);
        return id.endsWith("cli.mjs") ? p : path.join(path.dirname(p), "dist", "cli.mjs");
      } catch {
        /* try next */
      }
    }
    return path.resolve(HERE, "../../node_modules/tsx/dist/cli.mjs");
  }
  const TSX = resolveTsxCli();

  function spawnWorker(args: string[]): Promise<number | null> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [TSX, CLI, ...args], { stdio: "ignore" });
      child.on("exit", (code) => resolve(code));
      child.on("error", reject);
    });
  }

  it(
    "kills process A mid-charge, replays in process B, card charged exactly once",
    async () => {
      const dbPath = tmpDb("spawn");
      const runId = "run_spawn_42";
      cleanup(dbPath);
      try {
        const aCode = await spawnWorker(["--worker", "A", "--run", runId, "--db", dbPath]);
        expect(aCode).toBe(1); // process A really crashed (non-zero exit)

        const bCode = await spawnWorker(["--worker", "B", "--run", runId, "--db", dbPath]);
        expect(bCode).toBe(0); // process B completed the run

        const handle = openDb(dbPath);
        try {
          expect(ledgerCount(handle, CHARGE.tool)).toBe(1); // exactly once across two processes
          expect(ledgerCount(handle, EMAIL.tool)).toBe(1);
          const rows = fenceEventRows(handle);
          const commit = rows.find((r) => r.tool === CHARGE.tool && r.decision === "COMMITTED")!;
          const suppress = rows.find((r) => r.tool === CHARGE.tool && r.decision === "SUPPRESSED")!;
          expect(commit.operation_id).toBe(suppress.operation_id);
          expect(commit.pid).not.toBe(suppress.pid); // genuinely different OS pids
        } finally {
          handle.close();
        }
      } finally {
        cleanup(dbPath);
      }
    },
    40_000
  );
});
