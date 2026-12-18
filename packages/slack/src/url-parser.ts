/**
 * Full-state Sharable URL parser & stable Work Object `external_ref` codec.
 *
 * Mirrors `packages/runtime/src/shell/AppRuntimeView.tsx` and `packages/runtime/src/address.ts`:
 * - `/w/:ws/a/:app` (or `/w/:ws/p/:app` preview) → app home
 * - `.../r/:rt/new` → create form
 * - `.../r/:rt/:id/edit` → edit form
 * - `.../r/:rt/:id` → record detail
 * - `.../v/:view` (with `?open=<rt>:<id>` → peeked record, else list view with `?mode=&tab=&q=&f.*=&sort=&cal=&at=`)
 * - `.../pg/:page` (with `?f.<param>=<val>`) → dashboard / page
 * - `.../confirm/:id` → AI proposal confirmation
 * - Custom domains (`https://portal.acme.com/...`) → resolved via `GET /api/sites/resolve?host=...`
 */
import type { SlackExternalRef } from './types.ts';

export type ParsedSharableTarget =
	| {
			kind: 'record';
			workspace: string;
			app: string;
			preview: boolean;
			recordType: string;
			recordId: string;
			from?: string;
			canonicalUrl: string;
			originalUrl: string;
			/** Set when the link came from a list peek (`?open=rt:id`). */
			sourceView?: string;
	  }
	| {
			kind: 'page';
			workspace: string;
			app: string;
			preview: boolean;
			page: string;
			filters: Record<string, string>;
			from?: string;
			canonicalUrl: string;
			originalUrl: string;
	  }
	| {
			kind: 'view';
			workspace: string;
			app: string;
			preview: boolean;
			view: string;
			mode?: 'table' | 'cards' | 'board' | 'calendar';
			tab?: number;
			search?: string;
			sort?: string;
			filters: Record<string, string>;
			cal?: string;
			at?: string;
			from?: string;
			canonicalUrl: string;
			originalUrl: string;
	  }
	| {
			kind: 'form';
			workspace: string;
			app: string;
			preview: boolean;
			recordType: string;
			recordId?: string;
			mode: 'create' | 'edit';
			from?: string;
			canonicalUrl: string;
			originalUrl: string;
	  }
	| {
			kind: 'proposal';
			workspace: string;
			app: string;
			preview: boolean;
			proposalId: string;
			from?: string;
			canonicalUrl: string;
			originalUrl: string;
	  }
	| {
			kind: 'home';
			workspace: string;
			app: string;
			preview: boolean;
			from?: string;
			canonicalUrl: string;
			originalUrl: string;
	  };

export type SiteResolver = (host: string) => Promise<{ workspace: string; app: string } | undefined>;

function extractFilters(params: URLSearchParams): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of params.entries()) {
		if (k.startsWith('f.') && v !== '') out[k.slice(2)] = v;
	}
	return out;
}

function buildCanonicalBase(webUrl: string, workspace: string, app: string): string {
	return `${webUrl.replace(/\/$/, '')}/w/${encodeURIComponent(workspace)}/a/${encodeURIComponent(app)}`;
}

/**
 * Parse a Sharable web URL into a typed route descriptor.
 * Returns `undefined` if the URL is not a Sharable app URL.
 */
export async function parseSharableUrl(
	rawUrl: string,
	opts: { webUrl: string; resolveSite?: SiteResolver },
): Promise<ParsedSharableTarget | undefined> {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		return undefined;
	}
	const webOrigin = new URL(opts.webUrl).origin;
	let workspace: string;
	let app: string;
	let preview = false;
	let subPath: string;

	const m = /^\/w\/([^/]+)\/(a|p)\/([^/]+)(\/.*)?$/.exec(url.pathname);
	if (m) {
		workspace = decodeURIComponent(m[1]);
		preview = m[2] === 'p';
		app = decodeURIComponent(m[3]);
		subPath = m[4] ?? '';
	} else if (url.origin !== webOrigin && opts.resolveSite) {
		const site = await opts.resolveSite(url.hostname);
		if (!site) return undefined;
		workspace = site.workspace;
		app = site.app;
		subPath = url.pathname;
	} else {
		return undefined;
	}

	const trimmed = subPath.replace(/\/+$/, '');
	const params = url.searchParams;
	const from = params.get('from') ?? undefined;
	const base = buildCanonicalBase(opts.webUrl, workspace, app);

	// 1. Peeked record in a list (`?open=<recordType>:<id>`) takes precedence so Slack previews what the user was viewing.
	const open = params.get('open');
	if (open) {
		const colon = open.indexOf(':');
		if (colon > 0 && colon < open.length - 1) {
			const recordType = open.slice(0, colon);
			const recordId = open.slice(colon + 1);
			const viewMatch = /^\/v\/([^/]+)$/.exec(trimmed);
			return {
				kind: 'record',
				workspace,
				app,
				preview,
				recordType,
				recordId,
				...(from ? { from } : {}),
				...(viewMatch ? { sourceView: decodeURIComponent(viewMatch[1]) } : {}),
				canonicalUrl: `${base}/r/${encodeURIComponent(recordType)}/${encodeURIComponent(recordId)}`,
				originalUrl: rawUrl,
			};
		}
	}

	// 2. Forms: `/r/:rt/new` or `/r/:rt/:id/edit`
	const newMatch = /^\/r\/([^/]+)\/new$/.exec(trimmed);
	if (newMatch) {
		const recordType = decodeURIComponent(newMatch[1]);
		return {
			kind: 'form',
			workspace,
			app,
			preview,
			recordType,
			mode: 'create',
			...(from ? { from } : {}),
			canonicalUrl: `${base}/r/${encodeURIComponent(recordType)}/new`,
			originalUrl: rawUrl,
		};
	}

	const editMatch = /^\/r\/([^/]+)\/([^/]+)\/edit$/.exec(trimmed);
	if (editMatch) {
		const recordType = decodeURIComponent(editMatch[1]);
		const recordId = decodeURIComponent(editMatch[2]);
		return {
			kind: 'form',
			workspace,
			app,
			preview,
			recordType,
			recordId,
			mode: 'edit',
			...(from ? { from } : {}),
			canonicalUrl: `${base}/r/${encodeURIComponent(recordType)}/${encodeURIComponent(recordId)}/edit`,
			originalUrl: rawUrl,
		};
	}

	// 3. Record detail: `/r/:rt/:id`
	const recMatch = /^\/r\/([^/]+)\/([^/]+)$/.exec(trimmed);
	if (recMatch) {
		const recordType = decodeURIComponent(recMatch[1]);
		const recordId = decodeURIComponent(recMatch[2]);
		return {
			kind: 'record',
			workspace,
			app,
			preview,
			recordType,
			recordId,
			...(from ? { from } : {}),
			canonicalUrl: `${base}/r/${encodeURIComponent(recordType)}/${encodeURIComponent(recordId)}`,
			originalUrl: rawUrl,
		};
	}

	// 4. Dashboard / Page: `/pg/:page`
	const pageMatch = /^\/pg\/([^/]+)$/.exec(trimmed);
	if (pageMatch) {
		const page = decodeURIComponent(pageMatch[1]);
		return {
			kind: 'page',
			workspace,
			app,
			preview,
			page,
			filters: extractFilters(params),
			...(from ? { from } : {}),
			canonicalUrl: `${base}/pg/${encodeURIComponent(page)}`,
			originalUrl: rawUrl,
		};
	}

	// 5. List view: `/v/:view`
	const viewMatch = /^\/v\/([^/]+)$/.exec(trimmed);
	if (viewMatch) {
		const view = decodeURIComponent(viewMatch[1]);
		const modeRaw = params.get('mode');
		const mode =
			modeRaw === 'table' || modeRaw === 'cards' || modeRaw === 'board' || modeRaw === 'calendar' ? modeRaw : undefined;
		const tabRaw = params.get('tab');
		const tab = tabRaw !== null && /^\d+$/.test(tabRaw) ? Number(tabRaw) : undefined;
		return {
			kind: 'view',
			workspace,
			app,
			preview,
			view,
			...(mode ? { mode } : {}),
			...(tab !== undefined ? { tab } : {}),
			...(params.get('q') ? { search: params.get('q') as string } : {}),
			...(params.get('sort') ? { sort: params.get('sort') as string } : {}),
			...(params.get('cal') ? { cal: params.get('cal') as string } : {}),
			...(params.get('at') ? { at: params.get('at') as string } : {}),
			filters: extractFilters(params),
			...(from ? { from } : {}),
			canonicalUrl: `${base}/v/${encodeURIComponent(view)}`,
			originalUrl: rawUrl,
		};
	}

	// 6. Proposal confirmation: `/confirm/:id`
	const confirmMatch = /^\/confirm\/([^/]+)$/.exec(trimmed);
	if (confirmMatch) {
		const proposalId = decodeURIComponent(confirmMatch[1]);
		return {
			kind: 'proposal',
			workspace,
			app,
			preview,
			proposalId,
			...(from ? { from } : {}),
			canonicalUrl: `${base}/confirm/${encodeURIComponent(proposalId)}`,
			originalUrl: rawUrl,
		};
	}

	// 7. App root
	if (trimmed === '' || trimmed === '/') {
		return {
			kind: 'home',
			workspace,
			app,
			preview,
			...(from ? { from } : {}),
			canonicalUrl: base,
			originalUrl: rawUrl,
		};
	}

	return undefined;
}

// -------------------------------------------------------------------------------------------------
// Stable Work Object `external_ref` codec (must remain stable for Slack Related Conversations)
// -------------------------------------------------------------------------------------------------

export type DecodedExternalRef =
	| { kind: 'record'; workspace: string; app: string; recordType: string; recordId: string }
	| { kind: 'page'; workspace: string; app: string; page: string }
	| { kind: 'view'; workspace: string; app: string; view: string };

export function encodeRecordRef(
	workspace: string,
	app: string,
	recordType: string,
	recordId: string,
): SlackExternalRef {
	return { id: `rec:${workspace}:${app}:${recordType}:${recordId}`, type: recordType };
}

export function encodePageRef(workspace: string, app: string, page: string): SlackExternalRef {
	return { id: `pg:${workspace}:${app}:${page}`, type: 'page' };
}

export function encodeViewRef(workspace: string, app: string, view: string): SlackExternalRef {
	return { id: `vw:${workspace}:${app}:${view}`, type: 'view' };
}

export function decodeExternalRef(ref: SlackExternalRef | undefined): DecodedExternalRef | undefined {
	if (!ref?.id) return undefined;
	const parts = ref.id.split(':');
	if (parts[0] === 'rec' && parts.length >= 5) {
		const [, workspace, app, recordType, ...rest] = parts;
		return { kind: 'record', workspace, app, recordType, recordId: rest.join(':') };
	}
	if (parts[0] === 'pg' && parts.length === 4) {
		return { kind: 'page', workspace: parts[1], app: parts[2], page: parts[3] };
	}
	if (parts[0] === 'vw' && parts.length === 4) {
		return { kind: 'view', workspace: parts[1], app: parts[2], view: parts[3] };
	}
	return undefined;
}
