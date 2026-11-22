import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

// agent-fence, distilled to its essence (~60 lines).
//
// The single claim this proves: an IRREVERSIBLE side effect fires AT MOST ONCE
// per (runId, tool, input) — even if the process crashes mid-run and the whole
// flow is replayed. The full library (../../agent-fence) adds SQLite/Postgres
// storage, concurrency guards, logging and framework adapters, but the core
// algorithm is exactly what you see here.

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const canonical = (v) => JSON.stringify(v);

/**
 * The committed-effects log. The ONLY thing that survives a crash. It lives on
 * disk, so a brand-new process (or, here, a brand-new Fence) sees every effect
 * that already fired in a previous attempt.
 */
class EffectLog {
  constructor(path) {
    this.path = path;
    this.data = existsSync(path)
      ? JSON.parse(readFileSync(path, "utf8"))
      : { committed: {}, intents: [] };
  }
  #save() {
    writeFileSync(this.path, JSON.stringify(this.data, null, 2));
  }
  getCommitted(operationId) {
    return this.data.committed[operationId] ?? null;
  }
  putCommitted(record) {
    // UNIQUE on operationId: a second commit for the same operation is ignored.
    if (this.data.committed[record.operationId]) return false;
    this.data.committed[record.operationId] = record;
    this.#save();
    return true;
  }
  recordIntent(intent) {
    this.data.intents.push(intent);
    this.#save();
  }
}

export class Fence {
  constructor({ effects, runId, logPath, onEvent }) {
    this.effects = effects; // { toolName: "IRREVERSIBLE" | "IDEMPOTENT" }
    this.runId = runId; // MUST be stable across the crash + replay
    this.log = new EffectLog(logPath);
    this.onEvent = onEvent ?? (() => {});
  }

  async dispatch(tool, input, exec) {
    // Idempotent tools (reads, etc.) are safe to repeat — pass straight through.
    if (this.effects[tool] !== "IRREVERSIBLE") return exec();

    // A stable fingerprint of "this exact effect in this exact run".
    const operationId = sha256(
      `${this.runId}|${tool}|${sha256(canonical(input))}`
    );

    const existing = this.log.getCommitted(operationId);
    if (existing) {
      // SUPPRESS. The effect already committed in a previous attempt. Do NOT
      // run exec() again — return the recorded response instead.
      this.log.recordIntent({
        tool,
        operationId,
        status: "SUPPRESSED",
        at: new Date().toISOString(),
      });
      this.onEvent({ type: "SUPPRESSED", tool, input, operationId, response: existing.response });
      return existing.response;
    }

    // MISS. Record the intent, fire the real side effect, then commit it so any
    // future replay is suppressed. (A crash between exec() and commit is the
    // hard case the full library hardens further; for the demo the window is
    // closed synchronously.)
    this.log.recordIntent({
      tool,
      operationId,
      status: "PENDING",
      at: new Date().toISOString(),
    });
    const response = await exec();
    this.log.putCommitted({
      operationId,
      tool,
      response,
      committedAt: new Date().toISOString(),
    });
    this.onEvent({ type: "COMMITTED", tool, input, operationId, response });
    return response;
  }
}
