# The runtime spine

The orchestrator that wires the stages together and runs **one real prompt end
to end**. Every stage writes to **one SQLite db keyed by `runId`**; the unified
panel is rendered from that db — not from in-memory state.

```bash
npm start "Charge customer cust_9 $49 for their annual subscription."
npm start                  # two built-in demo prompts
npm start -- --offline     # deterministic, no network (real fence + db)

npm run crash              # ← the headline: a REAL durable crash/replay
```

## The headline proof — `npm run crash`

> Kill the agent mid-charge, restart it, the card is still charged **exactly
> once**. The whole pitch in one command.

`npm run crash` spawns the flow `charge_card($120, cust_42) → send_email(receipt)`
across **two separate OS processes** sharing nothing but one SQLite file on disk:

- **Process A** charges the card, the fence COMMITs the effect to disk, then the
  process is **hard-killed** (`process.exit(1)`) *after* the commit is durable
  but *before* the receipt is sent and *before* the run is marked complete.
- **Process B** is a fresh process. It loads the in-flight run from disk and
  replays from the start. `charge_card` is dispatched **again** — the fence
  finds the committed `operation_id` on disk, **SUPPRESSES** re-execution, and
  replays the recorded response. `send_email` then runs for the first time.

It prints `SELECT * FROM fence_events` (the COMMIT from process A and the
SUPPRESS from process B share one `operation_id` but carry **different pids**), a
side-effect ledger, and a fence-**on vs off** diff: with the fence the card is
charged once ($120); with it disabled the same crash/replay double-charges
($240). The control is the failing case made visible. Code:
[`crashReplay.ts`](./crashReplay.ts) (core) + [`crashReplayCli.ts`](./crashReplayCli.ts)
(driver + worker); locked by `test/crashReplay.test.ts`, which spawns the two
processes for real.

`npm start` makes a **real Groq/Llama call** (reads `GROQ_API_KEY` from
`apps/api/.env`) and falls back to a deterministic offline brain if no key is
present. After each run it prints the panel, then two proofs:

1. `SELECT * FROM fence_events` — real Stage-4 `COMMITTED` / `SUPPRESSED` rows.
2. One query JOINing all nine tables on `run_id` → a single complete-run row.

## The contract — nine tables, one runId

`db.ts` defines exactly nine per-run tables, all connected by `run_id`:

| # | table | stage | rows/run |
|---|-------|-------|----------|
| 1 | `runs` | 0 | 1 |
| 2 | `preflight_analyses` | 1 | 1 |
| 3 | `stream_signals` | 2 | 0..N |
| 4 | `step_validations` | 3 | 0..N |
| 5 | `fence_events` | 4 | 0..N |
| 6 | `interventions` | 6 | 0..N |
| 7 | `causal_chains` | 5 | 0..1 |
| 8 | `final_evaluations` | 8 | 0..1 |
| 9 | `run_faults` | 7 | 0..N |

(Plus cross-run `pattern_aggregates` / `preflight_scores`, and agent-fence's own
`fence_committed_effects` / `fence_intents` in the same db.) The orchestrator
calls `assembleRunContext(runId)` at the end, reading all nine tables back, and
the panel renders that.

## What's real vs. stubbed

| stage | status | where |
|-------|--------|-------|
| 4 — Fence enforcement | **REAL** — the actual `agent-fence` engine over shared SQLite; emits `COMMITTED`/`SUPPRESSED` | `orchestrator.ts` + `../stages/fenceEnforcement.ts` |
| 8 — Quality evaluator | **REAL** — a second Groq/Llama call judging the answer | `orchestrator.ts` + `../stages/qualityEvaluator.ts` |
| 1, 2, 3, 7 | stub — typed, write placeholder rows, `// TODO` pointing at the real impl | `stages.ts` |
| 5 — Causal, 6 — Intervention | stub — **read their inputs from the db by `runId`**, never from a passed-in object | `stages.ts` (`stageCausal`, `stageIntervention`) |

Each stub returns a valid object of the real interface and inserts a row, so the
schema and the panel are exercised end to end from day one. The full
implementations of every stage already live in `../stages/*.ts`; swapping a stub
for the real stage is a one-line change in `orchestrator.ts`.

## The agent + the fence

The agent makes one real LLM call to choose the single irreversible action and
produce the answer, then the orchestrator dispatches that action through the
fence **twice** — the first dispatch `COMMIT`s the effect, the second (an
in-process retry) is `SUPPRESS`ed and the recorded response is replayed. That
proves the algorithm per run in `fence_events`, but it never leaves memory.

For the guarantee that actually survives **process death** — a commit on disk
that a brand-new process reads back to suppress a re-charge — run
[`npm run crash`](#the-headline-proof--npm-run-crash). The in-process demo
proves the logic; the crash command proves the durability.
