/**
 * Cloud telemetry sink (ADR 0002, TELEMETRY.md).
 *
 * - When `mode === 'off'`, returns `createNoopTelemetry()` immediately: zero outbound calls, zero timers, zero logs.
 * - Every envelope and metric is re-validated against the strict `sharable.telemetry.v1` Zod allowlist before emission.
 * - If `endpoint` is configured, posts JSON envelopes with a short timeout and swallows transport errors so telemetry
 *   can never affect user requests. Without `endpoint`, writes sanitized single-line JSON to stdout (CloudWatch Logs)
 *   when `log !== false`, making zero external HTTP calls.
 */
import { parseTelemetryEnvelope, parseTelemetryMetric, type TelemetryMode } from '@sharablework/metadata';
import type { TelemetryPort } from '@sharablework/platform';
import { createNoopTelemetry } from '@sharablework/platform-local';

export interface CloudTelemetryOptions {
	mode: TelemetryMode;
	/** Optional collector URL (e.g. an internal OTLP/ingest endpoint). Never called when `mode === 'off'`. */
	endpoint?: string;
	/** Optional bearer token for the collector endpoint. */
	apiKey?: string;
	/** Emit sanitized structured JSON lines to stdout when no `endpoint` is set (default `true`). */
	log?: boolean;
	/** Injectable `fetch` for tests. */
	fetch?: typeof fetch;
	/** Per-request timeout in ms when posting to `endpoint` (default 3000ms). */
	timeoutMs?: number;
}

export function createCloudTelemetry(opts: CloudTelemetryOptions): TelemetryPort {
	if (opts.mode === 'off') return createNoopTelemetry();
	const mode = opts.mode;
	const doFetch = opts.fetch ?? globalThis.fetch;
	const timeoutMs = opts.timeoutMs ?? 3000;
	const logToStdout = opts.log ?? true;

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
				console.log(JSON.stringify({ _sharableTelemetry: 'metric', ...validated }));
			}
		},
		async flush() {},
	};

	async function deliver(payload: unknown): Promise<void> {
		if (!opts.endpoint) {
			if (logToStdout) console.log(JSON.stringify({ _sharableTelemetry: 'rollup', ...((payload as object) ?? {}) }));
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
