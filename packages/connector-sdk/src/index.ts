/**
 * `@sharablework/connector-sdk` (§4.5): build a connector once, run it in process (local, tests) or as the stateless
 * HTTP service the contract describes (§4.2). Connectors store nothing: every call brings its credential.
 */
import { RESERVED_FIELD_NAMES, toApiName, walkConditions } from '@sharablework/metadata';
import { Hono } from 'hono';
import {
	type CallContext,
	CONTRACT_VERSION,
	type Connector,
	ConnectorError,
	type ConnectorProblem,
	type Credential,
	isConnectorError,
} from './types.ts';

export { connectRemoteConnector, type HttpConnectorOptions, httpConnector } from './http-client.ts';
export * from './types.ts';

export const SDK_VERSION = '0.2.0';

/** Check a connector's shape once, at start-up: every capability it claims has a handler. */
export function defineConnector(c: Connector): Connector {
	const caps = c.manifest.capabilities;
	const missing: string[] = (
		[
			['query', caps.query, c.records.query],
			['aggregate', caps.aggregate, c.records.aggregate],
			['create', caps.create, c.records.create],
			['update', caps.update, c.records.update],
			['delete', caps.delete, c.records.delete],
		] as const
	)
		.filter(([, claimed, handler]) => claimed && !handler)
		.map(([name]) => name);
	if (caps.changes === 'cursor' && !c.records.changes) missing.push('changes');
	if (missing.length) throw new Error(`${c.manifest.name} claims ${missing.join(', ')} without a handler.`);
	if (c.manifest.auth.kind === 'oauth2' && !c.auth)
		throw new Error(`${c.manifest.name} uses OAuth without auth handlers.`);
	return c;
}

const RESERVED_FIELDS = new Set(RESERVED_FIELD_NAMES);
const MAX_API_NAME = 63;

function withSuffix(base: string, suffix: string): string {
	const clean = base.slice(0, Math.max(1, MAX_API_NAME - suffix.length)).replace(/_+$/, '') || 'field';
	return `${clean}${suffix}`;
}

/**
 * Produce a valid, unique, non-reserved Sharable field API name (≤ 63 chars) from a connector field's preferred
 * name and native column name, recording it in `taken`.
 */
export function safeFieldName(preferred: string, nativeName: string | undefined, taken: Set<string>): string {
	let base = toApiName(preferred || nativeName || 'field');
	if (RESERVED_FIELDS.has(base)) {
		const fromNative = nativeName ? toApiName(nativeName) : '';
		base = fromNative && !RESERVED_FIELDS.has(fromNative) ? fromNative : withSuffix(base, '_field');
	}
	let name = base;
	for (let i = 2; taken.has(name) || RESERVED_FIELDS.has(name); i++) {
		name = withSuffix(base, `_${i}`);
	}
	taken.add(name);
	return name;
}

/** Native field names a filter uses, to check them against the object's fields (an unknown one is an error). */
export function filterFields(filter: Parameters<typeof walkConditions>[0] | undefined): string[] {
	const out = new Set<string>();
	if (filter) walkConditions(filter, (c) => out.add(c.field));
	return [...out];
}

/** Each paged call: keep going while there's more and the cursor moves (§4.2). */
export async function* pages<T>(
	first: (cursor?: string) => Promise<{ items: T[]; pagination: { hasMore: boolean; cursor?: string } }>,
): AsyncGenerator<T[]> {
	let cursor: string | undefined;
	for (;;) {
		const page = await first(cursor);
		yield page.items;
		if (!page.pagination.hasMore || !page.pagination.cursor || page.pagination.cursor === cursor) return;
		cursor = page.pagination.cursor;
	}
}

const STATUS: Record<ConnectorProblem, number> = {
	credentials_expired: 401,
	scope_required: 403,
	bad_request: 400,
	not_found: 404,
	rate_limited: 429,
	vendor_error: 502,
};

/**
 * The connector as an HTTP service (§4.2): `GET /v1/hello`, then `POST /v1/<route>` with `{credential, ...request}`.
 * `authorize` checks the platform's token (a short-lived JWT, §4.4) before anything runs.
 */
export function connectorRoutes(
	c: Connector,
	opts: { authorize?: (req: Request) => Promise<boolean>; fetch?: typeof fetch } = {},
): Hono {
	const app = new Hono();
	const fetchImpl = opts.fetch ?? fetch;
	app.onError((e, ctx) => {
		const problem: ConnectorProblem = isConnectorError(e) ? e.problem : 'vendor_error';
		return ctx.json(
			{
				type: `https://sharable.work/problems/connector/${problem.replace(/_/g, '-')}`,
				title: e.message,
				status: STATUS[problem],
				problem,
				...(isConnectorError(e) && e.detail ? e.detail : {}),
			},
			STATUS[problem] as 400,
			{ 'content-type': 'application/problem+json' },
		);
	});
	app.use('/v1/*', async (ctx, next) => {
		if (ctx.req.path === '/v1/hello' || !opts.authorize) return next();
		if (!(await opts.authorize(ctx.req.raw))) return ctx.json({ title: 'Not allowed', status: 401 }, 401);
		return next();
	});
	app.get('/v1/hello', (ctx) =>
		ctx.json({ sdkVersion: SDK_VERSION, contractVersion: CONTRACT_VERSION, manifest: c.manifest }),
	);
	const route = <B extends { credential: Credential }>(
		path: string,
		run: (ctx: CallContext, body: B) => Promise<unknown>,
	) =>
		app.post(path, async (ctx) => {
			const body = (await ctx.req.json()) as B;
			return ctx.json(await run({ credential: body.credential ?? {}, fetch: fetchImpl }, body));
		});
	const need = <T>(h: T | undefined, what: string): T => {
		if (!h) throw new ConnectorError('bad_request', `${c.manifest.label} doesn't support ${what}.`);
		return h;
	};
	route('/v1/catalog', (ctx, b: { credential: Credential; object?: string }) => c.catalog(ctx, { object: b.object }));
	route('/v1/records/query', (ctx, b: never) => need(c.records.query, 'live reads')(ctx, b));
	route('/v1/records/aggregate', (ctx, b: never) => need(c.records.aggregate, 'summaries')(ctx, b));
	route('/v1/records/changes', (ctx, b: never) => need(c.records.changes, 'syncing')(ctx, b));
	route('/v1/records/get', (ctx, b: never) => need(c.records.get, 'reads by id')(ctx, b));
	route('/v1/records/create', (ctx, b: never) => need(c.records.create, 'creating records')(ctx, b));
	route('/v1/records/update', (ctx, b: never) => need(c.records.update, 'changing records')(ctx, b));
	route('/v1/records/delete', (ctx, b: never) => need(c.records.delete, 'deleting records')(ctx, b));
	route('/v1/auth/check', (ctx) => need(c.auth, 'sign-in').check(ctx));
	route('/v1/auth/refresh', (_ctx, b: { credential: Credential }) =>
		need(c.auth, 'sign-in').refresh(b.credential, fetchImpl),
	);
	return app;
}
