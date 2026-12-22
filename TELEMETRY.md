# Platform Telemetry & Privacy

Sharable is shared-source (`FSL-1.1-ALv2`). Every line of telemetry code, its compile-time allowlist schema, and its kill switch live openly in this repository so you can inspect, audit, and control exactly what leaves your instance.

## Our Privacy Pledge

Sharable uses structural telemetry to answer four operational questions across an instance:

1. **Outcomes:** Are makers successfully turning prompts, spreadsheets, and data connections into published, actively used apps?
2. **Friction:** Where are makers or end-users getting stuck (repeated save refusals, AI tool error loops, rapid rollbacks)?
3. **Limit pressure:** Which workloads are approaching platform ceilings (rate limits, AI round caps, job queue lag, connector throttling) before they break?
4. **Platform health:** Are APIs, record trails, connectors, and the App Runtime meeting latency and reliability targets?

**What NEVER leaves your tenant boundary:**

- Record values, table rows, exports, or any PII
- Build with AI chat prompts, assistant responses, or uploaded spreadsheet contents
- App names, app slugs, table names, field names, view names, or custom code
- CEL formulas, validation messages, SQL queries, or connector credentials
- User emails, display names, or raw IP addresses
- Session / DOM replay recordings

All workspace and instance identifiers are hashed locally with HMAC-SHA256 using an instance-scoped secret (`hmac_<32 hex chars>`) before leaving the process.

---

## Telemetry Modes & How to Switch It Off

### Self-hosted and local installs (`SHARABLE_HOST=local`)

- **Default: `off`.** Fresh self-hosted and local installs make **zero** outbound telemetry calls.
- **Hard kill switches** (always honored on every host, including cloud):
  ```sh
  SHARABLE_TELEMETRY=off
  # or standard convention:
  DO_NOT_TRACK=1
  ```
- Local operational visibility (record trails, connector monitor, local Postgres rollups, and your own OpenTelemetry collector via `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_HEADERS` over standard OTLP/HTTP JSON `/v1/metrics`) continues to work normally when outbound Sharable telemetry is `off`.
- On AWS cloud cells without a custom collector URL, `createCloudTelemetry` formats metrics and rollups using **CloudWatch Embedded Metric Format (EMF)** (`Namespace: Sharable/Platform`) so CloudWatch Logs extracts native metrics automatically with zero external sidecars.
- Self-hosted operators may explicitly opt in with `SHARABLE_TELEMETRY=operational` or `SHARABLE_TELEMETRY=outcomes`.

### Hosted SaaS & dedicated cloud cells (`SHARABLE_HOST=cloud`)

Hosted cells separate service reliability from product improvement telemetry:

| Mode | Scope | What is emitted | Control |
| --- | --- | --- | --- |
| `off` | Host kill switch | Nothing (zero outbound calls) | `SHARABLE_TELEMETRY=off` or `DO_NOT_TRACK=1` |
| `operational` | Hosted reliability floor | `headroom` + `health` rollups & operational SLO metrics only (zero product funnels or friction counters) | Default cloud floor; any workspace can opt down to this |
| `outcomes` | Structural product improvement | `outcomes` + `friction` + `headroom` + `health` hourly rollups | Switchable per workspace by workspace admins |

Workspace admins can inspect their active mode, view local Health & Headroom metrics (even when outbound telemetry is `off`), view the **exact last sanitized payload** emitted for their workspace, or opt out of `outcomes` down to `operational` at any time in **Admin → Health & telemetry** (`/w/:ws/workspace/health`) or via the Admin API:

- `GET /api/admin/v1/w/:ws/telemetry`
- `PUT /api/admin/v1/w/:ws/telemetry` with `{ "mode": "operational" }` (changes are recorded in `audit_log` as `workspace.telemetry`)
- `GET /api/admin/v1/w/:ws/telemetry/health?window=1h|24h|7d` (local-first workspace outcomes, friction, headroom & health rollup)
- `POST /api/admin/v1/w/:ws/telemetry/feedback` with `{ "tag": "<enum>" }` (optional enum-only feedback counter; free text is rejected)

---

## Inspectable Contract (`sharable.telemetry.v1`)

Every rollup envelope and real-time metric is validated at compile time and runtime by strict Zod schemas (`z.strictObject` — unknown keys are rejected, never silently forwarded):

- **Schema & validators:** [`packages/metadata/src/telemetry.ts`](packages/metadata/src/telemetry.ts) (browser-safe, Apache-2.0; exported as `telemetry.json` via `pnpm schemas`)
- **Port interface:** `TelemetryPort` in [`packages/platform/src/index.ts`](packages/platform/src/index.ts)
- **Core service & HMAC hashing:** [`packages/core/src/telemetry.ts`](packages/core/src/telemetry.ts)
- **Host adapters & kill switch:** [`packages/platform-local/src/telemetry.ts`](packages/platform-local/src/telemetry.ts) and [`packages/platform-cloud/src/telemetry.ts`](packages/platform-cloud/src/telemetry.ts)

### Envelope Fields

Every `sharable.telemetry.v1` rollup envelope contains:

| Field | Tier | Description |
| --- | --- | --- |
| `schema` | All | Literal `"sharable.telemetry.v1"` |
| `tier` | All | `"operational"` or `"outcomes"` |
| `window` | All | `{ start: "<ISO-8601 UTC>", durationSeconds: 60..86400 }` |
| `instanceHash` | All | Salted HMAC-SHA256 of instance ID (`hmac_<hex>`) |
| `workspaceHash` | All | Optional salted HMAC-SHA256 of workspace ID (`hmac_<hex>`) |
| `platformVersion` | All | Semver platform build version |
| `hostKind` | All | `"local"`, `"cloud"`, or `"test"` |
| `headroom` | All | Peak rate-limit % & hits (signed-in / anon), AI max-rounds peak & `max_tokens` truncations, query/export cap hits, slow formula recalcs, `pg-boss` lag & failed jobs, function timeouts/egress blocks, connector rate limits, build failures |
| `health` | All | API request count, 5xx count, P50/P95/P99 latency ms, dropped trails, connector probe pass/fail counts, distinct client error group count, Runtime LCP/INP P75 ms |
| `outcomes` | `outcomes` only | Builds started/plan-accepted/published/abandoned, median time-to-first-published-app (TTFPA), published apps & D7/D30 non-builder active apps, MCP proposal confirmed/dismissed/expired counts, connector connect & first-sync counts |
| `friction` | `outcomes` only | AI tool error loops (≥3 consecutive tool errors), `Fix with AI` invocations, plan refusals, rapid rollbacks (<15 min), `record_trail_counts` outcome totals (`passed`/`refused`/`conflict`/`error`), save retry bursts, abandoned connector OAuth cards, optional fixed-enum feedback tag counts |

### Example Sanitized Envelope

```json
{
  "schema": "sharable.telemetry.v1",
  "tier": "outcomes",
  "window": { "start": "2026-12-21T14:00:00Z", "durationSeconds": 3600 },
  "instanceHash": "hmac_9f2a4c8e1b0d7a3f5c9e1234567890ab",
  "workspaceHash": "hmac_3c81f0e29a4b6d1e8c7a5f3b2d1e0c9a",
  "platformVersion": "0.1.0",
  "hostKind": "cloud",
  "outcomes": {
    "buildsStarted": 4,
    "buildsPlanAccepted": 3,
    "buildsPublished": 3,
    "buildsAbandoned": 1,
    "ttfpaMedianSec": 410,
    "appsPublishedTotal": 12,
    "appsActiveNonBuilderD7": 9,
    "appsActiveNonBuilderD30": 11,
    "mcpProposalsCreated": 5,
    "mcpProposalsConfirmed": 4,
    "mcpProposalsDismissed": 1,
    "mcpProposalsExpired": 0,
    "connectorConnectsStarted": 2,
    "connectorConnectsCompleted": 2,
    "connectorFirstSyncsOk": 2
  },
  "friction": {
    "aiToolErrorLoops": 1,
    "aiFixWithAiInvocations": 1,
    "aiPlanRefusals": 0,
    "rapidRollbacks": 0,
    "trailPassed": 842,
    "trailRefused": 31,
    "trailConflict": 2,
    "trailError": 0,
    "saveRetryBursts": 1,
    "connectorOauthAbandons": 0
  },
  "headroom": {
    "rateLimitSignedInPeakPct": 38,
    "rateLimitSignedInHits": 0,
    "rateLimitAnonPeakPct": 12,
    "rateLimitAnonHits": 0,
    "aiMaxRoundsPeak": 26,
    "aiMaxRoundsHitCount": 0,
    "aiMaxTokensTruncations": 0,
    "queryRowCapHits": 0,
    "exportRowCapHits": 0,
    "slowFormulaRecalcs": 0,
    "jobQueueMaxLagSec": 1.4,
    "failedJobs": 0,
    "functionTimeouts": 0,
    "functionEgressBlocks": 0,
    "connectorRateLimits": 0,
    "buildFailures": 0
  },
  "health": {
    "apiRequestsTotal": 1240,
    "api5xxCount": 0,
    "apiLatencyP50Ms": 42,
    "apiLatencyP95Ms": 180,
    "apiLatencyP99Ms": 310,
    "trailsDropped": 0,
    "connectorProbesPassed": 6,
    "connectorProbesFailed": 0,
    "clientErrorGroups": 0
  }
}
```

---

## Aggregation, k-Anonymity & Retention

- **Pre-aggregation:** Rollups are aggregated into hourly windows inside the instance before emission.
- **k-Anonymity (hosted analytics):** `aggregateCohortRollups` in `packages/metadata/src/telemetry.ts` enforces a minimum cohort threshold of **5 distinct workspaces** (`DEFAULT_K_ANONYMITY = 5`, minimum `2`) before surfacing cross-workspace product outcome or friction breakdowns (`suppressed: true` otherwise), focusing product engineering on systemic platform improvements rather than individual tenant activity.
- **Retention:** Hourly structural rollups are retained for 90 days in operational storage; daily anonymized aggregates are kept for trend analysis.

## Verifying the Kill Switch

Automated tests verify both the strict allowlist schema and zero-outbound kill switch:

```sh
pnpm vitest run packages/metadata/src/telemetry.test.ts packages/test/tests/telemetry.test.ts
```

For full architectural rationale and the phased rollout plan, see [docs/decisions/0002-platform-telemetry.md](docs/decisions/0002-platform-telemetry.md).

---

## Hosted Web Funnel & Cross-Subdomain Attribution (`app.sharable.work`)

Separately from the backend structural telemetry above, the hosted Studio web app (`packages/web`, Studio bundle only — never loaded by published customer apps in `app-entry.tsx`) connects `sharable.work` marketing acquisition to in-app activation and billing in PostHog US Cloud (Project `836522`, `https://us.i.posthog.com`):

- **Self-hosted & local dev default:** Disabled automatically in dev/test and on any host other than `app.sharable.work` unless `VITE_POSTHOG_KEY` is explicitly configured.
- **Kill switch / opt-out:** Set `VITE_POSTHOG_DISABLED=1` at build time, enable browser Do Not Track (`navigator.doNotTrack === '1'`), or set `localStorage.setItem('sharable.analytics.opt_out', '1')`.
- **Privacy:** Uses `person_profiles: 'identified_only'`, `mask_all_text: true`, `mask_all_element_attributes: true`, `session_recording: { maskAllInputs: true }`, and `disable_session_recording: true`.
- **Cross-subdomain stitching:** Shares `cross_subdomain_cookie: true` and `persistence: 'localStorage+cookie'` with `sharable.work`, captures the `.sharable.work` `sharable_attr` cookie plus fallback query params (`utm_*`, `ref`, `sh_ch`) before redirects, calls `posthog.identify(user.id)` once `/api/me` resolves, and persists first-touch attribution in `workspaces.attribution` (nullable `jsonb`) for SQL joins against `workspace_billing` and `usage_events`.
- **Deployment env vars (`packages/web` Vite build):**
  - `VITE_POSTHOG_KEY` — PostHog project token (defaults to Project `836522` only on `app.sharable.work` production builds; unset keeps non-prod/self-hosted builds disabled)
  - `VITE_POSTHOG_HOST` — PostHog ingest host (defaults to `https://us.i.posthog.com`)
  - `VITE_POSTHOG_DISABLED` — set to `1` to disable PostHog everywhere, including `app.sharable.work`
