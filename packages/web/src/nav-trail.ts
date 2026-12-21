/**
 * Tracks which app a builder came from when entering Admin (`/w/:ws/workspace/*`), so the Admin top bar can render
 * `<Workspace> › <App> › Admin` and clicking `<App>` returns them right where they left off.
 *
 * Scoped to the browser tab (`sessionStorage`) and keyed by workspace slug/id. Cleared when returning to Workspace
 * home or opening Admin from outside an app.
 */

export interface AdminAppOrigin {
	slug: string;
	name: string;
	href: string;
}

const KEY_PREFIX = 'sharable:admin-app-origin:';

function key(ws: string): string {
	return `${KEY_PREFIX}${ws}`;
}

function getSessionStorage(): Storage | undefined {
	return typeof window !== 'undefined' ? window.sessionStorage : undefined;
}

export function readAdminAppOrigin(
	ws: string,
	storage: Storage | undefined = getSessionStorage(),
): AdminAppOrigin | null {
	if (!ws || !storage) return null;
	try {
		const raw = storage.getItem(key(ws));
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<AdminAppOrigin>;
		if (
			typeof parsed.slug === 'string' &&
			parsed.slug.length > 0 &&
			typeof parsed.name === 'string' &&
			parsed.name.length > 0 &&
			typeof parsed.href === 'string' &&
			parsed.href.startsWith(`/w/${ws}/`)
		) {
			return { slug: parsed.slug, name: parsed.name, href: parsed.href };
		}
		return null;
	} catch {
		return null;
	}
}

export function saveAdminAppOrigin(
	ws: string,
	origin: AdminAppOrigin,
	storage: Storage | undefined = getSessionStorage(),
): void {
	if (!ws || !storage) return;
	try {
		storage.setItem(key(ws), JSON.stringify(origin));
	} catch {
		// Ignore quota / privacy mode storage errors.
	}
}

export function clearAdminAppOrigin(ws: string, storage: Storage | undefined = getSessionStorage()): void {
	if (!ws || !storage) return;
	try {
		storage.removeItem(key(ws));
	} catch {
		// Ignore storage errors.
	}
}
