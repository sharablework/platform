/**
 * Local & test telemetry adapters (ADR 0002, TELEMETRY.md).
 *
 * - Self-hosted and local installs default to `'off'` (zero outbound calls).
 * - `DO_NOT_TRACK=1` and `SHARABLE_TELEMETRY=off|0|false` act as hard kill switches on every host.
 */
import {
	parseTelemetryEnvelope,
	parseTelemetryMetric,
	type TelemetryEnvelope,
	type TelemetryHostKind,
	type TelemetryMetric,
	type TelemetryMode,
} from '@sharablework/metadata';
import type { TelemetryPort } from '@sharablework/platform';

const DISABLED_VALUES = new Set(['off', '0', 'false', 'none', 'disabled']);

/**
 * Resolve the active host telemetry mode from environment variables.
 *
 * Precedence:
 * 1. `DO_NOT_TRACK=1` (or `true`) always forces `'off'`.
 * 2. `SHARABLE_TELEMETRY=off|0|false|none|disabled` always forces `'off'`.
 * 3. `SHARABLE_TELEMETRY=operational|outcomes` sets the mode explicitly.
 * 4. Otherwise: `'off'` on `local` / `test` (self-hosted default), `'operational'` on `cloud`.
 */
export function resolveTelemetryModeFromEnv(
	env: Record<string, string | undefined> = process.env,
	hostKind: TelemetryHostKind = 'local',
): TelemetryMode {
	const dnt = env.DO_NOT_TRACK?.trim().toLowerCase();
	if (dnt === '1' || dnt === 'true') return 'off';
	const raw = env.SHARABLE_TELEMETRY?.trim().toLowerCase();
	if (!raw) return hostKind === 'cloud' ? 'operational' : 'off';
	if (DISABLED_VALUES.has(raw)) return 'off';
	if (raw === 'operational' || raw === 'outcomes') return raw;
	throw new Error(
		`Invalid SHARABLE_TELEMETRY value '${env.SHARABLE_TELEMETRY}'. Expected 'off', 'operational', or 'outcomes'.`,
	);
}

/** Hard no-op telemetry sink (`mode: 'off'`): never touches the network or retains payloads. */
export function createNoopTelemetry(): TelemetryPort {
	return {
		mode: 'off',
		async emitRollup() {},
		recordMetric() {},
		async flush() {},
	};
}

export interface RecordingTelemetry extends TelemetryPort {
	rollups: TelemetryEnvelope[];
	metrics: TelemetryMetric[];
}

/**
 * In-memory recording telemetry sink for tests and local inspection. Strictly validates every payload through the
 * `sharable.telemetry.v1` Zod contract so tests catch any schema or allowlist violation immediately.
 */
export function createRecordingTelemetry(mode: Exclude<TelemetryMode, 'off'> = 'outcomes'): RecordingTelemetry {
	const rollups: TelemetryEnvelope[] = [];
	const metrics: TelemetryMetric[] = [];
	return {
		mode,
		rollups,
		metrics,
		async emitRollup(envelope) {
			const validated = parseTelemetryEnvelope(envelope);
			if (mode === 'operational' && validated.tier !== 'operational') {
				throw new Error(`Telemetry sink is in 'operational' mode and refused a '${validated.tier}' envelope.`);
			}
			rollups.push(validated);
			if (rollups.length > 200) rollups.shift();
		},
		recordMetric(metric) {
			const validated = parseTelemetryMetric(metric);
			metrics.push(validated);
			if (metrics.length > 1000) metrics.shift();
		},
		async flush() {},
	};
}

// ---------------------------------------------------------------------------------------------
// Zero-dependency OpenTelemetry OTLP/HTTP JSON metrics exporter (`OTEL_EXPORTER_OTLP_ENDPOINT`)
// ---------------------------------------------------------------------------------------------

export interface OtlpMetricsOptions {
	/** Collector base URL (e.g. `http://localhost:4318`) or full `/v1/metrics` URL. */
	endpoint: string;
	/** Optional HTTP headers (e.g. parsed from `OTEL_EXPORTER_OTLP_HEADERS`). */
	headers?: Record<string, string>;
	/** OpenTelemetry `service.name` resource attribute (default `'sharable-platform'`). */
	serviceName?: string;
	/** OpenTelemetry `service.version` resource attribute (default `'0.1.0'`). */
	serviceVersion?: string;
	/** Batch size that triggers an immediate flush (default 100). */
	maxBatchSize?: number;
	/** Periodic flush interval in ms; set `0` to flush only on `maxBatchSize` or explicit `flush()` (default 10000). */
	flushIntervalMs?: number;
	/** HTTP request timeout in ms (default 3000). */
	timeoutMs?: number;
	/** Injectable `fetch` for tests. */
	fetch?: typeof fetch;
}

export interface OtlpMetricsExporter {
	record(metric: TelemetryMetric): void;
	flush(): Promise<void>;
	stop(): Promise<void>;
}

const MAX_OTLP_QUEUE = 2000;

/** Parse standard `OTEL_EXPORTER_OTLP_HEADERS` (`key1=val1,key2=val2`) into a headers record. */
export function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (!raw) return out;
	for (const part of raw.split(',')) {
		const eq = part.indexOf('=');
		if (eq <= 0) continue;
		const k = part.slice(0, eq).trim();
		const v = part.slice(eq + 1).trim();
		if (k && v) out[k] = decodeURIComponent(v);
	}
	return out;
}

function otlpMetricsUrl(endpoint: string): string {
	const trimmed = endpoint.replace(/\/+$/, '');
	return trimmed.endsWith('/v1/metrics') ? trimmed : `${trimmed}/v1/metrics`;
}

function otlpUnit(unit: TelemetryMetric['unit']): string {
	if (unit === 'count') return '1';
	if (unit === 'ms') return 'ms';
	if (unit === 'sec') return 's';
	return '%';
}

/** Format a batch of strictly validated `TelemetryMetric` items as an OTLP/HTTP JSON `ExportMetricsServiceRequest`. */
export function formatOtlpMetricsPayload(
	batch: readonly TelemetryMetric[],
	opts: { serviceName?: string; serviceVersion?: string } = {},
) {
	const serviceName = opts.serviceName ?? 'sharable-platform';
	const serviceVersion = opts.serviceVersion ?? '0.1.0';
	const nowNano = `${BigInt(Date.now()) * 1_000_000n}`;

	const metrics = batch.map((raw) => {
		const m = parseTelemetryMetric(raw);
		const timeUnixNano = m.at ? `${BigInt(Date.parse(m.at)) * 1_000_000n}` : nowNano;
		const attributes = Object.entries(m.tags ?? {}).map(([key, value]) => ({
			key,
			value: { stringValue: String(value) },
		}));
		const dataPoint = {
			timeUnixNano,
			asDouble: m.value,
			...(attributes.length ? { attributes } : {}),
		};
		const metricName = `sharable.${m.name}`;
		return m.unit === 'count'
			? {
					name: metricName,
					unit: otlpUnit(m.unit),
					sum: {
						isMonotonic: true,
						aggregationTemporality: 1,
						dataPoints: [dataPoint],
					},
				}
			: {
					name: metricName,
					unit: otlpUnit(m.unit),
					gauge: {
						dataPoints: [dataPoint],
					},
				};
	});

	return {
		resourceMetrics: [
			{
				resource: {
					attributes: [
						{ key: 'service.name', value: { stringValue: serviceName } },
						{ key: 'service.version', value: { stringValue: serviceVersion } },
					],
				},
				scopeMetrics: [
					{
						scope: { name: 'sharable.platform', version: serviceVersion },
						metrics,
					},
				],
			},
		],
	};
}

/**
 * Lightweight, zero-dependency OpenTelemetry OTLP/HTTP JSON metrics exporter for self-hosted and cloud operators.
 * Sends strictly validated, enum-tagged operational metrics to the operator's own collector (`OTEL_EXPORTER_OTLP_ENDPOINT`).
 */
export function createOtlpMetricsExporter(opts: OtlpMetricsOptions): OtlpMetricsExporter {
	const url = otlpMetricsUrl(opts.endpoint);
	const doFetch = opts.fetch ?? globalThis.fetch;
	const maxBatchSize = opts.maxBatchSize ?? 100;
	const timeoutMs = opts.timeoutMs ?? 3000;
	const flushIntervalMs = opts.flushIntervalMs ?? 10_000;
	const queue: TelemetryMetric[] = [];
	let timer: ReturnType<typeof setInterval> | undefined;

	if (flushIntervalMs > 0) {
		timer = setInterval(() => {
			void flush();
		}, flushIntervalMs);
		timer.unref?.();
	}

	async function flush(): Promise<void> {
		if (!queue.length) return;
		const batch = queue.splice(0, queue.length);
		const body = JSON.stringify(
			formatOtlpMetricsPayload(batch, {
				serviceName: opts.serviceName,
				serviceVersion: opts.serviceVersion,
			}),
		);
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const res = await doFetch(url, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					...(opts.headers ?? {}),
				},
				body,
				signal: controller.signal,
			});
			if (!res.ok) {
				console.warn(`[otel] OTLP collector responded with HTTP ${res.status}`);
			}
		} catch (err) {
			console.warn('[otel] failed to export OTLP metrics:', err instanceof Error ? err.message : String(err));
		} finally {
			clearTimeout(timeout);
		}
	}

	return {
		record(metric) {
			const validated = parseTelemetryMetric(metric);
			if (queue.length >= MAX_OTLP_QUEUE) queue.shift();
			queue.push(validated);
			if (queue.length >= maxBatchSize) void flush();
		},
		flush,
		async stop() {
			if (timer) clearInterval(timer);
			timer = undefined;
			await flush();
		},
	};
}

/**
 * Attach an operator's OTLP metrics exporter onto any `TelemetryPort` without changing its Sharable telemetry `mode`.
 * When `inner.mode === 'off'`, Sharable outbound rollups stay 100% disabled while metrics flow only to the operator's
 * configured OTLP collector (`OTEL_EXPORTER_OTLP_ENDPOINT`).
 */
export function withOtlpMetrics(inner: TelemetryPort, otlp: OtlpMetricsExporter): TelemetryPort {
	return {
		mode: inner.mode,
		hasMetricsSink: true,
		emitRollup: (envelope) => inner.emitRollup(envelope),
		recordMetric(metric) {
			const validated = parseTelemetryMetric(metric);
			if (inner.mode !== 'off') inner.recordMetric?.(validated);
			otlp.record(validated);
		},
		async flush() {
			await Promise.allSettled([inner.flush?.(), otlp.stop()]);
		},
	};
}
