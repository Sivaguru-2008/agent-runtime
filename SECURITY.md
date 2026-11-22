# Security Policy

At **Agent Runtime**, the security and deterministic safety of autonomous AI systems is our highest priority. We take all security reports seriously and appreciate the community's efforts to disclose vulnerabilities responsibly.

---

## Supported Versions

We provide security updates and patches for the following versions:

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |
| < 0.1.0 | :x:                |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

If you discover a security vulnerability in Agent Runtime or the `agent-fence` protocol, please report it privately:

1. **GitHub Security Advisory (Recommended):** Submit a confidential vulnerability report via the **Security** tab -> **Advisories** on GitHub.
2. **Email Disclosure:** Send an email to `security@agentruntime.dev` with the following details:
   - A detailed description of the vulnerability and affected component (`api`, `web`, `agent-fence`, `sdk`).
   - Step-by-step proof of concept (PoC) or script to reproduce the issue.
   - Any potential impact or attack vectors (e.g., fence bypass, replay isolation escape, credential leakage, DoS).

---

## Response Process & SLA

- **Initial Triage:** Within **24 to 48 hours**, we will acknowledge receipt of your vulnerability report and assign a severity tier.
- **Assessment & Fix:** We will collaborate with you to validate the vulnerability and develop a patch.
- **Coordinated Disclosure:** We will publish a CVE and GitHub Security Advisory alongside a release patch within 14 business days of confirmation.

---

## Threat Model & Security Invariants

For detailed documentation on our execution boundaries, tenant isolation guarantees, and side-effect fencing models, see:
- [`docs/specs/fence-protocol.md`](./docs/specs/fence-protocol.md)
- [`docs/specs/replay-equivalent-execution.md`](./docs/specs/replay-equivalent-execution.md)
