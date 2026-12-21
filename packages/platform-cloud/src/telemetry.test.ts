import {
	emptyFrictionRollup,
	emptyHeadroomRollup,
	emptyHealthRollup,
	emptyOutcomeRollup,
	TELEMETRY_SCHEMA_VERSION,
	type TelemetryEnvelope,
} from '@sharablework/metadata';
import { resolveTelemetryModeFromEnv } from '@sharablework/platform-local';
import { describe, expect, it, vi } from 'vitest';
import { cloudHostConfigFromEnv } from './index.ts';
import { createCloudTelemetry } from './telemetry.ts';

const SAMPLE_OUTCOMES: TelemetryEnvelope = {
	schema: TELEMETRY_SCHEMA_VERSION,
	tier: 'outcomes',
	window: { start: '2026-12-21T14:00:00Z', durationSeconds: 3600 },
	instanceHash: 'hmac_0123456789abcdef0123456789abcdef',
	workspaceHash: 'hmac_fedcba9876543210fedcba9876543210',
	platformVersion: '0.1.0',
	hostKind: 'cloud',
	outcomes: { ...emptyOutcomeRollup(), buildsStarted: 2, buildsPublished: 2 },
	friction: emptyFrictionRollup(),
	headroom: { ...emptyHeadroomRollup(), rateLimitSignedInPeakPct: 45 },
	health: { ...emptyHealthRollup(), apiRequestsTotal: 500 },
};

describe('telemetry env resolution and cloud sink', () => {
	it('defaults local/self-hosted to off and cloud to operational', () => {
		expect(resolveTelemetryModeFromEnv({}, 'local')).toBe('off');
		expect(resolveTelemetryModeFromEnv({}, 'test')).toBe('off');
		expect(resolveTelemetryModeFromEnv({}, 'cloud')).toBe('operational');
	});

	it('honors DO_NOT_TRACK=1 and SHARABLE_TELEMETRY=off as hard kill switches on every host', () => {
		expect(resolveTelemetryModeFromEnv({ DO_NOT_TRACK: '1', SHARABLE_TELEMETRY: 'outcomes' }, 'cloud')).toBe('off');
		expect(resolveTelemetryModeFromEnv({ SHARABLE_TELEMETRY: 'off' }, 'cloud')).toBe('off');
		expect(resolveTelemetryModeFromEnv({ SHARABLE_TELEMETRY: '0' }, 'cloud')).toBe('off');
		expect(resolveTelemetryModeFromEnv({ SHARABLE_TELEMETRY: 'false' }, 'cloud')).toBe('off');
		expect(resolveTelemetryModeFromEnv({ SHARABLE_TELEMETRY: 'outcomes' }, 'local')).toBe('outcomes');
		expect(() => resolveTelemetryModeFromEnv({ SHARABLE_TELEMETRY: 'full' }, 'cloud')).toThrow(
			/Invalid SHARABLE_TELEMETRY/,
		);
	});

	it('wires cloudHostConfigFromEnv with DO_NOT_TRACK override', () => {
		const cfg = cloudHostConfigFromEnv({
			AWS_REGION: 'us-east-1',
			SHARABLE_BLOBS_BUCKET: 'b',
			SHARABLE_KMS_KEY_ID: 'k',
			SHARABLE_TELEMETRY: 'outcomes',
			DO_NOT_TRACK: '1',
		});
		expect(cfg.telemetry?.mode).toBe('off');
	});

	it('guarantees zero outbound fetch calls when mode is off', async () => {
		const mockFetch = vi.fn<typeof fetch>();
		const sink = createCloudTelemetry({
			mode: 'off',
			endpoint: 'https://telemetry.example.com/ingest',
			fetch: mockFetch,
		});
		expect(sink.mode).toBe('off');
		await sink.emitRollup(SAMPLE_OUTCOMES);
		sink.recordMetric?.({ name: 'api.request.error_5xx', value: 1, unit: 'count' });
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it('defensively strips outcomes and friction when an operational sink receives a tier-2 envelope', async () => {
		let sentBody: Record<string, unknown> | undefined;
		const mockFetch = vi.fn<typeof fetch>(async (_url, init) => {
			sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
			return new Response(null, { status: 202 });
		});
		const sink = createCloudTelemetry({
			mode: 'operational',
			endpoint: 'https://telemetry.example.com/ingest',
			apiKey: 'secret-token',
			fetch: mockFetch,
		});
		await sink.emitRollup(SAMPLE_OUTCOMES);
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(sentBody?.tier).toBe('operational');
		expect(sentBody).not.toHaveProperty('outcomes');
		expect(sentBody).not.toHaveProperty('friction');
		expect(sentBody?.headroom).toMatchObject({ rateLimitSignedInPeakPct: 45 });
	});

	it('never throws when the collector endpoint fails', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const mockFetch = vi.fn<typeof fetch>(async () => {
			throw new Error('network down');
		});
		const sink = createCloudTelemetry({
			mode: 'outcomes',
			endpoint: 'https://telemetry.example.com/ingest',
			fetch: mockFetch,
		});
		await expect(sink.emitRollup(SAMPLE_OUTCOMES)).resolves.toBeUndefined();
		expect(mockFetch).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});
});
