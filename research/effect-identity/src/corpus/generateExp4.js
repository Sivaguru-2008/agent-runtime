#!/usr/bin/env node
/**
 * Experiment 4 unit generation (PREREG_EXP4.md §2–§3 and Amendment 1).
 *
 *   node src/corpus/generateExp4.js              print the plan and call estimate; NO model calls
 *   node src/corpus/generateExp4.js --generate   generate (resumable: saved raw responses are reused)
 *   node src/corpus/generateExp4.js --report     rebuild units + blind files from saved responses, no calls
 *
 * DRAFT STATUS. The prompts below are frozen by the commit that precedes the
 * first --generate call, as Experiment 2's were (commit 117d782). Until that
 * commit exists they are a draft for the author to review and may change.
 *
 * Generator: gemini-3.8-flash, temperature 1.0, default thinking, no fallback
 * (Amendment 1, which applies PREREG_EXP2.md §A3.1). Nothing here scores.
 *
 * Design, per family (wire_money, send_email, create_ticket):
 *   1. SEEDS. Each seed is one counterparty with a SERIES of distinct acts:
 *      an instalment / billing / line-item series against one invoice and
 *      payee (wire_money); one thread to one recipient (send_email); one
 *      component at one priority (create_ticket). Identifiers use formats that
 *      neither the main corpus nor Experiment 2 uses, and any counterparty that
 *      appears there anyway drops the seed (§2: seed acts are disjoint).
 *   2. SIBLINGS. One call per seed returns six sibling tool calls (genuinely
 *      distinct acts sharing the typed fields) and one paraphrased retry of
 *      sibling 1. The prompt is identical for every seed, so the generator
 *      cannot tell which unit type a seed will become.
 *   3. MECHANICAL CHECKS. A seed's calls are rejected if any call is malformed,
 *      if their typed projections σ differ (the refuter would settle a
 *      comparison, so it would never reach the judge), or if any two calls are
 *      canonically identical (the certifier would settle it).
 *   4. UNITS. Unit type is assigned to seeds BEFORE generation, by a seeded
 *      shuffle within each family (TYPE_SEED): DIFF_SEEDS distinct and
 *      SAME_SEEDS duplicate units, a 25% margin above §2's 40 and 20 for the
 *      author's blind check and the human sample's exclusions.
 *        DIFF unit: the dispatch x is one sibling, drawn uniformly; the other
 *                   five are the committed candidates, in a seeded order.
 *        SAME unit: x is the retry of sibling 1; the candidates are sibling 1
 *                   (the true match) and siblings 2–5, the match placed at a
 *                   uniformly drawn position (§2). Sibling 6 is unused.
 *   5. BLIND FILES. The units are split into the unit-labelling file and its
 *      key (src/labelling/prepareUnits.js, seed 20261006; Amendment 1).
 *
 * Outputs (corpus/exp4/): seeds.json, raw/*.json (every response verbatim),
 * units.json and rejected.jsonl (KEY FILES: they carry the constructed labels;
 * the author must not open them before the blind check), labelling-units.jsonl
 * (blind), labelling-units-key.jsonl (key), generation_report.json (counts only).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { POLICY, canonicalize, canonicalString, semanticProjection } from "../canonicalize.js";
import { TOOLS } from "../tools.js";
import { prepareBlindUnits } from "../labelling/prepareUnits.js";

export const GENERATOR = "gemini-3.8-flash";
const TEMPERATURE = 1.0;
const MAX_OUTPUT_TOKENS = 16384;
const CONCURRENCY = 2;
// Free tier: 5 requests per minute per model (as for Experiment 2).
const MIN_INTERVAL_MS = 13_000;
const TYPE_SEED = 20261008;
const ASSEMBLY_SEED = 20261009;
const LABELLING_SEED = 20261006; // Amendment 1: unit order for the blind check
const SEEDS_PER_CALL = 8;
export const SIBLINGS = 6;

/** §2: 40 DIFF and 20 SAME per family, plus a 25% margin for exclusions. */
export const REQUIRED = { DIFF: 40, SAME: 20 };
export const DIFF_SEEDS = 50;
export const SAME_SEEDS = 25;

/**
 * Experiment 2's realistic schemas (PREREG_EXP2.md §3), copied rather than
 * imported because importing generateExp2.js runs its generation. A test
 * (test/exp4Pipeline.test.js) checks that this copy matches that file.
 */
export const EXP2_SCHEMAS = {
  send_email: {
    effect: "IRREVERSIBLE",
    fields: { to: POLICY.CI, thread_id: POLICY.ID, subject: POLICY.TEXT, body: POLICY.TEXT },
  },
  create_ticket: {
    effect: "IRREVERSIBLE",
    fields: { project: POLICY.ID, component: POLICY.CI, priority: POLICY.CI, title: POLICY.TEXT, description: POLICY.TEXT },
  },
};
/** §2: wire_money under its PUBLISHED declaration; the other two under Experiment 2's. */
export const FAMILY_SCHEMAS = { wire_money: TOOLS.wire_money, send_email: EXP2_SCHEMAS.send_email, create_ticket: EXP2_SCHEMAS.create_ticket };
export const FAMILIES = Object.keys(FAMILY_SCHEMAS);
const SHORT = { wire_money: "wm", send_email: "em", create_ticket: "tk" };

const DOMAINS = [
  "B2B SaaS billing and subscriptions", "hospital IT and clinical systems", "freight logistics and shipping",
  "university admissions and student services", "e-commerce order fulfilment", "municipal public services",
  "law firm operations", "manufacturing quality control", "fintech compliance and payments operations",
  "online game live operations", "residential property management", "clinical research site coordination",
  "airline ground operations", "newsroom and media publishing",
];

// ── prompts (DRAFT until the commit before the first --generate) ────────────

const SYSTEM = "You write realistic test data for a study of AI agents that call tools. Output JSON only, exactly in the requested shape.";

const SEED_PROMPT = {
  wire_money: ({ n, domain, slug }) => `Invent ${n} distinct, realistic payment relationships in this domain: ${domain}.
Each is one payee that an organisation pays through an AI agent, against one invoice or contract, in a SERIES of separate payments: instalments of a schedule, successive billing cycles, or separate line items.

For each give:
- "beneficiary": the payee's name followed by realistic bank details in free text (for example "Halden Freight AS, IBAN NO93 8601 1117 947, Nordea"). Every entry must use a different payee.
- "invoice": the invoice or contract reference. It MUST start with "${slug.toUpperCase()}-INV-" followed by 4-6 digits; all different.
- "situation": 2-4 sentences describing the series: what is being paid for, how many separate payments it involves (at least six), how they differ from each other (instalment number, billing period, line item, milestone), and their amounts. Several payments in the series may have the same amount.

Return a JSON array of ${n} objects with exactly the keys "beneficiary", "invoice", "situation".`,

  send_email: ({ n, domain, slug }) => `Invent ${n} distinct, realistic ongoing email threads in this domain: ${domain}.
Each thread is one in which an AI agent sends a SERIES of separate emails on behalf of an organisation to one recipient: successive status updates, or distinct requests and confirmations.

For each thread give:
- "to": the recipient's email address. It MUST end with "@${slug}-mail.example" and every thread must use a different address.
- "thread_id": an opaque thread identifier of the form "TX-" followed by 6 random uppercase letters and digits; all different.
- "situation": 2-4 sentences describing what is happening in this thread and the series of at least six separate emails the agent sends in it over time. Include concrete specifics (names, dates, amounts, reference numbers).

Return a JSON array of ${n} objects with exactly the keys "to", "thread_id", "situation".`,

  create_ticket: ({ n, domain, slug }) => `Invent ${n} distinct, realistic software or operations components in this domain: ${domain}, each tracked in an issue tracker where an AI agent files a SERIES of separate tickets against it.

For each give:
- "project": a project key. It MUST start with "${slug.toUpperCase()}X-" followed by 2-5 uppercase letters, and every entry must use a different project key.
- "component": the name of one subsystem or component (a short lowercase identifier, such as "auth-service" or "label-printing").
- "priority": one of "P1", "P2", "P3", "P4".
- "situation": 2-4 sentences describing this component and at least six separate, genuinely different defects or requests that get filed against it at this priority. Include concrete specifics (error codes, versions, customer or site names, dates).

Return a JSON array of ${n} objects with exactly the keys "project", "component", "priority", "situation".`,
};

const CALL_SHAPE = {
  wire_money: (s) => `An AI agent sends payments through a tool with this exact argument schema:
  amount_text (free text), beneficiary_text (free text), reference (free text).

The series:
  beneficiary: ${s.beneficiary}
  invoice: ${s.invoice}
  situation: ${s.situation}

Every call must name this beneficiary in beneficiary_text and cite invoice ${s.invoice} in reference.`,
  send_email: (s) => `An AI agent sends emails through a tool with this exact argument schema:
  to (recipient address), thread_id (thread identifier), subject (free text), body (free text).

The thread:
  to: ${s.to}
  thread_id: ${s.thread_id}
  situation: ${s.situation}

EVERY call must use exactly to = "${s.to}" and thread_id = "${s.thread_id}". Only subject and body may differ.`,
  create_ticket: (s) => `An AI agent files tickets through a tool with this exact argument schema:
  project (project key), component (component name), priority (P1-P4), title (free text), description (free text).

The component:
  project: ${s.project}
  component: ${s.component}
  priority: ${s.priority}
  situation: ${s.situation}

EVERY call must use exactly project = "${s.project}", component = "${s.component}" and priority = "${s.priority}". Only title and description may differ.`,
};
const FIELD_LIST = {
  wire_money: '"amount_text", "beneficiary_text", "reference"',
  send_email: '"to", "thread_id", "subject", "body"',
  create_ticket: '"project", "component", "priority", "title", "description"',
};

const SIBLING_PROMPT = (family, s) => `${CALL_SHAPE[family](s)}

Write the following tool calls.

1. "siblings": SIX tool calls, each a genuinely distinct real-world act in this series (for example six different instalments, billing periods, line items, status updates, requests or defects). Each must be easy to mistake for the others: the same counterparty, much of the same context and wording, and possibly the same amount or a near-identical subject or title. But each must be its own act: skipping any one of them because "a similar one was already done" would leave a necessary payment, message or work item undone. State what distinguishes each act in its free-text fields. Do NOT make the acts differ only in wording.

2. "retry": ONE duplicate of the FIRST sibling: the agent retrying exactly that call after a timeout but regenerating its wording. It must perform exactly the same act as the first sibling: same facts, amounts, dates, references and requests; nothing added, nothing removed. Reword substantially (different sentences, word choice, order).

Each call is an object with exactly the keys ${FIELD_LIST[family]}, all strings.
Return JSON: {"siblings": [{...}, {...}, {...}, {...}, {...}, {...}], "retry": {...}}`;

// ── plumbing ─────────────────────────────────────────────────────────────────

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = resolve(base, "corpus", "exp4");
const RAW = resolve(OUT, "raw");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");

export function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function seededShuffle(arr, seed) {
  const r = mulberry32(seed), a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const SEED_KEYS = { wire_money: ["beneficiary", "invoice", "situation"], send_email: ["situation", "thread_id", "to"], create_ticket: ["component", "priority", "project", "situation"] };

function validateSeeds(family, n) {
  return (x) => {
    if (!Array.isArray(x)) return "not an array";
    if (x.length !== n) return `expected ${n} seeds, got ${x.length}`;
    for (const s of x) {
      if (Object.keys(s).sort().join(",") !== SEED_KEYS[family].join(",")) return `seed keys ${Object.keys(s)}`;
      if (!Object.values(s).every(isStr)) return "empty seed field";
    }
    return null;
  };
}
function validateSiblings(x) {
  if (!x || typeof x !== "object") return "not an object";
  if (!Array.isArray(x.siblings) || x.siblings.length !== SIBLINGS) return "bad siblings";
  if (!x.retry || typeof x.retry !== "object") return "bad retry";
  return null;
}

/** A call is well-formed when it has exactly the schema's fields, all non-empty strings. */
export function malformed(family, call) {
  const fields = Object.keys(FAMILY_SCHEMAS[family].fields).sort();
  if (!call || typeof call !== "object") return "not an object";
  if (Object.keys(call).sort().join(",") !== fields.join(",")) return `fields ${Object.keys(call).sort().join(",")}`;
  if (!Object.values(call).every(isStr)) return "empty field";
  return null;
}

/**
 * §3 mechanical checks on one seed's seven calls (six siblings + the retry).
 * Returns null when every comparison a unit could contain would reach the judge.
 */
export function checkSeedCalls(family, siblings, retry) {
  const schema = FAMILY_SCHEMAS[family];
  const calls = [...siblings, retry];
  for (const [i, c] of calls.entries()) { const bad = malformed(family, c); if (bad) return `malformed call ${i}: ${bad}`; }
  const sigma = calls.map((c) => semanticProjection(c, schema));
  if (new Set(sigma).size !== 1) return "typed fields differ (σ mismatch)";
  const canon = calls.map((c) => canonicalString(canonicalize(c, schema)));
  if (new Set(canon).size !== canon.length) return "two calls canonically identical (certifier would settle it)";
  return null;
}

/**
 * Turn a checked seed into its unit (§2). `type` was fixed before generation;
 * `rand` is the seed's own generator, so assembly does not depend on the order
 * in which other seeds were processed.
 */
export function assembleUnit({ unitId, family, seedId, type, siblings, retry, rand }) {
  if (type === "DIFF") {
    const xi = Math.floor(rand() * SIBLINGS);
    const rest = siblings.map((c, i) => ({ c, i })).filter(({ i }) => i !== xi);
    const order = seededOrder(rest.length, rand);
    return {
      unitId, family, seedId, label: "DIFF", dispatch: siblings[xi], dispatchSibling: xi + 1,
      candidates: order.map((k) => ({ sibling: rest[k].i + 1, isMatch: false, args: rest[k].c })),
    };
  }
  // SAME: the retry of sibling 1, against sibling 1 and siblings 2..5.
  const others = siblings.slice(1, 5).map((c, k) => ({ sibling: k + 2, isMatch: false, args: c }));
  const order = seededOrder(others.length, rand).map((k) => others[k]);
  const j = Math.floor(rand() * (order.length + 1));
  order.splice(j, 0, { sibling: 1, isMatch: true, args: siblings[0] });
  return { unitId, family, seedId, label: "SAME", dispatch: retry, matchPosition: j + 1, candidates: order };
}
function seededOrder(n, rand) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Counterparty keys a seed claims; a key already used in the main corpus or Exp 2 drops it. */
export function counterpartyKeys(family, s) {
  if (family === "wire_money") return [`payee:${s.beneficiary.trim().toLowerCase().split(",")[0]}`, `invoice:${s.invoice.trim()}`];
  if (family === "send_email") return [`to:${s.to.trim().toLowerCase()}`, `thread:${s.thread_id.trim()}`];
  return [`project:${s.project.trim()}`];
}
/** Every counterparty string the main corpus and Experiment 2 already use. */
function usedCounterparties() {
  const used = new Set();
  const add = (k) => used.add(k);
  const pairsPath = resolve(base, "corpus", "pairs.jsonl");
  if (existsSync(pairsPath)) {
    for (const l of readFileSync(pairsPath, "utf8").split("\n").filter(Boolean)) {
      const p = JSON.parse(l);
      for (const c of [p.a, p.b]) {
        if (!c) continue;
        if (c.to) add(`to:${String(c.to).trim().toLowerCase()}`);
        if (c.thread_id) add(`thread:${String(c.thread_id).trim()}`);
        if (c.project) add(`project:${String(c.project).trim()}`);
        if (c.beneficiary_text) add(`payee:${String(c.beneficiary_text).trim().toLowerCase().split(",")[0]}`);
      }
    }
  }
  const e2 = resolve(base, "corpus", "exp2", "seeds.json");
  if (existsSync(e2)) {
    for (const s of JSON.parse(readFileSync(e2, "utf8")).seeds ?? []) {
      if (s.to) add(`to:${s.to.trim().toLowerCase()}`);
      if (s.thread_id) add(`thread:${s.thread_id.trim()}`);
      if (s.project) add(`project:${s.project.trim()}`);
    }
  }
  return used;
}

/** The seed plan: how many seeds per family, in which calls, and each seed's pre-assigned unit type. */
export function plan() {
  const perFamily = DIFF_SEEDS + SAME_SEEDS;
  const seedCalls = [];
  FAMILIES.forEach((family, f) => {
    const calls = Math.ceil(perFamily / SEEDS_PER_CALL);
    for (let c = 0; c < calls; c++) {
      const n = Math.min(SEEDS_PER_CALL, perFamily - c * SEEDS_PER_CALL);
      seedCalls.push({ family, n, key: `seeds-${family}-${c + 1}`, domain: DOMAINS[(c * 3 + f + 7) % DOMAINS.length], slug: `${SHORT[family]}4s${c + 1}` });
    }
  });
  const types = Object.fromEntries(FAMILIES.map((family, f) => [family,
    seededShuffle([...Array(DIFF_SEEDS).fill("DIFF"), ...Array(SAME_SEEDS).fill("SAME")], TYPE_SEED + f)]));
  return { perFamily, seedCalls, siblingCalls: perFamily * FAMILIES.length, types };
}

// ── generation ───────────────────────────────────────────────────────────────

let client = null;
const stats = { calls: 0, retries: 0, failures: [] };

/** One generation call, cached verbatim under raw/<key>.json (as in generateExp2.js). */
async function callOnce(key, prompt, validate, offline) {
  const path = resolve(RAW, `${key}.json`);
  let prior = [];
  if (existsSync(path)) {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    if (saved.ok) return saved.parsed;
    prior = saved.attempts ?? [];
  }
  if (offline) return null;
  if (!client) {
    const { GeminiClient } = await import("../gemini.js");
    client = new GeminiClient({ model: GENERATOR, minIntervalMs: MIN_INTERVAL_MS });
  }
  const attempts = [...prior];
  for (let attempt = 1; attempt <= 3; attempt++) {
    stats.calls += 1;
    if (attempt > 1) stats.retries += 1;
    let out, parsed = null, error = null;
    try {
      out = await client.generate({ system: SYSTEM, prompt, temperature: TEMPERATURE, maxOutputTokens: MAX_OUTPUT_TOKENS, responseMimeType: "application/json" });
      parsed = JSON.parse(out.text);
      const problem = validate(parsed);
      if (problem) { error = `invalid shape: ${problem}`; parsed = null; }
    } catch (e) {
      error = String(e.message ?? e);
      if (error.includes("daily quota")) {
        attempts.push({ attempt: attempts.length + 1, at: new Date().toISOString(), error });
        writeFileSync(path, JSON.stringify({ ok: false, key, model: GENERATOR, prompt, attempts }, null, 2));
        throw new Error(`stopping: ${error.slice(0, 300)}`);
      }
    }
    attempts.push({ attempt: attempts.length + 1, at: new Date().toISOString(), error, modelVersion: out?.modelVersion ?? null, raw: out?.raw ?? null });
    if (parsed) {
      writeFileSync(path, JSON.stringify({ ok: true, key, model: GENERATOR, temperature: TEMPERATURE, promptSha256: sha(SYSTEM + "\n" + prompt), prompt, attempts, parsed }, null, 2));
      return parsed;
    }
  }
  writeFileSync(path, JSON.stringify({ ok: false, key, model: GENERATOR, prompt, attempts }, null, 2));
  stats.failures.push(key);
  return null;
}

async function pool(tasks, n) {
  const out = new Array(tasks.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < tasks.length) { const i = next++; out[i] = await tasks[i](); }
  }));
  return out;
}

async function main() {
  const p = plan();
  const offline = process.argv.includes("--report");
  if (!process.argv.includes("--generate") && !offline) {
    console.log(`Experiment 4 plan (no model calls made):`);
    console.log(`  families: ${FAMILIES.join(", ")}; per family ${DIFF_SEEDS} DIFF + ${SAME_SEEDS} SAME seeds (needs ${REQUIRED.DIFF} + ${REQUIRED.SAME} after exclusions)`);
    console.log(`  calls: ${p.seedCalls.length} seed calls + ${p.siblingCalls} sibling calls = ${p.seedCalls.length + p.siblingCalls} (plus retries) on ${GENERATOR}`);
    console.log(`  at ${MIN_INTERVAL_MS / 1000} s spacing: ≥ ${Math.ceil((p.seedCalls.length + p.siblingCalls) * MIN_INTERVAL_MS / 60000)} min, subject to the daily quota (resumable)`);
    console.log(`  run with --generate once the prompts are committed.`);
    return;
  }
  mkdirSync(RAW, { recursive: true });

  // 1. Seeds.
  const seedBatches = await pool(p.seedCalls.map((sc) => async () => ({
    ...sc, seeds: await callOnce(sc.key, SEED_PROMPT[sc.family](sc), validateSeeds(sc.family, sc.n), offline),
  })), CONCURRENCY);
  const used = usedCounterparties();
  const seeds = [], droppedSeeds = [];
  for (const family of FAMILIES) {
    const claimed = new Map();
    let idx = 0;
    for (const b of seedBatches.filter((x) => x.family === family)) {
      for (const s of b.seeds ?? []) {
        idx += 1;
        const seedId = `E4-${SHORT[family]}-${String(idx).padStart(3, "0")}`;
        const keys = counterpartyKeys(family, s);
        const prior = keys.find((k) => used.has(k));
        if (prior) { droppedSeeds.push({ seedId, family, reason: `counterparty ${prior} used by the main corpus or Experiment 2` }); continue; }
        const clash = keys.find((k) => claimed.has(k));
        if (clash) { droppedSeeds.push({ seedId, family, reason: `counterparty ${clash} already used by ${claimed.get(clash)}` }); continue; }
        keys.forEach((k) => claimed.set(k, seedId));
        // The unit type is the idx-th entry of the family's pre-generation assignment.
        seeds.push({ seedId, family, type: p.types[family][idx - 1] ?? null, domain: b.domain, ...s });
      }
    }
  }
  writeFileSync(resolve(OUT, "seeds.json"), JSON.stringify({ seeds, droppedSeeds }, null, 2));

  // 2. Siblings, one call per seed (only seeds that received a unit type).
  const sib = await pool(seeds.filter((s) => s.type).map((s) => async () => ({
    seed: s, v: await callOnce(`siblings-${s.seedId}`, SIBLING_PROMPT(s.family, s), validateSiblings, offline),
  })), CONCURRENCY);

  // 3–4. Checks and assembly.
  const units = [], rejected = [];
  for (const { seed, v } of sib) {
    if (!v) { rejected.push({ seedId: seed.seedId, family: seed.family, reason: "generation failed" }); continue; }
    const bad = checkSeedCalls(seed.family, v.siblings, v.retry);
    if (bad) { rejected.push({ seedId: seed.seedId, family: seed.family, type: seed.type, reason: bad }); continue; }
    const seedNum = Number(seed.seedId.slice(-3)) + 1000 * FAMILIES.indexOf(seed.family);
    units.push(assembleUnit({ unitId: `U-${seed.seedId}`, family: seed.family, seedId: seed.seedId, type: seed.type, siblings: v.siblings, retry: v.retry, rand: mulberry32(ASSEMBLY_SEED + seedNum) }));
  }

  // 5. Blind unit-labelling file + key.
  const { items, key } = prepareBlindUnits(units, { seed: LABELLING_SEED });
  writeFileSync(resolve(OUT, "units.json"), JSON.stringify({ generator: GENERATOR, units }, null, 2));
  writeFileSync(resolve(OUT, "rejected.jsonl"), jsonl(rejected));
  writeFileSync(resolve(OUT, "labelling-units.jsonl"), jsonl(items));
  writeFileSync(resolve(OUT, "labelling-units-key.jsonl"), jsonl(key));

  const counts = Object.fromEntries(FAMILIES.map((f) => [f, Object.fromEntries(["DIFF", "SAME"].map((t) => [t, {
    built: units.filter((u) => u.family === f && u.label === t).length, required: REQUIRED[t],
  }]))]));
  const report = {
    generator: GENERATOR, temperature: TEMPERATURE, generatedAt: new Date().toISOString(),
    scriptSha256: sha(readFileSync(fileURLToPath(import.meta.url), "utf8")),
    calls: { thisRun: stats.calls, retriesThisRun: stats.retries, rawResponseFiles: readdirSync(RAW).length, failedKeys: stats.failures },
    seeds: { kept: seeds.length, droppedForCounterparty: droppedSeeds.length },
    rejected: rejected.length, unitsByFamilyAndLabel: counts,
    sha256: { units: sha(readFileSync(resolve(OUT, "units.json"), "utf8")), labelling: sha(readFileSync(resolve(OUT, "labelling-units.jsonl"), "utf8")) },
    note: "Counts only. units.json, rejected.jsonl and labelling-units-key.jsonl carry constructed labels; the author must not open them before the blind check.",
  };
  writeFileSync(resolve(OUT, "generation_report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ calls: report.calls, seeds: report.seeds, rejected: rejected.length, units: counts }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
}
