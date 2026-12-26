# 0004 — Atomic Block Conformance & Layered Unit Testing

Status: accepted · 2026-12-25

## Context

Sharable is a metadata-driven platform: **29 atomic primitive families** (18 field types, 15 page blocks, 10 chart kinds, 6 list modes, 9 declarative workflow steps, 15 filter operators, 7 pipeline steps, 5 value sources, plus lifecycles, screen flows, governance rules, connectors, and themes) are defined canonically in `@sharablework/metadata` and consumed across **7 downstream layers**:

1. `packages/metadata` — Zod schemas, pure validators, `resolve()`, name↔ID mapping, YAML packaging, JSON Schemas
2. `packages/core` — One Data Plane (`RecordsService`), SQL filter/query compiler, `WorkflowRunner`, `PipelinesService`, `Machine`
3. `packages/runtime` + `packages/renderer` + `packages/ui` — End-user app runtime UI and headless hooks
4. `packages/web` — Floor 1 Design Mode & Floor 2 Engine Room editors
5. `packages/api` — HTTP routes, Builder MCP (104 tools), App MCP, Studio AI Assistant
6. `packages/slack` — Slack Block Kit, Work Objects, SVG dashboard snapshots
7. `skills/app-builder` — AI builder guide compiled into `packages/api/src/generated/builder-guide.ts`

An audit of the existing test suite (160 files: 147 Vitest + 13 Playwright) revealed four structural gaps that conventional per-feature tests do not prevent:

1. **Cross-layer registry drift & silent drops:** Adding a new block variant to `metadata` and `runtime` leaves partial `if/else` ladders in Designer, MCP (`pageBlocks`), or Slack (`evaluateDashboard`) silently returning `null` or omitting the variant.
2. **Inert schema keys & AI confusion:** Valid Zod keys (e.g., `FieldConstraints.jsonSchema`, `SelectOption.dependsOn`, `ListViewDef.rowActions`, `ValueSource` `template`/`generated`) can be advertised to AI builders in MCP schemas and skill docs while being silently ignored at runtime, and 21 MCP tool inputs accept untyped `z.record(z.string(), z.unknown())`.
3. **Zero React/DOM unit tests & zero-test packages:** `packages/ui`, `packages/runtime`, and `packages/web` have zero DOM-mounted Vitest tests, while `packages/renderer`, `packages/extension-sdk`, and `packages/database` have zero direct unit tests. Playwright fixtures cover only 4/15 page blocks, 2/10 chart kinds, 4/6 list modes, and 11/18 field types.
4. **Slow default feedback loop:** `pnpm test` runs 76 Docker-Postgres integration files in `packages/test` (spawning 80 separate `postgres:17-alpine` containers), discouraging fast unit runs during human and AI development loops.

## Decision

Adopt a **4-tier, registry-driven conformance testing architecture** where every atomic block family in `@sharablework/metadata` owns a canonical variant list, golden valid + negative fixtures, and cross-layer capability declarations.

### The 4 Tiers

| Tier | Command | Runtime / Infra | What It Guarantees |
|---|---|---|---|
| **Tier 0 — Capability Matrix & Static Gates** | `pnpm test:unit` | <2s · Zero Docker | Exhaustive `Record<Variant, ...>` / `assertNever` dispatch; declared `CapabilityMap<Variant>` (`full` \| `degraded` \| `unsupported`) across every consumer layer; architectural boundary invariants (`architecture.test.ts`, `security-hardening.test.ts`). |
| **Tier 1 — Declarative Block Conformance** | `pnpm test:unit` | <5s · Zero Docker | Parameterized conformance harness iterating over canonical tuples in `@sharablework/metadata`: valid parse & `validate*` pass, targeted negative rejection, lossless `name↔id` & YAML round-trips, JSON Schema parity, `matchesFilter` vs `compileFilter` SQL parity, and `fast-check` Zod boundary fuzzing. |
| **Tier 2 — Headless UI & Hook Smoke** | `pnpm test:unit` | <10s · `happy-dom` | Parameterized Vitest smoke tests mounting all 18 field types (view+edit), 15 page blocks, 10 chart kinds, and 6 list modes across `null`/empty/populated/malformed inputs; Designer editor round-trip preservation; direct unit suites for `packages/renderer` and `packages/extension-sdk`. |
| **Tier 3 — Pooled Integration & Full E2E** | `pnpm test:integration` / `test:ui` / `test:real` | Pooled Postgres + Playwright | Real Postgres RLS, contract semver, MCP & HTTP end-to-end flows backed by a single pooled Postgres 17 container (per-suite template DB); kitchen-sink Playwright fixtures covering every block/chart/mode/field; `e2e-real` wired into CI. |

### Rules for Adding or Changing an Atomic Block

Whenever a developer or AI agent adds a new variant to any atomic block family (e.g., a new `PageBlockKind`, `FieldType`, `ChartKind`, `ListMode`, `WorkflowStepKind`, `FilterOp`, `ValueSourceKind`, or `PipelineStepKind`):

1. **Add it to the canonical tuple** in `packages/metadata/src/` (`PAGE_BLOCK_KINDS`, `FIELD_TYPES`, `CHART_KINDS`, `LIST_MODES`, `VALUE_SOURCE_KINDS`, `WORKFLOW_STEP_KINDS`, `PIPELINE_STEP_KINDS`, `FILTER_OPS`).
2. **Add its golden valid + negative fixture** in `packages/metadata/src/conformance.ts`. TypeScript (`satisfies Record<Kind, ...>`) enforces this at compile time.
3. **Wire or explicitly classify every consumer layer's capability map** (`core`, `runtime`, `web/design`, `api/mcp`, `slack`):
   - `'full'` — implemented and verified by the consumer's conformance test.
   - `{ level: 'degraded' | 'unsupported', reason: '...' }` — must emit an explicit fallback, warning, or flag (e.g. `hasUnsupportedVisuals = true` in Slack or `{ kind: 'unavailable', reason }` in MCP), **never silently drop or return `null`**.
4. **Keep AI surfaces honest:** Never advertise an unimplemented/inert schema key in `packages/api/src/mcp/builder.ts` or `skills/app-builder/references/*.md`.
5. **Run `pnpm test:unit`** (zero Docker, seconds) before finishing any edit; run `pnpm test` for full Postgres integration verification.

## Phased Delivery

- **Phase 1 (this ADR + initial PR):** Establish `pnpm test:unit` vs `pnpm test:integration` split; export canonical variant tuples and `packages/metadata/src/conformance.ts` fixtures + capability vocabulary; declare and verify capability maps across `core`, `api/mcp`, `slack`, and `web/design`; fix live silent bugs uncovered in the initial audit.
- **Phase 2:** Expand conformance fixtures to all 29 primitive families; add YAML package round-trip, JSON Schema validation parity, `fast-check` property fuzzing, `matchesFilter` vs `compileFilter` parity, and in-memory `WorkflowStep` × `StepValue` conformance tests.
- **Phase 3:** Add `happy-dom` + `@testing-library/react` Vitest workspace project; add parameterized UI smoke suites for all 18 field types, 15 blocks, 10 charts, and 6 list modes; add direct unit suites for `packages/renderer` and `packages/extension-sdk`.
- **Phase 4:** Replace untyped `z.record(z.string(), z.unknown())` inputs in `packages/api/src/mcp/builder.ts` with metadata-derived schemas and add `packages/api/src/mcp/parity.test.ts` enforcing MCP + `skills/app-builder` parity.
- **Phase 5:** Pool a single Postgres 17 Testcontainer with template database cloning across `packages/test`; add `packages/database` migration smoke tests; expand `packages/web/src/fixtures/app.ts` to full block/chart/mode/field coverage; wire `e2e-real` into CI.
