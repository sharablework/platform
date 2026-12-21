/**
 * Cloud telemetry sink (ADR 0002, TELEMETRY.md).
 *
 * - When `mode === 'off'`, returns `createNoopTelemetry()` immediately: zero outbound calls, zero timers, zero logs.
 * - Every envelope and metric is re-validated against the strict `sharable.telemetry.v1` Zod allowlist before emission.
 * - If `endpoint` is configured, posts JSON envelopes with a short timeout and swallows transport errors so telemetry
 *   can never affect user requests.
 * - Without `endpoint`, emits AWS CloudWatch Embedded Metric Format (EMF) single-line JSON to stdout so ECS Fargate /
 *   CloudWatch Logs automatically extracts native CloudWatch metrics with zero extra infrastructure or outbound calls.
 */
import {
	parseTelemetryEnvelope,
	parseTelemetryMetric,
	type TelemetryEnvelope,
	type TelemetryMetric,
	type TelemetryMode,
} from '@sharablework/metadata';
import type { TelemetryPort } from '@sharablework/platform';
import { createNoopTelemetry } from '@sharablework/platform-local';

export const DEFAULT_CLOUDWATCH_NAMESPACE = 'Sharable/Platform';

export interface CloudTelemetryOptions {
	mode: TelemetryMode;
	/** Optional collector URL (e.g. an internal ingest endpoint). Never called when `mode === 'off'`. */
	endpoint?: string;
	/** Optional bearer token for the collector endpoint. */
	apiKey?: string;
	/** CloudWatch EMF metric namespace when logging to stdout (default `'Sharable/Platform'`). */
	namespace?: string;
	/** Emit sanitized CloudWatch EMF JSON lines to stdout when no `endpoint` is set (default `true`). */
	log?: boolean;
	/** Injectable `fetch` for tests. */
	fetch?: typeof fetch;
	/** Per-request timeout in ms when posting to `endpoint` (default 3000ms). */
	timeoutMs?: number;
}

function emfUnit(unit: TelemetryMetric['unit']): 'Count' | 'Milliseconds' | 'Seconds' | 'Percent' {
	if (unit === 'ms') return 'Milliseconds';
	if (unit === 'sec') return 'Seconds';
	if (unit === 'pct') return 'Percent';
	return 'Count';
}

/**
 * Format one strictly validated `TelemetryMetric` as an AWS CloudWatch Embedded Metric Format (EMF) log event.
 * CloudWatch Logs automatically turns EMF lines printed to stdout into native CloudWatch Metrics.
 */
export function formatCloudWatchEmf(
	metric: TelemetryMetric,
	namespace = DEFAULT_CLOUDWATCH_NAMESPACE,
): Record<string, unknown> {
	const m = parseTelemetryMetric(metric);
	const tags = m.tags ?? {};
	const dimKeys = Object.keys(tags);
	const timestamp = m.at ? Date.parse(m.at) : Date.now();
	return {
		_aws: {
			Timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
			CloudWatchMetrics: [
				{
					Namespace: namespace,
					Dimensions: dimKeys.length ? [dimKeys] : [[]],
					Metrics: [{ Name: m.name, Unit: emfUnit(m.unit) }],
				},
			],
		},
		...tags,
		[m.name]: m.value,
	};
}

/**
 * Format one strictly validated `TelemetryEnvelope` as an AWS CloudWatch Embedded Metric Format (EMF) log event
 * carrying its top-level operational health & headroom metrics (zero PII, hashed instance/workspace IDs only).
 */
export function formatRollupCloudWatchEmf(
	envelope: TelemetryEnvelope,
	namespace = DEFAULT_CLOUDWATCH_NAMESPACE,
): Record<string, unknown> {
	const env = parseTelemetryEnvelope(envelope);
	const timestamp = Date.parse(env.window.start);
	const metrics: { Name: string; Unit: 'Count' | 'Milliseconds' | 'Seconds' | 'Percent' }[] = [
		{ Name: 'rollup.api.requests', Unit: 'Count' },
		{ Name: 'rollup.api.5xx', Unit: 'Count' },
		{ Name: 'rollup.rate_limit.signed_in_peak_pct', Unit: 'Percent' },
		{ Name: 'rollup.rate_limit.hits', Unit: 'Count' },
		{ Name: 'rollup.trails.dropped', Unit: 'Count' },
		{ Name: 'rollup.jobs.failed', Unit: 'Count' },
	];
	const values: Record<string, unknown> = {
		tier: env.tier,
		hostKind: env.hostKind,
		instanceHash: env.instanceHash,
		...(env.workspaceHash ? { workspaceHash: env.workspaceHash } : {}),
		'rollup.api.requests': env.health.apiRequestsTotal,
		'rollup.api.5xx': env.health.api5xxCount,
		'rollup.rate_limit.signed_in_peak_pct': env.headroom.rateLimitSignedInPeakPct,
		'rollup.rate_limit.hits': env.headroom.rateLimitSignedInHits + env.headroom.rateLimitAnonHits,
		'rollup.trails.dropped': env.health.trailsDropped,
		'rollup.jobs.failed': env.headroom.failedJobs,
	};
	if (env.health.apiLatencyP95Ms !== undefined) {
		metrics.push({ Name: 'rollup.api.latency_p95_ms', Unit: 'Milliseconds' });
		values['rollup.api.latency_p95_ms'] = env.health.apiLatencyP95Ms;
	}
	if (env.tier === 'outcomes') {
		metrics.push(
			{ Name: 'rollup.outcomes.builds_published', Unit: 'Count' },
			{ Name: 'rollup.friction.trail_refused', Unit: 'Count' },
			{ Name: 'rollup.friction.ai_tool_error_loops', Unit: 'Count' },
		);
		values['rollup.outcomes.builds_published'] = env.outcomes.buildsPublished;
		values['rollup.friction.trail_refused'] = env.friction.trailRefused;
		values['rollup.friction.ai_tool_error_loops'] = env.friction.aiToolErrorLoops;
	}

	return {
		_aws: {
			Timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
			CloudWatchMetrics: [
				{
					Namespace: namespace,
					Dimensions: [['tier', 'hostKind']],
					Metrics: metrics,
				},
			],
		},
		...values,
	};
}

export function createCloudTelemetry(opts: CloudTelemetryOptions): TelemetryPort {
	if (opts.mode === 'off') return createNoopTelemetry();
	const mode = opts.mode;
	const doFetch = opts.fetch ?? globalThis.fetch;
	const timeoutMs = opts.timeoutMs ?? 3000;
	const logToStdout = opts.log ?? true;
	const namespace = opts.namespace ?? DEFAULT_CLOUDWATCH_NAMESPACE;

	return {
		mode,
		async emitRollup(envelope) {
			const validated = parseTelemetryEnvelope(envelope);
			if (mode === 'operational' && validated.tier !== 'operational') {
				// Defensive downgrade safeguard: never forward tier-2 payloads from an operational-only sink.
				const { outcomes: _o, friction: _f, ...operational } = validated;
				const downgraded = parseTelemetryEnvelope({ ...operational, tier: 'operational' });
				await deliver(downgraded);
				return;
			}
			await deliver(validated);
		},
		recordMetric(metric) {
			const validated = parseTelemetryMetric(metric);
			if (!opts.endpoint && logToStdout) {
				console.log(JSON.stringify(formatCloudWatchEmf(validated, namespace)));
			}
		},
		async flush() {},
	};

	async function deliver(payload: TelemetryEnvelope): Promise<void> {
		if (!opts.endpoint) {
			if (logToStdout) console.log(JSON.stringify(formatRollupCloudWatchEmf(payload, namespace)));
			return;
		}
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const res = await doFetch(opts.endpoint, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
				},
				body: JSON.stringify(payload),
				signal: controller.signal,
			});
			if (!res.ok) {
				console.warn(`[telemetry] collector responded with HTTP ${res.status}`);
			}
		} catch (err) {
			console.warn('[telemetry] failed to deliver rollup:', err instanceof Error ? err.message : String(err));
		} finally {
			clearTimeout(timer);
		}
	}
}
