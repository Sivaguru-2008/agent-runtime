# Documentation, Architecture & Operations

This directory contains the technical documentation, architectural specifications, deployment runbooks, and developer guides for **Agent Runtime**.

---

## Directory Index

```
docs/
├── README.md                      # This directory index
├── architecture.md                # V1 System architecture & core design principles
├── deploy.md                      # Production deployment guide (Docker, Fly.io, Render)
├── STARTUP_GUIDE.md               # End-to-end developer guide for bootstrapping the platform
│
├── specs/                         # Formal protocol & systems specifications
│   ├── fence-protocol.md          # Exactly-once side-effect fencing protocol
│   ├── fence-state-machine.md     # Fencing state transitions & invariant enforcement
│   ├── replay-equivalent-execution.md # Execution trace equivalence & replay branching
│   ├── distributed-retry-guarantees.md # Retry semantics & distributed coordination
│   ├── coordination-boundary.md   # Leader election & worker lease boundaries
│   ├── externality-recording-spec.md  # Side-effect capture and determinism barriers
│   └── failure-semantics-spec.md  # Failure taxonomy & recovery policies
│
├── ops/                           # Production operations runbooks & checklists
│   ├── 00-operating-manual.md     # Production platform operating manual
│   ├── 09-deployment-checklist.md # Zero-downtime deployment gate checklist
│   ├── 10-sdk-publishing-checklist.md # NPM package publishing checklist
│   └── 11-week-1-runbook.md       # On-call runbook and incident triage guide
│
├── gtm/                           # Commercial and go-to-market documentation
│   ├── 90-day-plan.md             # Platform launch roadmap
│   ├── icp.md                     # Ideal Customer Profile (AI agents in production)
│   └── customer-discovery-interview-script.md # Enterprise customer discovery framework
│
└── screenshots/                   # Operator dashboard and replay visualization assets
```
