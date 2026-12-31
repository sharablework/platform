/**
 * Safe browser-origin and OAuth redirect URI validation/matching for external SPA frontends
 * (e.g. `https://my-app.lovable.app`, `https://*.vercel.app`, `http://localhost:5173`).
 */

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const WILDCARD_ORIGIN = /^https:\/\/\*\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::(\d{1,5}))?$/i;

export function isLoopbackHostname(hostname: string): boolean {
	const h = hostname.toLowerCase();
	return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

function validPort(portStr: string | undefined): boolean {
	if (!portStr) return true;
	const n = Number(portStr);
	return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/**
 * Validate an entry in `AppDef.api.allowedOrigins`.
 * Accepts exact `https://` origins, loopback `http://` origins (`localhost`, `127.0.0.1`, `[::1]`),
 * and safe HTTPS wildcard subdomains (`https://*.example.com`, requiring at least a 2-label base domain).
 */
export function isValidAllowedOrigin(raw: string): boolean {
	const s = raw.trim();
	if (!s || s !== raw || /\s/.test(s) || s.endsWith('/')) return false;

	const wc = WILDCARD_ORIGIN.exec(s);
	if (wc) {
		const baseDomain = wc[1] ?? '';
		const port = wc[2];
		if (!validPort(port)) return false;
		const labels = baseDomain.split('.');
		if (labels.length < 2) return false;
		return labels.every((l) => DNS_LABEL.test(l));
	}

	if (s.includes('*')) return false;

	let u: URL;
	try {
		u = new URL(s);
	} catch {
		return false;
	}
	if (u.username || u.password || u.search || u.hash || u.pathname !== '/') return false;
	if (u.protocol === 'https:') return true;
	if (u.protocol === 'http:' && isLoopbackHostname(u.hostname)) return true;
	return false;
}

/** Test whether a concrete browser `Origin` header matches an allowed origin pattern. */
export function matchesAllowedOrigin(origin: string, pattern: string): boolean {
	if (!origin || origin.includes('*') || !isValidAllowedOrigin(pattern)) return false;
	let candidate: URL;
	try {
		candidate = new URL(origin);
	} catch {
		return false;
	}
	if (candidate.username || candidate.password || candidate.search || candidate.hash || candidate.pathname !== '/') {
		return false;
	}
	if (candidate.protocol !== 'https:' && !(candidate.protocol === 'http:' && isLoopbackHostname(candidate.hostname))) {
		return false;
	}

	const wc = WILDCARD_ORIGIN.exec(pattern);
	if (wc) {
		if (candidate.protocol !== 'https:') return false;
		const baseDomain = (wc[1] ?? '').toLowerCase();
		const expectedPort = wc[2] ?? '';
		if (candidate.port !== expectedPort) return false;
		const host = candidate.hostname.toLowerCase();
		const suffix = `.${baseDomain}`;
		if (!host.endsWith(suffix)) return false;
		const prefix = host.slice(0, -suffix.length);
		if (!prefix) return false;
		return prefix.split('.').every((label) => DNS_LABEL.test(label));
	}

	let exact: URL;
	try {
		exact = new URL(pattern);
	} catch {
		return false;
	}
	return candidate.origin.toLowerCase() === exact.origin.toLowerCase();
}

/** Test whether an `Origin` matches any entry in an allowed origins list. */
export function isOriginAllowed(origin: string, patterns: readonly string[]): boolean {
	return patterns.some((p) => matchesAllowedOrigin(origin, p));
}

/** Validate an OAuth 2.1 PKCE redirect URI for an external SPA frontend. */
export function isValidRedirectUri(raw: string): boolean {
	const s = raw.trim();
	if (!s || s !== raw || /\s/.test(s)) return false;
	let u: URL;
	try {
		u = new URL(s);
	} catch {
		return false;
	}
	if (u.username || u.password || u.hash) return false;
	if (u.protocol === 'https:') return true;
	if (u.protocol === 'http:' && isLoopbackHostname(u.hostname)) return true;
	return false;
}

/** Derive default OAuth redirect URIs from exact (non-wildcard) allowed origins. */
export function defaultRedirectUrisForOrigins(origins: readonly string[]): string[] {
	const out = new Set<string>();
	for (const raw of origins) {
		const s = raw.trim();
		if (!s || s.includes('*') || !isValidAllowedOrigin(s)) continue;
		const origin = new URL(s).origin;
		out.add(`${origin}/auth/callback`);
		out.add(origin);
	}
	return [...out];
}
