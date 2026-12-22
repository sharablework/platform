/**
 * MCP endpoints (§10.1), stateless: each request builds a server from the registry and the live version.
 *
 * - `POST /mcp/builder` and `/mcp/w/:ws/builder`: Builder MCP.
 * - `POST /mcp/w/:ws/apps/:app`: App MCP.
 *
 * Authentication (§10.7): an OAuth 2.1 access token issued to an MCP client (a JWT bound to the `<api>/mcp`
 * resource), or a Better Auth session token (`sharable login`, the web app). Without either, the endpoint answers
 * 401 with an RFC 9728 `WWW-Authenticate` challenge, which starts the client's OAuth flow.
 */

import { requireMcpAuth } from '@better-auth/mcp';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { admitted, Core } from '@sharablework/core';
import { isProblemError, ProblemError } from '@sharablework/metadata';
import type { Context, Hono } from 'hono';
import { type Auth, authUrls } from '../auth.ts';
import type { Env } from '../context.ts';
import { appInstructions, appTools } from './app.ts';
import { builderInstructions, builderTools } from './builder.ts';
import { register, type ToolContext } from './common.ts';
import { registerComponentWidget, registerWidgets } from './widgets.ts';

const VERSION = '0.2.0';

function jsonRpcError(status: number, message: string, headers: Record<string, string> = {}): Response {
	return new Response(
		JSON.stringify({ jsonrpc: '2.0', error: { code: status === 401 ? -32001 : -32000, message }, id: null }),
		{
			status,
			headers: { 'content-type': 'application/json', ...headers },
		},
	);
}

/** Is this POST the client's `initialize` request (alone or in a batch)? */
async function isInitialize(req: Request): Promise<boolean> {
	if (req.method !== 'POST') return false;
	try {
		const body = (await req.clone().json()) as unknown;
		const msgs = Array.isArray(body) ? body : [body];
		return msgs.some((m) => (m as { method?: unknown })?.method === 'initialize');
	} catch {
		return false;
	}
}

async function serve(server: McpServer, req: Request): Promise<Response> {
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
	});
	await server.connect(transport);
	try {
		return await transport.handleRequest(req);
	} finally {
		// Stateless: nothing to keep once the response is produced.
		void server.close();
	}
}

export function mountMcp(app: Hono<Env>, core: Core, auth: Auth, urls = authUrls()): void {
	const webUrl = urls.web;
	const builder = builderTools(core);

	/** Run `fn` as the signed-in person: a session token first, else a verified OAuth access token, else a challenge. */
	const asUser = async (
		c: Context,
		fn: (userId: string) => Promise<Response>,
		resource = urls.mcpResource,
		fallbackResources: string[] = [],
	): Promise<Response> => {
		const session = await auth.api.getSession({ headers: c.req.raw.headers });
		if (session?.user) return fn(session.user.id);
		const verify = (res: string) =>
			requireMcpAuth(
				auth,
				async (_req, claims) => {
					if (!claims.sub) return jsonRpcError(401, 'This token does not name a person.');
					return fn(claims.sub);
				},
				{ resource: res },
			)(c.req.raw);
		const primary = await verify(resource);
		if (primary.status !== 401 || !fallbackResources.length || !c.req.header('authorization')) return primary;
		for (const alt of fallbackResources) {
			const retry = await verify(alt);
			if (retry.status !== 401) return retry;
		}
		return primary;
	};

	const withErrors = async (_c: Context, fn: () => Promise<Response>) => {
		try {
			return await fn();
		} catch (e) {
			if (isProblemError(e)) return jsonRpcError(e.status, e.problem.detail ?? e.problem.title);
			console.error(e);
			return jsonRpcError(500, 'Something went wrong on our side.');
		}
	};

	const builderHandler =
		(resource: string, fallbackResources: string[] = []) =>
		async (c: Context) =>
			withErrors(c, () =>
				asUser(
					c,
					async (userId) => {
						let ws = c.req.param('ws');
						if (!ws) {
							const list = await core.workspaces.listForUser(userId);
							ws = list[0]?.slug;
							if (!ws) throw new ProblemError('notFound', 'You have no workspace yet.');
						}
						const makeCtx = async (slug: string): Promise<ToolContext> => {
							const principal = await core.workspaces.principalFor(userId, slug);
							return {
								principal,
								userId,
								host: c.req.header('user-agent')?.slice(0, 80),
								webUrl,
								apiUrl: urls.api,
								issueLinks: (app, paths) => core.links.issue({ ...principal, userId }, app, paths, webUrl),
								forWorkspace: makeCtx,
							};
						};
						const ctx = await makeCtx(ws);
						const server = new McpServer(
							{ name: 'sharable-builder', version: VERSION },
							{ instructions: builderInstructions() },
						);
						register(server, builder, 'builder', ctx);
						// show_preview draws the dashboard with the `page` widget (§10.8 step 5).
						registerWidgets(server);
						return serve(server, c.req.raw);
					},
					resource,
					fallbackResources,
				),
			);
	app.all('/mcp/builder', builderHandler(urls.mcpBuilderResource, [urls.mcpResource]));
	app.all('/mcp/w/:ws/builder', builderHandler(urls.mcpResource));

	app.all('/mcp/w/:ws/apps/:app', (c) =>
		withErrors(c, () =>
			asUser(c, async (userId) => {
				const principal = await core.workspaces.principalFor(userId, c.req.param('ws'));
				const slug = c.req.param('app');
				// App contract versions (§14.3): `?contract=<major>` keeps a client on the previous contract until its sunset.
				const asked = c.req.query('contract');
				const major = asked && /^\d+$/.test(asked) ? Number(asked) : undefined;
				const route = await core.versions.contractFor(principal, slug, major);
				const contract = route && major !== undefined && route.version !== route.current ? major : undefined;
				const runtime = await core.apps.runtime(principal, slug, contract !== undefined ? { contract } : {});
				const appDef = (await core.definitions.get(principal, 'app', slug)).definition as Parameters<
					typeof admitted
				>[1];
				if (!appDef.mcp?.enabled || !(await core.apps.admits(principal, slug, 'mcp')))
					throw new ProblemError('notFound', `There is no app '${slug}' for you here.`);
				// The transport is stateless, so the endpoint issues the session id itself: on `initialize`, and read back
				// from later requests. It only ever names a conversation, for the untrusted-content guard (D24).
				const initializing = await isInitialize(c.req.raw);
				const sent = c.req.header('mcp-session-id');
				const session = initializing ? crypto.randomUUID() : sent && /^[\w-]{8,64}$/.test(sent) ? sent : undefined;
				const ctx: ToolContext = {
					principal,
					userId,
					host: c.req.header('user-agent')?.slice(0, 80),
					webUrl,
					...(session ? { conversation: session } : {}),
				};
				const server = new McpServer(
					{ name: `sharable-${slug}`, version: VERSION },
					{
						instructions:
							appInstructions(runtime) +
							(route?.sunsetAt
								? `\n\nThis is version ${route.version} of the app's contract, served until ${route.sunsetAt.toISOString().slice(0, 10)}. The current one is ${route.current}: connect without ?contract to use it.`
								: ''),
					},
				);
				register(server, appTools(core, slug, runtime, appDef.mcp?.toolStyle ?? 'generic', contract), 'app', ctx);
				registerWidgets(server);
				for (const [name, c] of Object.entries(runtime.components ?? {}))
					if (c.slots.includes('mcpWidget')) registerComponentWidget(server, { name, ...c }, webUrl);
				const res = await serve(server, c.req.raw);
				if (!initializing) return res;
				const headers = new Headers(res.headers);
				headers.set('mcp-session-id', session as string);
				return new Response(res.body, { status: res.status, headers });
			}),
		),
	);
}
