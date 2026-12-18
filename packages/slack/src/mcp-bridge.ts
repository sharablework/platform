/**
 * Slackbot MCP Client Streamable HTTP bridge (`/mcp`).
 *
 * Implements Slack's 2026 Slackbot MCP Client protocol (`slack_identity_auth` + `io.slack/block-kit` rich responses):
 * 1. Verifies `X-Slack-Signature` on incoming JSON-RPC requests.
 * 2. Extracts caller identity from `params._meta.slack` (`user_id`, `team_id`, `enterprise_id`).
 * 3. Resolves the user's Sharable bearer token from `SlackStore`.
 * 4. Exposes workspace-level discovery + dashboard/record tools AND delegates per-app tools directly to
 *    Sharable's existing App MCP endpoint (`POST /mcp/w/:ws/apps/:app`), enriching responses with native
 *    Slack Block Kit (`_meta.slack.blocks`, including `data_visualization` and `data_table`)!
 */
import { compileDashboardBlocks, evaluateDashboard } from './dashboards.ts';
import type { SharableApiClient } from './sharable-client.ts';
import type { SlackStore } from './store.ts';
import type { SlackBlock } from './types.ts';

interface JsonRpcRequest {
	jsonrpc: '2.0';
	id?: string | number | null;
	method: string;
	params?: Record<string, unknown>;
}

const SLACK_MCP_TOOLS = [
	{
		name: 'list_sharable_apps',
		title: 'List Sharable Apps',
		description: 'List the Sharable workspaces and published apps the current user can access.',
		inputSchema: { type: 'object', properties: {} },
		annotations: { readOnlyHint: true },
		_meta: { slack: { supportsBlockKit: true } },
	},
	{
		name: 'show_sharable_dashboard',
		title: 'Show Sharable Dashboard',
		description: 'Render a live Sharable dashboard (KPIs, native charts, and tables) inside Slackbot.',
		inputSchema: {
			type: 'object',
			properties: {
				workspace: { type: 'string', description: 'Sharable workspace slug' },
				app: { type: 'string', description: 'Sharable app slug' },
				page: { type: 'string', description: 'Optional dashboard page name (defaults to the first dashboard)' },
				filters: {
					type: 'object',
					description: 'Optional key-value filter parameters matching PageDef.parameters',
					additionalProperties: { type: 'string' },
				},
			},
			required: ['workspace', 'app'],
		},
		annotations: { readOnlyHint: true },
		_meta: { slack: { supportsBlockKit: true } },
	},
	{
		name: 'search_sharable_records',
		title: 'Search Sharable Records',
		description: 'Search records in a Sharable app data type and return an interactive Slack data table.',
		inputSchema: {
			type: 'object',
			properties: {
				workspace: { type: 'string', description: 'Sharable workspace slug' },
				app: { type: 'string', description: 'Sharable app slug' },
				recordType: { type: 'string', description: 'Record type name' },
				query: { type: 'string', description: 'Optional search string' },
				limit: { type: 'number', description: 'Max records (default 10, max 50)' },
			},
			required: ['workspace', 'app', 'recordType'],
		},
		annotations: { readOnlyHint: true },
		_meta: { slack: { supportsBlockKit: true } },
	},
	{
		name: 'invoke_sharable_app_tool',
		title: 'Invoke Sharable App MCP Tool',
		description:
			'Call any tool on a specific Sharable app MCP server (`/mcp/w/:ws/apps/:app`), preserving all app permissions and confirmation proposals.',
		inputSchema: {
			type: 'object',
			properties: {
				workspace: { type: 'string', description: 'Sharable workspace slug' },
				app: { type: 'string', description: 'Sharable app slug' },
				toolName: {
					type: 'string',
					description: 'App MCP tool name (e.g. describe_app, get_record, list_records, run_query)',
				},
				arguments: { type: 'object', description: 'Arguments to pass to the app MCP tool' },
			},
			required: ['workspace', 'app', 'toolName'],
		},
		annotations: { readOnlyHint: false },
		_meta: { slack: { supportsBlockKit: false } },
	},
];

function rpcResult(id: string | number | null | undefined, result: unknown) {
	return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id: string | number | null | undefined, code: number, message: string) {
	return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

export async function handleSlackMcpRequest(opts: {
	body: JsonRpcRequest;
	api: SharableApiClient;
	store: SlackStore;
	webUrl: string;
	connectUrlFor: (teamId: string, userId: string) => string;
}): Promise<Record<string, unknown>> {
	const { body, api, store, webUrl, connectUrlFor } = opts;

	if (body.method === 'initialize') {
		return rpcResult(body.id, {
			protocolVersion: '2025-03-26',
			serverInfo: { name: 'sharable-slack-mcp', version: '0.1.0' },
			capabilities: {
				tools: {},
				extensions: {
					'io.slack/block-kit': { mimeTypes: ['application/vnd.slack.blocks+json'] },
				},
			},
		});
	}

	if (body.method === 'notifications/initialized') {
		return rpcResult(body.id, {});
	}

	if (body.method === 'tools/list') {
		return rpcResult(body.id, { tools: SLACK_MCP_TOOLS });
	}

	if (body.method !== 'tools/call') {
		return rpcError(body.id, -32601, `Unsupported method '${body.method}'.`);
	}

	const params = body.params ?? {};
	const name = String(params.name ?? '');
	const args = (params.arguments ?? {}) as Record<string, unknown>;
	const meta = (params._meta ?? {}) as { slack?: { user_id?: string; team_id?: string; enterprise_id?: string } };
	const slackUser = meta.slack?.user_id;
	const slackTeam = meta.slack?.team_id ?? meta.slack?.enterprise_id ?? '';

	if (!slackUser || !slackTeam) {
		return rpcResult(body.id, {
			content: [{ type: 'text', text: 'Missing Slack identity context (`_meta.slack`).' }],
			isError: true,
		});
	}

	const link = await store.getUserLink(slackTeam, slackUser);
	if (!link) {
		const url = connectUrlFor(slackTeam, slackUser);
		return rpcResult(body.id, {
			content: [
				{ type: 'text', text: `Connect your Sharable account first to use Sharable tools in Slackbot: ${url}` },
			],
			_meta: {
				slack: {
					blocks: [
						{
							type: 'section',
							text: {
								type: 'mrkdwn',
								text: 'Connect your *Sharable* account so Slackbot can access your apps with your permissions.',
							},
						},
						{
							type: 'actions',
							elements: [
								{
									type: 'button',
									text: { type: 'plain_text', text: 'Connect Sharable' },
									style: 'primary',
									url,
									action_id: 'sharable_mcp_connect',
								},
							],
						},
					],
				},
			},
		});
	}

	const base = webUrl.replace(/\/$/, '');

	try {
		if (name === 'list_sharable_apps') {
			const me = await api.me(link.sharableToken);
			const lines: string[] = [];
			const blocks: SlackBlock[] = [{ type: 'header', text: { type: 'plain_text', text: 'Your Sharable Apps' } }];
			for (const ws of me.workspaces.slice(0, 5)) {
				const apps = await api.listApps(ws.slug, link.sharableToken);
				for (const app of apps) {
					const appUrl = `${base}/w/${encodeURIComponent(ws.slug)}/a/${encodeURIComponent(app.slug)}`;
					lines.push(`- ${ws.slug}/${app.slug}: ${app.name}${app.description ? ` — ${app.description}` : ''}`);
					blocks.push({
						type: 'section',
						text: {
							type: 'mrkdwn',
							text: `*<${appUrl}|${app.name}>* (\`${ws.slug}/${app.slug}\`)${app.description ? `\n${app.description.slice(0, 140)}` : ''}`,
						},
						accessory: {
							type: 'button',
							text: { type: 'plain_text', text: 'Show Dashboard' },
							action_id: 'tool:show_sharable_dashboard',
							value: JSON.stringify({ workspace: ws.slug, app: app.slug }),
						},
					});
				}
			}
			return rpcResult(body.id, {
				content: [{ type: 'text', text: lines.length ? lines.join('\n') : 'No published Sharable apps found.' }],
				_meta: { slack: { blocks: blocks.slice(0, 50) } },
			});
		}

		if (name === 'show_sharable_dashboard') {
			const workspace = String(args.workspace ?? '');
			const app = String(args.app ?? '');
			const pageName = typeof args.page === 'string' ? args.page : undefined;
			const filters = args.filters && typeof args.filters === 'object' ? (args.filters as Record<string, string>) : {};
			const runtime = await api.getRuntime(workspace, app, link.sharableToken);
			const page =
				(pageName ? runtime.pages[pageName] : undefined) ??
				Object.values(runtime.pages).find((p) => p.kind === 'dashboard') ??
				Object.values(runtime.pages)[0];
			if (!page) {
				return rpcResult(body.id, {
					content: [{ type: 'text', text: `App '${app}' does not have a dashboard page.` }],
				});
			}
			const evaluated = await evaluateDashboard({
				api,
				workspace,
				runtime,
				page,
				filters,
				token: link.sharableToken,
			});
			const canonicalUrl = `${base}/w/${encodeURIComponent(workspace)}/a/${encodeURIComponent(app)}/pg/${encodeURIComponent(page.name)}`;
			// Note: Slackbot MCP Block Kit allowlist excludes `layout` (uses section, data_visualization, data_table, header, context, actions)
			const blocks = compileDashboardBlocks({
				workspace,
				runtime,
				evaluated,
				canonicalUrl,
				surface: 'message',
			}).flatMap((b) => (b.type === 'layout' && Array.isArray(b.fallback) ? (b.fallback as SlackBlock[]) : [b]));
			const textSummary = [
				`${page.label} (${runtime.app.name})`,
				...evaluated.metrics.map((m) => `• ${m.title}: ${m.formattedValue}${m.delta ? ` (${m.delta})` : ''}`),
			].join('\n');
			return rpcResult(body.id, {
				content: [{ type: 'text', text: textSummary }],
				_meta: { slack: { blocks: blocks.slice(0, 50) } },
			});
		}

		if (name === 'search_sharable_records') {
			const workspace = String(args.workspace ?? '');
			const app = String(args.app ?? '');
			const recordType = String(args.recordType ?? '');
			const query = typeof args.query === 'string' ? args.query : undefined;
			const limit = Math.min(50, Math.max(1, Number(args.limit ?? 10)));
			const runtime = await api.getRuntime(workspace, app, link.sharableToken);
			const rt = runtime.recordTypes[recordType];
			if (!rt) {
				return rpcResult(body.id, {
					content: [{ type: 'text', text: `Record type '${recordType}' not found in '${app}'.` }],
					isError: true,
				});
			}
			const list = await api.listRecords(
				workspace,
				app,
				recordType,
				{ search: query, limit, count: true },
				link.sharableToken,
			);
			const cols = rt.fields.slice(0, 5);
			const rows = [
				cols.map((c) => ({ type: 'raw_text', text: c.label })),
				...list.items.map((rec) =>
					cols.map((c) => {
						const v = rec[c.name];
						if ((c.type === 'number' || c.type === 'currency' || c.type === 'percent') && typeof v === 'number') {
							return { type: 'raw_number', value: v, text: String(v) };
						}
						return { type: 'raw_text', text: (v != null ? String(v) : '—').slice(0, 120) };
					}),
				),
			];
			const blocks: SlackBlock[] = [
				{
					type: 'header',
					text: { type: 'plain_text', text: `${rt.pluralLabel} (${list.total ?? list.items.length})`.slice(0, 150) },
				},
				...(list.items.length
					? [{ type: 'data_table', caption: `${runtime.app.name} — ${rt.pluralLabel}`, page_size: 5, rows }]
					: [{ type: 'section', text: { type: 'mrkdwn', text: 'No matching records found.' } }]),
			];
			return rpcResult(body.id, {
				content: [
					{
						type: 'text',
						text: `Found ${list.items.length} ${rt.pluralLabel.toLowerCase()} in ${runtime.app.name}.`,
					},
				],
				_meta: { slack: { blocks } },
			});
		}

		if (name === 'invoke_sharable_app_tool') {
			const workspace = String(args.workspace ?? '');
			const app = String(args.app ?? '');
			const toolName = String(args.toolName ?? '');
			const toolArgs = (args.arguments ?? {}) as Record<string, unknown>;
			const res = await api.callAppMcp(
				workspace,
				app,
				{ jsonrpc: '2.0', id: body.id ?? 1, method: 'tools/call', params: { name: toolName, arguments: toolArgs } },
				link.sharableToken,
			);
			const rpc = res.body as { result?: unknown; error?: { code: number; message: string } } | null;
			if (rpc?.error) return rpcError(body.id, rpc.error.code, rpc.error.message);
			return rpcResult(body.id, rpc?.result ?? { content: [{ type: 'text', text: JSON.stringify(res.body) }] });
		}

		return rpcError(body.id, -32602, `Unknown tool '${name}'.`);
	} catch (e) {
		return rpcResult(body.id, {
			content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }],
			isError: true,
		});
	}
}
