import { describe, expect, it } from 'vitest';
import {
	buildIdentifyPayload,
	buildSignupContextHeader,
	extractEmailDomain,
	extractQueryAttribution,
	parseAttributionCookie,
	resolveGrowthAttribution,
	SIGNUP_CONTEXT_HEADER,
	shouldEnableGrowthTelemetry,
} from './growth-telemetry.ts';

describe('growth attribution & PostHog stitch', () => {
	it('parses the .sharable.work sharable_attr cookie cleanly', () => {
		const raw = encodeURIComponent(
			JSON.stringify({
				aid: 'shv_abc123',
				first_channel: 'ai_search',
				first_detail: 'chatgpt.com',
				first_landing: '/compare/lovable',
				last_channel: 'developer_community',
				last_detail: 'github.com',
				trail: ['/compare/lovable', '/pricing'],
			}),
		);
		const parsed = parseAttributionCookie(`other=1; sharable_attr=${raw}; foo=bar`);
		expect(parsed?.aid).toBe('shv_abc123');
		expect(parsed?.first_channel).toBe('ai_search');
		expect(parsed?.first_landing).toBe('/compare/lovable');
		expect(parsed?.trail).toEqual(['/compare/lovable', '/pricing']);
	});

	it('merges query parameters over cookie attribution while preserving first-touch fields', () => {
		const raw = encodeURIComponent(
			JSON.stringify({
				aid: 'shv_xyz',
				first_channel: 'ai_search',
				first_detail: 'perplexity.ai',
				first_landing: '/security',
				last_channel: 'ai_search',
			}),
		);
		const resolved = resolveGrowthAttribution({
			cookieHeader: `sharable_attr=${raw}`,
			search: '?utm_source=scanner_web&utm_campaign=wave1&sh_ch=developer_community',
			storedQuery: {},
		});
		expect(resolved.aid).toBe('shv_xyz');
		expect(resolved.first_channel).toBe('ai_search');
		expect(resolved.first_landing).toBe('/security');
		expect(resolved.last_channel).toBe('developer_community');
		expect(resolved.last_utm).toEqual({ utm_source: 'scanner_web', utm_campaign: 'wave1' });
	});

	it('builds a privacy-safe PostHog $identify payload without full email PII', () => {
		const payload = buildIdentifyPayload(
			{
				user: { id: 'usr_123', email: 'alice@acme.io' },
				workspaces: [{ id: 'ws_1', role: 'owner' }],
			},
			{
				aid: 'shv_999',
				first_channel: 'developer_community',
				first_detail: 'news.ycombinator.com',
				first_landing: '/compare/retool',
				last_channel: 'developer_community',
				last_detail: 'scanner_web',
				last_utm: { utm_source: 'scanner_web', utm_medium: 'handoff' },
				trail: ['/compare/retool', '/security'],
			},
			'phc_test',
		);
		expect(payload.event).toBe('$identify');
		expect(payload.distinct_id).toBe('usr_123');
		expect(payload.properties.$anon_distinct_id).toBe('shv_999');
		expect(payload.properties.$set_once.first_channel).toBe('developer_community');
		expect(payload.properties.$set.email_domain).toBe('acme.io');
		expect(payload.properties.$set.journey_trail).toBe('/compare/retool > /security');
		expect(JSON.stringify(payload)).not.toContain('alice@acme.io');
	});

	it('only enables growth telemetry on sharable.work hosts unless explicitly configured', () => {
		expect(shouldEnableGrowthTelemetry('app.sharable.work')).toBe(true);
		expect(shouldEnableGrowthTelemetry('app.dev.sharable.work')).toBe(true);
		expect(shouldEnableGrowthTelemetry('localhost')).toBe(false);
		expect(shouldEnableGrowthTelemetry('ops.customerdomain.com')).toBe(false);
		expect(shouldEnableGrowthTelemetry('localhost', 'phc_custom')).toBe(true);
	});

	it('extracts query attribution and email domains safely', () => {
		expect(extractQueryAttribution('?utm_source=github&sh_ch=developer_community')).toEqual({
			last_utm: { utm_source: 'github' },
			last_channel: 'developer_community',
		});
		expect(extractEmailDomain('founder@Sharable.Work')).toBe('sharable.work');
		expect(extractEmailDomain('invalid')).toBe('');
	});

	it('encodes signup context (including Unicode idea and referral info) as ASCII base64url header', () => {
		const headers = buildSignupContextHeader({
			method: 'magic_link',
			idea: 'Track café orders ☕️',
			plan: 'Pro (annual)',
			attribution: {
				first_channel: 'organic',
				first_detail: 'google',
				first_landing: '/crm',
				last_utm: { utm_source: 'google', utm_campaign: 'spring' },
				trail: ['/crm', '/sign-up'],
			},
		});
		const encoded = headers[SIGNUP_CONTEXT_HEADER];
		expect(encoded).toBeDefined();
		expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
		const decoded = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8')) as {
			method: string;
			idea: string;
			plan: string;
			attribution: Record<string, unknown>;
		};
		expect(decoded.method).toBe('magic_link');
		expect(decoded.idea).toBe('Track café orders ☕️');
		expect(decoded.plan).toBe('Pro (annual)');
		expect(decoded.attribution).toMatchObject({
			firstChannel: 'organic',
			firstDetail: 'google',
			firstLanding: '/crm',
			utmSource: 'google',
			utmCampaign: 'spring',
			trail: ['/crm', '/sign-up'],
		});
	});
});
