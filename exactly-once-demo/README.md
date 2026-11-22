# exactly-once-demo

**One claim, proved in one terminal screen:** when an AI agent does something
irreversible — charge a card, send an email — and the run crashes and gets
replayed, [`agent-fence`](https://github.com/Sivaguru-2008/agent-runtime/tree/main/agent-fence)
makes that side effect fire **exactly once**.

## Run it

```bash
npm i      # zero dependencies — installs nothing, just makes `npm start` work
npm start
```

Requires Node 18+. No build step, no native modules, no real Stripe/email.

## What it shows

The agent flow is `chargeCard($49)` → `sendReceipt(buyer@acme.com)` → mark
complete. We let it run, then simulate a crash **after both side effects
committed but before the run finished**, then replay the run from the top —
the exact situation that double-charges customers in real agent systems.

Two columns, same crash, same replay:

| | replay outcome |
|---|---|
| **WITHOUT fence** | card charged **twice ($98)**, **two** receipts sent |
| **WITH agent-fence** | replay sees the committed effects, suppresses re-execution, returns the recorded result → **charged once ($49), one receipt** |

The run ends with a dump of the **committed-effects log** — the durable record
that survives the crash — plus the **suppression decisions** the fence made on
replay and the exact recorded response it returned instead of re-firing.

## How it works (the whole idea, in ~60 lines)

`src/fence.js` is `agent-fence`'s core mechanism, distilled:

1. Each irreversible call gets a stable `operationId = hash(runId, tool, input)`.
2. Before firing, check the **durable committed-effects log**.
3. **Hit** → suppress: return the recorded response, never run the effect again.
4. **Miss** → fire the real effect, then commit the result so any future replay
   is suppressed.

The committed-effects log lives on disk (`.effect-log.json`), so the replay is
driven by a **brand-new `Fence` that re-reads the log from disk** — i.e. a
restarted process whose only memory of the first attempt is what was committed.
Idempotent tools (reads) are never fenced; only `IRREVERSIBLE` effects are.

`src/ledger.js` is a fake Stripe + email provider that does no real I/O — it
just **counts** side effects, so "charged twice" is a literal array length.

## Files

- `src/demo.js` — the scenario, the two-column diff, and the log dump (`npm start`)
- `src/fence.js` — the distilled fence + on-disk committed-effects log
- `src/ledger.js` — the fake side-effect counter

The production library adds SQLite/Postgres storage, concurrency guards, audit
logging, and OpenAI / Anthropic / LangChain adapters — but the guarantee you
see here is exactly the one it ships.
