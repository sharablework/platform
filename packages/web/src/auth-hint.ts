/**
 * Lightweight parent-domain sign-in hint cookie (`sharable_authed=1`).
 *
 * Better Auth's real session cookie stays host-only on `app.<domain>` so the marketing site on AWS Amplify never sees
 * or handles session tokens. Setting this non-sensitive hint on `.<domain>` lets the marketing site swap "Log in /
 * Get started" for "Open workspace" or send returning users straight into the app.
 */
export const AUTH_HINT_COOKIE = 'sharable_authed';
const THIRTY_DAYS = 30 * 24 * 60 * 60;

/**
 * When served from `app.<domain>` (e.g. `app.sharable.work`), return `.<domain>` so the marketing site on the apex or
 * `www.` can read the hint. Localhost and shared CDN domains return `undefined` (host-only).
 */
export function hintCookieDomain(hostname: string): string | undefined {
	const host = hostname.toLowerCase();
	if (!host.startsWith('app.')) return undefined;
	const parent = host.slice(4);
	if (!parent.includes('.') || parent.endsWith('.cloudfront.net')) return undefined;
	return `.${parent}`;
}

export function buildAuthHintCookie(signedIn: boolean, opts: { hostname: string; secure: boolean }): string {
	const parts = [
		`${AUTH_HINT_COOKIE}=${signedIn ? '1' : ''}`,
		'Path=/',
		signedIn ? `Max-Age=${THIRTY_DAYS}` : 'Max-Age=0',
		'SameSite=Lax',
	];
	const domain = hintCookieDomain(opts.hostname);
	if (domain) parts.push(`Domain=${domain}`);
	if (opts.secure) parts.push('Secure');
	return parts.join('; ');
}

export function syncAuthHint(signedIn: boolean): void {
	if (typeof document === 'undefined' || typeof window === 'undefined') return;
	// biome-ignore lint/suspicious/noDocumentCookie: intentionally writes a non-HttpOnly UI hint cookie shared with the marketing site
	document.cookie = buildAuthHintCookie(signedIn, {
		hostname: window.location.hostname,
		secure: window.location.protocol === 'https:',
	});
}
