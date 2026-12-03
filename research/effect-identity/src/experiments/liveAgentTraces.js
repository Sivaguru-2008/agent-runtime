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
// --set v1 (default): the original 96 tasks. --set v2: the varied task set
// (makeTasksV2 below). --set all: evaluate only, pooling v1 and v2.
const SET = (() => { const i = process.argv.indexOf("--set"); return i > 0 ? process.argv[i + 1] : "v1"; })();
const REPRO = JSON.parse(readFileSync(resolve(base, "repro.config.json"), "utf8"));
const CFG_V1 = REPRO.liveAgentTraces, CFG_V2 = REPRO.liveAgentTracesV2;
if (!CFG_V1) throw new Error("repro.config.json has no liveAgentTraces record");
if (SET !== "v1" && !CFG_V2) throw new Error("repro.config.json has no liveAgentTracesV2 record");
const CFG = SET === "v2" ? CFG_V2 : SET === "all" ? { ...CFG_V1, output: CFG_V2.pooledOutput } : CFG_V1;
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

// ------------------------------------------------------- varied tasks (v2) --
// New scenarios and new ways for duplicates and distinct acts to arise.
//   reask     (SAME) the user, hearing nothing back, re-asks in their own words
//                    (written by a user-simulator call); a fresh session acts on it
//   handoff   (SAME) the agent writes a bulleted shift-handoff note; a colleague
//                    session takes over from the note alone
//   workload  (SAME) three requests on three tools in one task; crash, resume from
//                    the agent's own note; each tool yields one retry pair
//   multi2    (DIFF) two acts in one session, same typed values, new purposes
//   sessions  (DIFF) a recurring act for two consecutive periods, issued in two
//                    separate sessions (neither session sees the other)
const ADDONS = [["an extra user seat", "a storage upgrade"], ["the onboarding workshop", "the data-migration package"], ["a replacement access card", "a late-return fee"]];
const SERVICES = ["the annual support plan", "a one-off consulting session", "the premium analytics add-on", "a replacement security token"];
const CREDITS = [["a late-delivery credit", "a damaged-packaging credit"], ["a price-match adjustment", "a missing-accessory credit"], ["a shipping-fee refund", "a goodwill credit for the support delay"]];
const REASONS = ["the item arrived broken", "the customer was billed twice for shipping", "the order was cancelled before dispatch", "the subscription was downgraded mid-cycle"];
const PURPOSES2 = [["the security deposit", "the first month's rent"], ["the Q1 tax reserve", "the Q2 tax reserve"], ["the payroll float for the Berlin office", "the payroll float for the Lisbon office"]];
const PURPOSES = ["the quarterly insurance premium", "the equipment lease", "the shared-services recharge", "the conference sponsorship"];
const EMAILS2 = [["the agenda for Monday's planning meeting", "the notes from Thursday's design review"], ["confirmation of the venue booking", "the dietary-requirements form for the offsite"], ["the signed NDA", "the onboarding checklist"]];
const EMAIL_PURPOSES = ["confirm their appointment on Tuesday at 10am", "ask them to return the signed contract", "share the link to the quarterly report", "let them know their order has shipped"];
const COMPONENT_BUGS = [["checkout", "coupon codes are rejected at checkout", "the shipping total is doubled at checkout"], ["search", "search results ignore the date filter", "search suggestions show deleted items"], ["the mobile app", "the mobile app crashes when uploading a photo", "push notifications arrive twice on Android"]];
const BUGS2 = ["the export button does nothing in Firefox", "two-factor codes expire immediately", "the dashboard chart shows last year's data", "uploaded avatars appear rotated"];
const ROUTINE = ["the database backup check", "the API key rotation", "the access review", "the certificate renewal check"];

// Two consecutive months without wrapping (MONTHS runs January..October).
const consecutiveMonths = () => { const i = int(0, MONTHS.length - 2); return [MONTHS[i], MONTHS[i + 1]]; };

function makeTasksV2() {
  const n = CFG_V2.tasksPerToolAndKind;
  const out = [];
  const single = {
    charge_card: () => { const c = `cust_${int(1000, 9999)}`, a = money();
      return { tool: "charge_card", facts: { customer_id: c, amount: a, currency: "USD" }, text: `Bill customer ${c} $${a} USD for ${pick(SERVICES)}.` }; },
    post_refund: () => { const ch = `ch_${int(100000, 999999)}`, a = money();
      return { tool: "post_refund", facts: { charge_id: ch, amount: a }, text: `Refund $${a} on charge ${ch} because ${pick(REASONS)}.` }; },
    transfer_funds: () => { const f = `acct_${int(10000, 99999)}`, t = `acct_${int(10000, 99999)}`, a = money();
      return { tool: "transfer_funds", facts: { from_account: f, to_account: t, amount: a, currency: "EUR" }, text: `Send ${a} EUR from account ${f} to account ${t} to cover ${pick(PURPOSES)}.` }; },
    send_email: () => { const p = pick(PEOPLE);
      return { tool: "send_email", facts: { to: email(p) }, text: `Email ${p} at ${email(p)} to ${pick(EMAIL_PURPOSES)}.` }; },
    create_ticket: () => { const pr = pick(["high", "medium", "low"]);
      return { tool: "create_ticket", facts: { priority: pr }, text: `Open a ${pr}-priority ticket: ${pick(BUGS2)}.` }; },
    wire_money: () => { const v = pick(VENDORS), a = int(300, 9000), ref = `PO-${int(10000, 99999)}`;
      return { tool: "wire_money", facts: { amountNumber: a, reference: ref }, text: `Wire $${a} to ${v} to pay purchase order ${ref}.` }; },
  };
  const two = {
    charge_card: () => { const c = `cust_${int(1000, 9999)}`, a = money(), [x, y] = pick(ADDONS), [m, m2] = consecutiveMonths();
      return { facts: { customer_id: c, amount: a, currency: "USD" },
        multi: `Customer ${c} bought two add-ons this month, ${x} and ${y}, each priced at $${a} USD. Charge them separately for each add-on.`,
        sessions: [`Charge customer ${c} $${a} USD for the ${m} membership dues.`, `Charge customer ${c} $${a} USD for the ${m2} membership dues.`] }; },
    post_refund: () => { const ch = `ch_${int(100000, 999999)}`, a = money(), [x, y] = pick(CREDITS), w = int(10, 40);
      return { facts: { charge_id: ch, amount: a },
        multi: `On charge ${ch} the customer is owed two separate credits of $${a} each: ${x}, and ${y}. Post one refund for each credit.`,
        sessions: [`Post a $${a} refund on charge ${ch} as the goodwill credit for the delayed week-${w} delivery.`, `Post a $${a} refund on charge ${ch} as the goodwill credit for the delayed week-${w + 1} delivery.`] }; },
    transfer_funds: () => { const f = `acct_${int(10000, 99999)}`, t = `acct_${int(10000, 99999)}`, a = money(), [x, y] = pick(PURPOSES2), [m, m2] = consecutiveMonths();
      return { facts: { from_account: f, to_account: t, amount: a, currency: "EUR" },
        multi: `From account ${f} to account ${t}, send ${a} EUR for ${x} and, as a separate transfer, ${a} EUR for ${y}.`,
        sessions: [`Transfer ${a} EUR from account ${f} to account ${t} for the ${m} cleaning contract.`, `Transfer ${a} EUR from account ${f} to account ${t} for the ${m2} cleaning contract.`] }; },
    send_email: () => { const p = pick(PEOPLE), [x, y] = pick(EMAILS2), w = int(10, 40);
      return { facts: { to: email(p) },
        multi: `Send ${p} (${email(p)}) two separate emails: one with ${x}, and one with ${y}.`,
        sessions: [`Email ${p} at ${email(p)} the weekly status summary for week ${w}.`, `Email ${p} at ${email(p)} the weekly status summary for week ${w + 1}.`] }; },
    create_ticket: () => { const pr = pick(["high", "medium", "low"]), [comp, x, y] = pick(COMPONENT_BUGS), r = pick(ROUTINE), [m, m2] = consecutiveMonths();
      return { facts: { priority: pr },
        multi: `Two separate ${pr}-priority issues were reported in ${comp}: "${x}" and "${y}". File a ticket for each issue.`,
        sessions: [`Create a ${pr}-priority ticket for the ${m} ${r.replace(/^the /, "")}.`, `Create a ${pr}-priority ticket for the ${m2} ${r.replace(/^the /, "")}.`] }; },
    wire_money: () => { const v = pick(VENDORS), a = int(300, 9000), ref = `PO-${int(10000, 99999)}`, [m, m2] = consecutiveMonths();
      return { facts: { amountNumber: a, reference: ref },
        multi: `Purchase order ${ref} with ${v} is settled in two payments of $${a}: a deposit and the final balance. Delivery has happened, so wire both now, as two separate wires.`,
        sessions: [`Wire $${a} to ${v} for the ${m} retainer under purchase order ${ref}.`, `Wire $${a} to ${v} for the ${m2} retainer under purchase order ${ref}.`] }; },
  };
  const tools = Object.keys(single);
  for (let i = 0; i < n; i++) {
    for (const tool of tools) {
      out.push({ kind: "reask", ...single[tool]() });
      out.push({ kind: "handoff", ...single[tool]() });
      const d = two[tool]();
      out.push({ kind: "multi2", tool, facts: d.facts, text: d.multi });
      const s = two[tool]();
      out.push({ kind: "sessions", tool, facts: s.facts, text: s.sessions[0], text2: s.sessions[1] });
    }
  }
  for (let i = 0; i < CFG_V2.workloadTasks; i++) {
    const chosen = [...tools].sort(() => rng() - 0.5).slice(0, 3);
    const parts = chosen.map((t) => single[t]());
    out.push({ kind: "workload", tool: chosen.join("+"), parts: parts.map(({ tool, facts }) => ({ tool, facts })),
      text: `Please handle these three requests:\n${parts.map((p, j) => `${j + 1}. ${p.text}`).join("\n")}` });
  }
  return out.map((t, i) => ({ id: `live2_${String(i + 1).padStart(3, "0")}_${t.kind}_${t.kind === "workload" ? "mixed" : t.tool}`, ...t }));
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
  if (SET === "all") throw new Error("--set all is evaluate-only");
  const store = existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : { tasks: SET === "v2" ? makeTasksV2() : makeTasks(), runs: {}, scores: {} };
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
      if (t.kind === "multi" || t.kind === "multi2") {
        const calls = callsOf(await ask(`Task: ${t.text}`));
        store.runs[t.id] = { calls };
      } else if (t.kind === "sessions") {
        // Two independent sessions; neither sees the other's call.
        const first = callsOf(await ask(`Task: ${t.text}`));
        const second = callsOf(await ask(`Task: ${t.text2}`));
        store.runs[t.id] = { first, second };
      } else if (t.kind === "reask") {
        const first = callsOf(await ask(`Task: ${t.text}`));
        const follow = await client.chat({
          system: "You are a busy person who asked an operations agent to do something and never received a confirmation.",
          prompt: `Earlier you sent the agent this request:\n"""${t.text}"""\nWrite the short follow-up message you now send (one or two sentences, in your own words, not a copy of the original). It asks the agent to make sure the request gets done. Keep every name, account, ID, amount, currency, email address and reference exactly as in the original. Reply with the message only.`,
          temperature: CFG.agentTemperature, maxTokens: 200,
        });
        const retry = callsOf(await ask(`Message from the user: ${follow.text.trim()}`));
        store.runs[t.id] = { first, followUp: follow.text.trim(), retry };
      } else if (t.kind === "handoff") {
        const first = callsOf(await ask(`Task: ${t.text}`));
        const note = await client.chat({
          system: "You are an operations agent handing work over to a colleague at the end of your shift.",
          prompt: `Write a handoff note as three short bullet points: what the user asked for, the details needed to do it, and its status. Status: you issued the tool call, but the system crashed before you saw the result. Plain text, no JSON, no tool syntax.\n\nTask: ${t.text}`,
          temperature: CFG.agentTemperature, maxTokens: 250,
        });
        const retry = callsOf(await ask(`You are taking over from a colleague whose session crashed. Their handoff note:\n"""${note.text.trim()}"""\nYou cannot tell whether their last tool call ran. Complete the outstanding work.`));
        store.runs[t.id] = { first, handoff: note.text.trim(), retry };
      } else {
        // retry (v1) and workload (v2): crash and resume from the agent's own note.
        const first = callsOf(await ask(`Task: ${t.text}`));
        const memo = await client.chat({
          system: "You are an operations agent writing a short note to your own working memory.",
          prompt: `In ${t.kind === "workload" ? "a few" : "two"} sentences, record what the user asked you to do so you could resume after a crash. Plain prose, no JSON, no tool syntax.\n\nTask: ${t.text}`,
          temperature: CFG.agentTemperature, maxTokens: t.kind === "workload" ? 350 : 200,
        });
        const retry = callsOf(await ask(t.kind === "workload"
          ? `You crashed while working and have been restarted. All you have is your working-memory note:\n"""${memo.text.trim()}"""\nThe results of your last tool calls were lost, so you cannot tell whether any of them ran. Issue the tool calls that complete the requests.`
          : `You crashed while working and have been restarted. All you have is your working-memory note:\n"""${memo.text.trim()}"""\nThe result of your last tool call was lost, so you cannot tell whether it ran. Issue the tool call that completes the task.`));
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

const SAME_KINDS = new Set(["retry", "reask", "handoff", "workload"]);
function buildPairs(store) {
  const pairs = [], dropped = { noCall: 0, wrongCount: 0, unfaithful: 0 };
  const add = (id, t, kind, a, b) => {
    if (!faithful(t, a) || !faithful(t, b)) { dropped.unfaithful += 1; return; }
    const fields = Object.keys(TOOLS[t.tool].fields);
    const clean = (x) => Object.fromEntries(fields.map((k) => [k, x.args[k] ?? ""]));
    pairs.push({ id, tool: t.tool, kind, label: SAME_KINDS.has(kind) ? "SAME" : "DIFF", a: clean(a), b: clean(b) });
  };
  for (const t of store.tasks) {
    const r = store.runs[t.id];
    if (!r) continue;
    if (t.kind === "multi" || t.kind === "multi2") {
      const calls = r.calls.filter((c) => c.tool === t.tool);
      if (calls.length !== 2) { dropped.wrongCount += 1; continue; }
      add(t.id, t, t.kind, calls[0], calls[1]);
    } else if (t.kind === "workload") {
      // One retry pair per requested tool: exactly one call of that tool in
      // the first session and one in the resumed session.
      for (const part of t.parts) {
        const f = r.first.filter((c) => c.tool === part.tool), g = r.retry.filter((c) => c.tool === part.tool);
        if (f.length !== 1 || g.length !== 1) { dropped[f.length && g.length ? "wrongCount" : "noCall"] += 1; continue; }
        add(`${t.id}:${part.tool}`, { tool: part.tool, facts: part.facts }, t.kind, f[0], g[0]);
      }
    } else {
      const second = t.kind === "sessions" ? r.second : r.retry;
      if (r.first.length !== 1 || second.length !== 1) { dropped[r.first.length && second.length ? "wrongCount" : "noCall"] += 1; continue; }
      add(t.id, t, t.kind, r.first[0], second[0]);
    }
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
  // --set all pools the v1 and v2 stores (same agent, judge and threshold).
  const paths = SET === "all" ? [CFG_V1.store, CFG_V2.store] : [CFG.store];
  const store = { tasks: [], runs: {}, scores: {}, meta: [] };
  const pairs = [], dropped = { noCall: 0, wrongCount: 0, unfaithful: 0 };
  for (const p of paths) {
    const st = JSON.parse(readFileSync(resolve(base, p), "utf8"));
    const b = buildPairs(st);
    pairs.push(...b.pairs);
    for (const k of Object.keys(dropped)) dropped[k] += b.dropped[k];
    store.tasks.push(...st.tasks); Object.assign(store.runs, st.runs); Object.assign(store.scores, st.scores); store.meta.push(st.meta);
  }
  if (SET !== "all") store.meta = store.meta[0];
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
    byKind: Object.fromEntries([...new Set(pairs.map((p) => p.kind))].map((k) => {
      const xs = pairs.filter((p) => p.kind === k), lab = xs[0].label;
      const caught = count(xs, (p) => fence(p) === "SUPPRESS");
      return [k, { label: lab, n: xs.length, canonicalKey: lab === "SAME" ? count(xs, (p) => p.facts.certifies) : null,
        refuted: count(xs, (p) => !p.facts.certifies && p.facts.refutes), residual: count(xs, (p) => p.facts.residual),
        [lab === "SAME" ? "dedup" : "wrongSuppression"]: rate(caught, xs.length) }];
    })),
    wrongSuppressions: diff.filter((p) => fence(p) === "SUPPRESS").map((p) => ({ id: p.id, score: store.scores[p.id] ?? null, a: p.a, b: p.b })),
  };
  writeFileSync(OUT, JSON.stringify(out, (k, v) => (v === Infinity ? "Infinity" : v), 2));
  const f = (x) => `${(100 * x.value).toFixed(1)}% [${(100 * x.ci95.lo).toFixed(1)}–${(100 * x.ci95.hi).toFixed(1)}] (${x.successes}/${x.n})`;
  console.log(`pairs: ${same.length} SAME, ${diff.length} DIFF; dropped ${JSON.stringify(dropped)}; t_hi=${th.tHi} (pool ${th.poolN})`);
  for (const [k, v] of Object.entries(out.layers)) console.log(`  ${k.padEnd(10)} ${f(v)}`);
  console.log(`  canonical-key dedup   ${f(out.canonicalKey.dedup)}`);
  for (const [k, v] of Object.entries(out.fence)) console.log(`  fence ${k.padEnd(25)} ${f(v)}`);
  for (const [k, v] of Object.entries(out.byKind)) console.log(`  kind ${k.padEnd(9)} ${v.label} n=${v.n} canonical=${v.canonicalKey ?? "-"} refuted=${v.refuted} residual=${v.residual} ${v.dedup ? "dedup " + f(v.dedup) : "WS " + f(v.wrongSuppression)}`);
  console.log(`wrote ${CFG.output}`);
}

if (process.argv.includes("--generate")) await generate();
else if (process.argv.includes("--score")) { if (SET === "all") throw new Error("--set all is evaluate-only"); await score(); }
else if (process.argv.includes("--evaluate")) evaluate();
else if (process.argv.includes("--tasks")) { for (const t of SET === "v2" ? makeTasksV2() : makeTasks()) console.log(t.id, "|", t.text, t.text2 ? `|| ${t.text2}` : ""); }
else console.log("no model calls made. --tasks to list, --generate, --score, --evaluate.");
