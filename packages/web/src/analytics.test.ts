import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	_resetAnalyticsForTests,
	buildIdentifyProperties,
	buildPostHogInitOptions,
	DEFAULT_POSTHOG_HOST,
	DEFAULT_POSTHOG_KEY,
	extractEmailDomain,
	identifyUser,
	initAnalytics,
	isAnalyticsActive,
	markSignUpTracked,
	type PostHogClient,
	PRODUCTION_APP_HOSTNAME,
	readPendingSignUpContext,
	resetAnalytics,
	resolvePostHogConfig,
	resolveUserPlan,
	savePendingSignUpContext,
	shouldTrackSignUpForUser,
	trackAppCreated,
	trackAppPublished,
	trackCheckoutStarted,
	trackTrialStarted,
	trackUserSignedUp,
	trackWorkspaceCreated,
} from './analytics.ts';
import type { SharableAttribution } from './attribution.ts';

function createMemoryStorage(): Storage {
	const store = new Map<string, string>();
	return {
		get length() {
			return store.size;
		},
		clear: () => store.clear(),
		getItem: (k: string) => store.get(k) ?? null,
		key: (i: number) => [...store.keys()][i] ?? null,
		removeItem: (k: string) => {
			store.delete(k);
		},
		setItem: (k: string, v: string) => {
			store.set(k, v);
		},
	};
}

function createFakeClient() {
	return {
		init: vi.fn<PostHogClient['init']>(),
		identify: vi.fn<PostHogClient['identify']>(),
		capture: vi.fn<PostHogClient['capture']>(),
		reset: vi.fn<PostHogClient['reset']>(),
	};
}

const SAMPLE_ATTR: SharableAttribution = {
	aid: 'shv_999',
	first_channel: 'ai_search',
	first_detail: 'chatgpt.com',
	first_landing: '/compare/lovable',
	first_ref: 'chatgpt.com',
	first_utm: { utm_source: 'chatgpt', utm_medium: 'ai', utm_campaign: 'compare' },
	first_seen: '2026-12-21T18:00:00Z',
	last_channel: 'organic_search',
	last_detail: 'google.com',
	last_page: '/pricing',
	trail: ['/compare/lovable', '/pricing'],
	source: 'cookie',
};

describe('PostHog configuration & privacy guards', () => {
	beforeEach(() => {
		vi.stubGlobal('localStorage', createMemoryStorage());
		_resetAnalyticsForTests();
	});

	afterEach(() => {
		_resetAnalyticsForTests();
		vi.unstubAllGlobals();
	});

	it('disables PostHog cleanly in dev, test, localhost, self-hosted, and opt-out states', () => {
		expect(resolvePostHogConfig({ mode: 'test', key: 'phc_explicit' })).toBeNull();
		expect(resolvePostHogConfig({ dev: true, hostname: PRODUCTION_APP_HOSTNAME })).toBeNull();
		expect(resolvePostHogConfig({ dev: false, mode: 'production', hostname: 'localhost' })).toBeNull();
		expect(resolvePostHogConfig({ dev: false, mode: 'production', hostname: 'app.dev.sharable.work' })).toBeNull();
		expect(resolvePostHogConfig({ dev: false, mode: 'production', hostname: 'app.customer.com' })).toBeNull();
		expect(
			resolvePostHogConfig({ dev: false, mode: 'production', hostname: PRODUCTION_APP_HOSTNAME, disabled: '1' }),
		).toBeNull();
		expect(
			resolvePostHogConfig({ dev: false, mode: 'production', hostname: PRODUCTION_APP_HOSTNAME, doNotTrack: '1' }),
		).toBeNull();
		expect(
			resolvePostHogConfig({ dev: false, mode: 'production', hostname: PRODUCTION_APP_HOSTNAME, optOutStored: true }),
		).toBeNull();
	});

	it('defaults to Project 836522 on app.sharable.work production and honors explicit VITE_POSTHOG_KEY', () => {
		expect(resolvePostHogConfig({ dev: false, mode: 'production', hostname: PRODUCTION_APP_HOSTNAME })).toEqual({
			key: DEFAULT_POSTHOG_KEY,
			host: DEFAULT_POSTHOG_HOST,
		});
		expect(
			resolvePostHogConfig({
				dev: true,
				mode: 'development',
				key: 'phc_custom',
				host: 'https://eu.i.posthog.com',
				hostname: 'localhost',
			}),
		).toEqual({
			key: 'phc_custom',
			host: 'https://eu.i.posthog.com',
		});
	});

	it('initializes PostHog with cross-subdomain cookies, localStorage+cookie persistence, identified_only, and input masking', () => {
		const client = createFakeClient();
		const active = initAnalytics({
			env: { dev: false, mode: 'production', hostname: PRODUCTION_APP_HOSTNAME },
			client,
		});
		expect(active).toBe(true);
		expect(isAnalyticsActive()).toBe(true);
		expect(client.init).toHaveBeenCalledTimes(1);
		expect(client.init).toHaveBeenCalledWith(DEFAULT_POSTHOG_KEY, buildPostHogInitOptions(DEFAULT_POSTHOG_HOST));

		const opts = client.init.mock.calls[0]?.[1];
		expect(opts).toMatchObject({
			api_host: DEFAULT_POSTHOG_HOST,
			cross_subdomain_cookie: true,
			persistence: 'localStorage+cookie',
			person_profiles: 'identified_only',
			respect_dnt: true,
			mask_all_text: true,
			mask_all_element_attributes: true,
			disable_session_recording: true,
			session_recording: { maskAllInputs: true, maskTextSelector: '*' },
		});

		// Second call is idempotent
		expect(initAnalytics({ env: { dev: false, mode: 'production', hostname: PRODUCTION_APP_HOSTNAME }, client })).toBe(
			true,
		);
		expect(client.init).toHaveBeenCalledTimes(1);
	});
});

describe('PostHog identification & growth funnel events', () => {
	let client: ReturnType<typeof createFakeClient>;

	beforeEach(() => {
		vi.stubGlobal('localStorage', createMemoryStorage());
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-21T18:10:00Z'));
		_resetAnalyticsForTests();
		client = createFakeClient();
		initAnalytics({
			env: { dev: false, mode: 'production', hostname: PRODUCTION_APP_HOSTNAME },
			client,
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		_resetAnalyticsForTests();
		vi.unstubAllGlobals();
	});

	it('extracts email domain and highest workspace plan', () => {
		expect(extractEmailDomain('Founder@Acme.CO')).toBe('acme.co');
		expect(extractEmailDomain('not-an-email')).toBeUndefined();
		expect(resolveUserPlan([{ plan: 'free' }, { plan: 'pro' }])).toBe('pro');
		expect(resolveUserPlan([{ plan: 'business' }, { plan: 'pro' }])).toBe('business');
		expect(resolveUserPlan([])).toBe('free');
	});

	it('calls posthog.identify with $set and $set_once properties and deduplicates repeated /api/me refetches', () => {
		const me = {
			user: { id: 'usr_42', name: 'Ada', email: 'ada@acme.io' },
			workspaces: [{ id: 'ws_1', slug: 'acme', role: 'owner', plan: 'pro' }],
		};

		const { set, setOnce } = buildIdentifyProperties(me, SAMPLE_ATTR);
		expect(set).toEqual({
			email_domain: 'acme.io',
			plan: 'pro',
			last_channel: 'organic_search',
			last_detail: 'google.com',
			last_page: '/pricing',
			journey_trail: ['/compare/lovable', '/pricing'],
		});
		expect(setOnce).toEqual({
			aid: 'shv_999',
			first_channel: 'ai_search',
			first_detail: 'chatgpt.com',
			first_landing: '/compare/lovable',
			first_ref: 'chatgpt.com',
			first_seen: '2026-12-21T18:00:00Z',
			first_utm_source: 'chatgpt',
			first_utm_medium: 'ai',
			first_utm_campaign: 'compare',
		});

		expect(identifyUser(me, SAMPLE_ATTR)).toBe(true);
		expect(client.identify).toHaveBeenCalledTimes(1);
		expect(client.identify).toHaveBeenCalledWith('usr_42', set, setOnce);

		// Identical /api/me refetch is deduplicated
		expect(identifyUser(me, SAMPLE_ATTR)).toBe(false);
		expect(client.identify).toHaveBeenCalledTimes(1);

		// Plan upgrade triggers fresh identify
		const upgraded = { ...me, workspaces: [{ id: 'ws_1', slug: 'acme', role: 'owner', plan: 'business' }] };
		expect(identifyUser(upgraded, SAMPLE_ATTR)).toBe(true);
		expect(client.identify).toHaveBeenCalledTimes(2);

		// Reset clears identity state and resets PostHog
		resetAnalytics();
		expect(client.reset).toHaveBeenCalledTimes(1);
		expect(identifyUser(me, SAMPLE_ATTR)).toBe(true);
		expect(client.identify).toHaveBeenCalledTimes(3);
	});

	it('detects new sign-ups once per user via explicit snapshot or fresh createdAt', () => {
		savePendingSignUpContext({
			hadPendingPrompt: true,
			selectedPlan: 'pro',
			selectedBilling: 'annual',
			method: 'email_password',
			explicitSignUp: true,
		});
		const pending = readPendingSignUpContext();
		expect(pending?.selectedPlan).toBe('pro');

		const newMe = {
			user: { id: 'usr_new', name: 'New', email: 'new@acme.io', createdAt: '2026-12-21T18:09:30Z' },
			workspaces: [{ id: 'ws_new', slug: 'new-ws', role: 'owner', plan: 'free' }],
		};
		expect(shouldTrackSignUpForUser(newMe, pending)).toBe(true);
		markSignUpTracked('usr_new');
		expect(shouldTrackSignUpForUser(newMe, pending)).toBe(false);

		// Existing old user without explicitSignUp does not trigger
		const oldMe = {
			user: { id: 'usr_old', name: 'Old', email: 'old@acme.io', createdAt: '2026-01-01T00:00:00Z' },
			workspaces: [{ id: 'ws_old', slug: 'old-ws', role: 'owner', plan: 'pro' }],
		};
		expect(shouldTrackSignUpForUser(oldMe, undefined)).toBe(false);

		// Magic-link newly created user without explicitSignUp still triggers via fresh createdAt
		const magicMe = {
			user: { id: 'usr_magic', name: 'Magic', email: 'm@acme.io', createdAt: '2026-12-21T18:09:45Z' },
			workspaces: [{ id: 'ws_m', slug: 'm-ws', role: 'owner', plan: 'free' }],
		};
		expect(shouldTrackSignUpForUser(magicMe, undefined)).toBe(true);
	});

	it('emits all required growth funnel events with expected payloads', () => {
		trackUserSignedUp({
			hadPendingPrompt: true,
			selectedPlan: 'pro',
			selectedBilling: 'annual',
			method: 'email_password',
			attribution: SAMPLE_ATTR,
		});
		expect(client.capture).toHaveBeenLastCalledWith(
			'user_signed_up',
			expect.objectContaining({
				first_channel: 'ai_search',
				first_detail: 'chatgpt.com',
				first_landing: '/compare/lovable',
				first_utm_source: 'chatgpt',
				first_utm_campaign: 'compare',
				last_channel: 'organic_search',
				journey_trail: ['/compare/lovable', '/pricing'],
				had_pending_prompt: true,
				selected_plan: 'pro',
				selected_billing: 'annual',
				signup_method: 'email_password',
			}),
		);

		trackWorkspaceCreated({
			workspaceId: 'ws_1',
			workspaceSlug: 'acme',
			isPersonal: true,
			attribution: SAMPLE_ATTR,
		});
		expect(client.capture).toHaveBeenLastCalledWith(
			'workspace_created',
			expect.objectContaining({
				workspace_id: 'ws_1',
				workspace_slug: 'acme',
				is_personal: true,
				first_channel: 'ai_search',
			}),
		);

		trackAppCreated({ workspace: 'acme', appSlug: 'crm', source: 'assistant' });
		expect(client.capture).toHaveBeenLastCalledWith('app_created', {
			workspace_slug: 'acme',
			app_slug: 'crm',
			source: 'assistant',
		});

		trackAppPublished({
			workspace: 'acme',
			appSlug: 'crm',
			versionNumber: 1,
			isFirstPublish: true,
			audienceKind: 'workspace',
			source: 'publish',
		});
		expect(client.capture).toHaveBeenLastCalledWith('app_published', {
			workspace_slug: 'acme',
			app_slug: 'crm',
			version_number: 1,
			is_first_publish: true,
			audience_kind: 'workspace',
			source: 'publish',
		});

		trackCheckoutStarted({
			workspace: 'acme',
			plan: 'pro',
			billingCycle: 'annual',
			trialApplied: true,
		});
		expect(client.capture).toHaveBeenLastCalledWith('checkout_started', {
			workspace_slug: 'acme',
			plan: 'pro',
			billing_cycle: 'annual',
			trial_applied: true,
		});

		expect(
			trackTrialStarted({
				workspace: 'acme',
				plan: 'pro',
				billingCycle: 'annual',
				trialEndsAt: '2027-01-04T18:10:00Z',
				trialKey: '2026-12-21T18:10:00Z',
			}),
		).toBe(true);
		expect(client.capture).toHaveBeenLastCalledWith('trial_started', {
			workspace_slug: 'acme',
			plan: 'pro',
			billing_cycle: 'annual',
			trial_ends_at: '2027-01-04T18:10:00Z',
		});

		// Trial event is deduplicated on page refresh
		expect(
			trackTrialStarted({
				workspace: 'acme',
				plan: 'pro',
				billingCycle: 'annual',
				trialEndsAt: '2027-01-04T18:10:00Z',
				trialKey: '2026-12-21T18:10:00Z',
			}),
		).toBe(false);
	});
});
