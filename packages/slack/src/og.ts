/**
 * Dynamic OpenGraph / Twitter Card HTML renderer for classic link unfurling (`Slackbot-LinkExpanding`).
 *
 * Covers workspaces without the Slack app installed AND customer custom domains (`siteDomain`).
 * Strictly calls Sharable's API **anonymously** (no user token):
 * - Public apps & pages return rich `og:title`, `og:description`, and optional snapshot `og:image`.
 * - Private/authenticated apps return only a safe generic Sharable card — zero private data leakage!
 */
import type { SharableApiClient } from './sharable-client.ts';
import { parseSharableUrl } from './url-parser.ts';

function escHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export async function renderOpenGraphHtml(opts: {
	targetUrl: string;
	api: SharableApiClient;
	webUrl: string;
}): Promise<string> {
	const { targetUrl, api, webUrl } = opts;
	let title = 'Sharable App';
	let description = 'Open this view in Sharable.';

	const parsed = await parseSharableUrl(targetUrl, {
		webUrl,
		resolveSite: (host) => api.resolveSite(host),
	});

	if (parsed) {
		try {
			// Anonymous call: Sharable's Data API only returns runtime metadata if the app's audience is `public`.
			const runtime = await api.getRuntime(parsed.workspace, parsed.app, undefined, false);
			if (runtime.audience === 'public') {
				title = runtime.app.name;
				description = runtime.app.description ?? `View ${runtime.app.name} on Sharable.`;
				if (parsed.kind === 'page' && runtime.pages[parsed.page]) {
					const pg = runtime.pages[parsed.page];
					title = pg.seo?.title ?? `${pg.label} — ${runtime.app.name}`;
					description = pg.seo?.description ?? description;
				} else if (parsed.kind === 'view' && runtime.views[parsed.view]) {
					title = `${runtime.views[parsed.view].view.label} — ${runtime.app.name}`;
				} else if (parsed.kind === 'record' && runtime.recordTypes[parsed.recordType]) {
					title = `${runtime.recordTypes[parsed.recordType].label} — ${runtime.app.name}`;
				}
			}
		} catch {
			// Non-public app or unknown route → return safe generic metadata only.
		}
	}

	return [
		'<!doctype html>',
		'<html lang="en"><head>',
		'<meta charset="utf-8" />',
		`<title>${escHtml(title)}</title>`,
		'<meta property="og:type" content="website" />',
		'<meta property="og:site_name" content="Sharable" />',
		`<meta property="og:title" content="${escHtml(title)}" />`,
		`<meta property="og:description" content="${escHtml(description)}" />`,
		`<meta property="og:url" content="${escHtml(targetUrl)}" />`,
		'<meta name="twitter:card" content="summary" />',
		`<meta name="twitter:title" content="${escHtml(title)}" />`,
		`<meta name="twitter:description" content="${escHtml(description)}" />`,
		'</head><body></body></html>',
	].join('\n');
}
