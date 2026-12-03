import { existsSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Fence } from "./fence.js";
import { makeLedger, realTool } from "./ledger.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOG_PATH = join(HERE, "..", ".effect-log.json");

// The agent flow under test, and which of its tools are IRREVERSIBLE.
const RUN_ID = "order-7781";
const EFFECTS = { chargeCard: "IRREVERSIBLE", sendReceipt: "IRREVERSIBLE" };

// ── tiny ANSI helpers (no dependencies) ──────────────────────────────────────
const COLOR = !process.env.NO_COLOR && process.stdout.isTTY !== false;
const c = (code, s) => (COLOR ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = (s) => c("31", s);
const green = (s) => c("32", s);
const yellow = (s) => c("33", s);
const cyan = (s) => c("36", s);
const dim = (s) => c("90", s);
const bold = (s) => c("1", s);
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const pad = (s, w) => s + " ".repeat(Math.max(0, w - stripAnsi(s).length));

// ── narration ────────────────────────────────────────────────────────────────
// Tool labels stay short for the columns; the full recipient lives in the
// banner and in the committed-effects log dump below.
const label = (tool, input) =>
  tool === "chargeCard" ? `chargeCard($${input.amount})` : "sendReceipt";
const idOf = (tool, r) => (tool === "chargeCard" ? r.chargeId : r.messageId);

function narrateEvent(ev, note) {
  const lbl = label(ev.tool, ev.input);
  const id = idOf(ev.tool, ev.response);
  if (ev.type === "COMMITTED")
    note(`${pad(red("● FIRED"), 12)} ${lbl} → ${id}`);
  if (ev.type === "SUPPRESSED")
    note(`${pad(green("◌ SUPPRESSED"), 12)} ${lbl} → recorded ${id}`);
}

// The agent flow: charge the card, then send the receipt, then mark complete.
// `crash` throws AFTER both side effects committed but BEFORE the run finishes.
async function agentFlow(dispatch, note, { crash }) {
  const charge = await dispatch("chargeCard", { amount: 49 });
  await dispatch("sendReceipt", { to: "buyer@acme.com", chargeId: charge.chargeId });
  if (crash) throw new Error("run never finished");
  note(green("✓ run marked COMPLETE"));
}

// Run the whole crash-then-replay story for one column.
async function runScenario({ useFence }) {
  const ledger = makeLedger();
  const lines = [];
  const note = (s) => lines.push(s);

  // A fresh dispatcher per attempt. WITH fence, "fresh" means a brand-new Fence
  // that re-reads the durable effect log from disk — i.e. a restarted process
  // whose only memory of attempt #1 is what was committed to disk.
  const dispatcherFor = () => {
    if (!useFence) {
      return async (tool, input) => {
        const r = realTool(ledger, tool, input);
        narrateEvent({ type: "COMMITTED", tool, input, response: r }, note);
        return r;
      };
    }
    const fence = new Fence({
      effects: EFFECTS,
      runId: RUN_ID,
      logPath: LOG_PATH,
      onEvent: (ev) => narrateEvent(ev, note),
    });
    return (tool, input) => fence.dispatch(tool, input, () => realTool(ledger, tool, input));
  };

  note(dim("attempt #1"));
  try {
    await agentFlow(dispatcherFor(), note, { crash: true });
  } catch (e) {
    note(yellow("✗ CRASH — " + e.message));
  }

  note("");
  note(dim("attempt #2  (replay after restart)"));
  await agentFlow(dispatcherFor(), note, { crash: false });

  return {
    lines,
    charges: ledger.charges.length,
    receipts: ledger.receipts.length,
    total: ledger.totalCharged(),
  };
}

// ── rendering ────────────────────────────────────────────────────────────────
const W = 44;

function renderColumns(left, right) {
  const out = [];
  out.push(bold(red(pad("  WITHOUT fence", W))) + dim("│ ") + bold(green("WITH agent-fence")));
  out.push(dim("─".repeat(W) + "┼" + "─".repeat(W)));
  const rows = Math.max(left.lines.length, right.lines.length);
  for (let i = 0; i < rows; i++)
    out.push(pad("  " + (left.lines[i] ?? ""), W) + dim("│ ") + (right.lines[i] ?? ""));
  return out.join("\n");
}

function renderResult(without, withF) {
  const row = (name, l, r) =>
    `  ${pad(name, 16)} ${pad(red(l), 28)}${green(r)}`;
  return [
    "",
    bold("RESULT"),
    row("Card charged:", `${without.charges}×  ($${without.total})`, `${withF.charges}×  ($${withF.total})`),
    row("Receipts sent:", `${without.receipts}`, `${withF.receipts}`),
    "",
    withF.charges === 1 && withF.receipts === 1
      ? green(bold("  ✓ agent-fence turned a double-charge into exactly-once."))
      : red("  ✗ unexpected: fence did not enforce exactly-once."),
  ].join("\n");
}

function dumpEffectLog() {
  if (!existsSync(LOG_PATH)) return "";
  const data = JSON.parse(readFileSync(LOG_PATH, "utf8"));
  const committed = Object.values(data.committed);
  const short = (op) => op.slice(0, 10) + "…";
  const out = [
    "",
    cyan(bold("COMMITTED-EFFECTS LOG  ") + dim(`(durable on disk — this is what survives the crash)`)),
  ];
  for (const e of committed)
    out.push(
      `  ${pad(e.tool, 12)} op ${short(e.operationId)}  response ${JSON.stringify(e.response)}`
    );

  const suppressed = data.intents.filter((i) => i.status === "SUPPRESSED");
  out.push("");
  out.push(cyan(bold("SUPPRESSION DECISIONS  ") + dim("(replay: matched the log, skipped re-execution)")));
  for (const s of suppressed) {
    const rec = data.committed[s.operationId];
    out.push(
      `  ${pad(s.tool, 12)} op ${short(s.operationId)}  ${green("SUPPRESSED")} → returned recorded ${JSON.stringify(rec.response)}`
    );
  }
  return out.join("\n");
}

// ── main ─────────────────────────────────────────────────────────────────────
async function main() {
  rmSync(LOG_PATH, { force: true }); // start from a clean log every run

  console.log("");
  console.log(bold("  agent-fence — exactly-once side effects across a crash + replay"));
  console.log(dim("  flow:  chargeCard($49) → sendReceipt(buyer@acme.com) → mark complete"));
  console.log(dim("  crash: after both effects committed, before the run finished"));
  console.log("");

  const without = await runScenario({ useFence: false });
  const withF = await runScenario({ useFence: true });

  console.log(renderColumns(without, withF));
  console.log(renderResult(without, withF));
  console.log(dumpEffectLog());
  console.log("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
