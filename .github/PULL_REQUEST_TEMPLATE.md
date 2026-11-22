## 🎯 Description
<!-- Briefly describe the context, motivation, and solution provided by this pull request. -->

## 🛠️ Type of Change
- [ ] 🐛 Bug fix (non-breaking change which fixes an issue)
- [ ] ✨ New feature (non-breaking change which adds functionality)
- [ ] 💥 Breaking change (fix or feature that would cause existing functionality to not work as expected)
- [ ] ⚡ Performance improvement
- [ ] 🛡️ Security hardening
- [ ] 📝 Documentation update
- [ ] 🧹 Code refactor or chore

## 🔍 Workspaces Affected
- [ ] `apps/api` (Backend Fastify engine & execution runtime)
- [ ] `apps/web` (Next.js operator dashboard & live SSE)
- [ ] `packages/sdk` (TypeScript client SDK)
- [ ] `agent-fence` (Side-effect fencing protocol)
- [ ] `agent-runtime` (CLI harness & worker spine)
- [ ] `docs` / Infrastructure

## ✅ Verification & Testing Checklist
- [ ] `npm run typecheck` passes with zero errors.
- [ ] `npm test` passes across all affected workspaces.
- [ ] New unit and/or integration tests added to cover the changes.
- [ ] Database migrations tested locally (if applicable).
- [ ] Docker compose services boot cleanly (`docker compose up -d`).
- [ ] No sensitive credentials, keys, or debug logs committed.

## 📸 Screenshots / Demos (if applicable)
<!-- Add UI screenshots, CLI logs, or terminal recordings if UI/UX changed. -->

## 🔗 Related Issues
<!-- Reference any related issues: Fixes #123, Closes #456 -->
