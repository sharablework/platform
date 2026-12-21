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
