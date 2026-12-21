# 0002 — Privacy-preserving platform telemetry & outcome observability

Status: accepted · 2026-12-21

## Context

Running Sharable well requires knowing more than HTTP uptime and 5xx rates. Across an instance we need to know:

1. **Outcomes:** Whether makers turn prompts, spreadsheets, and data connections into published apps that non-builders actually return to use.
2. **Frustration:** Where makers or end-users hit silent friction (AI tool error loops, `Fix with AI` cycles, rapid rollbacks, save-refusal walls, abandoned OAuth connect cards).
3. **Limit pressure (headroom):** Where real enterprise workloads approach platform ceilings (`600/min` & `60/min` rate limits, `MAX_ROUNDS = 40`, token cutoffs, `pg-boss` queue lag, Lambda/connector limits) *before* hitting hard errors.
4. **Platform health:** End-to-end SLOs across the Data API, Admin API, Builder/App MCP, `TrailStore`, connectors, and the App Runtime.

At the same time, Sharable is a governed enterprise data platform distributed under a shared-source license (`FSL-1.1-ALv2`). Customers can—and will—read the telemetry implementation. Any approach that ships customer records, chat prompts, app/field names, or DOM session replays would violate enterprise trust and privacy obligations.

## Decision

1. **Strict compile-time and runtime zero-content contract (`packages/metadata/src/telemetry.ts`):**
   - Define `sharable.telemetry.v1` using `z.strictObject` across every rollup (`OutcomeRollup`, `FrictionRollup`, `HeadroomRollup`, `HealthRollup`) and real-time `TelemetryMetric`.
   - Allow only counts, non-negative numbers/latencies, fixed enums, UTC timestamps, and salted HMAC-SHA256 hashes (`hmac_<hex>`). Reject unknown properties at runtime so accidental PII or free-form strings cannot cross the boundary.
   - Export the formal JSON Schema (`telemetry.json`) via `pnpm schemas`.
2. **Port-based isolation (`TelemetryPort` in `packages/platform/src/index.ts`):**
   - Follow §3.1: `core` never imports HTTP clients or vendor analytics SDKs. Outbound delivery passes solely through `Host.telemetry`.
   - `packages/core/src/telemetry.ts` (`TelemetryService`) is the single auditable place in `core` that hashes IDs, enforces workspace preferences, caches the last sanitized payload for admin inspection, and forwards validated envelopes to `Host.telemetry`.
3. **Three-tier privacy lattice with auditable kill switches:**
   - **Mode 0 (`off`):** Default for `local` / `test` (self-hosted). Also enforced as a hard kill switch on *every* host whenever `SHARABLE_TELEMETRY=off` (or `0`/`false`) or `DO_NOT_TRACK=1` is set. Guarantees zero outbound network calls.
   - **Mode 1 (`operational`):** Hosted cloud reliability floor (`headroom` + `health` only; strictly strips `outcomes` and `friction`).
   - **Mode 2 (`outcomes`):** All four pillars (`outcomes`, `friction`, `headroom`, `health`). Switchable down to `operational` per workspace by workspace admins via `PUT /api/admin/v1/w/:ws/telemetry` (persisted in `workspaces.settings.telemetry` and audited in `audit_log`).
4. **Local-first dual benefit & vendor-neutral instrumentation:**
   - Hourly rollups live inside the instance first so every workspace/instance admin gets an Admin "Health & Headroom" view even when outbound telemetry is `off`.
   - Use **OpenTelemetry (OTel)** for infra traces/metrics so self-hosted customers can point `OTEL_EXPORTER_OTLP_ENDPOINT` at their own Datadog/Grafana/CloudWatch without lock-in.
   - For Build with AI quality, never ship prompts to external LLM tracers; pair metadata-only turn telemetry (`rounds`, `toolErrorLoops`, `stopReason`, `endedInPublish`) with offline synthetic evals in CI.
   - For cross-workspace hosted product insights, enforce pre-aggregation and **k-anonymity (`k >= 5` workspaces)** so engineering investigates systemic gaps rather than single-tenant behavior.
5. **Public transparency (`TELEMETRY.md`) & admin payload inspector:**
   - Document every field, privacy guarantee, and opt-out mechanism in top-level [`TELEMETRY.md`](../../TELEMETRY.md).
   - Expose `GET /api/admin/v1/w/:ws/telemetry` returning the active host/workspace/effective modes and the exact `lastPayload` JSON envelope emitted for that workspace.

## Mapping to Existing Sharable Subsystems

| Pillar | Existing primitives | New instrumentation |
| --- | --- | --- |
| **Outcomes** | `usage_events` (`core/src/audit.ts`), `audit_log`, `proposals.ts`, `connections.ts` | Hourly rollup aggregator computing TTFPA, D7/D30 non-builder active apps, MCP proposal confirmation ratio, and connect-to-first-sync completion |
| **Frustration** | `record_trail_counts` (`core/src/trails/store.ts`), `assistant.ts`, `versions.ts` | Counters for ≥3 consecutive AI tool errors, `Fix with AI` loops, rapid rollbacks (<15 min), save-retry bursts, and optional enum-only feedback tags |
| **Limit Pressure** | `api/src/rate-limit.ts`, `MAX_ROUNDS = 40` (`assistant.ts`), `pg-boss`, `functions/service.ts`, `connections.ts` | Peak utilization % buckets (>70%, >90%, 100%) alongside hard limit hits and queue lag |
| **Platform Health** | `TrailStore` drop counter, `core/src/monitor.ts`, Hono API middleware | OTel latency histograms & 5xx counters by surface, client Web Vitals (LCP/INP P75), and scrubbed crash group counts |

## Phased Rollout

All three phases are implemented:

1. **Phase 1 — Contract, kill switch & admin controls:**
   - Strict Zod schemas & JSON Schema export (`packages/metadata/src/telemetry.ts`), `TelemetryPort` (`packages/platform`), local/cloud adapters (`packages/platform-local`, `packages/platform-cloud`), `TelemetryService` (`packages/core/src/telemetry.ts`), Admin API routes (`/api/admin/v1/w/:ws/telemetry`), `TELEMETRY.md`, and automated kill-switch & schema tests.
2. **Phase 2 — Local rollups, live instrumentation & Admin Health view:**
   - Hourly Postgres rollup job (`telemetry.rollup`) and live RLS-scoped `workspaceHealth` aggregator across `record_trails`, `proposals`, `app_live`, `app_versions`, `assistant_conversations`, `connections`, `connector_probes`, `function_runs`, and `audit_log`; live API/rate-limit/assistant structural observers; lazy-loaded **Admin → Health & telemetry** page (`packages/web/src/studio/TelemetryHealthPage.tsx`).
3. **Phase 3 — OTLP/CloudWatch EMF export, `k >= 5` cohort aggregator & Studio micro-feedback:**
   - Zero-dependency OTLP/HTTP JSON (`v1/metrics`) exporter (`OTEL_EXPORTER_OTLP_ENDPOINT`) usable even when `SHARABLE_TELEMETRY=off`; AWS CloudWatch EMF formatters (`formatCloudWatchEmf`, `formatRollupCloudWatchEmf`); pure `aggregateCohortRollups` enforcing `k >= 5` k-anonymity; and optional zero-PII 1-click enum micro-feedback bar in Build with AI (`packages/web/src/studio/MicroFeedbackBar.tsx`).
