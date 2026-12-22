/**
 * Product & growth funnel analytics for `app.sharable.work` (PostHog US Cloud, Project `836522`).
 *
 * Keeps the same PostHog project, `cross_subdomain_cookie: true`, and `persistence: 'localStorage+cookie'` as
 * `sharable.work` (`js/telemetry.js`) so anonymous marketing sessions stitch seamlessly onto `posthog.identify(user.id)`
 * once `/api/me` resolves.
 *
 * Privacy & self-host safety:
 * - Loaded only by the Studio bundle (`studio-entry.tsx`), never by customer shared apps (`app-entry.tsx`).
 * - Disabled cleanly in dev/test and on self-hosted / non-`app.sharable.work` hosts unless `VITE_POSTHOG_KEY` is set.
 * - Respects `VITE_POSTHOG_DISABLED=1`, browser Do Not Track (`navigator.doNotTrack === '1'`), and local opt-out.
 * - Enables strict input and text masking (`mask_all_text`, `mask_all_element_attributes`, `session_recording.maskAllInputs`)
 *   and disables DOM session replay.
 */
import posthog, { type PostHogConfig } from 'posthog-js';
import { attributionEventProps, type SharableAttribution } from './attribution.ts';
import type { PendingBillingInterval, PendingPlanIntent } from './pending-plan.ts';

export const POSTHOG_PROJECT_ID = '836522';
export const DEFAULT_POSTHOG_KEY = 'phc_xKSgdMT2zY5W8qBHCTpjee7HfKhHBjNFRPew765zqiYZ';
export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';
export const PRODUCTION_APP_HOSTNAME = 'app.sharable.work';
export const OPT_OUT_STORAGE_KEY = 'sharable.analytics.opt_out';

const PENDING_SIGNUP_KEY = 'sharable.analytics.pendingSignUp';
const TRACKED_SIGNUPS_KEY = 'sharable.analytics.trackedSignUps';
const TRACKED_TRIALS_KEY = 'sharable.analytics.trackedTrials';
const PENDING_SIGNUP_TTL_MS = 60 * 60 * 1000;
const NEW_USER_WINDOW_MS = 3 * 60 * 1000;

export interface PostHogClient {
	init(token: string, config?: Partial<PostHogConfig>): unknown;
	identify(
		distinctId: string,
		userPropertiesToSet?: Record<string, unknown>,
		userPropertiesToSetOnce?: Record<string, unknown>,
	): void;
	capture(eventName: string, properties?: Record<string, unknown>): unknown;
	reset(): void;
}

export interface PostHogEnvInput {
	key?: string;
	host?: string;
	disabled?: string;
	dev?: boolean;
	mode?: string;
	hostname?: string;
	doNotTrack?: string | null;
	optOutStored?: boolean;
}

export interface ResolvedPostHogConfig {
	key: string;
	host: string;
}

export interface IdentifyMeInput {
	user: { id: string; name: string; email: string; createdAt?: string };
	workspaces: { id: string; slug: string; plan?: string; role: string; createdAt?: string }[];
}

export interface PendingSignUpContext {
	hadPendingPrompt: boolean;
	selectedPlan?: 'pro' | 'business' | 'enterprise';
	selectedBilling?: PendingBillingInterval;
	method?: 'email_password' | 'magic_link' | 'email_otp' | 'sso' | 'invite';
	explicitSignUp?: boolean;
	at: number;
}

function isTruthyFlag(value: string | undefined): boolean {
	if (!value) return false;
	const v = value.trim().toLowerCase();
	return v === '1' || v === 'true' || v === 'yes' || v === 'off';
}

function readStoredOptOut(): boolean {
	try {
		return localStorage.getItem(OPT_OUT_STORAGE_KEY) === '1';
	} catch {
		return false;
	}
}

function readDoNotTrack(): string | null {
	if (typeof navigator !== 'undefined' && typeof navigator.doNotTrack === 'string') {
		return navigator.doNotTrack;
	}
	if (typeof window !== 'undefined') {
		const w = window as unknown as { doNotTrack?: string };
		if (typeof w.doNotTrack === 'string') return w.doNotTrack;
	}
	return null;
}

/**
 * Resolve whether PostHog should initialize in the current runtime environment.
 * Returns `null` when disabled, opted out, or unconfigured outside production `app.sharable.work`.
 */
export function resolvePostHogConfig(input?: PostHogEnvInput): ResolvedPostHogConfig | null {
	const env = (import.meta as { env?: Record<string, unknown> }).env ?? {};
	const mode = input?.mode ?? (typeof env.MODE === 'string' ? env.MODE : undefined);
	const dev = input?.dev ?? Boolean(env.DEV);
	const disabled =
		input?.disabled ?? (typeof env.VITE_POSTHOG_DISABLED === 'string' ? env.VITE_POSTHOG_DISABLED : undefined);
	const dnt = input?.doNotTrack !== undefined ? input.doNotTrack : readDoNotTrack();
	const optOutStored = input?.optOutStored !== undefined ? input.optOutStored : readStoredOptOut();

	if (mode === 'test') return null;
	if (isTruthyFlag(disabled)) return null;
	if (dnt === '1' || dnt === 'yes') return null;
	if (optOutStored) return null;

	const envKey = (input?.key ?? (typeof env.VITE_POSTHOG_KEY === 'string' ? env.VITE_POSTHOG_KEY : '')).trim();
	const envHost = (input?.host ?? (typeof env.VITE_POSTHOG_HOST === 'string' ? env.VITE_POSTHOG_HOST : '')).trim();
	const host = envHost || DEFAULT_POSTHOG_HOST;

	if (envKey) {
		return { key: envKey, host };
	}

	// Never send telemetry by default in dev or on self-hosted / localhost / staging hosts.
	if (dev) return null;
	const hostname = (input?.hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')).toLowerCase();
	if (hostname === PRODUCTION_APP_HOSTNAME) {
		return { key: DEFAULT_POSTHOG_KEY, host };
	}
	return null;
}

/** Build the PostHog SDK options matching `sharable.work` cross-subdomain contract with strict input masking. */
export function buildPostHogInitOptions(host: string): Partial<PostHogConfig> {
	return {
		api_host: host,
		cross_subdomain_cookie: true,
		persistence: 'localStorage+cookie',
		person_profiles: 'identified_only',
		respect_dnt: true,
		mask_all_text: true,
		mask_all_element_attributes: true,
		session_recording: {
			maskAllInputs: true,
			maskTextSelector: '*',
		},
		disable_session_recording: true,
		capture_pageview: true,
		capture_pageleave: true,
	};
}

let activeClient: PostHogClient | null = null;
let initialized = false;
let lastIdentifyKey: string | null = null;

/** Initialize PostHog once for the Studio bundle. Returns `true` if active, `false` when disabled. */
export function initAnalytics(opts?: { env?: PostHogEnvInput; client?: PostHogClient }): boolean {
	if (initialized) return activeClient !== null;
	const cfg = resolvePostHogConfig(opts?.env);
	initialized = true;
	if (!cfg) {
		activeClient = null;
		return false;
	}
	const client = opts?.client ?? (posthog as unknown as PostHogClient);
	client.init(cfg.key, buildPostHogInitOptions(cfg.host));
	activeClient = client;
	return true;
}

export function isAnalyticsActive(): boolean {
	return activeClient !== null;
}

/** Extract the lowercase domain portion of an email address (never returns the local part). */
export function extractEmailDomain(email: string | undefined): string | undefined {
	if (!email) return undefined;
	const at = email.lastIndexOf('@');
	if (at === -1 || at === email.length - 1) return undefined;
	const domain = email
		.slice(at + 1)
		.trim()
		.toLowerCase();
	return domain || undefined;
}

const PLAN_RANK: Record<string, number> = {
	free: 0,
	pro: 1,
	business: 2,
	enterprise: 3,
};

/** Resolve the user's primary plan across their workspaces (highest active tier, defaulting to `'free'`). */
export function resolveUserPlan(workspaces: { plan?: string }[]): string {
	let best = 'free';
	let bestRank = 0;
	for (const ws of workspaces) {
		const plan = ws.plan?.toLowerCase();
		if (!plan) continue;
		const rank = PLAN_RANK[plan] ?? 0;
		if (rank > bestRank) {
			best = plan;
			bestRank = rank;
		}
	}
	return best;
}

/**
 * Construct `$set` and `$set_once` person properties for `posthog.identify(user.id, set, setOnce)`.
 * - `$set_once`: first-touch attribution (`first_channel`, `first_detail`, `first_landing`, `first_utm_source`,
 *   `first_utm_campaign`, plus `aid`, `first_ref`, `first_seen`, `first_utm_medium`, `first_utm_term`, `first_utm_content`).
 * - `$set`: mutable traits (`email_domain`, `plan`, `last_channel`, `journey_trail`, plus `last_detail`, `last_page`).
 */
export function buildIdentifyProperties(
	me: IdentifyMeInput,
	attr: SharableAttribution | undefined,
): { set: Record<string, unknown>; setOnce: Record<string, unknown> } {
	const set: Record<string, unknown> = {};
	const setOnce: Record<string, unknown> = {};

	const emailDomain = extractEmailDomain(me.user.email);
	if (emailDomain) set.email_domain = emailDomain;
	set.plan = resolveUserPlan(me.workspaces);

	if (attr) {
		if (attr.last_channel) set.last_channel = attr.last_channel;
		if (attr.last_detail) set.last_detail = attr.last_detail;
		if (attr.last_page) set.last_page = attr.last_page;
		if (attr.trail?.length) set.journey_trail = attr.trail;

		if (attr.aid) setOnce.aid = attr.aid;
		if (attr.first_channel) setOnce.first_channel = attr.first_channel;
		if (attr.first_detail) setOnce.first_detail = attr.first_detail;
		if (attr.first_landing) setOnce.first_landing = attr.first_landing;
		if (attr.first_ref) setOnce.first_ref = attr.first_ref;
		if (attr.first_seen) setOnce.first_seen = attr.first_seen;
		if (attr.first_utm?.utm_source) setOnce.first_utm_source = attr.first_utm.utm_source;
		if (attr.first_utm?.utm_medium) setOnce.first_utm_medium = attr.first_utm.utm_medium;
		if (attr.first_utm?.utm_campaign) setOnce.first_utm_campaign = attr.first_utm.utm_campaign;
		if (attr.first_utm?.utm_term) setOnce.first_utm_term = attr.first_utm.utm_term;
		if (attr.first_utm?.utm_content) setOnce.first_utm_content = attr.first_utm.utm_content;
	}

	return { set, setOnce };
}

/**
 * Identify the signed-in user once `/api/me` resolves. Deduplicated per `(user.id, plan, last_channel, trailLength)`
 * so TanStack Query refetches do not spam duplicate `identify` calls.
 */
export function identifyUser(me: IdentifyMeInput, attr: SharableAttribution | undefined): boolean {
	if (!activeClient || !me.user.id) return false;
	const { set, setOnce } = buildIdentifyProperties(me, attr);
	const key = `${me.user.id}:${String(set.plan ?? '')}:${String(set.last_channel ?? '')}:${attr?.trail?.length ?? 0}`;
	if (lastIdentifyKey === key) return false;
	lastIdentifyKey = key;
	activeClient.identify(me.user.id, set, setOnce);
	return true;
}

export function resetAnalytics(): void {
	lastIdentifyKey = null;
	activeClient?.reset();
}

function capture(event: string, properties: Record<string, unknown>): boolean {
	if (!activeClient) return false;
	const clean: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(properties)) {
		if (v !== undefined) clean[k] = v;
	}
	activeClient.capture(event, clean);
	return true;
}

// ---------------------------------------------------------------------------
// Sign-up context snapshot & deduplication
// ---------------------------------------------------------------------------

export function selectedPlanFromIntent(intent: PendingPlanIntent | undefined): {
	selectedPlan?: 'pro' | 'business' | 'enterprise';
	selectedBilling?: PendingBillingInterval;
} {
	if (!intent) return {};
	if (intent.intent === 'enterprise') return { selectedPlan: 'enterprise' };
	if (intent.plan) return { selectedPlan: intent.plan, selectedBilling: intent.billing };
	return {};
}

export function savePendingSignUpContext(ctx: Omit<PendingSignUpContext, 'at'>): void {
	try {
		localStorage.setItem(PENDING_SIGNUP_KEY, JSON.stringify({ ...ctx, at: Date.now() }));
	} catch {
		// Ignore.
	}
}

export function readPendingSignUpContext(): PendingSignUpContext | undefined {
	try {
		const raw = localStorage.getItem(PENDING_SIGNUP_KEY);
		if (!raw) return undefined;
		const parsed = JSON.parse(raw) as Partial<PendingSignUpContext>;
		if (!parsed.at || Date.now() - parsed.at > PENDING_SIGNUP_TTL_MS) {
			localStorage.removeItem(PENDING_SIGNUP_KEY);
			return undefined;
		}
		return {
			hadPendingPrompt: Boolean(parsed.hadPendingPrompt),
			...(parsed.selectedPlan ? { selectedPlan: parsed.selectedPlan } : {}),
			...(parsed.selectedBilling ? { selectedBilling: parsed.selectedBilling } : {}),
			...(parsed.method ? { method: parsed.method } : {}),
			...(parsed.explicitSignUp ? { explicitSignUp: true } : {}),
			at: parsed.at,
		};
	} catch {
		return undefined;
	}
}

export function clearPendingSignUpContext(): void {
	try {
		localStorage.removeItem(PENDING_SIGNUP_KEY);
	} catch {
		// Ignore.
	}
}

function readTrackedSet(key: string): Set<string> {
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return new Set();
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === 'string')) : new Set();
	} catch {
		return new Set();
	}
}

function addTrackedItem(key: string, value: string): void {
	try {
		const set = readTrackedSet(key);
		set.add(value);
		localStorage.setItem(key, JSON.stringify([...set].slice(-50)));
	} catch {
		// Ignore.
	}
}

export function isNewlyCreatedUser(createdAtIso: string | undefined, nowMs = Date.now()): boolean {
	if (!createdAtIso) return false;
	const ms = Date.parse(createdAtIso);
	if (Number.isNaN(ms)) return false;
	return nowMs - ms >= -30_000 && nowMs - ms <= NEW_USER_WINDOW_MS;
}

/**
 * Determine whether the resolved `/api/me` represents a brand-new sign-up that has not been tracked yet.
 * Covers both explicit email+password sign-up and magic-link / OTP / SSO / invite sign-ups.
 */
export function shouldTrackSignUpForUser(
	me: IdentifyMeInput,
	pending: PendingSignUpContext | undefined,
	nowMs = Date.now(),
): boolean {
	if (!me.user.id) return false;
	if (readTrackedSet(TRACKED_SIGNUPS_KEY).has(me.user.id)) return false;
	if (pending?.explicitSignUp) return true;
	return isNewlyCreatedUser(me.user.createdAt, nowMs);
}

export function markSignUpTracked(userId: string): void {
	addTrackedItem(TRACKED_SIGNUPS_KEY, userId);
}

// ---------------------------------------------------------------------------
// High-signal growth funnel events
// ---------------------------------------------------------------------------

export function trackUserSignedUp(opts: {
	hadPendingPrompt: boolean;
	selectedPlan?: 'pro' | 'business' | 'enterprise';
	selectedBilling?: PendingBillingInterval;
	method?: PendingSignUpContext['method'];
	attribution?: SharableAttribution;
}): boolean {
	return capture('user_signed_up', {
		...attributionEventProps(opts.attribution),
		had_pending_prompt: opts.hadPendingPrompt,
		...(opts.selectedPlan ? { selected_plan: opts.selectedPlan } : {}),
		...(opts.selectedBilling ? { selected_billing: opts.selectedBilling } : {}),
		...(opts.method ? { signup_method: opts.method } : {}),
	});
}

export function trackWorkspaceCreated(opts: {
	workspaceId: string;
	workspaceSlug: string;
	isPersonal?: boolean;
	attribution?: SharableAttribution;
}): boolean {
	return capture('workspace_created', {
		...attributionEventProps(opts.attribution),
		workspace_id: opts.workspaceId,
		workspace_slug: opts.workspaceSlug,
		is_personal: opts.isPersonal ?? true,
	});
}

export function trackAppCreated(opts: {
	workspace: string;
	appSlug: string;
	source: 'assistant' | 'migrate' | 'manual';
	platform?: string;
}): boolean {
	return capture('app_created', {
		workspace_slug: opts.workspace,
		app_slug: opts.appSlug,
		source: opts.source,
		...(opts.platform ? { migration_platform: opts.platform } : {}),
	});
}

export function trackAppPublished(opts: {
	workspace: string;
	appSlug: string;
	versionNumber: number;
	isFirstPublish?: boolean;
	audienceKind?: string;
	source?: 'publish' | 'promote';
	fromEnvironment?: string;
}): boolean {
	return capture('app_published', {
		workspace_slug: opts.workspace,
		app_slug: opts.appSlug,
		version_number: opts.versionNumber,
		...(opts.isFirstPublish !== undefined ? { is_first_publish: opts.isFirstPublish } : {}),
		...(opts.audienceKind ? { audience_kind: opts.audienceKind } : {}),
		source: opts.source ?? 'publish',
		...(opts.fromEnvironment ? { from_environment: opts.fromEnvironment } : {}),
	});
}

export function trackCheckoutStarted(opts: {
	workspace: string;
	plan: 'pro' | 'business';
	billingCycle: PendingBillingInterval;
	trialApplied: boolean;
}): boolean {
	return capture('checkout_started', {
		workspace_slug: opts.workspace,
		plan: opts.plan,
		billing_cycle: opts.billingCycle,
		trial_applied: opts.trialApplied,
	});
}

export function trackTrialStarted(opts: {
	workspace: string;
	plan: string;
	billingCycle?: string | null;
	trialEndsAt?: string | null;
	trialKey?: string;
}): boolean {
	const dedupeKey = `${opts.workspace}:${opts.trialKey ?? opts.trialEndsAt ?? opts.plan}`;
	if (readTrackedSet(TRACKED_TRIALS_KEY).has(dedupeKey)) return false;
	const sent = capture('trial_started', {
		workspace_slug: opts.workspace,
		plan: opts.plan,
		...(opts.billingCycle ? { billing_cycle: opts.billingCycle } : {}),
		...(opts.trialEndsAt ? { trial_ends_at: opts.trialEndsAt } : {}),
	});
	if (sent) addTrackedItem(TRACKED_TRIALS_KEY, dedupeKey);
	return sent;
}

/** Test-only helper to reset singleton module state between unit tests. */
export function _resetAnalyticsForTests(): void {
	activeClient = null;
	initialized = false;
	lastIdentifyKey = null;
}
