# Agent & Contributor Guide (`sharablework-platform`)

Concise working rules for human contributors and AI coding agents working in this monorepo.

## 1. Testing Strategy & Commands ([ADR 0004](docs/decisions/0004-atomic-block-conformance-testing.md))

Sharable uses a **4-tier, registry-driven atomic block conformance strategy** so new or modified metadata blocks cannot drift silently across layers or confuse AI builders.

| Command | Scope | Docker? | Typical time |
| --- | --- | --- | --- |
| `pnpm test:unit` | Fast unit tests, Tier 0 capability-matrix gates, Tier 1 declarative/YAML/Ajv/`fast-check` conformance, Tier 2 `happy-dom` React UI smoke tests, and static architecture/security checks. **Run on every change.** | No | ~4–5 s |
| `pnpm test:integration` | Full API, MCP, governance, RLS, migration, and workflow suites in `packages/test` against a single pooled Postgres 17 container (per-test template DB clones). | Yes | ~40 s |
| `pnpm test` | Runs both unit and integration Vitest suites (used by CI). | Yes | ~46 s |
| `pnpm --filter @sharablework/web test:ui` | Playwright visual, WCAG 2.2 AA accessibility, interaction, speed, and kitchen-sink block conformance (`e2e/conformance.spec.ts`) on static fixtures. | No | ~1–3 min |
| `pnpm --filter @sharablework/web test:real` | Real-API browser E2E (`packages/web/e2e-real`) against a throwaway Postgres + local outbox (runs in CI). | Yes | ~2 min |

### Adding or changing an atomic metadata block

Whenever you add or change a variant in any canonical block family (`FIELD_TYPES`, `PAGE_BLOCK_KINDS`, `CHART_KINDS`, `LIST_MODES`, `SECTION_KINDS`, `VALUE_SOURCE_KINDS`, `WORKFLOW_STEP_KINDS`, `PIPELINE_STEP_KINDS`, `FILTER_OPS`, `FUNCTION_TRIGGER_KINDS`, `NAV_ITEM_KINDS`, `PAGE_ACTION_TARGET_KINDS`, `MESSAGE_TEMPLATE_KINDS`, `REST_AUTH_KINDS`, `REST_PAGINATION_STYLES`):

1. **Update the canonical tuple** in `packages/metadata/src/`.
2. **Add golden valid + negative fixtures** in `packages/metadata/src/conformance.ts` (TypeScript enforces exhaustiveness via `satisfies Record<Kind, ...>`).
3. **Wire every downstream consumer or explicitly declare its capability map** (`'full'` or `{ level: 'degraded' | 'unsupported', reason }` — never silently drop or return `null` without flagging):
   - `packages/core/src/records/service.ts` (`VALUE_SOURCE_CAPABILITIES`)
   - `packages/api/src/mcp/pages.ts` (`MCP_PAGE_BLOCK_CAPABILITIES`)
   - `packages/slack/src/dashboards.ts` (`SLACK_PAGE_BLOCK_CAPABILITIES`, `SLACK_CHART_CAPABILITIES`)
   - `packages/web/src/design/capabilities.ts` (`DESIGNER_*_CAPABILITIES`)
   - `packages/test/tests/conformance-matrix.test.ts` (Tier 0 cross-layer gate)
4. **Keep AI & MCP surfaces honest:** Use typed `@sharablework/metadata` Zod schemas in `packages/api/src/mcp/builder.ts` (avoid untyped `z.record(z.string(), z.unknown())`), update `skills/app-builder/references/*.md`, regenerate with `pnpm skill:generate`, and verify `packages/api/src/mcp/parity.test.ts` passes. Never advertise unimplemented/inert schema keys.
5. **Add DOM smoke tests** in `packages/runtime/src/block-smoke.test.tsx` (opt-in `// @vitest-environment happy-dom`) and kitchen-sink browser coverage in `packages/web/src/fixtures/app.ts` / `packages/web/e2e/conformance.spec.ts` when adding user-visible UI blocks.

## 2. Architecture Invariants (`packages/test/tests/architecture.test.ts`)

- **One Data Plane:** Only `packages/database/`, `packages/core/src/records/`, and `packages/test/` may query `records` or `record_history`.
- **Runtime / UI Kit Isolation:** `packages/runtime/src`, `packages/renderer/src`, and `packages/ui/src` must never import `@mantine/*` (keeps published apps within the 250 KB first-view JS budget checked by `pnpm --filter @sharablework/web budget`).
- **Core Purity:** `packages/core/src` must never import `@aws-sdk/*`, `pg-boss`, `hono`, `platform-{cloud,local}`, or concrete vendor connectors.
- **Browser-Safe Shared Packages:** `packages/metadata/src` (except `scripts/` and tests), `packages/expressions/src`, and `packages/renderer/src` must never import `node:*`.

## 3. Code Generation & Pre-PR Verification

- After editing `skills/app-builder/`: run `pnpm skill:generate`.
- After editing `packages/extension-sdk/src/`: run `pnpm sdk:embed`.
- Before opening a PR: run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (and `pnpm test` when touching `core`, `api`, `database`, or `migrations`), plus `pnpm build:packages`, `pnpm --filter @sharablework/web build && pnpm --filter @sharablework/web budget`, and `pnpm bundle:api`.
