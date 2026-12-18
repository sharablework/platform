/**
 * A prompt typed before signing in (§10.9 web start), kept until the assistant starts on it. In local storage, not
 * session storage, so it survives an email link opened in another tab; it lapses after a day so an old idea never
 * starts a build by surprise.
 */
const KEY = 'sharable.pendingPrompt';
const DAY = 24 * 60 * 60 * 1000;
/** Cap prompts arriving in a URL so a malformed link can't bloat local storage. */
const MAX_QUERY_PROMPT = 4_000;

export function savePendingPrompt(prompt: string): void {
	const text = prompt.trim();
	if (!text) return;
	try {
		localStorage.setItem(KEY, JSON.stringify({ text, at: Date.now() }));
	} catch {
		// Storage off (private browsing): the prompt is simply not kept.
	}
}

/** Read a `?prompt=` handoff from the marketing site (e.g. `app.sharable.work/sign-up?prompt=...`). */
export function readQueryPrompt(search: string): string | undefined {
	const raw = new URLSearchParams(search).get('prompt');
	const text = raw?.trim();
	if (!text) return undefined;
	return text.length > MAX_QUERY_PROMPT ? text.slice(0, MAX_QUERY_PROMPT) : text;
}

/** Return the URL with `prompt` removed (keeping UTM and other parameters), or `undefined` if it wasn't present. */
export function stripQueryPrompt(loc: { pathname: string; search: string; hash: string }): string | undefined {
	const params = new URLSearchParams(loc.search);
	if (!params.has('prompt')) return undefined;
	params.delete('prompt');
	const qs = params.toString();
	return `${loc.pathname}${qs ? `?${qs}` : ''}${loc.hash}`;
}

export function readPendingPrompt(): string | undefined {
	try {
		const raw = localStorage.getItem(KEY);
		if (!raw) return undefined;
		const { text, at } = JSON.parse(raw) as { text?: string; at?: number };
		if (!text || !at || Date.now() - at > DAY) {
			localStorage.removeItem(KEY);
			return undefined;
		}
		return text;
	} catch {
		return undefined;
	}
}

export function clearPendingPrompt(): void {
	try {
		localStorage.removeItem(KEY);
	} catch {
		// Nothing kept.
	}
}
