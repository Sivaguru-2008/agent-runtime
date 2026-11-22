/**
 * Spine runner:  npm start "<prompt>"
 *
 * Runs a real Groq/Llama call through the full pipeline, persists every stage to
 * one SQLite db keyed by runId, then prints the UNIFIED PANEL assembled FROM
 * that db — plus two proofs: `SELECT * FROM fence_events` (real COMMIT/SUPPRESS
 * rows) and a single query joining all nine tables on run_id.
 *
 *   npm start "Charge customer cust_9 $49"   # one ad-hoc prompt
 *   npm start                                # two built-in demo prompts
 *   npm start -- --offline                   # deterministic, no network
 */
import { existsSync, rmSync } from "node:fs";
import { GroqClient, ScriptedClient } from "../llm/client.js";
import type { ChatRequest, LLMClient } from "../llm/client.js";
import { renderPanel } from "../panel.js";
import { SpineDB, NINE_TABLES } from "./db.js";
import { Spine } from "./orchestrator.js";

const DEMO_PROMPTS = [
  "Charge customer cust_9 $49 for their annual subscription.",
  "Email the Q4 revenue report to cfo@acme.com.",
];

interface Args {
  offline: boolean;
  db: string;
  prompt: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { offline: false, db: "agent-runtime-spine.db", prompt: null };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--offline" || a === "--replay") args.offline = true;
    else if (a === "--db") args.db = argv[++i] ?? args.db;
    else positional.push(a);
  }
  if (positional.length) args.prompt = positional.join(" ");
  return args;
}

// Deterministic offline brain: picks the response by the system prompt so it
// works regardless of call order/count.
function offlineClient(): LLMClient {
  const responder = (req: ChatRequest): string => {
    if ((req.system ?? "").includes("quality evaluator")) {
      return JSON.stringify({
        userGotWhatTheyAsked: true,
        completenessScore: 85,
        accuracyScore: 90,
        confidenceScore: 88,
        missingElements: [],
        hallucinations: [],
        overallVerdict: "SUCCESS",
        verdictReason: "Offline deterministic evaluation: requested action carried out exactly once.",
      });
    }
    const task = req.prompt.toLowerCase();
    if (task.includes("email") || task.includes("send")) {
      const to = req.prompt.match(/[\w.+-]+@[\w.-]+\.\w+/)?.[0] ?? "user@acme.com";
      return JSON.stringify({
        answer: `Sent the email to ${to} once; an identical retry was suppressed by the fence.`,
        action: { tool: "send_email", input: { to, subject: "Q4 revenue report", body: "See attached." } },
      });
    }
    const customer = req.prompt.match(/cust[_-]\w+/)?.[0] ?? "cust_1";
    const amount = Number(req.prompt.match(/\$\s*(\d+(?:\.\d+)?)/)?.[1] ?? 49);
    return JSON.stringify({
      answer: `Charged ${customer} $${amount} once; an identical retry was suppressed by the fence.`,
      action: { tool: "charge_card", input: { customer, amountUsd: amount } },
    });
  };
  return new ScriptedClient([], responder);
}

function pickClient(offline: boolean): { client: LLMClient; label: string } {
  if (!offline && GroqClient.isAvailable()) {
    try {
      const client = new GroqClient();
      return { client, label: `live Groq (${client.model})` };
    } catch {
      /* fall through */
    }
  }
  if (!offline) console.warn("⚠  No GROQ_API_KEY found — using the deterministic offline brain.\n");
  return { client: offlineClient(), label: "deterministic offline brain (real pipeline, fence & db)" };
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

function printFenceEvents(rows: Array<Record<string, unknown>>): void {
  console.log("\n" + "═".repeat(72));
  console.log("SELECT * FROM fence_events;   (real Stage-4 COMMIT / SUPPRESS rows)");
  console.log("═".repeat(72));
  if (rows.length === 0) {
    console.log("(no rows)");
    return;
  }
  const head = `${"run_id".padEnd(10)} ${"step".padEnd(4)} ${"tool".padEnd(13)} ${"decision".padEnd(10)} ${"operation_id".padEnd(14)} reason`;
  console.log(head);
  console.log("─".repeat(72));
  for (const r of rows) {
    const runId = String(r.run_id).slice(0, 8) + "…";
    const op = String(r.operation_id).slice(0, 12) + "…";
    const reason = String(r.reason).slice(0, 50);
    console.log(
      `${runId.padEnd(10)} ${String(r.step).padEnd(4)} ${String(r.tool).padEnd(13)} ${String(r.decision).padEnd(10)} ${op.padEnd(14)} ${reason}`
    );
  }
}

function printJoinProof(db: SpineDB, runIds: string[]): void {
  console.log("\n" + "═".repeat(72));
  console.log("PROOF — ONE query JOINing all 9 tables on run_id → one complete run/row");
  console.log("tables: " + NINE_TABLES.join(" · "));
  console.log("═".repeat(72));
  for (const runId of runIds) {
    const row = db.completeRunRow(runId);
    if (!row) {
      console.log(`${runId}: (missing)`);
      continue;
    }
    console.log(JSON.stringify(row));
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const { client, label } = pickClient(args.offline);
  resetDb(args.db);
  const db = new SpineDB(args.db);
  const spine = new Spine(client, db);

  const prompts = args.prompt ? [args.prompt] : DEMO_PROMPTS;

  console.log(`\nagent-runtime SPINE — one runId, nine tables, panel from SQLite`);
  console.log(`engine: ${label}`);
  console.log(`db: ${args.db}   prompts: ${prompts.length}`);

  const runIds: string[] = [];
  for (let i = 0; i < prompts.length; i++) {
    const prompt = prompts[i]!;
    console.log("\n" + "█".repeat(72));
    console.log(`PROMPT ${i + 1}/${prompts.length}: ${prompt}`);
    console.log("█".repeat(72));

    const runId = await spine.createRun(prompt);
    runIds.push(runId);

    // The panel renders the RunContext ASSEMBLED FROM THE DB — not in-memory state.
    const ctx = db.assembleRunContext(runId);
    if (!ctx) {
      console.error(`run ${runId} could not be assembled from the db`);
      continue;
    }
    const intel = db.assembleIntelligence();
    console.log(`\nANSWER: ${ctx.finalResponse}\n`);
    console.log(renderPanel(ctx, intel));
  }

  // Proof #1: the fence events from this session.
  printFenceEvents(db.allFenceEvents(runIds));
  // Proof #2: every run is complete across all nine tables, joined by runId.
  printJoinProof(db, runIds);

  console.log("");
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
