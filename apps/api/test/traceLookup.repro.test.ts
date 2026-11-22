import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/shared/config.js";
import { InMemoryEventStore } from "../src/infrastructure/persistence/inMemoryStores.js";
import { OperatorQueries } from "../src/application/queries/operatorQueries.js";
import type { DomainEvent, DomainEventType } from "../src/domain/events.js";

/**
 * Event Trace Explorer — trace lookup must return the chain for a known
 * traceId. Root cause of the empty-for-every-input bug: traceLineage() scanned
 * only the OLDEST `scanLimit` events (listAfterSequence(0, N) orders ascending),
 * so any trace created after the events table exceeded that window — i.e. every
 * trace an operator copies from a fresh run — fell outside the scan and
 * returned empty. The fix pivots on metadata.traceId directly (index-backed in
 * Postgres) so position in the log no longer matters.
 */

function evt(traceId: string, seq: number, type: DomainEventType = "EXECUTION_STEP_COMPLETED"): DomainEvent {
  return {
    id: `evt-${traceId}-${seq}`,
    type,
    aggregateId: `exec-${traceId}`,
    aggregateType: "EXECUTION",
    version: 1,
    timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    payload: { step: seq },
    metadata: {
      traceId,
      correlationId: traceId,
      schemaVersion: 1,
      source: "test",
      idempotencyKey: `${traceId}:${seq}`
    }
  };
}

describe("traceLineage — recent traces are found regardless of scan window", () => {
  it("returns the chain for a trace written AFTER more events than the old scan limit", async () => {
    const store = new InMemoryEventStore();

    // Fill the log with more "old" events than the (legacy) scan window admits.
    const SCAN_LIMIT = 5;
    for (let i = 1; i <= 12; i++) await store.append(evt("old-trace", i));
    // Then write the trace the operator actually wants — it lands past the
    // oldest-5 window the legacy scan would have looked at.
    for (let i = 1; i <= 3; i++) await store.append(evt("recent-trace", 100 + i));

    // Only eventStore + scan limit matter to traceLineage(); other deps unused.
    const operator = new OperatorQueries(
      store,
      null as any, null as any, null as any, null as any,
      null as any, null as any, null as any,
      SCAN_LIMIT
    );

    const chain = await operator.traceLineage("recent-trace");
    expect(chain.map((e) => e.eventId)).toEqual([
      "evt-recent-trace-101",
      "evt-recent-trace-102",
      "evt-recent-trace-103"
    ]);
    expect(chain.every((e) => e.traceId === "recent-trace")).toBe(true);

    // Old traces still resolve too (sanity: lookup isn't position-dependent).
    expect(await operator.traceLineage("old-trace")).toHaveLength(12);
    // Unknown trace is correctly empty.
    expect(await operator.traceLineage("nope")).toHaveLength(0);
  });
});

const config: AppConfig = {
  NODE_ENV: "test",
  PORT: 0,
  EVENT_BUS_DRIVER: "memory",
  EVENT_STORE_DRIVER: "memory",
  PERSISTENCE_DRIVER: "memory",
  RECOVERY_LOOP_INTERVAL_MS: 60_000,
  OTEL_SERVICE_NAME: "agent-runtime-trace-repro",
  LOG_LEVEL: "silent",
  RUNTIME_MODE: "single",
  WORKER_ID: "test-trace-worker",
  WORKER_CAPACITY: 4,
  WORKER_HEARTBEAT_TTL_MS: 15_000,
  WORKER_SWEEP_INTERVAL_MS: 60_000,
  WORKER_REAP_AFTER_MS: 86_400_000,
  EXECUTION_LEASE_TTL_MS: 30_000,
  SCHEDULER_POLL_INTERVAL_MS: 250,
  GROQ_BASE_URL: "https://api.groq.com/openai/v1",
  GROQ_MODEL: "llama-3.3-70b-versatile",
  GROQ_REQUEST_TIMEOUT_MS: 120_000,
  SSE_DEDUPE_WINDOW: 1024,
  WORKER_REGISTRATION_TIMEOUT_MS: 10_000,
  MODEL_PROVIDER: "deterministic",
  PROVIDER_TIMEOUT_MS: 120_000,
  PROVIDER_MAX_RETRIES: 3,
  FILE_READ_MAX_BYTES: 32_768,
  TOOL_WEB_SEARCH_TIMEOUT_MS: 10_000,
  TOOL_CODE_EXECUTE_TIMEOUT_MS: 5_000,
  POISON_PILL_MAX_ATTEMPTS: 3,
  LEASE_HEARTBEAT_POLL_INTERVAL_MS: 3_000,
  CIRCUIT_BREAKER_FAILURE_THRESHOLD: 5,
  CIRCUIT_BREAKER_RECOVERY_TIMEOUT_MS: 60_000,
  CIRCUIT_BREAKER_SUCCESS_THRESHOLD: 2,
  METRICS_ENABLED: true,
  TRACE_LINEAGE_SCAN_LIMIT: 5_000,
  AUTH_ENABLED: false,
  AUTH_DISABLED_FALLBACK_ROLE: "operator",
  AUTH_SKIP_PATHS: "/metrics",
  API_KEY_CACHE_TTL_SEC: 300,
  RATE_LIMIT_ENABLED: false,
  RATE_LIMIT_DEFAULT_RPM: 1_000,
  RATE_LIMIT_WINDOW_MS: 60_000,
  AUDIT_LOG_ENABLED: false,
  QUOTA_ENABLED: false,
  SHUTDOWN_DRAIN_TIMEOUT_MS: 30_000,
  RUNTIME_ROLE: "combined",
  JOB_QUEUE_DRIVER: "memory",
  QUEUE_BACKPRESSURE_THRESHOLD: 0,
  JOB_QUEUE_VISIBILITY_MS: 45_000,
  JOB_QUEUE_CONSUMER_GROUP: "agent-runtime-workers",
  RETRY_BACKOFF_BASE_MS: 500,
  RETRY_BACKOFF_MAX_MS: 60_000
};

describe("Event Trace Explorer — end-to-end route", () => {
  it("a real cognition's traceId resolves to its events via GET /operator/trace/:traceId", async () => {
    const app = await buildApp(config);
    try {
      const agent = (
        await app.inject({ method: "POST", url: "/agents", payload: { name: "trace-pilot", goal: "Investigate", tools: [] } })
      ).json();

      const cognition = (
        await app.inject({
          method: "POST",
          url: "/cognition",
          payload: { agentId: agent.id, goal: "Investigate", task: { prompt: "Investigate" }, seed: "trace-repro" }
        })
      ).json();

      const traceId: string = cognition.traceId;
      const res = await app.inject({ method: "GET", url: `/operator/trace/${traceId}` });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.traceId).toBe(traceId);
      expect(body.eventCount).toBeGreaterThan(0);
      expect(body.events[0].traceId).toBe(traceId);
    } finally {
      await app.close();
    }
  });
});
