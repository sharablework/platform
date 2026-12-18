/**
 * Remote HTTP connector client (§4.2): adapts any stateless HTTP connector service exposing `connectorRoutes()`
 * (`GET /v1/hello` + `POST /v1/*`) into the in-process `Connector` interface so external connectors can run out of
 * process with zero platform changes.
 */
import {
	type AggregateRequest,
	type AggregateRow,
	type CallContext,
	type CatalogObject,
	type ChangesPage,
	type ChangesRequest,
	type Connector,
	ConnectorError,
	type ConnectorManifest,
	type ConnectorProblem,
	type Credential,
	type Page,
	type QueryRequest,
	type VendorRecord,
	type WriteResult,
} from './types.ts';

export interface HttpConnectorOptions {
	/** Base URL of the remote connector service (e.g. `https://hubspot-connector.internal`). */
	url: string;
	/** Optional static bearer token or token supplier sent in `Authorization: Bearer ...`. */
	token?: string | (() => Promise<string> | string);
	/** Optional pre-fetched manifest (if omitted, `connectRemoteConnector()` fetches `GET /v1/hello`). */
	manifest?: ConnectorManifest;
	/** Custom fetch implementation (defaults to `globalThis.fetch`). */
	fetch?: typeof fetch;
}

const PROBLEMS = new Set<ConnectorProblem>([
	'credentials_expired',
	'scope_required',
	'bad_request',
	'not_found',
	'rate_limited',
	'vendor_error',
]);

async function callRemote<T>(
	baseUrl: string,
	path: string,
	body: Record<string, unknown>,
	opts: { token?: HttpConnectorOptions['token']; fetch: typeof fetch },
): Promise<T> {
	const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
	if (opts.token) {
		const t = typeof opts.token === 'function' ? await opts.token() : opts.token;
		if (t) headers.authorization = `Bearer ${t}`;
	}
	const res = await opts.fetch(`${baseUrl}${path}`, {
		method: 'POST',
		headers,
		body: JSON.stringify(body),
	});
	const text = await res.text();
	const json = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
	if (!res.ok) {
		const rawProblem = typeof json?.problem === 'string' ? (json.problem as ConnectorProblem) : undefined;
		const problem: ConnectorProblem =
			rawProblem && PROBLEMS.has(rawProblem)
				? rawProblem
				: res.status === 401
					? 'credentials_expired'
					: res.status === 403
						? 'scope_required'
						: res.status === 404
							? 'not_found'
							: res.status === 429
								? 'rate_limited'
								: res.status >= 400 && res.status < 500
									? 'bad_request'
									: 'vendor_error';
		const msg = typeof json?.title === 'string' ? json.title : `Remote connector answered ${res.status}.`;
		throw new ConnectorError(problem, msg);
	}
	return json as T;
}

/** Create a `Connector` backed by a remote HTTP connector service whose manifest is already known. */
export function httpConnector(opts: HttpConnectorOptions & { manifest: ConnectorManifest }): Connector {
	const base = opts.url.replace(/\/$/, '');
	const defaultFetch = opts.fetch ?? fetch;
	const post = <T>(ctx: CallContext, path: string, req: Record<string, unknown>) =>
		callRemote<T>(
			base,
			path,
			{ credential: ctx.credential, ...req },
			{ token: opts.token, fetch: ctx.fetch ?? defaultFetch },
		);
	const caps = opts.manifest.capabilities;
	return {
		manifest: opts.manifest,
		catalog: (ctx: CallContext, req: { object?: string }) =>
			post<{ objects: CatalogObject[] }>(ctx, '/v1/catalog', { ...req }),
		records: {
			...(caps.query
				? {
						query: (ctx: CallContext, req: QueryRequest) =>
							post<Page<VendorRecord>>(ctx, '/v1/records/query', { ...req }),
					}
				: {}),
			...(caps.aggregate
				? {
						aggregate: (ctx: CallContext, req: AggregateRequest) =>
							post<AggregateRow[]>(ctx, '/v1/records/aggregate', { ...req }),
					}
				: {}),
			...(caps.changes === 'cursor'
				? {
						changes: (ctx: CallContext, req: ChangesRequest) =>
							post<ChangesPage>(ctx, '/v1/records/changes', { ...req }),
					}
				: {}),
			get: (ctx: CallContext, req: { object: string; ids: string[]; fields: string[] }) =>
				post<VendorRecord[]>(ctx, '/v1/records/get', { ...req }),
			...(caps.create
				? {
						create: (
							ctx: CallContext,
							req: { object: string; records: { clientId: string; values: Record<string, unknown> }[] },
						) => post<WriteResult[]>(ctx, '/v1/records/create', { ...req }),
					}
				: {}),
			...(caps.update
				? {
						update: (
							ctx: CallContext,
							req: { object: string; records: { id: string; values: Record<string, unknown> }[] },
						) => post<WriteResult[]>(ctx, '/v1/records/update', { ...req }),
					}
				: {}),
			...(caps.delete
				? {
						delete: (ctx: CallContext, req: { object: string; ids: string[] }) =>
							post<WriteResult[]>(ctx, '/v1/records/delete', { ...req }),
					}
				: {}),
		},
		...(opts.manifest.auth.kind === 'oauth2'
			? {
					auth: {
						authorizeUrl: () => {
							throw new ConnectorError(
								'bad_request',
								`OAuth authorization for remote connector '${opts.manifest.name}' must be configured on the connector service.`,
							);
						},
						exchange: async () => {
							throw new ConnectorError(
								'bad_request',
								`OAuth exchange for remote connector '${opts.manifest.name}' must be configured on the connector service.`,
							);
						},
						refresh: (credential: Credential, fetchImpl: typeof fetch) =>
							callRemote<Credential>(base, '/v1/auth/refresh', { credential }, { token: opts.token, fetch: fetchImpl }),
						check: (ctx: CallContext) =>
							post<{ status: 'ok'; account?: string } | { status: 'scope_required'; message: string }>(
								ctx,
								'/v1/auth/check',
								{},
							),
					},
				}
			: {}),
	};
}

/** Discover a remote HTTP connector via `GET /v1/hello` and return a ready `Connector`. */
export async function connectRemoteConnector(opts: HttpConnectorOptions): Promise<Connector> {
	if (opts.manifest) return httpConnector({ ...opts, manifest: opts.manifest });
	const base = opts.url.replace(/\/$/, '');
	const fetchImpl = opts.fetch ?? fetch;
	const res = await fetchImpl(`${base}/v1/hello`, { headers: { accept: 'application/json' } });
	if (!res.ok) throw new ConnectorError('vendor_error', `Remote connector at ${base}/v1/hello answered ${res.status}.`);
	const hello = (await res.json()) as { manifest: ConnectorManifest };
	return httpConnector({ ...opts, manifest: hello.manifest });
}
