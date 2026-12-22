/**
 * One tool registry for every MCP server (§10.1): each tool declares the servers it is on. Results are JSON text
 * plus `structuredContent`; errors are plain sentences that name the next tool to call (§10.2).
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { RecordPrincipal } from '@sharablework/core';
import { isProblemError } from '@sharablework/metadata';
import type { z } from 'zod';

export type ServerName = 'builder' | 'app' | 'studio';

export interface ToolContext {
	principal: RecordPrincipal & { workspaceSlug: string };
	/** Immutable Better Auth user id of the authenticated person (for multi-account profile identification). */
	userId?: string;
	/** The MCP host, for provenance (change log, versions). */
	host?: string;
	/** Where the change comes from (§8.3): the Builder MCP by default, or the Studio assistant. */
	origin?: 'builder-mcp' | 'assistant';
	/** The model making the change, when known (the Studio assistant). */
	model?: string;
	/** Absolute base URL of the web app, for links. */
	webUrl: string;
	/** Absolute base URL of the API, for OAuth callbacks (`connect`). Defaults to `webUrl`. */
	apiUrl?: string;
	/**
	 * The conversation, for the untrusted-content guard (D24): the MCP session id the endpoint issued, when the client
	 * sends it back. Without one, the guard falls back to the person and the app.
	 */
	conversation?: string;
	/** Issues one-time sign-in links for an app's pages (§10.8). */
	issueLinks?: (app: string, paths: Record<string, string>) => Promise<Record<string, string>>;
	/** Switch context to another workspace when a Builder MCP tool passes `workspace`. */
	forWorkspace?: (slug: string) => Promise<ToolContext>;
}

export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
	name: string;
	title: string;
	description: string;
	servers: ServerName[];
	input: S;
	/** Optional structured output schema (e.g. for OpenAI's multi-account profile tool). */
	output?: z.ZodRawShape;
	readOnly?: boolean;
	destructive?: boolean;
	/** True when the tool interacts with external systems, third-party APIs, or arbitrary email recipients. */
	openWorld?: boolean;
	/** The tool to suggest when this one fails. */
	next?: string;
	/** Tool `_meta`: the widget that shows its result, or that only widgets may call it (§10.3). */
	meta?: Record<string, unknown>;
	run(ctx: ToolContext, args: z.infer<z.ZodObject<S>>): Promise<unknown>;
}

export function defineTool<S extends z.ZodRawShape>(t: ToolDef<S>): ToolDef {
	return t as unknown as ToolDef;
}

/**
 * A result with `_meta` for the widget. Hosts give `_meta` to the widget, not the model: it carries what the model
 * must never hold, such as a Proposal's confirmation token (§10.4).
 */
export class WithMeta {
	constructor(
		readonly value: unknown,
		readonly meta: Record<string, unknown>,
	) {}
}

export function ok(value: unknown): CallToolResult {
	if (value instanceof WithMeta) return { ...ok(value.value), _meta: value.meta };
	const structured =
		value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: { result: value };
	return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], structuredContent: structured };
}

export function fail(err: unknown, next?: string): CallToolResult {
	if (isProblemError(err)) {
		const p = err.problem;
		const lines = [p.detail ?? p.title];
		for (const e of p.errors ?? []) lines.push(`- ${e.path}: ${e.message}`);
		const nextTool = p.nextTool ?? next;
		if (nextTool) lines.push(`Next: call ${nextTool}.`);
		return { isError: true, content: [{ type: 'text', text: lines.join('\n') }], structuredContent: { problem: p } };
	}
	console.error(err);
	return {
		isError: true,
		content: [{ type: 'text', text: 'Something went wrong on our side. Try again in a moment.' }],
	};
}

const OAUTH_SECURITY_SCHEMES = [{ type: 'oauth2', scopes: ['sharable'] }];

export function register(server: McpServer, tools: ToolDef[], name: ServerName, ctx: ToolContext): void {
	for (const t of tools) {
		if (!t.servers.includes(name)) continue;
		server.registerTool(
			t.name,
			{
				title: t.title,
				description: t.description,
				inputSchema: t.input,
				...(t.output ? { outputSchema: t.output } : {}),
				annotations: {
					readOnlyHint: Boolean(t.readOnly),
					destructiveHint: Boolean(t.destructive),
					openWorldHint: Boolean(t.openWorld),
				},
				_meta: {
					securitySchemes: OAUTH_SECURITY_SCHEMES,
					...(t.meta ?? {}),
				},
			},
			async (args: unknown) => {
				try {
					const requestedWs =
						name === 'builder' &&
						args &&
						typeof args === 'object' &&
						typeof (args as { workspace?: unknown }).workspace === 'string'
							? (args as { workspace: string }).workspace.trim()
							: '';
					const callCtx =
						requestedWs && requestedWs !== ctx.principal.workspaceSlug && ctx.forWorkspace
							? await ctx.forWorkspace(requestedWs)
							: ctx;
					return ok(await t.run(callCtx, args as never));
				} catch (e) {
					return fail(e, t.next);
				}
			},
		);
	}
}

/** Web paths of an app's pages (§10.8 `links`). */
export function appPaths(ctx: ToolContext, app: string) {
	const base = `/w/${ctx.principal.workspaceSlug}`;
	const slug = encodeURIComponent(app);
	return {
		preview: `${base}/p/${app}`,
		app: `${base}/a/${app}`,
		build: `${base}/build?app=${slug}`,
		files: `${base}/build?app=${slug}&panel=files`,
		explain: `${base}/build?app=${slug}&panel=explain`,
	};
}

/** Plain links to an app's pages (opening them needs a signed-in browser). */
export function appLinks(ctx: ToolContext, app: string): Record<string, string> {
	return Object.fromEntries(Object.entries(appPaths(ctx, app)).map(([k, p]) => [k, `${ctx.webUrl}${p}`]));
}

/** Links for a builder tool's result: each carries a one-time sign-in token when the server issues them. */
export async function toolLinks(ctx: ToolContext, app: string): Promise<Record<string, string>> {
	return ctx.issueLinks ? ctx.issueLinks(app, appPaths(ctx, app)) : appLinks(ctx, app);
}
