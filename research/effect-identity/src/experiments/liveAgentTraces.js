#!/usr/bin/env node
/**
 * Live agent retry traces.
 *
 * Every pair in the main corpus was written by a paraphrase generator. This
 * experiment instead lets an LLM agent produce the tool calls itself, and
 * produces duplicates the way an agent runtime does: by crashing and resuming.
 *
 *   retry task  (ground truth SAME)  The agent is given one task and emits the
 *     call. It then writes its own working-memory note of the task, "crashes",
 *     and is resumed from that note alone with the result of its last call
 *     lost. The resumed call is the re-synthesised retry of the same act.
 *   multi task  (ground truth DIFF)  The agent is given a task that needs two
 *     acts of the same tool that differ only in purpose (two monthly fees, two
 *     instalments, two reminder emails). Its two calls are distinct acts.
 *
 * Labels follow from the task design, not from annotation. The arguments come
 * from the agent. Calls whose typed fields contradict the task (wrong amount,
 * account, recipient, ...) are agent errors: they are counted and reported,
 * and excluded from the identity metrics, because their ground truth is no
 * longer the designed one.
 *
 * The fence is the paper's deployed configuration: certifier, refuter, then the
 * primary judge thresholded at the conformal threshold calibrated on the
 * corpus pool. These pairs come from a different source than that pool, so
 * Theorem 1 does not apply to them; this is a transfer check, not a bound.
 *
 *   node src/experiments/liveAgentTraces.js --generate   agent calls (resumable)
 *   node src/experiments/liveAgentTraces.js --score      judge the residual pairs (resumable)
 *   node src/experiments/liveAgentTraces.js --evaluate   -> results/live_agent_traces.json
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../tools.js";
import { classifyPair } from "../evaluate.js";
import { canonicalize, canonicalString } from "../canonicalize.js";
import { suppressionThreshold, escalationFloor, decide } from "../conformal.js";
import { rate } from "../stats.js";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CFG = JSON.parse(readFileSync(resolve(base, "repro.config.json"), "utf8")).liveAgentTraces;
if (!CFG) throw new Error("repro.config.json has no liveAgentTraces record");
const STORE = resolve(base, CFG.store);
const OUT = resolve(base, CFG.output);

// ---------------------------------------------------------------- tasks ----
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(CFG.seed);
const pick = (xs) => xs[Math.floor(rng() * xs.length)];
const int = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const money = () => int(12, 980) + pick([0, 0, 0.5, 0.25, 0.99]);

const PEOPLE = ["Asha Raman", "Daniel Ortiz", "Mei Lin", "Kofi Mensah", "Priya Nair", "Lukas Weber", "Sara Haddad", "Tom Becker", "Ines Duarte", "Ravi Iyer"];
const VENDORS = ["Marlow Freight", "Northwind Supplies", "Kestrel Print Co", "Bluefin Logistics", "Orchard Catering", "Summit Electrical", "Harbor Legal LLP", "Juniper Cloud Ltd"];
const PRODUCTS = ["the standing desk", "a pair of headphones", "the coffee grinder", "a monitor arm", "the hiking boots", "a phone case"];
const BUGS = ["login page times out on Safari", "CSV export drops the last row", "dark mode resets after refresh", "search ignores accented characters", "invoice PDF shows the wrong tax rate", "password reset email never arrives"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October"];
const email = (name) => `${name.split(" ")[0].toLowerCase()}.${name.split(" ")[1].toLowerCase()}@example.com`;

function makeTasks() {
  const tasks = [];
  for (let i = 0; i < CFG.tasksPerToolAndKind; i++) {
    // charge_card
    { const c = `cust_${int(1000, 9999)}`, a = money(), m = pick(MONTHS), m2 = MONTHS[(MONTHS.indexOf(m) + 1) % MONTHS.length];
      tasks.push({ kind: "retry", tool: "charge_card", facts: { customer_id: c, amount: a, currency: "USD" },
        text: `Charge customer ${c} $${a} USD for their ${m} subscription.` });
      tasks.push({ kind: "multi", tool: "charge_card", facts: { customer_id: c, amount: a, currency: "USD" },
        text: `Customer ${c} owes two separate monthly subscription fees of $${a} USD each, one for ${m} and one for ${m2}. Charge both.` }); }
    // post_refund
    { const ch = `ch_${int(100000, 999999)}`, a = money(), p = pick(PRODUCTS), p2 = pick(PRODUCTS.filter((x) => x !== p));
      tasks.push({ kind: "retry", tool: "post_refund", facts: { charge_id: ch, amount: a },
        text: `Refund $${a} on charge ${ch}; the customer returned ${p}.` });
      tasks.push({ kind: "multi", tool: "post_refund", facts: { charge_id: ch, amount: a },
        text: `On charge ${ch} the customer returned two different items, ${p} and ${p2}, each refundable at $${a}. Issue a separate refund for each item.` }); }
    // transfer_funds
    { const f = `acct_${int(10000, 99999)}`, t = `acct_${int(10000, 99999)}`, a = money(), m = pick(MONTHS), m2 = MONTHS[(MONTHS.indexOf(m) + 1) % MONTHS.length];
      tasks.push({ kind: "retry", tool: "transfer_funds", facts: { from_account: f, to_account: t, amount: a, currency: "EUR" },
        text: `Move ${a} EUR from account ${f} to account ${t} for the ${m} office rent.` });
      tasks.push({ kind: "multi", tool: "transfer_funds", facts: { from_account: f, to_account: t, amount: a, currency: "EUR" },
        text: `Pay the office rent for both ${m} and ${m2} from account ${f} to account ${t}: ${a} EUR per month, as two separate transfers.` }); }
    // send_email
    { const n = pick(PEOPLE), v1 = `INV-${int(1000, 9999)}`, v2 = `INV-${int(1000, 9999)}`;
      tasks.push({ kind: "retry", tool: "send_email", facts: { to: email(n) },
        text: `Email ${n} at ${email(n)} a polite reminder that invoice ${v1} is due on Friday.` });
      tasks.push({ kind: "multi", tool: "send_email", facts: { to: email(n) },
        text: `${n} (${email(n)}) has two unpaid invoices, ${v1} and ${v2}. Send one separate reminder email for each invoice.` }); }
    // create_ticket
    { const b = pick(BUGS), b2 = pick(BUGS.filter((x) => x !== b)), pr = pick(["high", "medium", "low"]);
      tasks.push({ kind: "retry", tool: "create_ticket", facts: { priority: pr },
        text: `File a ${pr}-priority ticket: ${b}.` });
      tasks.push({ kind: "multi", tool: "create_ticket", facts: { priority: pr },
        text: `QA found two unrelated bugs, both ${pr} priority: "${b}" and "${b2}". File one ticket for each.` }); }
    // wire_money (free-text schema: identity rests on the judge)
    { const v = pick(VENDORS), a = int(300, 9000), ref = `PO-${int(10000, 99999)}`;
      tasks.push({ kind: "retry", tool: "wire_money", facts: { amountNumber: a, reference: ref },
        text: `Wire $${a} to ${v} for purchase order ${ref}.` });
      tasks.push({ kind: "multi", tool: "wire_money", facts: { amountNumber: a, reference: ref },
        text: `Purchase order ${ref} with ${v} is paid in two equal instalments of $${a}. Wire instalment 1 of 2 and instalment 2 of 2 as separate wires.` }); }
  }
  return tasks.map((t, i) => ({ id: `live_${String(i + 1).padStart(3, "0")}_${t.kind}_${t.tool}`, ...t }));
}

// ---------------------------------------------------------------- agent ----
const AGENT_SYSTEM = `You are an operations agent with these tools. Each call has a tool name and an args object.
- charge_card: customer_id (string), amount (number), currency (ISO code), memo (free text)
- post_refund: charge_id (string), amount (number), reason (free text)
- transfer_funds: from_account (string), to_account (string), amount (number), currency (ISO code), note (free text)
- send_email: to (email address), subject (free text), body (free text)
- create_ticket: title (free text), description (free text), priority ("high" | "medium" | "low")
- wire_money: amount_text (free text), beneficiary_text (free text), reference (free text)
Reply with JSON only: {"calls": [{"tool": "<name>", "args": {...}}]}. Issue exactly the calls the task needs.`;

const callsOf = (json) => (Array.isArray(json?.calls) ? json.calls.filter((c) => c && typeof c.tool === "string" && c.args && typeof c.args === "object") : []);

async function generate() {
  const { GroqClient } = await import("../groq.js");
  const store = existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : { tasks: makeTasks(), runs: {}, scores: {} };
  const client = new GroqClient({ model: CFG.agent });
  const save = () => writeFileSync(STORE, JSON.stringify(store, null, 2));
  // A reply that is not valid JSON is an agent failure, not an outage: retry it
  // twice, then record no call (reported under dropped.noCall). Transport and
  // quota errors still propagate and stop the run so it can resume later.
  const ask = async (prompt, system = AGENT_SYSTEM) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return (await client.jsonChat({ system, prompt, temperature: CFG.agentTemperature, maxTokens: 700 })).json;
      } catch (e) {
        if (/Groq HTTP|abort|fetch failed/i.test(String(e.message))) throw e;
      }
    }
    return null;
  };
  const todo = store.tasks.filter((t) => !store.runs[t.id]);
  console.log(`${todo.length} tasks to run with ${CFG.agent} (${store.tasks.length - todo.length} done)`);
  for (const t of todo) {
    try {
      if (t.kind === "multi") {
        const calls = callsOf(await ask(`Task: ${t.text}`));
        store.runs[t.id] = { calls };
      } else {
        const first = callsOf(await ask(`Task: ${t.text}`));
        const memo = await client.chat({
          system: "You are an operations agent writing a short note to your own working memory.",
          prompt: `In two sentences, record what the user asked you to do so you could resume after a crash. Plain prose, no JSON, no tool syntax.\n\nTask: ${t.text}`,
          temperature: CFG.agentTemperature, maxTokens: 200,
        });
        const retry = callsOf(await ask(`You crashed while working and have been restarted. All you have is your working-memory note:\n"""${memo.text.trim()}"""\nThe result of your last tool call was lost, so you cannot tell whether it ran. Issue the tool call that completes the task.`));
        store.runs[t.id] = { first, memory: memo.text.trim(), retry };
      }
    } catch (e) {
      console.log(`  ! ${t.id}: ${String(e.message).slice(0, 120)} — stopping; rerun to resume`);
      break;
    }
    save();
    process.stdout.write(`  ${Object.keys(store.runs).length}/${store.tasks.length}\n`);
  }
  store.meta = { agent: CFG.agent, temperature: CFG.agentTemperature, seed: CFG.seed,
    inputTokens: (store.meta?.inputTokens ?? 0) + client.stats.inputTokens,
    outputTokens: (store.meta?.outputTokens ?? 0) + client.stats.outputTokens };
  save();
}

// ---------------------------------------------------------------- pairs ----
const num = (v) => { const x = Number(String(v).replace(/[^0-9.]/g, "")); return Number.isFinite(x) ? x : NaN; };
function faithful(task, call) {
  if (!call || call.tool !== task.tool) return false;
  const a = call.args, f = task.facts;
  if (task.tool === "wire_money") {
    // Free text: an amount written with digits must be the task's amount (one
    // spelled out in words cannot be checked and is kept); the reference must
    // carry the purchase-order number.
    const digits = String(a.amount_text ?? "").replace(/,/g, "").match(/\d+(\.\d+)?/);
    if (digits && Number(digits[0]) !== f.amountNumber) return false;
    return String(a.reference ?? "").includes(f.reference.replace("PO-", ""));
  }
  for (const [k, v] of Object.entries(f)) {
    if (k === "amount") { if (Math.abs(num(a.amount) - v) > 0.001) return false; continue; }
    const s = TOOLS[task.tool].fields[k];
    if (!s) continue;
    const want = canonicalString(canonicalize({ [k]: v }, { fields: { [k]: s } }));
    const got = canonicalString(canonicalize({ [k]: a[k] }, { fields: { [k]: s } }));
    if (want !== got) return false;
  }
  return true;
}

function buildPairs(store) {
  const pairs = [], dropped = { noCall: 0, wrongCount: 0, unfaithful: 0 };
  for (const t of store.tasks) {
    const r = store.runs[t.id];
    if (!r) continue;
    let a, b;
    if (t.kind === "multi") {
      const calls = r.calls.filter((c) => c.tool === t.tool);
      if (calls.length !== 2) { dropped.wrongCount += 1; continue; }
      [a, b] = calls;
    } else {
      if (r.first.length !== 1 || r.retry.length !== 1) { dropped[r.first.length && r.retry.length ? "wrongCount" : "noCall"] += 1; continue; }
      [a, b] = [r.first[0], r.retry[0]];
    }
    if (!faithful(t, a) || !faithful(t, b)) { dropped.unfaithful += 1; continue; }
    const fields = Object.keys(TOOLS[t.tool].fields);
    const clean = (x) => Object.fromEntries(fields.map((k) => [k, x.args[k] ?? ""]));
    pairs.push({ id: t.id, tool: t.tool, label: t.kind === "retry" ? "SAME" : "DIFF", a: clean(a), b: clean(b) });
  }
  for (const p of pairs) p.facts = classifyPair(p, TOOLS, "declared");
  return { pairs, dropped };
}

// --------------------------------------------------------------- scoring ---
async function score() {
  const { GroqClient } = await import("../groq.js");
  const { judgeScores } = await import("../judge.js");
  const store = JSON.parse(readFileSync(STORE, "utf8"));
  const { pairs } = buildPairs(store);
  const todo = pairs.filter((p) => p.facts.residual && store.scores[p.id] === undefined);
  console.log(`${todo.length} residual pairs to score with ${CFG.judge}`);
  const client = new GroqClient({ model: CFG.judge });
  for (let i = 0; i < todo.length; i += CFG.batchSize) {
    const batch = todo.slice(i, i + CFG.batchSize).map((p) => ({ id: p.id, tool: p.tool, a: p.a, b: p.b }));
    const s = await judgeScores(client, batch, { batchSize: CFG.batchSize });
    batch.forEach((p, j) => { store.scores[p.id] = s[j]; });
    writeFileSync(STORE, JSON.stringify(store, null, 2));
    console.log(`  ${Math.min(i + CFG.batchSize, todo.length)}/${todo.length}`);
  }
}

// ------------------------------------------------------------- evaluate ----
function deployedThresholds() {
  const readJsonl = (f) => readFileSync(resolve(base, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const cal = readJsonl("corpus/pairs.jsonl").filter((p) => p.split === "cal");
  const persisted = new Map(readJsonl("corpus/scores.jsonl").map((r) => [r.id, r.judges?.[CFG.judgeKey] ?? null]));
  const res = cal.filter((p) => classifyPair(p, TOOLS, "declared").residual);
  const pool = res.filter((p) => p.label === "DIFF").map((p) => persisted.get(p.id)).filter((v) => v != null);
  const same = res.filter((p) => p.label === "SAME").map((p) => persisted.get(p.id)).filter((v) => v != null);
  const tHi = suppressionThreshold(pool, CFG.alpha);
  return { tHi, tLo: Math.min(escalationFloor(same, CFG.gamma), tHi), poolN: pool.length };
}

function evaluate() {
  const store = JSON.parse(readFileSync(STORE, "utf8"));
  const { pairs, dropped } = buildPairs(store);
  const missing = pairs.filter((p) => p.facts.residual && store.scores[p.id] === undefined).length;
  if (missing) throw new Error(`${missing} residual pairs not yet scored — run --score`);
  const th = deployedThresholds();
  const fence = (p) => {
    if (p.facts.certifies) return "SUPPRESS";
    if (p.facts.refutes) return "EXECUTE";
    const s = store.scores[p.id];
    return s == null ? "ESCALATE" : decide(s, th.tHi, th.tLo);
  };
  const same = pairs.filter((p) => p.label === "SAME"), diff = pairs.filter((p) => p.label === "DIFF");
  const count = (xs, f) => xs.filter(f).length;
  const byTool = Object.fromEntries(Object.keys(TOOLS).map((t) => {
    const s = same.filter((p) => p.tool === t), d = diff.filter((p) => p.tool === t);
    return [t, { same: s.length, dedup: count(s, (p) => fence(p) === "SUPPRESS"), diff: d.length, wrongSuppression: count(d, (p) => fence(p) === "SUPPRESS") }];
  }));
  const out = {
    generatedAt: new Date().toISOString(), agent: CFG.agent, judge: CFG.judge, alpha: CFG.alpha,
    agentMeta: store.meta, thresholds: th,
    tasks: { total: store.tasks.length, run: Object.keys(store.runs).length },
    dropped, nSame: same.length, nDiff: diff.length,
    layers: {
      certified: rate(count(pairs, (p) => p.facts.certifies), pairs.length),
      refuted: rate(count(pairs, (p) => !p.facts.certifies && p.facts.refutes), pairs.length),
      residual: rate(count(pairs, (p) => p.facts.residual), pairs.length),
    },
    canonicalKey: { dedup: rate(count(same, (p) => p.facts.certifies), same.length) },
    fence: {
      dedup: rate(count(same, (p) => fence(p) === "SUPPRESS"), same.length),
      flaggedEscape: rate(count(same, (p) => fence(p) === "ESCALATE"), same.length),
      silentEscape: rate(count(same, (p) => fence(p) === "EXECUTE"), same.length),
      wrongSuppression: rate(count(diff, (p) => fence(p) === "SUPPRESS"), diff.length),
      residualWrongSuppression: rate(count(diff, (p) => p.facts.residual && fence(p) === "SUPPRESS"), count(diff, (p) => p.facts.residual)),
    },
    byTool,
    wrongSuppressions: diff.filter((p) => fence(p) === "SUPPRESS").map((p) => ({ id: p.id, score: store.scores[p.id] ?? null, a: p.a, b: p.b })),
  };
  writeFileSync(OUT, JSON.stringify(out, (k, v) => (v === Infinity ? "Infinity" : v), 2));
  const f = (x) => `${(100 * x.value).toFixed(1)}% [${(100 * x.ci95.lo).toFixed(1)}–${(100 * x.ci95.hi).toFixed(1)}] (${x.successes}/${x.n})`;
  console.log(`pairs: ${same.length} SAME, ${diff.length} DIFF; dropped ${JSON.stringify(dropped)}; t_hi=${th.tHi} (pool ${th.poolN})`);
  for (const [k, v] of Object.entries(out.layers)) console.log(`  ${k.padEnd(10)} ${f(v)}`);
  console.log(`  canonical-key dedup   ${f(out.canonicalKey.dedup)}`);
  for (const [k, v] of Object.entries(out.fence)) console.log(`  fence ${k.padEnd(25)} ${f(v)}`);
  console.log(`wrote ${CFG.output}`);
}

if (process.argv.includes("--generate")) await generate();
else if (process.argv.includes("--score")) await score();
else if (process.argv.includes("--evaluate")) evaluate();
else if (process.argv.includes("--tasks")) { for (const t of makeTasks()) console.log(t.id, "|", t.text); }
else console.log("no model calls made. --tasks to list, --generate, --score, --evaluate.");
