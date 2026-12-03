# Changelog

All notable changes to **Agent Runtime** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.1.0] - 2026-11-12

### Added
- **Core Execution Engine (`apps/api`):**
  - Fastify-based high-throughput runtime with distributed tracing.
  - Append-only PostgreSQL event store implementing the transactional outbox pattern.
  - Redis Streams integration with priority routing and event pub/sub.
  - Real-time Server-Sent Events (SSE) feed (`/events/stream`).
  - Offline deterministic mode (`MODEL_PROVIDER=deterministic`) for zero-key local development.
- **Operator Platform (`apps/web`):**
  - Next.js 14 web console featuring dark-mode Tailwind UI.
  - Live execution DAG graph visualizer with real-time SSE updates.
  - Interactive failure inspection and step-by-step cognition drilldown.
  - Sandboxed execution replay UI for branching failed runs into alternate timelines.
  - Enterprise Role-Based Access Control (RBAC) with 6 permission levels.
- **Side-Effect Fencing (`agent-fence`):**
  - Three-tier semantic deduplication protocol (canonical hashing, schema projection, and semantic judging).
  - Suppression of duplicate charges, external API mutations, and emails during agent retries.
  - Standalone evaluation endpoint (`/fence/evaluate`).
- **Client SDK (`packages/sdk`):**
  - Isomorphic TypeScript client for registering agents, dispatching tasks, and subscribing to live telemetry.
- **Infrastructure & Tooling:**
  - Standardized Docker Compose stack for PostgreSQL 16 and Redis 7.
  - Comprehensive unit, integration, and chaos test suites (980+ passing tests).
  - Cross-platform configuration (`.editorconfig`, `.gitattributes`).
