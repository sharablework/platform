/**
 * Persists a `?handoff=` token (and optional `?mode=backend|blocks`) arriving from `shareablework-scanner`
 * (`app.sharable.work/migrate?handoff=…&mode=backend`) across sign-in / sign-up, mirroring `pending-prompt.ts`.
 */
const KEY = 'sharable.pendingHandoff';
const MODE_KEY = 'sharable.pendingHandoffMode';
const HOUR = 60 * 60 * 1000;
const MAX_TOKEN = 16_000;

export type MigrationMode = 'backend' | 'blocks';

export function savePendingHandoff(token: string, mode?: MigrationMode): void {
	const t = token.trim();
	if (!t || t.length > MAX_TOKEN) return;
	try {
		localStorage.setItem(KEY, JSON.stringify({ token: t, at: Date.now() }));
		if (mode) localStorage.setItem(MODE_KEY, mode);
	} catch {
		// private browsing
	}
}

export function readQueryHandoff(search: string): string | undefined {
	const raw = new URLSearchParams(search).get('handoff')?.trim();
	if (!raw || raw.length > MAX_TOKEN) return undefined;
	return raw;
}

export function readQueryMigrationMode(search: string): MigrationMode | undefined {
	const raw = new URLSearchParams(search).get('mode')?.trim();
	return raw === 'backend' || raw === 'blocks' ? raw : undefined;
}

export function readPendingHandoff(): string | undefined {
	try {
		const raw = localStorage.getItem(KEY);
		if (!raw) return undefined;
		const { token, at } = JSON.parse(raw) as { token?: string; at?: number };
		if (!token || !at || Date.now() - at > HOUR * 2) {
			localStorage.removeItem(KEY);
			localStorage.removeItem(MODE_KEY);
			return undefined;
		}
		return token;
	} catch {
		return undefined;
	}
}

export function readPendingMigrationMode(): MigrationMode | undefined {
	try {
		const raw = localStorage.getItem(MODE_KEY);
		return raw === 'backend' || raw === 'blocks' ? raw : undefined;
	} catch {
		return undefined;
	}
}

export function clearPendingHandoff(): void {
	try {
		localStorage.removeItem(KEY);
		localStorage.removeItem(MODE_KEY);
	} catch {
		// ignore
	}
}
