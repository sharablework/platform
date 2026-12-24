/**
 * Main pluggable Slack extension (`createSlackExtension`).
 *
 * Mountable either:
 *   1. Inside Sharable's API (`app.route('/api/slack', createSlackExtension(...))`) with an in-process
 *      `sharableFetch` adapter so calls go through Sharable's real HTTP routes with zero network hop.
 *   2. As a completely standalone HTTP service (`packages/slack/src/standalone.ts`) calling `SHARABLE_API_URL`
 *      over HTTPS.
 *
 * Zero imports from `@sharablework/core` or `@sharablework/database`!
 */
import { randomBytes } from 'node:crypto';
import type { FormViewDef } from '@sharablework/metadata';
import { Hono } from 'hono';
import { buildAppHomeView } from './app-home.ts';
import {
	buildDashboardFilterModal,
	compileDashboardBlocks,
	compileDashboardWorkObject,
	evaluateDashboard,
	toDashboardSnapshotModel,
} from './dashboards.ts';
import {
	compileFormModal,
	compileFormUnfurlBlocks,
	extractFormModalValues,
	type FormModalMeta,
	mapValidationErrorsToSlack,
} from './forms.ts';
import { compileListViewBlocks } from './lists.ts';
import { buildSlackManifest, slackBotScopes } from './manifest.ts';
import { handleSlackMcpRequest } from './mcp-bridge.ts';
import { renderOpenGraphHtml } from './og.ts';
import { SharableApiClient, SharableApiError } from './sharable-client.ts';
import { SlackApiClient, SlackApiError, type SlackAuthProviderPayload } from './slack-api.ts';
import { renderDashboardSvg } from './snapshot.ts';
import { MemorySlackStore, type SlackStore } from './store.ts';
import type {
	ChannelDisclosureMode,
	SharableAppRuntime,
	SlackBlock,
	SlackExtensionConfig,
	SlackInstallation,
	SlackUserLink,
} from './types.ts';
import { decodeExternalRef, parseSharableUrl } from './url-parser.ts';
import { signToken, verifySlackSignature, verifyToken } from './verify.ts';
import {
	buildRequestAccessError,
	compileRecordWorkObject,
	extractWorkObjectEdits,
	resolveRecordTitle,
} from './work-objects.ts';

function escHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildActionInputModal(opts: {
	workspace: string;
	app: string;
	recordType: string;
	recordId: string;
	action: NonNullable<SharableAppRuntime['actions']>[number];
	channelId?: string;
	messageTs?: string;
}): Record<string, unknown> {
	const { workspace, app, recordType, recordId, action, channelId, messageTs } = opts;
	const blocks: SlackBlock[] = action.inputs.map((inp) => ({
		type: 'input',
		block_id: `act:${inp.name}`,
		optional: !inp.required,
		label: { type: 'plain_text', text: inp.label.slice(0, 75) },
		...(inp.helpText ? { hint: { type: 'plain_text', text: inp.helpText.slice(0, 200) } } : {}),
		element: inp.options?.length
			? {
					type: 'static_select',
					action_id: 'value',
					options: inp.options
						.slice(0, 100)
						.map((o) => ({ text: { type: 'plain_text', text: o.slice(0, 75) }, value: o })),
				}
			: {
					type: 'plain_text_input',
					action_id: 'value',
				},
	}));
	return {
		type: 'modal',
		callback_id: 'sharable_action_submit',
		private_metadata: JSON.stringify({
			workspace,
			app,
			recordType,
			recordId,
			action: action.name,
			channelId,
			messageTs,
		}),
		title: { type: 'plain_text', text: action.label.slice(0, 24) },
		submit: { type: 'plain_text', text: 'Run' },
		close: { type: 'plain_text', text: 'Cancel' },
		blocks,
	};
}

export function createSlackExtension(config: SlackExtensionConfig): Hono {
	const app = new Hono();
	const store: SlackStore = config.store ?? new MemorySlackStore();
	const api = new SharableApiClient(config.sharableApiUrl, config.sharableFetch);
	const slack = new SlackApiClient(config.slackFetch);
	const secret = config.stateSecret ?? config.signingSecret;
	const extBase = config.extensionBaseUrl.replace(/\/$/, '');
	const webUrl = config.sharableWebUrl.replace(/\/$/, '');
	const disclosure: ChannelDisclosureMode = config.defaultDisclosure ?? 'summary';
	const runBg =
		config.runBackground ??
		((task: () => Promise<void>) => {
			void task().catch((e) => console.error('[sharable-slack]', e));
		});

	const usedConnectJtis = new Map<string, number>();
	const sweepUsedJtis = () => {
		const now = Date.now();
		for (const [k, exp] of usedConnectJtis) if (exp <= now) usedConnectJtis.delete(k);
	};

	const connectUrlFor = (
		teamId: string,
		userId: string,
		opts: { enterpriseId?: string; returnTo?: string } = {},
	): string => {
		const jti = randomBytes(16).toString('hex');
		const state = signToken(
			{
				kind: 'connect',
				jti,
				teamId,
				userId,
				...(opts.enterpriseId ? { enterpriseId: opts.enterpriseId } : {}),
				...(opts.returnTo ? { returnTo: opts.returnTo } : {}),
			},
			secret,
			30 * 60,
		);
		return `${extBase}/connect?state=${encodeURIComponent(state)}`;
	};

	const buildProvider = async (
		teamId: string,
		userId: string,
		enterpriseId?: string,
	): Promise<SlackAuthProviderPayload> => {
		const link = await store.getUserLink(teamId, userId);
		if (link) {
			return {
				value: 'sharable',
				name: { type: 'plain_text', text: 'Sharable' },
				description: { type: 'plain_text', text: 'Access your Sharable workspaces, records, and dashboards.' },
				is_connected: true,
				connected_identity: { type: 'plain_text', text: link.sharableEmail },
				connected_context: { type: 'plain_text', text: link.sharableName || 'Connected' },
			};
		}
		return {
			value: 'sharable',
			name: { type: 'plain_text', text: 'Sharable' },
			description: { type: 'plain_text', text: 'Preview records & dashboards and take action inside Slack.' },
			is_connected: false,
			auth_url: connectUrlFor(teamId, userId, { enterpriseId }),
		};
	};

	const getInstall = async (teamId?: string, enterpriseId?: string): Promise<SlackInstallation | undefined> =>
		store.getInstallation({ teamId, enterpriseId });

	const resolveTokenForUser = async (teamId: string, userId: string): Promise<SlackUserLink | undefined> =>
		store.getUserLink(teamId, userId);

	// -----------------------------------------------------------------------------------------------
	// 1. Slack App Manifest & Health
	// -----------------------------------------------------------------------------------------------

	app.get('/health', (c) => c.json({ ok: true, extension: '@sharablework/slack' }));

	app.get('/manifest.json', (c) => {
		const webHost = new URL(webUrl).hostname;
		const extHost = new URL(extBase).hostname;
		const extraDomains = (c.req.query('domains') ?? '')
			.split(',')
			.map((d) => d.trim())
			.filter(Boolean);
		const domains = [...new Set([webHost, ...extraDomains])].slice(0, 5);
		return c.json(
			buildSlackManifest({
				extensionBaseUrl: extBase,
				unfurlDomains: domains,
				authHosts: [...new Set([extHost, webHost])],
			}),
		);
	});

	// -----------------------------------------------------------------------------------------------
	// 2. Workspace OAuth v2 Installation (`/install` & `/oauth/callback`)
	// -----------------------------------------------------------------------------------------------

	app.get('/install', async (c) => {
		const nonce = randomBytes(18).toString('base64url');
		await store.putNonce(nonce, { kind: 'slack_install' }, 600);
		const scopes = slackBotScopes().join(',');
		const url = new URL('https://slack.com/oauth/v2/authorize');
		url.searchParams.set('client_id', config.clientId);
		url.searchParams.set('scope', scopes);
		url.searchParams.set('redirect_uri', `${extBase}/oauth/callback`);
		url.searchParams.set('state', nonce);
		return c.redirect(url.toString());
	});

	app.get('/oauth/callback', async (c) => {
		const error = c.req.query('error');
		if (error) return c.html(`<h1>Slack installation cancelled</h1><p>${escHtml(error)}</p>`, 400);
		const code = c.req.query('code') ?? '';
		const state = c.req.query('state') ?? '';
		const saved = await store.consumeNonce(state);
		if (!saved || !code) return c.html('<h1>Invalid or expired installation state.</h1>', 400);

		let oauth: Awaited<ReturnType<SlackApiClient['oauthV2Access']>>;
		try {
			oauth = await slack.oauthV2Access({
				clientId: config.clientId,
				clientSecret: config.clientSecret,
				code,
				redirectUri: `${extBase}/oauth/callback`,
			});
		} catch (e) {
			const msg = e instanceof SlackApiError ? e.code : 'oauth_failed';
			return c.html(
				`<!doctype html><html><body style="font-family:system-ui;padding:2rem;max-width:520px;margin:auto">` +
					`<h2>Slack installation could not be completed</h2>` +
					`<p>Slack returned <code>${escHtml(msg)}</code>. Please try installing again.</p>` +
					`<p><a href="${escHtml(extBase)}/install">Retry installation</a></p>` +
					`</body></html>`,
				400,
			);
		}
		const teamId = oauth.team?.id ?? oauth.enterprise?.id ?? '';
		await store.saveInstallation({
			teamId,
			...(oauth.enterprise?.id ? { enterpriseId: oauth.enterprise.id } : {}),
			isEnterpriseInstall: Boolean(oauth.is_enterprise_install),
			...(oauth.team?.name ? { teamName: oauth.team.name } : {}),
			botToken: oauth.access_token,
			...(oauth.bot_user_id ? { botUserId: oauth.bot_user_id } : {}),
			scopes: (oauth.scope ?? '').split(',').filter(Boolean),
			...(oauth.authed_user?.id ? { installedBy: oauth.authed_user.id } : {}),
			installedAt: new Date().toISOString(),
		});

		// Pre-report connection status for the installing user (Standardized Auth best practice)
		if (oauth.authed_user?.id) {
			const existing = await store.getUserLink(teamId, oauth.authed_user.id);
			await slack
				.updateUserConnectionStatus(oauth.access_token, oauth.authed_user.id, existing ? 'connected' : 'disconnected')
				.catch(() => {});
		}

		return c.html(
			`<!doctype html><html><body style="font-family:system-ui;padding:2rem;max-width:520px;margin:auto">` +
				`<h2>Sharable is now installed in ${escHtml(oauth.team?.name ?? 'your Slack workspace')}</h2>` +
				`<p>Paste any Sharable app, record, dashboard, or list link in Slack to see rich previews immediately.</p>` +
				`<p><a href="${escHtml(webUrl)}">Return to Sharable</a></p>` +
				`</body></html>`,
		);
	});

	// -----------------------------------------------------------------------------------------------
	// 3. Per-User Account Linking & Standardized Auth Completion (`/connect`)
	// -----------------------------------------------------------------------------------------------

	app.get('/connect', async (c) => {
		const state = c.req.query('state') ?? '';
		const claims = verifyToken<{ kind?: string; jti?: string; teamId: string; enterpriseId?: string; userId: string }>(
			state,
			secret,
		);
		if (claims?.kind !== 'connect' || (claims.jti && usedConnectJtis.has(claims.jti))) {
			return c.html('<h2>This connection link has expired.</h2><p>Click Connect in Slack to try again.</p>', 400);
		}
		const inst = await getInstall(claims.teamId, claims.enterpriseId);
		const teamLabel = inst?.teamName ? `${inst.teamName} (${claims.teamId})` : claims.teamId;
		const csrf = randomBytes(24).toString('hex');
		await store.putNonce(`connect-csrf:${csrf}`, { teamId: claims.teamId, userId: claims.userId }, 30 * 60);
		const secure = extBase.startsWith('https://') ? '; Secure' : '';
		c.header('set-cookie', `sharable_slack_csrf=${csrf}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secure}`);
		c.header('cache-control', 'no-store');
		return c.html(
			`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect Sharable to Slack</title></head>` +
				`<body style="font-family:system-ui,-apple-system,sans-serif;max-width:420px;margin:3rem auto;padding:0 1rem;color:#0f172a">` +
				`<h2 style="margin-bottom:.25rem">Connect Sharable to Slack</h2>` +
				`<p style="color:#475569;margin-top:0">You are linking your Sharable account to Slack workspace <strong>${escHtml(teamLabel)}</strong> (Slack user <code>${escHtml(claims.userId)}</code>). Only continue if you clicked Connect in Slack yourself.</p>` +
				`<form method="POST" action="${escHtml(extBase)}/connect" style="display:flex;flex-direction:column;gap:.75rem">` +
				`<input type="hidden" name="state" value="${escHtml(state)}" />` +
				`<input type="hidden" name="csrf" value="${escHtml(csrf)}" />` +
				`<label style="display:flex;flex-direction:column;gap:.25rem;font-size:.9rem">Email<input name="email" type="email" required style="padding:.55rem;border:1px solid #cbd5e1;border-radius:6px" /></label>` +
				`<label style="display:flex;flex-direction:column;gap:.25rem;font-size:.9rem">Password<input name="password" type="password" required style="padding:.55rem;border:1px solid #cbd5e1;border-radius:6px" /></label>` +
				`<button type="submit" style="padding:.65rem 1rem;background:#111827;color:#fff;border:0;border-radius:6px;font-weight:600;cursor:pointer">Connect Account</button>` +
				`</form></body></html>`,
		);
	});

	app.post('/connect', async (c) => {
		const allowedOrigins = new Set([new URL(extBase).origin, new URL(webUrl).origin]);
		const sfs = c.req.header('sec-fetch-site');
		if (sfs && sfs !== 'same-origin' && sfs !== 'none') return c.json({ error: 'Cross-site request blocked.' }, 403);
		const origin = c.req.header('origin');
		if (origin && !allowedOrigins.has(origin)) return c.json({ error: 'Cross-origin request blocked.' }, 403);

		const ct = c.req.header('content-type') ?? '';
		let state = '';
		let email = '';
		let password = '';
		let bearerToken = '';
		let csrf = '';

		if (ct.includes('application/json')) {
			const body = (await c.req.json()) as Record<string, unknown>;
			state = String(body.state ?? '');
			email = String(body.email ?? '');
			password = String(body.password ?? '');
			bearerToken = String(body.token ?? '');
		} else {
			const form = await c.req.parseBody();
			state = String(form.state ?? '');
			email = String(form.email ?? '');
			password = String(form.password ?? '');
			bearerToken = String(form.token ?? '');
			csrf = String(form.csrf ?? '');
			const cookie = c.req.header('cookie') ?? '';
			const cookieCsrf = /(?:^|;\s*)sharable_slack_csrf=([^;]+)/.exec(cookie)?.[1] ?? '';
			if (!csrf || csrf !== cookieCsrf || !(await store.consumeNonce(`connect-csrf:${csrf}`))) {
				return c.html('<h2>Session check failed</h2><p>Please reopen the Connect link from Slack.</p>', 403);
			}
		}

		const claims = verifyToken<{ kind?: string; jti?: string; teamId: string; enterpriseId?: string; userId: string }>(
			state,
			secret,
		);
		if (claims?.kind !== 'connect') {
			return c.json({ error: 'Invalid or expired connection state.' }, 400);
		}
		sweepUsedJtis();
		if (claims.jti && usedConnectJtis.has(claims.jti)) {
			return c.json({ error: 'This connection link has already been used.' }, 400);
		}

		let token = bearerToken;
		let user: { id: string; email: string; name: string };
		try {
			if (token) {
				const me = await api.me(token);
				user = me.user;
			} else {
				const signedIn = await api.signInWithEmail(email, password);
				token = signedIn.token;
				user = signedIn.user;
			}
		} catch (e) {
			const msg = e instanceof Error ? e.message : 'Sign-in failed.';
			if (ct.includes('application/json')) return c.json({ error: msg }, 401);
			return c.html(`<h2>Sign-in failed</h2><p>${escHtml(msg)}</p>`, 401);
		}
		if (claims.jti) usedConnectJtis.set(claims.jti, Date.now() + 30 * 60 * 1000);

		const link: SlackUserLink = {
			slackTeamId: claims.teamId,
			...(claims.enterpriseId ? { slackEnterpriseId: claims.enterpriseId } : {}),
			slackUserId: claims.userId,
			sharableUserId: user.id,
			sharableEmail: user.email,
			sharableName: user.name,
			sharableToken: token,
			connectedAt: new Date().toISOString(),
		};
		await store.saveUserLink(link);

		// Notify Slack Standardized Auth modal + refresh App Home
		const inst = await getInstall(claims.teamId, claims.enterpriseId);
		if (inst) {
			const provider = await buildProvider(claims.teamId, claims.userId, claims.enterpriseId);
			await slack
				.requestUserAuth(inst.botToken, { user_id: claims.userId, primary_provider: provider })
				.catch(() => {});
			await slack.updateUserConnectionStatus(inst.botToken, claims.userId, 'connected').catch(() => {});
			const home = await buildAppHomeView({
				api,
				userLink: link,
				connectUrl: connectUrlFor(claims.teamId, claims.userId, { enterpriseId: claims.enterpriseId }),
				webUrl,
			}).catch(() => undefined);
			if (home) await slack.viewsPublish(inst.botToken, claims.userId, home).catch(() => {});
		}

		if (ct.includes('application/json')) return c.json({ ok: true, user: { email: user.email, name: user.name } });
		return c.html(
			`<!doctype html><html><body style="font-family:system-ui;max-width:460px;margin:3rem auto;padding:0 1rem">` +
				`<h2>Connected!</h2><p>Your Sharable account (<strong>${escHtml(user.email)}</strong>) is now linked to Slack. You can close this tab and return to Slack.</p></body></html>`,
		);
	});

	// -----------------------------------------------------------------------------------------------
	// 4. Signed Snapshot & OpenGraph Helper Routes (`/snapshot` & `/og`)
	// -----------------------------------------------------------------------------------------------

	app.get('/snapshot', async (c) => {
		const tokenParam = c.req.query('t');
		const claims = verifyToken<{
			kind?: string;
			teamId: string;
			userId: string;
			workspace: string;
			app: string;
			page: string;
			filters?: Record<string, string>;
		}>(tokenParam, secret);
		if (claims?.kind !== 'snapshot') return c.text('Invalid or expired snapshot token.', 403);
		const link = await resolveTokenForUser(claims.teamId, claims.userId);
		const runtime = await api.getRuntime(claims.workspace, claims.app, link?.sharableToken);
		const page = runtime.pages[claims.page];
		if (!page) return c.text('Page not found.', 404);
		const evaluated = await evaluateDashboard({
			api,
			workspace: claims.workspace,
			runtime,
			page,
			filters: claims.filters ?? {},
			token: link?.sharableToken,
		});
		const svg = renderDashboardSvg(toDashboardSnapshotModel(runtime, evaluated));
		if (config.svgToPng && c.req.query('format') === 'png') {
			const png = await config.svgToPng(svg);
			return c.body(png as unknown as ArrayBuffer, 200, {
				'content-type': 'image/png',
				'cache-control': 'private, max-age=60',
				'access-control-allow-origin': 'https://app.slack.com',
			});
		}
		return c.body(svg, 200, {
			'content-type': 'image/svg+xml; charset=utf-8',
			'cache-control': 'private, max-age=60',
			'access-control-allow-origin': 'https://app.slack.com',
			'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
			'x-content-type-options': 'nosniff',
		});
	});

	app.get('/og', async (c) => {
		const target = c.req.query('url') ?? '';
		if (!target) return c.text('Missing url parameter.', 400);
		const html = await renderOpenGraphHtml({ targetUrl: target, api, webUrl });
		return c.html(html, 200, { 'cache-control': 'public, max-age=60' });
	});

	// -----------------------------------------------------------------------------------------------
	// 5. Slack Events API (`POST /events`)
	// -----------------------------------------------------------------------------------------------

	async function handleLinkShared(
		teamId: string,
		enterpriseId: string | undefined,
		event: {
			channel?: string;
			channel_id?: string;
			user: string;
			message_ts?: string;
			unfurl_id?: string;
			source?: 'composer' | 'conversations_history';
			links: { url: string; domain: string }[];
		},
	): Promise<void> {
		const inst = await getInstall(teamId, enterpriseId);
		if (!inst) return;
		const userLink = await resolveTokenForUser(teamId, event.user);
		const source = event.source ?? 'conversations_history';
		const unfurlTarget =
			source === 'composer' && event.unfurl_id
				? { unfurl_id: event.unfurl_id, source: 'composer' as const }
				: { channel: event.channel ?? event.channel_id, ts: event.message_ts };

		const workObjectEntities: ReturnType<typeof compileRecordWorkObject>[] = [];
		const blockUnfurls: Record<string, { blocks: SlackBlock[]; preview?: Record<string, unknown> }> = {};
		const legacyBlockUnfurls: Record<string, { blocks: SlackBlock[]; preview?: Record<string, unknown> }> = {};
		let needsAuth = false;

		for (const linkItem of event.links) {
			const parsed = await parseSharableUrl(linkItem.url, {
				webUrl,
				resolveSite: (host) => api.resolveSite(host),
			});
			if (!parsed) continue;

			let runtime: SharableAppRuntime;
			try {
				runtime = await api.getRuntime(parsed.workspace, parsed.app, userLink?.sharableToken, parsed.preview);
			} catch (e) {
				if (e instanceof SharableApiError && (e.status === 401 || e.status === 403 || e.status === 404)) {
					if (!userLink) needsAuth = true;
				}
				continue;
			}

			// Resolve `home` to its concrete target (`app.home` page or first nav item)
			let target = parsed;
			if (parsed.kind === 'home') {
				const homePage = runtime.app.home?.replace(/^page:/, '');
				if (homePage && runtime.pages[homePage]) {
					target = {
						kind: 'page',
						workspace: parsed.workspace,
						app: parsed.app,
						preview: parsed.preview,
						page: homePage,
						filters: {},
						canonicalUrl: `${webUrl}/w/${encodeURIComponent(parsed.workspace)}/a/${encodeURIComponent(parsed.app)}/pg/${encodeURIComponent(homePage)}`,
						originalUrl: parsed.originalUrl,
					};
				} else {
					const firstNav = runtime.app.navigation[0];
					if (firstNav?.kind === 'page' && runtime.pages[firstNav.page]) {
						target = {
							kind: 'page',
							workspace: parsed.workspace,
							app: parsed.app,
							preview: parsed.preview,
							page: firstNav.page,
							filters: {},
							canonicalUrl: `${webUrl}/w/${encodeURIComponent(parsed.workspace)}/a/${encodeURIComponent(parsed.app)}/pg/${encodeURIComponent(firstNav.page)}`,
							originalUrl: parsed.originalUrl,
						};
					} else if (firstNav?.kind === 'view' && runtime.views[firstNav.view]) {
						target = {
							kind: 'view',
							workspace: parsed.workspace,
							app: parsed.app,
							preview: parsed.preview,
							view: firstNav.view,
							filters: {},
							canonicalUrl: `${webUrl}/w/${encodeURIComponent(parsed.workspace)}/a/${encodeURIComponent(parsed.app)}/v/${encodeURIComponent(firstNav.view)}`,
							originalUrl: parsed.originalUrl,
						};
					}
				}
			}

			// 1. Record → Slack Work Object (summary card + Flexpane + inline editing + actions)
			if (target.kind === 'record') {
				const rt = runtime.recordTypes[target.recordType];
				if (!rt) continue;
				try {
					const record = await api.getRecord(
						target.workspace,
						target.app,
						target.recordType,
						target.recordId,
						userLink?.sharableToken,
						target.preview,
					);
					workObjectEntities.push(
						compileRecordWorkObject({
							workspace: target.workspace,
							runtime,
							recordType: rt,
							record,
							canonicalUrl: target.canonicalUrl,
							appUnfurlUrl: linkItem.url,
							webUrl,
							surface: 'unfurl',
							disclosure,
							enableEmbeds: config.enableWorkObjectEmbeds,
						}),
					);
				} catch (e) {
					if (e instanceof SharableApiError && e.status === 401 && !userLink) needsAuth = true;
				}
				continue;
			}

			// 2. Dashboard / Page → Native 2026 Block Kit inline dashboard (+ fallback)
			if (target.kind === 'page') {
				const page = runtime.pages[target.page];
				if (!page) continue;
				const evaluated = await evaluateDashboard({
					api,
					workspace: target.workspace,
					runtime,
					page,
					filters: target.filters,
					token: userLink?.sharableToken,
					preview: target.preview,
				});
				const preview = { title: { type: 'plain_text', text: `${page.label} — ${runtime.app.name}`.slice(0, 150) } };
				if (config.enableWorkObjectEmbeds) {
					let slackFileId: string | undefined;
					if (config.svgToPng) {
						const svg = renderDashboardSvg(toDashboardSnapshotModel(runtime, evaluated));
						const png = await config.svgToPng(svg).catch(() => undefined);
						if (png) {
							slackFileId = await slack
								.uploadPrivateFile(inst.botToken, {
									filename: `${page.name}.png`,
									bytes: png,
									title: page.label,
								})
								.catch(() => undefined);
						}
					}
					workObjectEntities.push(
						compileDashboardWorkObject({
							workspace: target.workspace,
							runtime,
							evaluated,
							canonicalUrl: target.canonicalUrl,
							appUnfurlUrl: linkItem.url,
							surface: 'unfurl',
							previewSlackFileId: slackFileId,
							enableEmbeds: true,
						}),
					);
				} else {
					blockUnfurls[linkItem.url] = {
						preview,
						blocks: compileDashboardBlocks({
							workspace: target.workspace,
							runtime,
							evaluated,
							canonicalUrl: target.canonicalUrl,
							surface: 'message',
						}),
					};
					legacyBlockUnfurls[linkItem.url] = {
						preview,
						blocks: compileDashboardBlocks({
							workspace: target.workspace,
							runtime,
							evaluated,
							canonicalUrl: target.canonicalUrl,
							surface: 'message',
							legacyFallback: true,
						}),
					};
				}
				continue;
			}

			// 3. List View → Native `data_table` or `carousel` honoring exact URL filters/tab/sort/search
			if (target.kind === 'view') {
				const rv = runtime.views[target.view];
				const title = rv ? `${rv.view.label} — ${runtime.app.name}` : runtime.app.name;
				const preview = { title: { type: 'plain_text', text: title.slice(0, 150) } };
				blockUnfurls[linkItem.url] = {
					preview,
					blocks: await compileListViewBlocks({
						api,
						workspace: target.workspace,
						runtime,
						viewName: target.view,
						urlState: target,
						canonicalUrl: target.canonicalUrl,
						webUrl,
						token: userLink?.sharableToken,
						preview: target.preview,
					}),
				};
				legacyBlockUnfurls[linkItem.url] = {
					preview,
					blocks: await compileListViewBlocks({
						api,
						workspace: target.workspace,
						runtime,
						viewName: target.view,
						urlState: target,
						canonicalUrl: target.canonicalUrl,
						webUrl,
						token: userLink?.sharableToken,
						preview: target.preview,
						legacyFallback: true,
					}),
				};
				continue;
			}

			// 4. Form → Actionable card opening native Slack Modal
			if (target.kind === 'form') {
				const rt = runtime.recordTypes[target.recordType];
				if (!rt) continue;
				const title = `${target.mode === 'edit' ? 'Edit' : 'New'} ${rt.label} — ${runtime.app.name}`;
				blockUnfurls[linkItem.url] = {
					preview: { title: { type: 'plain_text', text: title.slice(0, 150) } },
					blocks: compileFormUnfurlBlocks({
						workspace: target.workspace,
						runtime,
						recordType: rt,
						mode: target.mode,
						recordId: target.recordId,
						canonicalUrl: target.canonicalUrl,
					}),
				};
				continue;
			}

			// 5. Proposal Confirmation (`/confirm/:id`) → Approve / Dismiss card
			if (target.kind === 'proposal' && userLink) {
				try {
					const prop = await api.getProposal(target.workspace, target.app, target.proposalId, userLink.sharableToken);
					blockUnfurls[linkItem.url] = {
						preview: { title: { type: 'plain_text', text: `Confirm change — ${runtime.app.name}` } },
						blocks: [
							{
								type: 'section',
								text: {
									type: 'mrkdwn',
									text: `*Proposed ${prop.operation}* on *${prop.recordType}* (${runtime.app.name})\n${prop.summary ?? `Status: \`${prop.status}\``}`,
								},
							},
							...(prop.status === 'pending'
								? [
										{
											type: 'actions',
											elements: [
												{
													type: 'button',
													text: { type: 'plain_text', text: 'Approve Change' },
													style: 'primary',
													action_id: 'sharable_proposal_confirm',
													value: JSON.stringify({ workspace: target.workspace, app: target.app, proposalId: prop.id }),
												},
												{
													type: 'button',
													text: { type: 'plain_text', text: 'Dismiss' },
													style: 'danger',
													action_id: 'sharable_proposal_dismiss',
													value: JSON.stringify({ workspace: target.workspace, app: target.app, proposalId: prop.id }),
												},
											],
										},
									]
								: []),
						],
					};
				} catch {
					// Ignore inaccessible proposal
				}
				continue;
			}

			// 6. Fallback app home card
			blockUnfurls[linkItem.url] = {
				preview: { title: { type: 'plain_text', text: runtime.app.name.slice(0, 150) } },
				blocks: [
					{
						type: 'section',
						text: {
							type: 'mrkdwn',
							text: `*<${target.canonicalUrl}|${runtime.app.name}>*${runtime.app.description ? `\n${runtime.app.description}` : ''}`,
						},
					},
				],
			};
		}

		// Dispatch Work Objects unfurl
		if (workObjectEntities.length > 0) {
			await slack.chatUnfurl(inst.botToken, {
				...unfurlTarget,
				metadata: { entities: workObjectEntities },
			});
		}

		// Dispatch Block Kit unfurls (with automatic graceful fallback if Slack rejects a newer block type in `chat.unfurl`)
		if (Object.keys(blockUnfurls).length > 0) {
			try {
				await slack.chatUnfurl(inst.botToken, {
					...unfurlTarget,
					unfurls: blockUnfurls,
				});
			} catch (e) {
				if (
					e instanceof SlackApiError &&
					(e.code === 'invalid_blocks' || e.code === 'cannot_parse_attachment') &&
					Object.keys(legacyBlockUnfurls).length > 0
				) {
					await slack.chatUnfurl(inst.botToken, {
						...unfurlTarget,
						unfurls: legacyBlockUnfurls,
					});
				} else {
					throw e;
				}
			}
		}

		// If nothing unfurled because the user isn't connected to Sharable yet, show an ephemeral Connect prompt.
		if (workObjectEntities.length === 0 && Object.keys(blockUnfurls).length === 0 && needsAuth) {
			await slack.chatUnfurl(inst.botToken, {
				...unfurlTarget,
				user_auth_required: true,
				user_auth_url: connectUrlFor(teamId, event.user, { enterpriseId }),
				user_auth_message: 'Connect your Sharable account to preview links from your apps inside Slack.',
			});
		}
	}

	async function handleEntityDetailsRequested(
		teamId: string,
		enterpriseId: string | undefined,
		event: {
			user: string;
			trigger_id: string;
			external_ref?: { id: string; type?: string };
			entity_url?: string;
			app_unfurl_url?: string;
		},
	): Promise<void> {
		const inst = await getInstall(teamId, enterpriseId);
		if (!inst) return;

		const ref = decodeExternalRef(event.external_ref);
		const parsedUrl =
			event.app_unfurl_url || event.entity_url
				? await parseSharableUrl(event.app_unfurl_url ?? event.entity_url ?? '', {
						webUrl,
						resolveSite: (host) => api.resolveSite(host),
					})
				: undefined;

		const workspace = ref?.workspace ?? parsedUrl?.workspace;
		const appSlug = ref?.app ?? parsedUrl?.app;
		if (!workspace || !appSlug) return;

		const viewer = await resolveTokenForUser(teamId, event.user);
		let runtime: SharableAppRuntime;
		try {
			runtime = await api.getRuntime(workspace, appSlug, viewer?.sharableToken);
		} catch (e) {
			if (e instanceof SharableApiError) {
				if (!viewer) {
					await slack.entityPresentDetails(inst.botToken, {
						trigger_id: event.trigger_id,
						user_auth_required: true,
						user_auth_url: connectUrlFor(teamId, event.user, { enterpriseId }),
					});
					return;
				}
				const path = event.entity_url ? new URL(event.entity_url).pathname : `/w/${workspace}/a/${appSlug}`;
				await slack.entityPresentDetails(inst.botToken, {
					trigger_id: event.trigger_id,
					error: buildRequestAccessError({
						workspace,
						app: appSlug,
						path,
						from: parsedUrl?.from,
					}),
				});
				return;
			}
			throw e;
		}

		// Record Flexpane (with all visible DetailView fields, `entity_ref`, inline editing, and actions!)
		const rtName =
			ref?.kind === 'record' ? ref.recordType : parsedUrl?.kind === 'record' ? parsedUrl.recordType : undefined;
		const recordId =
			ref?.kind === 'record' ? ref.recordId : parsedUrl?.kind === 'record' ? parsedUrl.recordId : undefined;
		if (rtName && recordId) {
			const rt = runtime.recordTypes[rtName];
			if (!rt) return;
			try {
				const record = await api.getRecord(workspace, appSlug, rtName, recordId, viewer?.sharableToken);
				const canonicalUrl = `${webUrl}/w/${encodeURIComponent(workspace)}/a/${encodeURIComponent(appSlug)}/r/${encodeURIComponent(rtName)}/${encodeURIComponent(recordId)}`;
				const embedToken = config.enableWorkObjectEmbeds
					? signToken(
							{ kind: 'embed', teamId, userId: event.user, workspace, app: appSlug, path: `/r/${rtName}/${recordId}` },
							secret,
							600,
						)
					: undefined;
				const { app_unfurl_url: _drop, ...entity } = compileRecordWorkObject({
					workspace,
					runtime,
					recordType: rt,
					record,
					canonicalUrl,
					webUrl,
					surface: 'flexpane',
					enableEmbeds: config.enableWorkObjectEmbeds,
					...(embedToken
						? {
								embedPreviewUrl: `${webUrl}/w/${workspace}/a/${appSlug}/r/${rtName}/${recordId}?slack_embed=${embedToken}`,
							}
						: {}),
				});
				await slack.entityPresentDetails(inst.botToken, {
					trigger_id: event.trigger_id,
					metadata: entity,
				});
			} catch (e) {
				if (e instanceof SharableApiError) {
					if (!viewer) {
						await slack.entityPresentDetails(inst.botToken, {
							trigger_id: event.trigger_id,
							user_auth_required: true,
							user_auth_url: connectUrlFor(teamId, event.user, { enterpriseId }),
						});
						return;
					}
					await slack.entityPresentDetails(inst.botToken, {
						trigger_id: event.trigger_id,
						error: buildRequestAccessError({
							workspace,
							app: appSlug,
							path: `/r/${rtName}/${recordId}`,
							from: parsedUrl?.from,
							appLabel: runtime.app.name,
						}),
					});
				}
			}
			return;
		}

		// Dashboard / Page Flexpane
		const pageName = ref?.kind === 'page' ? ref.page : parsedUrl?.kind === 'page' ? parsedUrl.page : undefined;
		if (pageName && runtime.pages[pageName]) {
			const page = runtime.pages[pageName];
			const filters = parsedUrl?.kind === 'page' ? parsedUrl.filters : {};
			const evaluated = await evaluateDashboard({
				api,
				workspace,
				runtime,
				page,
				filters,
				token: viewer?.sharableToken,
			});
			const canonicalUrl = `${webUrl}/w/${encodeURIComponent(workspace)}/a/${encodeURIComponent(appSlug)}/pg/${encodeURIComponent(pageName)}`;
			const embedToken = config.enableWorkObjectEmbeds
				? signToken(
						{ kind: 'embed', teamId, userId: event.user, workspace, app: appSlug, path: `/pg/${pageName}` },
						secret,
						600,
					)
				: undefined;
			const { app_unfurl_url: _drop, ...entity } = compileDashboardWorkObject({
				workspace,
				runtime,
				evaluated,
				canonicalUrl,
				surface: 'flexpane',
				enableEmbeds: config.enableWorkObjectEmbeds,
				...(embedToken
					? { embedPreviewUrl: `${webUrl}/w/${workspace}/a/${appSlug}/pg/${pageName}?slack_embed=${embedToken}` }
					: {}),
			});
			await slack.entityPresentDetails(inst.botToken, {
				trigger_id: event.trigger_id,
				metadata: entity,
			});
		}
	}

	app.post('/events', async (c) => {
		const rawBody = await c.req.text();
		if (
			!verifySlackSignature({
				signingSecret: config.signingSecret,
				timestamp: c.req.header('x-slack-request-timestamp'),
				signature: c.req.header('x-slack-signature'),
				rawBody,
			})
		) {
			return c.json({ error: 'Invalid Slack signature.' }, 401);
		}
		const payload = JSON.parse(rawBody) as Record<string, unknown>;
		if (payload.type === 'url_verification') {
			return c.json({ challenge: payload.challenge });
		}
		if (payload.type !== 'event_callback') return c.json({ ok: true });

		const teamId = String(payload.team_id ?? '');
		const enterpriseId = typeof payload.enterprise_id === 'string' ? payload.enterprise_id : undefined;
		const event = (payload.event ?? {}) as Record<string, unknown>;
		const eventType = String(event.type ?? '');

		// Events with single-use 3-second `trigger_id`s run inline before returning 200
		if (eventType === 'entity_details_requested') {
			await handleEntityDetailsRequested(teamId, enterpriseId, event as never);
			return c.json({ ok: true });
		}

		if (eventType === 'user_connection' && event.subtype === 'connect') {
			const inst = await getInstall(teamId, enterpriseId);
			if (inst && typeof event.trigger_id === 'string' && typeof event.user === 'string') {
				const provider = await buildProvider(teamId, event.user, enterpriseId);
				await slack.requestUserAuth(inst.botToken, {
					trigger_id: event.trigger_id,
					primary_provider: provider,
				});
			}
			return c.json({ ok: true });
		}

		if (eventType === 'user_connection_status_requested') {
			runBg(async () => {
				const inst = await getInstall(teamId, enterpriseId);
				if (!inst || typeof event.user !== 'string') return;
				const link = await resolveTokenForUser(teamId, event.user);
				await slack.updateUserConnectionStatus(inst.botToken, event.user, link ? 'connected' : 'disconnected');
			});
			return c.json({ ok: true });
		}

		if (eventType === 'link_shared') {
			runBg(() => handleLinkShared(teamId, enterpriseId, event as never));
			return c.json({ ok: true });
		}

		if (eventType === 'app_home_opened' && event.tab === 'home') {
			runBg(async () => {
				const inst = await getInstall(teamId, enterpriseId);
				if (!inst || typeof event.user !== 'string') return;
				const link = await resolveTokenForUser(teamId, event.user);
				const view = await buildAppHomeView({
					api,
					userLink: link,
					connectUrl: connectUrlFor(teamId, event.user, { enterpriseId }),
					webUrl,
				});
				await slack.viewsPublish(inst.botToken, event.user, view);
			});
			return c.json({ ok: true });
		}

		if (eventType === 'app_uninstalled') {
			runBg(async () => {
				await store.deleteInstallation({ teamId, enterpriseId });
				if (teamId) await store.deleteUserLinksForTeam(teamId);
			});
			return c.json({ ok: true });
		}

		if (eventType === 'tokens_revoked') {
			const tokens = (event.tokens ?? {}) as { oauth?: unknown; bot?: unknown };
			const revokedBots = Array.isArray(tokens.bot) ? tokens.bot.filter((x): x is string => typeof x === 'string') : [];
			const revokedUsers = Array.isArray(tokens.oauth)
				? tokens.oauth.filter((x): x is string => typeof x === 'string')
				: [];
			runBg(async () => {
				if (revokedBots.length > 0) {
					await store.deleteInstallation({ teamId, enterpriseId });
				}
				if (teamId) {
					for (const uid of revokedUsers) await store.deleteUserLink(teamId, uid);
				}
			});
			return c.json({ ok: true });
		}

		return c.json({ ok: true });
	});

	// -----------------------------------------------------------------------------------------------
	// 6. Slack Interactivity (`POST /interactions`)
	// -----------------------------------------------------------------------------------------------

	app.post('/interactions', async (c) => {
		const rawBody = await c.req.text();
		if (
			!verifySlackSignature({
				signingSecret: config.signingSecret,
				timestamp: c.req.header('x-slack-request-timestamp'),
				signature: c.req.header('x-slack-signature'),
				rawBody,
			})
		) {
			return c.json({ error: 'Invalid Slack signature.' }, 401);
		}
		const form = new URLSearchParams(rawBody);
		const payloadStr = form.get('payload');
		if (!payloadStr) return c.json({ error: 'Missing payload.' }, 400);
		const payload = JSON.parse(payloadStr) as Record<string, unknown>;

		const team = (payload.team ?? {}) as { id?: string; enterprise_id?: string };
		const enterprise = (payload.enterprise ?? {}) as { id?: string };
		const teamId = String(team.id ?? enterprise.id ?? '');
		const enterpriseId = enterprise.id ?? team.enterprise_id;
		const user = (payload.user ?? {}) as { id: string };
		const inst = await getInstall(teamId, enterpriseId);
		if (!inst) return c.json({ ok: true });

		// A. View Submissions (Work Object inline editing, Form Modals, Dashboard Filters, Action Inputs)
		if (payload.type === 'view_submission') {
			const view = (payload.view ?? {}) as Record<string, unknown>;
			const stateValues = ((view.state as { values?: Record<string, Record<string, Record<string, unknown>>> })
				?.values ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
			const viewer = await resolveTokenForUser(teamId, user.id);

			// A1. Work Object Inline Edit (`view.type === 'entity_detail'`)
			if (view.type === 'entity_detail' || view.callback_id === 'work-object-edit') {
				if (!viewer) {
					return c.json({ response_action: 'errors', errors: { title: 'Connect your Sharable account to edit.' } });
				}
				const ref = decodeExternalRef(view.external_ref as { id: string; type?: string } | undefined);
				if (ref?.kind !== 'record') return c.json({});
				const runtime = await api.getRuntime(ref.workspace, ref.app, viewer.sharableToken);
				const rt = runtime.recordTypes[ref.recordType];
				if (!rt) return c.json({});
				const patch = extractWorkObjectEdits(rt, stateValues);
				try {
					const updated = await api.updateRecord(
						ref.workspace,
						ref.app,
						ref.recordType,
						ref.recordId,
						patch,
						viewer.sharableToken,
					);
					const canonicalUrl = `${webUrl}/w/${encodeURIComponent(ref.workspace)}/a/${encodeURIComponent(ref.app)}/r/${encodeURIComponent(ref.recordType)}/${encodeURIComponent(ref.recordId)}`;
					const { app_unfurl_url: _drop, ...entity } = compileRecordWorkObject({
						workspace: ref.workspace,
						runtime,
						recordType: rt,
						record: updated,
						canonicalUrl,
						webUrl,
						surface: 'flexpane',
						enableEmbeds: config.enableWorkObjectEmbeds,
					});
					if (typeof payload.trigger_id === 'string') {
						await slack.entityPresentDetails(inst.botToken, {
							trigger_id: payload.trigger_id,
							metadata: entity,
						});
					}
					return c.json({});
				} catch (e) {
					if (e instanceof SharableApiError && e.status === 422) {
						const firstField = Object.keys(stateValues)[0] ?? 'title';
						return c.json({
							response_action: 'errors',
							errors: mapValidationErrorsToSlack(e.errors, firstField, e.detail ?? e.message),
						});
					}
					if (typeof payload.trigger_id === 'string') {
						await slack
							.entityPresentDetails(inst.botToken, {
								trigger_id: payload.trigger_id,
								error: {
									status: 'edit_error',
									custom_message: e instanceof Error ? e.message : 'Could not save changes.',
								},
							})
							.catch(() => {});
					}
					return c.json({});
				}
			}

			// A2. Sharable Form Modal Submit (Create / Edit / Multi-step Next)
			if (view.callback_id === 'sharable_form_submit') {
				if (!viewer) {
					return c.json({
						response_action: 'errors',
						errors: { [Object.keys(stateValues)[0] ?? 'field']: 'Connect your Sharable account first.' },
					});
				}
				const meta = JSON.parse(String(view.private_metadata ?? '{}')) as FormModalMeta;
				const runtime = await api.getRuntime(meta.workspace, meta.app, viewer.sharableToken);
				const rt = runtime.recordTypes[meta.recordType];
				if (!rt) return c.json({});
				const stepValues = extractFormModalValues(rt, stateValues);
				const combined = { ...(meta.accumulated ?? {}), ...stepValues };

				// Multi-step progression via `response_action: 'update'`
				if (meta.totalSteps && meta.step !== undefined && meta.step < meta.totalSteps - 1) {
					const formEntry = Object.values(runtime.views).find(
						(v) => v.view.kind === 'form' && v.view.recordType === rt.name,
					);
					const nextView = compileFormModal({
						workspace: meta.workspace,
						runtime,
						recordType: rt,
						mode: meta.mode,
						formView: formEntry?.view.kind === 'form' ? (formEntry.view as FormViewDef) : undefined,
						step: meta.step + 1,
						accumulated: combined,
						channelId: meta.channelId,
						threadTs: meta.threadTs,
					});
					return c.json({ response_action: 'update', view: nextView });
				}

				try {
					const saved =
						meta.mode === 'edit' && meta.recordId
							? await api.updateRecord(
									meta.workspace,
									meta.app,
									meta.recordType,
									meta.recordId,
									combined,
									viewer.sharableToken,
								)
							: await api.createRecord(meta.workspace, meta.app, meta.recordType, combined, viewer.sharableToken);

					// Post the created/updated Work Object back into the originating channel/thread!
					if (meta.channelId) {
						const canonicalUrl = `${webUrl}/w/${encodeURIComponent(meta.workspace)}/a/${encodeURIComponent(meta.app)}/r/${encodeURIComponent(meta.recordType)}/${encodeURIComponent(saved.id)}`;
						const title = resolveRecordTitle(rt, saved, runtime);
						const entity = compileRecordWorkObject({
							workspace: meta.workspace,
							runtime,
							recordType: rt,
							record: saved,
							canonicalUrl,
							webUrl,
							surface: 'unfurl',
							enableEmbeds: config.enableWorkObjectEmbeds,
						});
						runBg(async () => {
							await slack.chatPostMessage(inst.botToken, {
								channel: meta.channelId as string,
								...(meta.threadTs ? { thread_ts: meta.threadTs } : {}),
								text: `${meta.mode === 'edit' ? 'Updated' : 'Created'} ${rt.label}: ${title}`,
								metadata: { entities: [entity] },
							});
						});
					}
					return c.json({});
				} catch (e) {
					if (e instanceof SharableApiError && (e.status === 422 || e.status === 400)) {
						const firstField = Object.keys(stateValues)[0] ?? rt.fields[0]?.name ?? 'field';
						return c.json({
							response_action: 'errors',
							errors: mapValidationErrorsToSlack(e.errors, firstField, e.detail ?? e.message),
						});
					}
					return c.json({
						response_action: 'errors',
						errors: { [Object.keys(stateValues)[0] ?? 'field']: e instanceof Error ? e.message : 'Save failed.' },
					});
				}
			}

			// A3. Dashboard Filter Modal Submit
			if (view.callback_id === 'sharable_dashboard_filters') {
				const meta = JSON.parse(String(view.private_metadata ?? '{}')) as {
					workspace: string;
					app: string;
					page: string;
					channelId?: string;
					messageTs?: string;
				};
				const filters: Record<string, string> = {};
				for (const [blockId, actions] of Object.entries(stateValues)) {
					if (!blockId.startsWith('param:')) continue;
					const pName = blockId.slice(6);
					const input = Object.values(actions)[0];
					const val =
						(input?.selected_option as { value?: string } | undefined)?.value ??
						(typeof input?.value === 'string' ? input.value : undefined);
					if (val) filters[pName] = val;
				}
				runBg(async () => {
					const runtime = await api.getRuntime(meta.workspace, meta.app, viewer?.sharableToken);
					const page = runtime.pages[meta.page];
					if (!page || !meta.channelId) return;
					const evaluated = await evaluateDashboard({
						api,
						workspace: meta.workspace,
						runtime,
						page,
						filters,
						token: viewer?.sharableToken,
					});
					const qs = new URLSearchParams(Object.entries(filters).map(([k, v]) => [`f.${k}`, v])).toString();
					const canonicalUrl = `${webUrl}/w/${encodeURIComponent(meta.workspace)}/a/${encodeURIComponent(meta.app)}/pg/${encodeURIComponent(page.name)}${qs ? `?${qs}` : ''}`;
					const blocks = compileDashboardBlocks({
						workspace: meta.workspace,
						runtime,
						evaluated,
						canonicalUrl,
						surface: 'message',
					});
					await slack.chatPostEphemeral(inst.botToken, {
						channel: meta.channelId,
						user: user.id,
						text: `${page.label} (filtered)`,
						blocks,
					});
				});
				return c.json({});
			}

			// A4. Action Input Modal Submit
			if (view.callback_id === 'sharable_action_submit') {
				if (!viewer) return c.json({});
				const meta = JSON.parse(String(view.private_metadata ?? '{}')) as {
					workspace: string;
					app: string;
					recordType: string;
					recordId: string;
					action: string;
					channelId?: string;
				};
				const input: Record<string, unknown> = {};
				for (const [blockId, actions] of Object.entries(stateValues)) {
					if (!blockId.startsWith('act:')) continue;
					const key = blockId.slice(4);
					const el = Object.values(actions)[0];
					const val = (el?.selected_option as { value?: string } | undefined)?.value ?? el?.value;
					if (val !== undefined && val !== null && val !== '') input[key] = val;
				}
				runBg(async () => {
					const res = await api.runAction(
						meta.workspace,
						meta.app,
						meta.action,
						{ recordIds: [meta.recordId], input },
						viewer.sharableToken,
					);
					if (meta.channelId) {
						await slack.chatPostEphemeral(inst.botToken, {
							channel: meta.channelId,
							user: user.id,
							text:
								res.status === 'succeeded'
									? `Action *${meta.action}* completed.`
									: `Action failed: ${res.error ?? 'error'}`,
						});
					}
				});
				return c.json({});
			}

			return c.json({});
		}

		// B. Block Actions (buttons inside Work Objects, Dashboards, List tables, Proposals, Standardized Auth, App Home)
		if (payload.type === 'block_actions') {
			const actions = (payload.actions ?? []) as { action_id: string; value?: string }[];
			const action = actions[0];
			if (!action) return c.json({ ok: true });
			const triggerId = typeof payload.trigger_id === 'string' ? payload.trigger_id : undefined;
			const channel = (payload.channel ?? {}) as { id?: string };
			const container = (payload.container ?? {}) as {
				type?: string;
				channel_id?: string;
				message_ts?: string;
				thread_ts?: string;
				is_app_unfurl?: boolean;
				app_unfurl_url?: string;
			};
			const channelId = channel.id ?? container.channel_id;
			const viewer = await resolveTokenForUser(teamId, user.id);

			// B1. Standardized Auth Connect / Disconnect
			if (action.action_id === 'auth_provider_connect') return c.json({ ok: true });
			if (action.action_id === 'auth_provider_disconnect') {
				await store.deleteUserLink(teamId, user.id);
				const provider = await buildProvider(teamId, user.id, enterpriseId);
				await slack.requestUserAuth(inst.botToken, { user_id: user.id, primary_provider: provider }).catch(() => {});
				await slack.updateUserConnectionStatus(inst.botToken, user.id, 'disconnected').catch(() => {});
				const home = await buildAppHomeView({
					api,
					userLink: undefined,
					connectUrl: connectUrlFor(teamId, user.id, { enterpriseId }),
					webUrl,
				});
				await slack.viewsPublish(inst.botToken, user.id, home).catch(() => {});
				return c.json({ ok: true });
			}

			// B2. In-Slack Request Access (`custom_partial_view` action button)
			if (action.action_id === 'sharable_request_access' && action.value) {
				const data = JSON.parse(action.value) as { workspace: string; app: string; path: string; from?: string };
				if (viewer) {
					await api
						.requestAccess(data.workspace, data.app, { path: data.path, from: data.from }, viewer.sharableToken)
						.catch(() => {});
					if (triggerId) {
						await slack.entityPresentDetails(inst.botToken, {
							trigger_id: triggerId,
							error: buildRequestAccessError({ ...data, requested: true }),
						});
					}
				}
				return c.json({ ok: true });
			}

			// B3. Open Form Modal (Create or Edit record)
			if (action.action_id === 'sharable_open_form_modal' && action.value && triggerId) {
				const data = JSON.parse(action.value) as {
					workspace: string;
					app: string;
					recordType: string;
					mode: 'create' | 'edit';
					recordId?: string;
				};
				if (!viewer) {
					await slack.viewsOpen(inst.botToken, triggerId, {
						type: 'modal',
						title: { type: 'plain_text', text: 'Connect Sharable' },
						close: { type: 'plain_text', text: 'Close' },
						blocks: [
							{
								type: 'auth_provider',
								...(await buildProvider(teamId, user.id, enterpriseId)),
							},
						],
					});
					return c.json({ ok: true });
				}
				const runtime = await api.getRuntime(data.workspace, data.app, viewer.sharableToken);
				const rt = runtime.recordTypes[data.recordType];
				if (!rt) return c.json({ ok: true });
				const record =
					data.mode === 'edit' && data.recordId
						? await api.getRecord(data.workspace, data.app, data.recordType, data.recordId, viewer.sharableToken)
						: undefined;
				const formEntry = Object.values(runtime.views).find(
					(v) =>
						v.view.kind === 'form' &&
						v.view.recordType === rt.name &&
						(v.view.mode === 'both' || v.view.mode === data.mode),
				);
				const modal = compileFormModal({
					workspace: data.workspace,
					runtime,
					recordType: rt,
					mode: data.mode,
					record,
					formView: formEntry?.view.kind === 'form' ? (formEntry.view as FormViewDef) : undefined,
					channelId,
					threadTs: container.thread_ts ?? container.message_ts,
				});
				await slack.viewsOpen(inst.botToken, triggerId, modal);
				return c.json({ ok: true });
			}

			// B4. Inspect Record (from `data_table` `action_cell` or `carousel` card) → open Work Object Flexpane!
			if (action.action_id === 'sharable_inspect_record' && action.value && triggerId) {
				const data = JSON.parse(action.value) as {
					workspace: string;
					app: string;
					recordType: string;
					recordId: string;
				};
				await handleEntityDetailsRequested(teamId, enterpriseId, {
					user: user.id,
					trigger_id: triggerId,
					external_ref: {
						id: `rec:${data.workspace}:${data.app}:${data.recordType}:${data.recordId}`,
						type: data.recordType,
					},
				});
				return c.json({ ok: true });
			}

			// B5. Execute Custom Record Action (`sharable_action:<name>`)
			if (action.action_id.startsWith('sharable_action:') && action.value) {
				const data = JSON.parse(action.value) as {
					workspace: string;
					app: string;
					recordType: string;
					recordId: string;
					action: string;
				};
				if (!viewer) {
					if (triggerId) {
						await slack.entityPresentDetails(inst.botToken, {
							trigger_id: triggerId,
							user_auth_required: true,
							user_auth_url: connectUrlFor(teamId, user.id, { enterpriseId }),
						});
					}
					return c.json({ ok: true });
				}
				const runtime = await api.getRuntime(data.workspace, data.app, viewer.sharableToken);
				const actDef = runtime.actions?.find((a) => a.name === data.action);
				if (actDef && actDef.inputs.length > 0 && triggerId) {
					await slack.viewsOpen(
						inst.botToken,
						triggerId,
						buildActionInputModal({ ...data, action: actDef, channelId, messageTs: container.message_ts }),
					);
					return c.json({ ok: true });
				}
				const result = await api.runAction(
					data.workspace,
					data.app,
					data.action,
					{ recordIds: [data.recordId], input: {} },
					viewer.sharableToken,
				);
				// Refresh Flexpane or unfurl immediately after action completes
				const rt = runtime.recordTypes[data.recordType];
				if (rt) {
					const refreshed = await api.getRecord(
						data.workspace,
						data.app,
						data.recordType,
						data.recordId,
						viewer.sharableToken,
					);
					const canonicalUrl = `${webUrl}/w/${encodeURIComponent(data.workspace)}/a/${encodeURIComponent(data.app)}/r/${encodeURIComponent(data.recordType)}/${encodeURIComponent(data.recordId)}`;
					if (container.type === 'entity_detail' && triggerId) {
						const { app_unfurl_url: _drop, ...entity } = compileRecordWorkObject({
							workspace: data.workspace,
							runtime,
							recordType: rt,
							record: refreshed,
							canonicalUrl,
							webUrl,
							surface: 'flexpane',
							enableEmbeds: config.enableWorkObjectEmbeds,
						});
						await slack.entityPresentDetails(inst.botToken, { trigger_id: triggerId, metadata: entity });
					} else if (channelId) {
						await slack.chatPostEphemeral(inst.botToken, {
							channel: channelId,
							user: user.id,
							text:
								result.status === 'succeeded'
									? `:white_check_mark: Ran *${actDef?.label ?? data.action}* on *${resolveRecordTitle(rt, refreshed, runtime)}*.`
									: `:warning: Action failed: ${result.error ?? 'error'}`,
						});
					}
				}
				return c.json({ ok: true });
			}

			// B6. Dashboard Refresh & Filter Modal & Pin to Channel
			if (action.action_id === 'sharable_refresh_dashboard' && action.value) {
				const data = JSON.parse(action.value) as {
					workspace: string;
					app: string;
					page: string;
					filters: Record<string, string>;
				};
				runBg(async () => {
					const runtime = await api.getRuntime(data.workspace, data.app, viewer?.sharableToken);
					const page = runtime.pages[data.page];
					if (!page) return;
					const evaluated = await evaluateDashboard({
						api,
						workspace: data.workspace,
						runtime,
						page,
						filters: data.filters ?? {},
						token: viewer?.sharableToken,
					});
					const canonicalUrl = `${webUrl}/w/${encodeURIComponent(data.workspace)}/a/${encodeURIComponent(data.app)}/pg/${encodeURIComponent(page.name)}`;
					const blocks = compileDashboardBlocks({
						workspace: data.workspace,
						runtime,
						evaluated,
						canonicalUrl,
						surface: 'message',
					});
					if (container.is_app_unfurl && channelId && container.message_ts && container.app_unfurl_url) {
						await slack.chatUnfurl(inst.botToken, {
							channel: channelId,
							ts: container.message_ts,
							unfurls: { [container.app_unfurl_url]: { blocks } },
						});
					} else if (channelId && container.message_ts) {
						await slack.chatUpdate(inst.botToken, {
							channel: channelId,
							ts: container.message_ts,
							text: `${page.label} (refreshed)`,
							blocks,
						});
					}
				});
				return c.json({ ok: true });
			}

			if (action.action_id === 'sharable_open_dashboard_filters' && action.value && triggerId) {
				const data = JSON.parse(action.value) as {
					workspace: string;
					app: string;
					page: string;
					filters: Record<string, string>;
				};
				const runtime = await api.getRuntime(data.workspace, data.app, viewer?.sharableToken);
				const page = runtime.pages[data.page];
				if (page) {
					await slack.viewsOpen(
						inst.botToken,
						triggerId,
						buildDashboardFilterModal({
							workspace: data.workspace,
							app: data.app,
							page,
							currentFilters: data.filters ?? {},
							channelId,
							messageTs: container.message_ts,
						}),
					);
				}
				return c.json({ ok: true });
			}

			if (action.action_id === 'sharable_pin_dashboard' && action.value && channelId) {
				const data = JSON.parse(action.value) as {
					workspace: string;
					app: string;
					page: string;
					title: string;
					url: string;
				};
				runBg(async () => {
					const bm = await slack.addBookmark(inst.botToken, channelId, data.title, data.url).catch(() => undefined);
					await store.savePin({
						slackTeamId: teamId,
						channelId,
						url: data.url,
						workspace: data.workspace,
						app: data.app,
						title: data.title,
						...(bm?.bookmark?.id ? { bookmarkId: bm.bookmark.id } : {}),
						pinnedBy: user.id,
						pinnedAt: new Date().toISOString(),
					});
					await slack.chatPostEphemeral(inst.botToken, {
						channel: channelId,
						user: user.id,
						text: `:pushpin: Pinned *${data.title}* to this channel's bookmarks.`,
					});
				});
				return c.json({ ok: true });
			}

			// B7. Proposal Approve / Dismiss
			if (
				(action.action_id === 'sharable_proposal_confirm' || action.action_id === 'sharable_proposal_dismiss') &&
				action.value &&
				viewer
			) {
				const data = JSON.parse(action.value) as { workspace: string; app: string; proposalId: string };
				if (action.action_id === 'sharable_proposal_confirm') {
					await api.confirmProposal(data.workspace, data.app, data.proposalId, viewer.sharableToken);
				} else {
					await api.dismissProposal(data.workspace, data.app, data.proposalId, viewer.sharableToken);
				}
				if (channelId) {
					await slack.chatPostEphemeral(inst.botToken, {
						channel: channelId,
						user: user.id,
						text:
							action.action_id === 'sharable_proposal_confirm'
								? ':white_check_mark: Change approved and saved in Sharable.'
								: ':x: Proposed change dismissed.',
					});
				}
				return c.json({ ok: true });
			}

			// B8. App Home Dashboard Preview
			if (action.action_id === 'sharable_home_preview_app' && action.value) {
				const data = JSON.parse(action.value) as { workspace: string; app: string };
				runBg(async () => {
					const home = await buildAppHomeView({
						api,
						userLink: viewer,
						connectUrl: connectUrlFor(teamId, user.id, { enterpriseId }),
						webUrl,
						selectedDashboard: data,
					});
					await slack.viewsPublish(inst.botToken, user.id, home);
				});
				return c.json({ ok: true });
			}

			return c.json({ ok: true });
		}

		return c.json({ ok: true });
	});

	// -----------------------------------------------------------------------------------------------
	// 7. Dynamic External Select Options (`POST /options` — `block_suggestions`)
	// -----------------------------------------------------------------------------------------------

	app.post('/options', async (c) => {
		const rawBody = await c.req.text();
		if (
			!verifySlackSignature({
				signingSecret: config.signingSecret,
				timestamp: c.req.header('x-slack-request-timestamp'),
				signature: c.req.header('x-slack-signature'),
				rawBody,
			})
		) {
			return c.json({ error: 'Invalid Slack signature.' }, 401);
		}
		const form = new URLSearchParams(rawBody);
		const payloadStr = form.get('payload');
		if (!payloadStr) return c.json({ options: [] });
		const payload = JSON.parse(payloadStr) as {
			team?: { id?: string };
			user?: { id?: string };
			action_id?: string;
			block_id?: string;
			value?: string;
			view?: { external_ref?: { id: string; type?: string }; private_metadata?: string };
		};
		const teamId = payload.team?.id ?? '';
		const userId = payload.user?.id ?? '';
		const viewer = await resolveTokenForUser(teamId, userId);
		if (!viewer) return c.json({ options: [] });

		// Determine workspace, app, and target recordType either from Work Object `external_ref` or modal `private_metadata`
		let workspace: string | undefined;
		let appSlug: string | undefined;
		let targetRt: string | undefined;

		if (payload.action_id?.startsWith('ref:')) {
			const parts = payload.action_id.split(':');
			targetRt = parts[1];
			if (payload.view?.private_metadata) {
				const meta = JSON.parse(payload.view.private_metadata) as { workspace?: string; app?: string };
				workspace = meta.workspace;
				appSlug = meta.app;
			}
		} else {
			const ref = decodeExternalRef(payload.view?.external_ref);
			if (ref?.kind === 'record') {
				workspace = ref.workspace;
				appSlug = ref.app;
				const runtime = await api.getRuntime(workspace, appSlug, viewer.sharableToken);
				const rt = runtime.recordTypes[ref.recordType];
				const field = rt?.fields.find((f) => f.name === payload.block_id);
				targetRt = field?.reference?.targets[0];
			}
		}

		if (!workspace || !appSlug || !targetRt || targetRt === '@member') return c.json({ options: [] });

		try {
			const runtime = await api.getRuntime(workspace, appSlug, viewer.sharableToken);
			const rt = runtime.recordTypes[targetRt];
			if (!rt) return c.json({ options: [] });
			const page = await api.listRecords(
				workspace,
				appSlug,
				targetRt,
				{ search: payload.value || undefined, limit: 25 },
				viewer.sharableToken,
			);
			return c.json({
				options: page.items.map((rec) => ({
					text: { type: 'plain_text', text: resolveRecordTitle(rt, rec, runtime).slice(0, 75) },
					value: rec.id,
				})),
			});
		} catch {
			return c.json({ options: [] });
		}
	});

	// -----------------------------------------------------------------------------------------------
	// 8. Slackbot MCP Client Endpoint (`POST /mcp`)
	// -----------------------------------------------------------------------------------------------

	app.post('/mcp', async (c) => {
		const rawBody = await c.req.text();
		if (
			!verifySlackSignature({
				signingSecret: config.signingSecret,
				timestamp: c.req.header('x-slack-request-timestamp'),
				signature: c.req.header('x-slack-signature'),
				rawBody,
			})
		) {
			return c.json({ jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Slack signature.' }, id: null }, 401);
		}
		const body = JSON.parse(rawBody);
		const result = await handleSlackMcpRequest({
			body,
			api,
			store,
			webUrl,
			connectUrlFor: (tId, uId) => connectUrlFor(tId, uId),
		});
		return c.json(result);
	});

	return app;
}
