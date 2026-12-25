/**
 * Personalized Slack App Home builder.
 *
 * - For disconnected users: displays Slack's Nov 2026 `auth_provider` block so they can connect their
 *   Sharable account natively inside Slack.
 * - For connected users: fetches their workspaces & apps via Sharable's HTTP API (`GET /api/me`,
 *   `GET /api/w/:ws/apps`) and optionally renders a selected app's live dashboard right on the Home tab
 *   (taking advantage of App Home's 6 `data_visualization` block allowance!).
 */
import { compileDashboardBlocks, evaluateDashboard } from './dashboards.ts';
import type { SharableApiClient } from './sharable-client.ts';
import type { SharableAppSummary, SharableWorkspaceSummary, SlackBlock, SlackUserLink } from './types.ts';

export async function buildAppHomeView(opts: {
	api: SharableApiClient;
	userLink?: SlackUserLink;
	connectUrl: string;
	webUrl: string;
	selectedDashboard?: { workspace: string; app: string; page?: string };
}): Promise<Record<string, unknown>> {
	const { api, userLink, connectUrl, webUrl, selectedDashboard } = opts;
	const base = webUrl.replace(/\/$/, '');

	if (!userLink) {
		return {
			type: 'home',
			blocks: [
				{
					type: 'header',
					text: { type: 'plain_text', text: 'Sharable for Slack', emoji: true },
				},
				{
					type: 'section',
					text: {
						type: 'mrkdwn',
						text: 'Connect your Sharable account to preview records & live dashboards inline, edit records in the Slack side panel, fill out app forms in modals, and ask Slackbot about your apps.',
					},
				},
				{
					type: 'auth_provider',
					value: 'sharable',
					name: { type: 'plain_text', text: 'Sharable' },
					description: { type: 'plain_text', text: 'Access your Sharable workspaces, records, and dashboards.' },
					is_connected: false,
					auth_url: connectUrl,
					fallback: [
						{
							type: 'actions',
							elements: [
								{
									type: 'button',
									text: { type: 'plain_text', text: 'Connect Sharable', emoji: true },
									style: 'primary',
									url: connectUrl,
									action_id: 'auth_provider_connect',
									value: 'sharable',
								},
							],
						},
					],
				},
			],
		};
	}

	const blocks: SlackBlock[] = [
		{
			type: 'header',
			text: { type: 'plain_text', text: 'Sharable Workspace Hub', emoji: true },
		},
		{
			type: 'auth_provider',
			value: 'sharable',
			name: { type: 'plain_text', text: 'Sharable' },
			is_connected: true,
			connected_identity: { type: 'plain_text', text: userLink.sharableEmail },
			connected_context: { type: 'plain_text', text: userLink.sharableName || 'Connected' },
		},
		{ type: 'divider' },
	];

	let workspaces: SharableWorkspaceSummary[] = [];
	try {
		const me = await api.me(userLink.sharableToken);
		workspaces = me.workspaces;
	} catch {
		blocks.push({
			type: 'section',
			text: {
				type: 'mrkdwn',
				text: ':warning: Your Sharable session expired. Click *Manage connection* above to reconnect.',
			},
		});
		return { type: 'home', blocks };
	}

	if (workspaces.length === 0) {
		blocks.push({
			type: 'section',
			text: {
				type: 'mrkdwn',
				text: `You don't have any Sharable workspaces yet. <${base}|Open Sharable> to build one.`,
			},
		});
		return { type: 'home', blocks };
	}

	// Optional live dashboard preview right on App Home (supports up to 6 native `data_visualization` blocks!)
	if (selectedDashboard) {
		try {
			const runtime = await api.getRuntime(selectedDashboard.workspace, selectedDashboard.app, userLink.sharableToken);
			const page =
				(selectedDashboard.page ? runtime.pages[selectedDashboard.page] : undefined) ??
				Object.values(runtime.pages).find((p) => p.kind === 'dashboard') ??
				Object.values(runtime.pages)[0];
			if (page) {
				const evaluated = await evaluateDashboard({
					api,
					workspace: selectedDashboard.workspace,
					runtime,
					page,
					filters: {},
					token: userLink.sharableToken,
				});
				const canonicalUrl = `${base}/w/${encodeURIComponent(selectedDashboard.workspace)}/a/${encodeURIComponent(selectedDashboard.app)}/pg/${encodeURIComponent(page.name)}`;
				blocks.push(
					...compileDashboardBlocks({
						workspace: selectedDashboard.workspace,
						runtime,
						evaluated,
						canonicalUrl,
						surface: 'home',
					}),
					{ type: 'divider' },
				);
			}
		} catch {
			// Fall back to app directory below
		}
	}

	// List up to 3 workspaces and their apps
	for (const ws of workspaces.slice(0, 3)) {
		let apps: SharableAppSummary[] = [];
		try {
			apps = await api.listApps(ws.slug, userLink.sharableToken);
		} catch {
			continue;
		}
		blocks.push({
			type: 'section',
			text: { type: 'mrkdwn', text: `*${ws.name}* (\`${ws.slug}\`)` },
		});
		if (apps.length === 0) {
			blocks.push({
				type: 'context',
				elements: [{ type: 'mrkdwn', text: '_No published apps yet._' }],
			});
			continue;
		}
		for (const app of apps.slice(0, 8)) {
			const appUrl = `${base}/w/${encodeURIComponent(ws.slug)}/a/${encodeURIComponent(app.slug)}`;
			blocks.push({
				type: 'section',
				text: {
					type: 'mrkdwn',
					text: `*<${appUrl}|${app.name}>*${app.description ? `\n${app.description.slice(0, 140)}` : ''}`,
				},
				accessory: {
					type: 'button',
					text: { type: 'plain_text', text: 'Preview Dashboard', emoji: true },
					action_id: 'sharable_home_preview_app',
					value: JSON.stringify({ workspace: ws.slug, app: app.slug }),
				},
			});
		}
	}

	return { type: 'home', blocks: blocks.slice(0, 100) };
}
