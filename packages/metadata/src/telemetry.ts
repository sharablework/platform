/**
 * Platform telemetry contract (ADR 0002, TELEMETRY.md): privacy-preserving structural rollups and metrics for
 * understanding outcomes, friction, limit pressure and platform health across an instance — without ever collecting
 * customer record data, prompts, app/table/field names, emails, or raw identifiers.
 *
 * Every schema uses `z.strictObject` so unknown keys fail validation at runtime: accidental PII or free-form payloads
 * cannot slip past the contract boundary. Browser-safe (zero `node:*` imports).
 */
import { z } from 'zod';

/** Versioned envelope schema identifier; breaking changes bump the major suffix (`v2`). */
export const TELEMETRY_SCHEMA_VERSION = 'sharable.telemetry.v1' as const;

/**
 * Host-level telemetry modes:
 * - `off`: zero outbound telemetry (the default for self-hosted and local installs; hard kill switch via
 *   `SHARABLE_TELEMETRY=off` or `DO_NOT_TRACK=1`). Local Postgres/OTel admin views still operate normally.
 * - `operational`: service reliability floor for hosted cells (SLOs, 5xx, rate-limit protection, queue/DB/connector
 *   health). Carries zero product funnels or UX friction counters.
 * - `outcomes`: structural hourly rollups covering outcomes, friction, limit headroom and health. Default on hosted
 *   cells and switchable down to `operational` per workspace by workspace admins; explicit opt-in on self-hosted.
 */
export const TELEMETRY_MODES = ['off', 'operational', 'outcomes'] as const;
export type TelemetryMode = (typeof TELEMETRY_MODES)[number];
export const TelemetryModeSchema = z.enum(TELEMETRY_MODES);

/**
 * Workspace-level telemetry preference stored in `workspaces.settings.telemetry`.
 * A workspace can opt out of `outcomes` down to `operational`. When the host itself is `off`, effective telemetry is
 * always `off` regardless of this setting.
 */
export const WORKSPACE_TELEMETRY_MODES = ['operational', 'outcomes'] as const;
export type WorkspaceTelemetryMode = (typeof WORKSPACE_TELEMETRY_MODES)[number];
export const WorkspaceTelemetryModeSchema = z.enum(WORKSPACE_TELEMETRY_MODES);

export const WorkspaceTelemetrySettings = z.strictObject({
	mode: WorkspaceTelemetryModeSchema.default('outcomes'),
});
export type WorkspaceTelemetrySettings = z.infer<typeof WorkspaceTelemetrySettings>;

/** Parse `workspaces.settings.telemetry`, falling back safely to `{ mode: 'outcomes' }`. */
export function telemetrySettingsOf(settings: unknown): WorkspaceTelemetrySettings {
	const raw = (settings as { telemetry?: unknown } | null | undefined)?.telemetry;
	const parsed = WorkspaceTelemetrySettings.safeParse(raw ?? {});
	return parsed.success ? parsed.data : { mode: 'outcomes' };
}

/**
 * Effective telemetry mode lattice: the more restrictive of host and workspace wins.
 * - Host `off` always yields `off`.
 * - Host `operational` never escalates to `outcomes`.
 * - Host `outcomes` honors a workspace opting down to `operational`.
 */
export function effectiveTelemetryMode(
	hostMode: TelemetryMode,
	workspaceMode: WorkspaceTelemetryMode = 'outcomes',
): TelemetryMode {
	if (hostMode === 'off') return 'off';
	if (hostMode === 'operational') return 'operational';
	return workspaceMode === 'operational' ? 'operational' : 'outcomes';
}

// ---------------------------------------------------------------------------------------------
// Strict primitives (zero-content allowlist)
// ---------------------------------------------------------------------------------------------

const HASHED_ID_PATTERN = /^hmac_[a-f0-9]{16,64}$/;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SEMVER_LIKE_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Salted HMAC-SHA256 identifier (`hmac_<hex>`). Raw workspace IDs, app slugs, user IDs, emails and domain names are
 * rejected by the schema.
 */
export const HashedId = z
	.string()
	.regex(HASHED_ID_PATTERN, "Expected an HMAC-hashed identifier ('hmac_<16..64 lowercase hex chars>').");
export type HashedId = z.infer<typeof HashedId>;

const Count = z.number().int().min(0);
const NonNegative = z.number().min(0).finite();

/** Rollup aggregation window (typically 1 hour = 3600s, bounded to 1 minute .. 24 hours). */
export const TelemetryWindow = z.strictObject({
	start: z.string().regex(ISO_UTC_PATTERN, 'Expected a UTC ISO-8601 timestamp ending in Z.'),
	durationSeconds: z.number().int().min(60).max(86_400),
});
export type TelemetryWindow = z.infer<typeof TelemetryWindow>;

export const TELEMETRY_HOST_KINDS = ['local', 'cloud', 'test'] as const;
export type TelemetryHostKind = (typeof TELEMETRY_HOST_KINDS)[number];
export const TelemetryHostKindSchema = z.enum(TELEMETRY_HOST_KINDS);

/** Structured, enum-only feedback tags makers or users may optionally click (never free-form text). */
export const TELEMETRY_FEEDBACK_TAGS = [
	'helpful',
	'too_slow',
	'wrong_layout',
	'data_connection_failed',
	'rule_confusing',
	'hit_limit',
	'ai_missed_intent',
] as const;
export type TelemetryFeedbackTag = (typeof TELEMETRY_FEEDBACK_TAGS)[number];
export const TelemetryFeedbackTagSchema = z.enum(TELEMETRY_FEEDBACK_TAGS);

export const FeedbackTagCounts = z.strictObject({
	helpful: Count.default(0),
	too_slow: Count.default(0),
	wrong_layout: Count.default(0),
	data_connection_failed: Count.default(0),
	rule_confusing: Count.default(0),
	hit_limit: Count.default(0),
	ai_missed_intent: Count.default(0),
});
export type FeedbackTagCounts = z.infer<typeof FeedbackTagCounts>;

// ---------------------------------------------------------------------------------------------
// Four signal pillars
// ---------------------------------------------------------------------------------------------

/** Pillar 1: Did makers and end-users achieve real outcomes? */
export const OutcomeRollup = z.strictObject({
	buildsStarted: Count.default(0),
	buildsPlanAccepted: Count.default(0),
	buildsPublished: Count.default(0),
	buildsAbandoned: Count.default(0),
	/** Median seconds from first build action to first publish within this window, when at least one app published. */
	ttfpaMedianSec: NonNegative.optional(),
	appsPublishedTotal: Count.default(0),
	appsActiveNonBuilderD7: Count.default(0),
	appsActiveNonBuilderD30: Count.default(0),
	mcpProposalsCreated: Count.default(0),
	mcpProposalsConfirmed: Count.default(0),
	mcpProposalsDismissed: Count.default(0),
	mcpProposalsExpired: Count.default(0),
	connectorConnectsStarted: Count.default(0),
	connectorConnectsCompleted: Count.default(0),
	connectorFirstSyncsOk: Count.default(0),
});
export type OutcomeRollup = z.infer<typeof OutcomeRollup>;

/** Pillar 2: Where are makers or end-users getting stuck or frustrated? (Zero session/DOM replay.) */
export const FrictionRollup = z.strictObject({
	/** Assistant turns that hit >=3 consecutive tool errors. */
	aiToolErrorLoops: Count.default(0),
	/** Times a builder clicked "Fix with AI" on a publish/validation error. */
	aiFixWithAiInvocations: Count.default(0),
	/** Assistant turns ending with a model refusal or plan rejection. */
	aiPlanRefusals: Count.default(0),
	/** Publishes rolled back within 15 minutes. */
	rapidRollbacks: Count.default(0),
	/** Structural outcomes aggregated from `record_trail_counts` (never record values). */
	trailPassed: Count.default(0),
	trailRefused: Count.default(0),
	trailConflict: Count.default(0),
	trailError: Count.default(0),
	/** Same anonymized actor hitting repeated save refusals on the same block within 60 seconds. */
	saveRetryBursts: Count.default(0),
	/** Inline OAuth/API-key Connect cards shown without completion. */
	connectorOauthAbandons: Count.default(0),
	/** Optional structured 1-click feedback counts (fixed enum keys only). */
	feedbackTags: FeedbackTagCounts.optional(),
});
export type FrictionRollup = z.infer<typeof FrictionRollup>;

/** Pillar 3: Are workloads approaching or hitting platform limits? (Headroom before breakage.) */
export const HeadroomRollup = z.strictObject({
	/** Peak signed-in API rate-limit utilization as a percentage of configured `perMinute` ceiling (e.g. 0..100+). */
	rateLimitSignedInPeakPct: NonNegative.default(0),
	rateLimitSignedInHits: Count.default(0),
	/** Peak anonymous API rate-limit utilization as a percentage of configured `anonymousPerMinute` ceiling. */
	rateLimitAnonPeakPct: NonNegative.default(0),
	rateLimitAnonHits: Count.default(0),
	/** Highest round count reached in any Studio assistant turn (against `MAX_ROUNDS = 40`). */
	aiMaxRoundsPeak: Count.default(0),
	aiMaxRoundsHitCount: Count.default(0),
	/** Assistant turns truncated by `stopReason = 'max_tokens'`. */
	aiMaxTokensTruncations: Count.default(0),
	queryRowCapHits: Count.default(0),
	exportRowCapHits: Count.default(0),
	/** Stored-formula recalculations exceeding 2 seconds. */
	slowFormulaRecalcs: Count.default(0),
	jobQueueMaxLagSec: NonNegative.default(0),
	failedJobs: Count.default(0),
	functionTimeouts: Count.default(0),
	functionEgressBlocks: Count.default(0),
	connectorRateLimits: Count.default(0),
	buildFailures: Count.default(0),
});
export type HeadroomRollup = z.infer<typeof HeadroomRollup>;

/** Pillar 4: Core platform SLOs and pipeline health. */
export const HealthRollup = z.strictObject({
	apiRequestsTotal: Count.default(0),
	api5xxCount: Count.default(0),
	apiLatencyP50Ms: NonNegative.optional(),
	apiLatencyP95Ms: NonNegative.optional(),
	apiLatencyP99Ms: NonNegative.optional(),
	/** Trails dropped by `TrailStore` backpressure or flush errors. */
	trailsDropped: Count.default(0),
	connectorProbesPassed: Count.default(0),
	connectorProbesFailed: Count.default(0),
	/** Distinct unhandled client runtime crash groups (count only; no stack traces or record fields). */
	clientErrorGroups: Count.default(0),
	runtimeLcpP75Ms: NonNegative.optional(),
	runtimeInpP75Ms: NonNegative.optional(),
});
export type HealthRollup = z.infer<typeof HealthRollup>;

// ---------------------------------------------------------------------------------------------
// Rollup Envelopes (Tier 1: Operational Floor vs Tier 2: Outcomes + Friction)
// ---------------------------------------------------------------------------------------------

const EnvelopeBase = {
	schema: z.literal(TELEMETRY_SCHEMA_VERSION),
	window: TelemetryWindow,
	instanceHash: HashedId,
	workspaceHash: HashedId.optional(),
	platformVersion: z.string().regex(SEMVER_LIKE_PATTERN, 'Expected a semver platform version (e.g. 0.1.0).'),
	hostKind: TelemetryHostKindSchema,
	headroom: HeadroomRollup,
	health: HealthRollup,
};

/** Tier 1 envelope (hosted reliability floor): strictly excludes `outcomes` and `friction`. */
export const OperationalEnvelope = z.strictObject({
	...EnvelopeBase,
	tier: z.literal('operational'),
});
export type OperationalEnvelope = z.infer<typeof OperationalEnvelope>;

/** Tier 2 envelope (switchable structural outcomes & friction): includes all four pillars. */
export const OutcomesEnvelope = z.strictObject({
	...EnvelopeBase,
	tier: z.literal('outcomes'),
	outcomes: OutcomeRollup,
	friction: FrictionRollup,
});
export type OutcomesEnvelope = z.infer<typeof OutcomesEnvelope>;

export const TelemetryEnvelope = z.discriminatedUnion('tier', [OperationalEnvelope, OutcomesEnvelope]);
export type TelemetryEnvelope = z.infer<typeof TelemetryEnvelope>;

// ---------------------------------------------------------------------------------------------
// Strict real-time metric contract (for OTel / Prometheus / CloudWatch EMF sinks)
// ---------------------------------------------------------------------------------------------

export const TELEMETRY_METRIC_NAMES = [
	'api.request.duration_ms',
	'api.request.error_5xx',
	'api.rate_limit.peak_pct',
	'api.rate_limit.hit',
	'assistant.turn.rounds',
	'assistant.turn.max_tokens',
	'assistant.turn.tool_error_loop',
	'trail.outcome',
	'trail.dropped',
	'job.queue.lag_sec',
	'job.failed',
	'connector.probe',
	'connector.rate_limited',
	'function.timeout',
	'function.egress_blocked',
	'proposal.decision',
	'app.publish',
	'app.rollback_rapid',
] as const;
export type TelemetryMetricName = (typeof TELEMETRY_METRIC_NAMES)[number];
export const TelemetryMetricNameSchema = z.enum(TELEMETRY_METRIC_NAMES);

export const TELEMETRY_SURFACES = [
	'data_api',
	'admin_api',
	'builder_mcp',
	'app_mcp',
	'runtime',
	'studio',
	'jobs',
] as const;
export const TELEMETRY_OUTCOMES = ['ok', 'refused', 'conflict', 'error', 'confirmed', 'dismissed', 'expired'] as const;

/** Fixed enum-only tags allowed on real-time metrics (never free-form user strings). */
export const TelemetryMetricTags = z.strictObject({
	surface: z.enum(TELEMETRY_SURFACES).optional(),
	outcome: z.enum(TELEMETRY_OUTCOMES).optional(),
	tier: z.enum(['operational', 'outcomes']).optional(),
	connectorKind: z
		.enum(['salesforce', 'google_sheets', 'airtable', 'snowflake', 'supabase', 'rest', 'code', 'other'])
		.optional(),
	callerKind: z.enum(['signed_in', 'anonymous']).optional(),
});
export type TelemetryMetricTags = z.infer<typeof TelemetryMetricTags>;

export const TelemetryMetric = z.strictObject({
	name: TelemetryMetricNameSchema,
	value: NonNegative,
	unit: z.enum(['count', 'ms', 'sec', 'pct']),
	tags: TelemetryMetricTags.optional(),
	at: z.string().regex(ISO_UTC_PATTERN, 'Expected a UTC ISO-8601 timestamp ending in Z.').optional(),
});
export type TelemetryMetric = z.infer<typeof TelemetryMetric>;

/** Validate an unknown value strictly against the `sharable.telemetry.v1` envelope contract. */
export function parseTelemetryEnvelope(input: unknown): TelemetryEnvelope {
	return TelemetryEnvelope.parse(input);
}

/** Validate an unknown value strictly against the real-time `TelemetryMetric` contract. */
export function parseTelemetryMetric(input: unknown): TelemetryMetric {
	return TelemetryMetric.parse(input);
}

/** Empty zeroed rollups for initializing hourly accumulators. */
export function emptyOutcomeRollup(): OutcomeRollup {
	return OutcomeRollup.parse({});
}

export function emptyFrictionRollup(): FrictionRollup {
	return FrictionRollup.parse({});
}

export function emptyHeadroomRollup(): HeadroomRollup {
	return HeadroomRollup.parse({});
}

export function emptyHealthRollup(): HealthRollup {
	return HealthRollup.parse({});
}
