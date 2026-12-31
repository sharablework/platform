/**
 * Zero-dependency growth attribution & PostHog stitch for `app.sharable.work`.
 *
 * Bridges the `.sharable.work` `sharable_attr` cookie (set by `sharable.work`) and cross-subdomain
 * query parameters (`utm_*`, `sh_ch`) into PostHog `$identify` + key activation milestones so
 * marketing, scanner, and GitHub traffic stitch cleanly to signed-in workspaces without adding
 * bundle weight or running on customer custom domains / self-hosted installs.
 */

const DEFAULT_SHARABLE_POSTHOG_KEY = 'phc_xKSgdMT2zY5W8qBHCTpjee7HfKhHBjNFRPew765zqiYZ';
const ATTR_COOKIE = 'sharable_attr';
const QUERY_STORAGE_KEY = 'sharable_growth_query_v1';
const IDENTIFIED_KEY = 'sharable_growth_identified_v1';
const OPTOUT_KEY = 'sharable_telemetry_optout';
export const SIGNUP_CONTEXT_HEADER = 'x-sharable-signup-context';

export interface MarketingAttribution {
	aid?: string;
	first_channel?: string;
	first_detail?: string;
	first_landing?: string;
	first_ref?: string;
	first_utm?: Record<string, string>;
	last_channel?: string;
	last_detail?: string;
	last_landing?: string;
	last_ref?: string;
	last_utm?: Record<string, string>;
	trail?: string[];
}

export interface GrowthUserLike {
	user: { id: string; email: string };
	workspaces: { id: string; role: string }[];
}

function isOptedOut(): boolean {
	try {
		return localStorage.getItem(OPTOUT_KEY) === '1';
	} catch {
		return false;
	}
}

export function shouldEnableGrowthTelemetry(hostname: string, envKey = ''): boolean {
	if (envKey) return true;
	const host = hostname.toLowerCase();
	return host === 'app.sharable.work' || host === 'sharable.work' || host.endsWith('.sharable.work');
}

export function parseAttributionCookie(rawCookieHeader: string): MarketingAttribution | undefined {
	if (!rawCookieHeader) return undefined;
	const match = rawCookieHeader.match(new RegExp(`(?:^|;\\s*)${ATTR_COOKIE}=([^;]*)`));
	if (!match?.[1]) return undefined;
	try {
		const decoded = decodeURIComponent(match[1]);
		const parsed = JSON.parse(decoded) as unknown;
		if (parsed && typeof parsed === 'object') return parsed as MarketingAttribution;
	} catch {
		// ignore malformed cookie
	}
	return undefined;
}

export function extractQueryAttribution(search: string): Partial<MarketingAttribution> {
	if (!search) return {};
	const params = new URLSearchParams(search);
	const utm: Record<string, string> = {};
	for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref']) {
		const v = params.get(key)?.trim();
		if (v) utm[key] = v.slice(0, 120);
	}
	const shCh = params.get('sh_ch')?.trim();
	const out: Partial<MarketingAttribution> = {};
	if (Object.keys(utm).length > 0) out.last_utm = utm;
	if (shCh) out.last_channel = shCh.slice(0, 60);
	return out;
}

export function captureIncomingQueryAttribution(search: string): void {
	if (typeof window === 'undefined') return;
	const extracted = extractQueryAttribution(search);
	if (!extracted.last_utm && !extracted.last_channel) return;
	try {
		const existing = JSON.parse(sessionStorage.getItem(QUERY_STORAGE_KEY) || '{}') as Partial<MarketingAttribution>;
		const merged: Partial<MarketingAttribution> = {
			...existing,
			...extracted,
			last_utm: { ...(existing.last_utm ?? {}), ...(extracted.last_utm ?? {}) },
		};
		sessionStorage.setItem(QUERY_STORAGE_KEY, JSON.stringify(merged));
	} catch {
		// ignore storage errors
	}
}

export function resolveGrowthAttribution(opts?: {
	cookieHeader?: string;
	search?: string;
	storedQuery?: Partial<MarketingAttribution>;
}): MarketingAttribution {
	const cookieStr = opts?.cookieHeader ?? (typeof document !== 'undefined' ? document.cookie : '');
	const searchStr = opts?.search ?? (typeof window !== 'undefined' ? window.location.search : '');
	let stored = opts?.storedQuery;
	if (!stored && typeof window !== 'undefined') {
		try {
			stored = JSON.parse(sessionStorage.getItem(QUERY_STORAGE_KEY) || '{}') as Partial<MarketingAttribution>;
		} catch {
			stored = {};
		}
	}

	const fromCookie = parseAttributionCookie(cookieStr) ?? {};
	const fromQuery = extractQueryAttribution(searchStr);
	const mergedUtm = {
		...(fromCookie.first_utm ?? {}),
		...(fromCookie.last_utm ?? {}),
		...(stored?.last_utm ?? {}),
		...(fromQuery.last_utm ?? {}),
	};

	const lastChannel = fromQuery.last_channel || stored?.last_channel || fromCookie.last_channel || 'direct';
	const firstChannel = fromCookie.first_channel || lastChannel;

	return {
		...fromCookie,
		first_channel: firstChannel,
		first_detail: fromCookie.first_detail || mergedUtm.utm_source || firstChannel,
		last_channel: lastChannel,
		last_detail: fromCookie.last_detail || mergedUtm.utm_source || lastChannel,
		last_utm: Object.keys(mergedUtm).length > 0 ? mergedUtm : undefined,
	};
}

export function extractEmailDomain(email: string): string {
	const at = email.lastIndexOf('@');
	if (at === -1 || at === email.length - 1) return '';
	return email.slice(at + 1).toLowerCase();
}

export function buildIdentifyPayload(me: GrowthUserLike, attr: MarketingAttribution, apiKey: string) {
	const emailDomain = extractEmailDomain(me.user.email);
	const utm = attr.last_utm ?? attr.first_utm ?? {};
	const firstUtm = attr.first_utm ?? utm;
	return {
		api_key: apiKey,
		event: '$identify',
		distinct_id: me.user.id,
		timestamp: new Date().toISOString(),
		properties: {
			site_surface: 'app',
			...(attr.aid ? { $anon_distinct_id: attr.aid } : {}),
			$set_once: {
				first_channel: attr.first_channel ?? 'direct',
				first_detail: attr.first_detail ?? 'direct',
				first_landing: attr.first_landing ?? '',
				first_utm_source: firstUtm.utm_source ?? '',
				first_utm_medium: firstUtm.utm_medium ?? '',
				first_utm_campaign: firstUtm.utm_campaign ?? '',
			},
			$set: {
				email_domain: emailDomain,
				workspace_count: me.workspaces.length,
				last_channel: attr.last_channel ?? 'direct',
				last_detail: attr.last_detail ?? 'direct',
				journey_trail: Array.isArray(attr.trail) ? attr.trail.join(' > ') : '',
			},
		},
	};
}

function resolvePostHogConfig(): { apiKey: string; host: string } {
	const envKey = (import.meta.env.VITE_POSTHOG_KEY as string | undefined) ?? '';
	const envHost = (import.meta.env.VITE_POSTHOG_HOST as string | undefined) ?? 'https://us.i.posthog.com';
	const host = envHost.replace(/\/+$/, '');
	const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
	if (!shouldEnableGrowthTelemetry(hostname, envKey)) return { apiKey: '', host };
	return { apiKey: envKey || DEFAULT_SHARABLE_POSTHOG_KEY, host };
}

function postBeacon(url: string, body: string): void {
	try {
		if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
			navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
			return;
		}
		void fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body,
			keepalive: true,
		}).catch(() => {});
	} catch {
		// ignore transport errors
	}
}

export function trackGrowthEvent(event: string, extra: Record<string, unknown> = {}, userId?: string): void {
	if (typeof window === 'undefined' || isOptedOut()) return;
	const { apiKey, host } = resolvePostHogConfig();
	if (!apiKey) return;

	const attr = resolveGrowthAttribution();
	const utm = attr.last_utm ?? attr.first_utm ?? {};
	const payload = JSON.stringify({
		api_key: apiKey,
		event,
		distinct_id: userId || attr.aid || 'app-anon',
		timestamp: new Date().toISOString(),
		properties: {
			site_surface: 'app',
			path: window.location.pathname,
			first_channel: attr.first_channel ?? 'direct',
			first_detail: attr.first_detail ?? 'direct',
			first_landing: attr.first_landing ?? '',
			last_channel: attr.last_channel ?? 'direct',
			last_detail: attr.last_detail ?? 'direct',
			utm_source: utm.utm_source ?? '',
			utm_medium: utm.utm_medium ?? '',
			utm_campaign: utm.utm_campaign ?? '',
			journey_trail: Array.isArray(attr.trail) ? attr.trail.join(' > ') : '',
			...extra,
		},
	});
	postBeacon(`${host}/capture/`, payload);
}

export function identifyGrowthUser(me: GrowthUserLike): void {
	if (typeof window === 'undefined' || isOptedOut()) return;
	const { apiKey, host } = resolvePostHogConfig();
	if (!apiKey) return;

	try {
		if (sessionStorage.getItem(IDENTIFIED_KEY) === me.user.id) return;
		sessionStorage.setItem(IDENTIFIED_KEY, me.user.id);
	} catch {
		// continue if sessionStorage unavailable
	}

	const attr = resolveGrowthAttribution();
	const identify = buildIdentifyPayload(me, attr, apiKey);
	postBeacon(`${host}/capture/`, JSON.stringify(identify));
	trackGrowthEvent(
		'app_session_authenticated',
		{ workspace_count: me.workspaces.length, email_domain: extractEmailDomain(me.user.email) },
		me.user.id,
	);
}

function encodeBase64Url(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Encode signup context (landing-page idea, selected plan, and first-party attribution) into an ASCII
 * `x-sharable-signup-context` header for auth requests. Ignored by the server when signup notifications are off.
 */
export function buildSignupContextHeader(opts: {
	method: string;
	idea?: string;
	plan?: string;
	attribution?: MarketingAttribution;
}): Record<string, string> {
	try {
		const attr = opts.attribution ?? resolveGrowthAttribution();
		const utm = attr.last_utm ?? attr.first_utm ?? {};
		const attribution: Record<string, unknown> = {};
		if (attr.first_channel) attribution.firstChannel = attr.first_channel;
		if (attr.first_detail) attribution.firstDetail = attr.first_detail;
		if (attr.first_landing) attribution.firstLanding = attr.first_landing;
		if (attr.first_ref) attribution.firstRef = attr.first_ref;
		if (attr.last_channel) attribution.lastChannel = attr.last_channel;
		if (attr.last_detail) attribution.lastDetail = attr.last_detail;
		if (attr.last_landing) attribution.lastLanding = attr.last_landing;
		if (attr.last_ref) attribution.lastRef = attr.last_ref;
		if (utm.utm_source) attribution.utmSource = utm.utm_source;
		if (utm.utm_medium) attribution.utmMedium = utm.utm_medium;
		if (utm.utm_campaign) attribution.utmCampaign = utm.utm_campaign;
		if (utm.utm_term) attribution.utmTerm = utm.utm_term;
		if (utm.utm_content) attribution.utmContent = utm.utm_content;
		if (utm.ref) attribution.ref = utm.ref;
		if (Array.isArray(attr.trail) && attr.trail.length > 0) attribution.trail = attr.trail.slice(0, 12);

		const idea = opts.idea?.trim();
		const plan = opts.plan?.trim();
		const payload: Record<string, unknown> = {
			method: opts.method,
			...(idea ? { idea: idea.slice(0, 1500) } : {}),
			...(plan ? { plan: plan.slice(0, 120) } : {}),
			...(Object.keys(attribution).length > 0 ? { attribution } : {}),
		};
		let encoded = encodeBase64Url(JSON.stringify(payload));
		if (encoded.length > 3800 && typeof payload.idea === 'string') {
			payload.idea = payload.idea.slice(0, 600);
			encoded = encodeBase64Url(JSON.stringify(payload));
		}
		if (encoded.length > 3800) {
			delete attribution.trail;
			encoded = encodeBase64Url(JSON.stringify(payload));
		}
		return encoded.length <= 4096 ? { [SIGNUP_CONTEXT_HEADER]: encoded } : {};
	} catch {
		return {};
	}
}
