# Contributing to Agent Runtime

First off, thank you for considering contributing to **Agent Runtime**! Systems infrastructure for autonomous AI agents is an exciting and rapidly evolving space, and we welcome contributions from developers of all backgrounds.

---

## Code of Conduct

By participating in this project, you agree to abide by our [Code of Conduct](./CODE_OF_CONDUCT.md).

---

## Development Setup

### Prerequisites
- **Node.js** >= 20.11.0
- **npm** >= 10.0.0
- **Docker** & **Docker Compose**

### Getting Started

1. **Fork and clone the repository:**
   ```bash
   git clone https://github.com/<your-username>/agent-runtime.git
   cd agent-runtime
   ```

2. **Install all monorepo dependencies:**
   ```bash
   npm install
   ```

3. **Start local database infrastructure:**
   ```bash
   docker compose up -d
   ```

4. **Set up local environment files:**
   ```bash
   cp apps/api/.env.example apps/api/.env
   cp apps/web/.env.example apps/web/.env
   node apps/api/scripts/seed-operator-key.mjs
   # Paste key into apps/web/.env as RUNTIME_API_KEY
   ```

5. **Start development mode:**
   ```bash
   npm run dev
   ```

---

## Monorepo Architecture

The repository is organized as an npm workspace:

- `apps/api/`: Fastify backend engine, event bus, outbox processor, execution engine, replay sandbox.
- `apps/web/`: Next.js 14 operator platform, live SSE stream, execution graph, and replay experience.
- `packages/sdk/`: Isomorphic TypeScript SDK for interacting with the runtime.
- `agent-fence/`: Standalone npm library providing exactly-once side-effect fencing.
- `agent-runtime/`: Worker harness and execution spine CLI.
- `docs/`: Technical specifications, architecture docs, and deployment runbooks.

---

## Testing & Quality Gates

Before submitting a pull request, ensure all checks pass:

```bash
# 1. Typecheck all workspaces
npm run typecheck

# 2. Run unit and integration tests
npm test

# 3. Run API integration benchmark suite
npm run test:integration:bench
```

---

## Git Workflow & Commit Guidelines

We enforce the [Conventional Commits](https://www.conventionalcommits.org/) specification:

```
<type>(<scope>): <short description>

[optional body]

[optional footer(s)]
```

### Allowed Types:
- `feat`: A new user-facing or API feature.
- `fix`: A bug fix.
- `docs`: Documentation updates.
- `refactor`: Code changes that neither fix a bug nor add a feature.
- `perf`: Performance optimizations.
- `test`: Adding or updating test suites.
- `chore`: Build tooling, dependency bumps, or workspace maintenance.

### Branch Naming Convention:
- `feat/<feature-name>`
- `fix/<bug-name>`
- `docs/<doc-topic>`
- `refactor/<scope>`

---

## Submitting a Pull Request

1. Create a descriptive branch from `main`.
2. Keep pull requests focused on a single logical change.
3. Ensure all tests and type checks pass.
4. Fill out the [Pull Request Template](.github/PULL_REQUEST_TEMPLATE.md) completely.
5. Link any related issues in the PR description (e.g., `Fixes #42`).
