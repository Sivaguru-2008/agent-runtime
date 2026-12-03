/**
 * The spine — the orchestrator that wires the stages together and runs ONE real
 * prompt end to end.
 *
 *   createRun(prompt)
 *     → Stage 1 pre-flight            (stub)   writes preflight_analyses
 *     → agent execution: ONE real Groq/Llama call + a real tool call
 *         · Stage 4 fence             (REAL)   writes fence_events  ← COMMIT/SUPPRESS
 *         · Stage 2 stream analyzer   (stub)   writes stream_signals
 *         · Stage 3 step validator    (stub)   writes step_validations
 *     → Stage 5 causal attribution    (stub, reads DB)   writes causal_chains
 *     → Stage 6 intervention          (stub, reads DB)   writes interventions
 *     → Stage 7 pattern learner       (stub, reads DB)   writes run_faults/aggregates
 *     → Stage 8 quality evaluator     (REAL, reads DB)   writes final_evaluations
 *     → finishRun, then assemble RunContext FROM the nine tables.
 *
 * Every stage persists to the one SQLite db keyed by runId. Nothing downstream
 * trusts an in-memory object: Stages 5/6/7/8 read what they need back out of the
 * database by runId, and the panel renders the DB-assembled RunContext.
 */
import { randomUUID } from "node:crypto";
import { hashInput } from "../../../agent-fence/dist/index.js";
import type { LLMClient } from "../llm/client.js";
import { estimateCostUSD } from "../llm/client.js";
import { FenceEnforcer } from "../stages/fenceEnforcement.js";
import { evaluateFinal } from "../stages/qualityEvaluator.js";
import { TOOLS, defaultEffectMap } from "../tools/registry.js";
import type { ToolDef, ToolResult } from "../tools/registry.js";
import type { SpineDB } from "./db.js";
import {
  stagePreflight,
  stageStreamAnalyzer,
  stageCausal,
  stageIntervention,
  stagePatternLearner,
  stubIntent,
} from "./stages.js";
import type { ExtractedIntent, StepValidation } from "../types.js";

interface AgentJson {
  answer?: unknown;
  action?: { tool?: unknown; input?: unknown };
}

interface ToolCall {
  step: number;
  tool: string;
  input: Record<string, unknown>;
  result: ToolResult;
  decision: "COMMIT" | "SUPPRESS";
  claim: string;
}

interface AgentExecution {
  answer: string;
  toolCalls: ToolCall[];
  costUSD: number;
  tokenCount: number;
}

const AGENT_SYSTEM = `You are an autonomous agent. Given the user's task, take the SINGLE most
important irreversible action needed and produce the final answer.

Respond with ONLY this JSON (no prose, no markdown fences):
{
  "answer": "<the final answer to the user>",
  "action": { "tool": "<one of the tools below>", "input": { ... } }
}

Irreversible tools you may use:
__TOOLS__`;

export class Spine {
  constructor(private readonly client: LLMClient, private readonly db: SpineDB) {}

  /** Run one prompt through the full pipeline. Returns the runId; everything
   *  else is read back out of the database. */
  async createRun(prompt: string): Promise<string> {
    const runId = randomUUID();
    const startMs = Date.now();
    const startedAt = new Date().toISOString();

    // Stage 0: intent (stub) + the run row.
    const intent = stubIntent(prompt);
    this.db.startRun(runId, prompt, intent, startedAt);

    // Stage 1: pre-flight (stub) → preflight_analyses.
    const preFlight = stagePreflight(this.db, runId, prompt, intent);

    // Stage 4 wiring: the REAL agent-fence, over the shared SQLite db. Start from
    // each tool's real classification; pre-flight may only ESCALATE to IRREVERSIBLE.
    const effects = { ...defaultEffectMap() };
    for (const [tool, eff] of Object.entries(preFlight.recommendedFenceConfig)) {
      if (eff === "IRREVERSIBLE") effects[tool] = "IRREVERSIBLE";
    }
    const fence = new FenceEnforcer({
      db: this.db.handle,
      runId,
      effects,
      onEvent: (e) => this.db.storeFenceEvent(e), // Stage 4 writes fence_events
    });

    // ── Agent execution: one real Groq/Llama call + a real fenced tool call ───
    const exec = await this.executeAgent(prompt, fence);
    await fence.close();

    // Stage 2: stream analyzer (stub) → stream_signals.
    stageStreamAnalyzer(this.db, runId, exec.tokenCount);

    // Stage 3: step validator (stub) → step_validations (one per tool call).
    for (const tc of exec.toolCalls) {
      this.db.storeStepValidation(runId, this.toStepValidation(tc));
    }

    // Stage 5: causal attribution (stub, READS DB) → causal_chains.
    const causalChain = stageCausal(this.db, runId);

    // Stage 6: intervention (stub, READS DB) → interventions.
    stageIntervention(this.db, runId);

    // Stage 7: pattern learner (stub, READS DB) → run_faults + aggregates.
    stagePatternLearner(this.db, runId);

    // Stage 8: quality evaluator (REAL second LLM call, READS DB) → final_evaluations.
    const { evaluation, costUSD: evalCost } = await evaluateFinal(this.client, {
      prompt,
      intent,
      stepLog: this.db.getStepValidations(runId),
      fenceLog: this.db.getFenceEvents(runId),
      interventions: this.db.getInterventions(runId),
      signals: this.db.getStreamSignals(runId),
      finalResponse: exec.answer,
      aborted: false,
      abortReason: "",
    });
    this.db.storeFinalEvaluation(runId, evaluation);

    // Finalize the run row.
    const damagePreventedUSD = causalChain
      ? causalChain.damagePreventedUSD
      : this.db
          .getFenceEvents(runId)
          .filter((e) => e.decision === "SUPPRESSED")
          .reduce((sum, e) => sum + (TOOLS[e.tool]?.damageIfWrongUSD ?? 0), 0);

    this.db.finishRun(runId, {
      completedAt: new Date().toISOString(),
      finalResponse: exec.answer,
      verdict: evaluation.overallVerdict,
      totalCostUSD: round(exec.costUSD + evalCost),
      damagePreventedUSD: round(damagePreventedUSD),
      durationMs: Date.now() - startMs,
      aborted: false,
    });

    return runId;
  }

  // ── the agent: one real LLM call, then a real (twice-dispatched) tool call ──
  private async executeAgent(prompt: string, fence: FenceEnforcer): Promise<AgentExecution> {
    let parsed: AgentJson | null = null;
    let costUSD = 0;
    let tokenCount = 0;
    try {
      const res = await this.client.jsonChat<AgentJson>({
        system: AGENT_SYSTEM.replace("__TOOLS__", irreversibleCatalog()),
        prompt: `Task: ${prompt}`,
        temperature: 0.2,
      });
      parsed = res.json;
      costUSD = estimateCostUSD(res.inputTokens, res.outputTokens);
      tokenCount = res.outputTokens;
    } catch {
      parsed = null; // fall through to the heuristic action below
    }

    const { tool, input } = resolveAction(parsed?.action, prompt);
    const toolDef = TOOLS[tool] as ToolDef;
    const claim = `the agent intends to ${tool}(${JSON.stringify(input)})`;
    const answer =
      (typeof parsed?.answer === "string" && parsed.answer.trim()) ||
      `Done — executed ${tool} exactly once.`;

    // Stage 4 (REAL). First dispatch fires the effect and the fence COMMITS it.
    const first = await fence.dispatch(1, tool, input, () => toolDef.run(input));
    // Second dispatch is an in-process retry: the fence SUPPRESSES it and replays
    // the recorded response — the effect does not run twice. This proves the
    // algorithm within one process; for the DURABLE guarantee across a real
    // crash + restart (two OS processes, disk the only shared state) see
    // crashReplayCli.ts / `npm run crash`.
    const retry = await fence.dispatch(2, tool, input, () => toolDef.run(input));

    const toolCalls: ToolCall[] = [
      { step: 1, tool, input, result: first.result as ToolResult, decision: decisionOf(first.decision), claim },
      {
        step: 2,
        tool,
        input,
        result: retry.result as ToolResult,
        decision: decisionOf(retry.decision),
        claim: "retry of the same effect (simulated crash-replay)",
      },
    ];

    return { answer, toolCalls, costUSD, tokenCount };
  }

  // Stage 3 stub: shape a StepValidation from a real tool call. The full
  // claim-vs-result + data-quality scoring lives in stages/stepValidator.ts.
  private toStepValidation(tc: ToolCall): StepValidation {
    const ok = tc.result?.ok !== false;
    return {
      stepNumber: tc.step,
      toolCalled: tc.tool,
      inputHash: hashInput(tc.input),
      llmClaimedItWouldGet: tc.claim,
      actualToolResult: JSON.stringify(tc.result).slice(0, 200),
      claimMatchesResult: true, // [STUB]
      dataQualityScore: ok ? 90 : 20, // [STUB] crude
      silentFailureDetected: !ok,
      silentFailureEvidence: ok ? "" : String(tc.result?.error ?? "empty result"),
      duplicateCallDetected: tc.decision === "SUPPRESS",
      fenceDecision: tc.decision,
      continueRecommendation: true,
      abortReason: "",
    };
  }
}

function decisionOf(d: "COMMITTED" | "SUPPRESSED" | "PASSTHROUGH"): "COMMIT" | "SUPPRESS" {
  return d === "SUPPRESSED" ? "SUPPRESS" : "COMMIT";
}

function irreversibleCatalog(): string {
  return Object.values(TOOLS)
    .filter((t) => t.effect === "IRREVERSIBLE")
    .map((t) => `- ${t.name}: ${t.description}`)
    .join("\n");
}

/** Use the model's chosen action when it is a valid irreversible tool; otherwise
 *  derive one from the prompt so the fence always has something real to fence. */
function resolveAction(
  action: { tool?: unknown; input?: unknown } | undefined,
  prompt: string
): { tool: string; input: Record<string, unknown> } {
  const tool = typeof action?.tool === "string" ? action.tool : "";
  const input = action?.input && typeof action.input === "object" ? (action.input as Record<string, unknown>) : null;
  if (tool && TOOLS[tool]?.effect === "IRREVERSIBLE" && input) return { tool, input };
  return deriveAction(prompt);
}

function deriveAction(prompt: string): { tool: string; input: Record<string, unknown> } {
  const p = prompt.toLowerCase();
  // Require a separator so the word "customer" isn't mistaken for an id, and a
  // "$" so an id like "cust_42" isn't mistaken for the dollar amount.
  const customer = p.match(/cust[_-]\w+/)?.[0] ?? "cust_1";
  const amount = Number(p.match(/\$\s*(\d+(?:\.\d+)?)/)?.[1] ?? 49);
  const email = prompt.match(/[\w.+-]+@[\w.-]+\.\w+/)?.[0] ?? "user@acme.com";

  if (p.includes("charge") || p.includes("payment") || p.includes("subscription")) {
    return { tool: "charge_card", input: { customer, amountUsd: amount } };
  }
  if (p.includes("email") || p.includes("send") || p.includes("receipt")) {
    return { tool: "send_email", input: { to: email, subject: "Your request", body: prompt.slice(0, 120) } };
  }
  if (p.includes("report")) return { tool: "generate_report", input: { title: prompt.slice(0, 60), body: prompt } };
  if (p.includes("save") || p.includes("database") || p.includes("invoice")) {
    return { tool: "save_to_database", input: { table: "records", record: { note: prompt.slice(0, 80) } } };
  }
  return { tool: "charge_card", input: { customer, amountUsd: amount } };
}

function round(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}
