/**
 * Generates a ready-to-deploy Slack App Manifest for the Sharable distributed Slack Marketplace app.
 *
 * Includes 2026 platform capabilities:
 * - Work Objects (`link_shared`, `entity_details_requested`)
 * - Standardized App Authentication (`features.user_connections`, `user_connection`, `user_connection_status_requested`)
 * - App Home (`app_home_opened`) & lifecycle cleanup (`app_uninstalled`, `tokens_revoked`)
 * - Global & Message Shortcuts (`Save to Sharable`, `Open Sharable App` with `commands` scope)
 * - Slackbot MCP Client (`mcp_servers` with `slack_identity_auth` + `mcp:connect` scope)
 */

export function slackBotScopes(enableMcp = true): string[] {
	return [
		'links:read',
		'links:write',
		'chat:write',
		'bookmarks:write',
		'commands',
		...(enableMcp ? ['mcp:connect'] : []),
	];
}

export interface SlackManifestOptions {
	/** Public base URL where `@sharablework/slack` is mounted (e.g. `https://app.sharable.work/api/slack`). */
	extensionBaseUrl: string;
	/** Up to 5 unfurl domains owned by Sharable (e.g. `['app.sharable.work']`). */
	unfurlDomains: string[];
	/** Host(s) used for Standardized Auth connect/disconnect URLs. */
	authHosts: string[];
	/** Display name of the Slack app (default `'Sharable'`). */
	appName?: string;
	/** Include Slackbot MCP Client server entry (default `true`). */
	enableMcp?: boolean;
	/** Enable Enterprise-Managed Authorization (`is_enterprise_managed_auth_supported`). */
	enterpriseManagedAuth?: boolean;
}

export function buildSlackManifest(opts: SlackManifestOptions): Record<string, unknown> {
	const base = opts.extensionBaseUrl.replace(/\/$/, '');
	const name = opts.appName ?? 'Sharable';
	const domains = opts.unfurlDomains.slice(0, 5);

	return {
		display_information: {
			name,
			description: 'Native previews, Work Objects, live dashboards, and actions for every app built on Sharable.',
			background_color: '#111827',
		},
		features: {
			app_home: {
				home_tab_enabled: true,
				messages_tab_enabled: true,
				messages_tab_read_only_enabled: false,
			},
			bot_user: {
				display_name: name,
				always_online: true,
			},
			shortcuts: [
				{
					name: 'Save to Sharable',
					type: 'message',
					callback_id: 'sharable_save_message',
					description: 'Create a record in a Sharable app from this Slack message.',
				},
				{
					name: 'Open Sharable App',
					type: 'global',
					callback_id: 'sharable_quick_create',
					description: 'Quickly create a record or view a dashboard from any Sharable app.',
				},
			],
			unfurl_domains: domains,
			rich_previews: {
				is_active: true,
				entity_types: [
					'slack#/entities/item',
					'slack#/entities/task',
					'slack#/entities/incident',
					'slack#/entities/file',
					'slack#/entities/content_item',
					'slack#/entities/calendar_event',
				],
			},
			user_connections: {
				is_enabled: true,
				auth_hosts: opts.authHosts,
			},
		},
		oauth_config: {
			redirect_urls: [`${base}/oauth/callback`],
			...(opts.enterpriseManagedAuth ? { is_enterprise_managed_auth_supported: true } : {}),
			scopes: {
				bot: slackBotScopes(opts.enableMcp !== false),
			},
		},
		settings: {
			event_subscriptions: {
				request_url: `${base}/events`,
				bot_events: [
					'link_shared',
					'entity_details_requested',
					'app_home_opened',
					'user_connection',
					'user_connection_status_requested',
					'app_uninstalled',
					'tokens_revoked',
				],
			},
			interactivity: {
				is_enabled: true,
				request_url: `${base}/interactions`,
				message_menu_options_url: `${base}/options`,
			},
			org_deploy_enabled: true,
			socket_mode_enabled: false,
			token_rotation_enabled: false,
		},
		...(opts.enableMcp !== false
			? {
					mcp_servers: {
						sharable: {
							url: `${base}/mcp`,
							auth_type: 'slack_identity_auth',
							description: 'Browse Sharable apps, render live dashboards, and search records',
						},
					},
				}
			: {}),
	};
}
