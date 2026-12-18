/**
 * Persists a `?handoff=` token arriving from `shareablework-scanner` (`app.sharable.work/migrate?handoff=…`)
 * across sign-in / sign-up, mirroring `pending-prompt.ts`.
 */
const KEY = 'sharable.pendingHandoff';
const HOUR = 60 * 60 * 1000;
const MAX_TOKEN = 16_000;

export function savePendingHandoff(token: string): void {
	const t = token.trim();
	if (!t || t.length > MAX_TOKEN) return;
	try {
		localStorage.setItem(KEY, JSON.stringify({ token: t, at: Date.now() }));
	} catch {
		// private browsing
	}
}

export function readQueryHandoff(search: string): string | undefined {
	const raw = new URLSearchParams(search).get('handoff')?.trim();
	if (!raw || raw.length > MAX_TOKEN) return undefined;
	return raw;
}

export function readPendingHandoff(): string | undefined {
	try {
		const raw = localStorage.getItem(KEY);
		if (!raw) return undefined;
		const { token, at } = JSON.parse(raw) as { token?: string; at?: number };
		if (!token || !at || Date.now() - at > HOUR * 2) {
			localStorage.removeItem(KEY);
			return undefined;
		}
		return token;
	} catch {
		return undefined;
	}
}

export function clearPendingHandoff(): void {
	try {
		localStorage.removeItem(KEY);
	} catch {
		// ignore
	}
}
