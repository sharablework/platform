import { describe, expect, it } from 'vitest';
import {
	aggregateCohortRollups,
	DEFAULT_K_ANONYMITY,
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

	it('enforces k-anonymity (k >= 5) in aggregateCohortRollups', () => {
		const makeOutcomes = (idx: number) =>
			parseTelemetryEnvelope({
				...VALID_BASE,
				workspaceHash: `hmac_${String(idx).padStart(32, '0')}`,
				tier: 'outcomes',
				outcomes: { ...emptyOutcomeRollup(), buildsStarted: 4, buildsPublished: 3, ttfpaMedianSec: 100 * idx },
				friction: {
					...emptyFrictionRollup(),
					trailPassed: 90,
					trailRefused: 10,
					feedbackTags: {
						helpful: 2,
						too_slow: 1,
						wrong_layout: 0,
						data_connection_failed: 0,
						rule_confusing: 0,
						hit_limit: 0,
						ai_missed_intent: 0,
					},
				},
				headroom: { ...emptyHeadroomRollup(), rateLimitSignedInPeakPct: 10 * idx },
				health: { ...emptyHealthRollup(), apiRequestsTotal: 100, api5xxCount: 1, apiLatencyP95Ms: 50 * idx },
			});

		expect(DEFAULT_K_ANONYMITY).toBe(5);
		expect(() => aggregateCohortRollups([], { minWorkspaces: 1 })).toThrow(/minWorkspaces must be an integer >= 2/);

		// 4 distinct workspaces (< 5): product insights suppressed, operational fleet totals still available.
		const below = aggregateCohortRollups([makeOutcomes(1), makeOutcomes(2), makeOutcomes(3), makeOutcomes(4)]);
		expect(below.suppressed).toBe(true);
		expect(below.suppressionReason).toBe('k_anonymity_threshold');
		expect(below.product).toBeUndefined();
		expect(below.operational.apiRequestsTotal).toBe(400);
		expect(below.operational.rateLimitSignedInPeakPctMax).toBe(40);

		// 5 distinct workspaces (>= 5): product cohort insights unlocked with aggregated ratios & medians.
		const met = aggregateCohortRollups([
			makeOutcomes(1),
			makeOutcomes(2),
			makeOutcomes(3),
			makeOutcomes(4),
			makeOutcomes(5),
		]);
		expect(met.suppressed).toBe(false);
		expect(met.product).toBeDefined();
		expect(met.product?.contributingWorkspaces).toBe(5);
		expect(met.product?.buildsStarted).toBe(20);
		expect(met.product?.buildsPublished).toBe(15);
		expect(met.product?.buildConvergencePct).toBe(75);
		expect(met.product?.saveSuccessPct).toBe(90);
		expect(met.product?.ttfpaMedianSec).toBe(300);
		expect(met.product?.feedbackTags.helpful).toBe(10);
		expect(met.product?.feedbackTags.too_slow).toBe(5);
		expect(met.operational.apiLatencyP95MedianMs).toBe(150);
	});
});
