import { describe, expect, it } from 'vitest';
import {
	effectiveTelemetryMode,
	emptyFrictionRollup,
	emptyHeadroomRollup,
	emptyHealthRollup,
	emptyOutcomeRollup,
	parseTelemetryEnvelope,
	parseTelemetryMetric,
	TELEMETRY_SCHEMA_VERSION,
	TelemetryEnvelope,
	telemetrySettingsOf,
} from './telemetry.ts';

const VALID_BASE = {
	schema: TELEMETRY_SCHEMA_VERSION,
	window: { start: '2026-12-21T14:00:00Z', durationSeconds: 3600 },
	instanceHash: 'hmac_0123456789abcdef0123456789abcdef',
	workspaceHash: 'hmac_fedcba9876543210fedcba9876543210',
	platformVersion: '0.1.0',
	hostKind: 'cloud' as const,
	headroom: emptyHeadroomRollup(),
	health: emptyHealthRollup(),
};

describe('telemetry metadata contract', () => {
	it('accepts valid operational and outcomes envelopes', () => {
		const op = parseTelemetryEnvelope({ ...VALID_BASE, tier: 'operational' });
		expect(op.tier).toBe('operational');

		const out = parseTelemetryEnvelope({
			...VALID_BASE,
			tier: 'outcomes',
			outcomes: { ...emptyOutcomeRollup(), buildsStarted: 4, buildsPublished: 3, ttfpaMedianSec: 410 },
			friction: { ...emptyFrictionRollup(), trailPassed: 100, trailRefused: 4 },
		});
		expect(out.tier).toBe('outcomes');
		if (out.tier === 'outcomes') {
			expect(out.outcomes.buildsPublished).toBe(3);
			expect(out.friction.trailRefused).toBe(4);
		}
	});

	it('rejects unknown fields so customer data or PII cannot slip into envelopes', () => {
		expect(() =>
			parseTelemetryEnvelope({
				...VALID_BASE,
				tier: 'operational',
				email: 'alice@example.com',
			}),
		).toThrow();

		expect(() =>
			parseTelemetryEnvelope({
				...VALID_BASE,
				tier: 'outcomes',
				outcomes: { ...emptyOutcomeRollup(), appName: 'Secret CRM' },
				friction: emptyFrictionRollup(),
			}),
		).toThrow();

		expect(() =>
			parseTelemetryEnvelope({
				...VALID_BASE,
				tier: 'outcomes',
				outcomes: emptyOutcomeRollup(),
				friction: {
					...emptyFrictionRollup(),
					feedbackTags: { helpful: 1, freeText: 'Customer prompt text' },
				},
			}),
		).toThrow();
	});

	it('rejects outcomes or friction fields on tier=operational envelopes', () => {
		const res = TelemetryEnvelope.safeParse({
			...VALID_BASE,
			tier: 'operational',
			outcomes: emptyOutcomeRollup(),
		});
		expect(res.success).toBe(false);
	});

	it('rejects raw workspace IDs, slugs, or emails in hashed identifier fields', () => {
		for (const bad of ['ws_1234567890', 'acme-corp', 'alice@example.com', 'hmac_short']) {
			expect(TelemetryEnvelope.safeParse({ ...VALID_BASE, tier: 'operational', workspaceHash: bad }).success).toBe(
				false,
			);
			expect(TelemetryEnvelope.safeParse({ ...VALID_BASE, tier: 'operational', instanceHash: bad }).success).toBe(
				false,
			);
		}
	});

	it('enforces strict enum-only metrics and rejects arbitrary tag strings', () => {
		const m = parseTelemetryMetric({
			name: 'api.rate_limit.peak_pct',
			value: 82,
			unit: 'pct',
			tags: { surface: 'data_api', callerKind: 'signed_in' },
		});
		expect(m.value).toBe(82);

		expect(() =>
			parseTelemetryMetric({
				name: 'api.rate_limit.peak_pct',
				value: 82,
				unit: 'pct',
				tags: { surface: 'data_api', workspaceSlug: 'acme' },
			}),
		).toThrow();
	});

	it('computes the effective telemetry mode lattice (most restrictive wins)', () => {
		expect(effectiveTelemetryMode('off', 'outcomes')).toBe('off');
		expect(effectiveTelemetryMode('off', 'operational')).toBe('off');
		expect(effectiveTelemetryMode('operational', 'outcomes')).toBe('operational');
		expect(effectiveTelemetryMode('operational', 'operational')).toBe('operational');
		expect(effectiveTelemetryMode('outcomes', 'operational')).toBe('operational');
		expect(effectiveTelemetryMode('outcomes', 'outcomes')).toBe('outcomes');
	});

	it('safely defaults missing or malformed workspace telemetry settings', () => {
		expect(telemetrySettingsOf(undefined)).toEqual({ mode: 'outcomes' });
		expect(telemetrySettingsOf({ telemetry: { mode: 'operational' } })).toEqual({ mode: 'operational' });
		expect(telemetrySettingsOf({ telemetry: { mode: 'invalid' } })).toEqual({ mode: 'outcomes' });
	});
});
