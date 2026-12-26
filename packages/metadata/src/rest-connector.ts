/**
 * The declarative `rest` connector kind (§4.8): a plain REST API described, not coded. Auth, objects with their
 * list, get, create, update and delete endpoints, the pagination style, field mapping to the uniform types, and an
 * `updated since` filter for syncs. Built from the vendor's API documentation or OpenAPI document, by the AI.
 */
import { z } from 'zod';
import { ApiName, FieldType } from './fields.ts';

/** A dot path into JSON: `data.items`, `meta.next_cursor`. Empty for the root. */
const JsonPath = z.string().regex(/^[A-Za-z0-9_$-]*(\.[A-Za-z0-9_$-]+)*$/);
/** A path on the API, with `{id}` for the record: `/v1/contacts/{id}`. */
const ApiPath = z.string().regex(/^\/[A-Za-z0-9_\-./{}:@]*$/);

export const REST_AUTH_KINDS = ['none', 'apiKey', 'oauth2'] as const;
export type RestAuthKind = (typeof REST_AUTH_KINDS)[number];

export const RestAuth = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('none') }),
	/** An API key the person gives when connecting, sent in a header (`Authorization` with `Bearer `) or the query. */
	z.object({
		kind: z.literal('apiKey'),
		in: z.enum(['header', 'query']),
		name: z.string().min(1),
		prefix: z.string().optional(),
		/** What the person sees when asked for it, e.g. "Settings → API keys in Acme". */
		help: z.string().optional(),
	}),
	/** OAuth 2.0 web-server flow; the client secret is a workspace secret (Studio → Secrets). */
	z.object({
		kind: z.literal('oauth2'),
		authorizeUrl: z.string().url(),
		tokenUrl: z.string().url(),
		clientId: z.string().min(1),
		clientSecret: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/),
		scopes: z.array(z.string()).default([]),
		pkce: z.boolean().optional(),
	}),
]);
export type RestAuth = z.infer<typeof RestAuth>;

export const REST_PAGINATION_STYLES = ['none', 'cursor', 'offset', 'page', 'link'] as const;
export type RestPaginationStyle = (typeof REST_PAGINATION_STYLES)[number];

export const RestPagination = z.discriminatedUnion('style', [
	z.object({ style: z.literal('none') }),
	/** The answer names the next page: `?{param}={value at nextPath}` until there is none. */
	z.object({ style: z.literal('cursor'), param: z.string(), nextPath: JsonPath, limitParam: z.string().optional() }),
	/** `?{param}=0, 100, 200…` with `?{limitParam}=100`, until a short page. */
	z.object({ style: z.literal('offset'), param: z.string(), limitParam: z.string() }),
	/** `?{param}=1, 2, 3…`, until an empty page. */
	z.object({
		style: z.literal('page'),
		param: z.string(),
		limitParam: z.string().optional(),
		first: z.number().int().optional(),
	}),
	/** The `Link` header's `rel="next"` address. */
	z.object({ style: z.literal('link') }),
]);
export type RestPagination = z.infer<typeof RestPagination>;

export const RestField = z.object({
	/** The vendor's name for it: its key in the record JSON (or at `path`). */
	name: z.string().min(1),
	label: z.string().min(1),
	type: FieldType,
	/** Where it is in the record JSON, when not at `name`: `address.city`. */
	path: JsonPath.optional(),
	options: z.array(z.string()).optional(),
	readOnly: z.boolean().optional(),
	required: z.boolean().optional(),
});
export type RestField = z.infer<typeof RestField>;

const Endpoint = z.object({
	path: ApiPath,
	/** Where the records (or the record) are in the answer; the root when empty. */
	itemsPath: JsonPath.optional(),
});

export const RestObject = z.object({
	name: ApiName,
	label: z.string().min(1),
	pluralLabel: z.string().optional(),
	/** The record's id: a field `name`. */
	idField: z.string().default('id'),
	/** The field people know a record by. */
	titleField: z.string().optional(),
	fields: z.array(RestField).min(1),
	list: Endpoint,
	get: Endpoint.optional(),
	create: Endpoint.extend({
		method: z.enum(['POST', 'PUT']).default('POST'),
		bodyPath: JsonPath.optional(),
	}).optional(),
	update: Endpoint.extend({
		method: z.enum(['PATCH', 'PUT', 'POST']).default('PATCH'),
		bodyPath: JsonPath.optional(),
	}).optional(),
	delete: z.object({ path: ApiPath }).optional(),
	pagination: RestPagination.default({ style: 'none' }),
	/** For syncs: ask only for records changed since the last one (`?{param}=<ISO time>`). */
	updatedSince: z.object({ param: z.string() }).optional(),
	/** Extra query parameters on every list call. */
	listQuery: z.record(z.string(), z.string()).optional(),
});
export type RestObject = z.infer<typeof RestObject>;

const ConnectorBase = {
	id: z.string().regex(/^cnr_[a-z0-9]+$/),
	name: ApiName,
	label: z.string().min(1),
	description: z.string().optional(),
	generatedBy: z.string().optional(),
};

/** An exact host, or `*.suffix`; no addresses. */
const NetworkHost = z
	.string()
	.regex(/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'A host name such as api.example.com, or *.example.com.');

export const RestConnectorDef = z.object({
	...ConnectorBase,
	kind: z.literal('rest'),
	/** https only; calls go only to this host. */
	baseUrl: z
		.string()
		.url()
		.regex(/^https:\/\//, 'Use an https address.'),
	auth: RestAuth,
	/** Headers on every call (never credentials: those come from the connection). */
	headers: z.record(z.string(), z.string()).optional(),
	objects: z.array(RestObject).min(1),
});
export type RestConnectorDef = z.infer<typeof RestConnectorDef>;

/**
 * A connector in code (§9.6): TypeScript with `defineConnector` from `@sharablework/extension-sdk/connector`, for APIs
 * a description can't capture. It runs in the same sandbox as functions (Lambda in the cloud), reaching only the
 * hosts in `network`, through the egress proxy.
 */
export const CodeConnectorDef = z.object({
	...ConnectorBase,
	kind: z.literal('code'),
	source: z.string().min(1),
	test: z.string().optional(),
	/** The hosts it calls, https only. */
	network: z.array(NetworkHost).min(1),
	/** What the person gives when connecting: nothing, or an API key (the code gets it as `credential.apiKey`). */
	auth: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('none') }),
		z.object({ kind: z.literal('apiKey'), help: z.string().optional() }),
	]),
});
export type CodeConnectorDef = z.infer<typeof CodeConnectorDef>;

export const ConnectorDef = z.discriminatedUnion('kind', [RestConnectorDef, CodeConnectorDef]);
export type ConnectorDef = z.infer<typeof ConnectorDef>;

/** Checks on a `rest` connector definition: its shape, and that each object's id and title fields exist. */
export function validateConnector(def: unknown): { path: string; code: string; message: string }[] {
	const r = ConnectorDef.safeParse(def);
	if (!r.success)
		return r.error.issues.map((i) => ({ path: i.path.join('.') || '(root)', code: 'invalid', message: i.message }));
	const errors: { path: string; code: string; message: string }[] = [];
	if (r.data.kind === 'code') return errors; // its code is checked by the build
	const seen = new Set<string>();
	for (const [i, o] of r.data.objects.entries()) {
		if (seen.has(o.name))
			errors.push({ path: `objects.${i}.name`, code: 'duplicate', message: `Two objects are called '${o.name}'.` });
		seen.add(o.name);
		const names = new Set(o.fields.map((f) => f.name));
		if (!names.has(o.idField))
			errors.push({
				path: `objects.${i}.idField`,
				code: 'unknown_field',
				message: `${o.label} has no field '${o.idField}' for its id.`,
			});
		if (o.titleField && !names.has(o.titleField))
			errors.push({
				path: `objects.${i}.titleField`,
				code: 'unknown_field',
				message: `${o.label} has no field '${o.titleField}'.`,
			});
		for (const ep of [o.get, o.update, o.delete])
			if (ep && !ep.path.includes('{id}'))
				errors.push({
					path: `objects.${i}`,
					code: 'no_id',
					message: `${o.label}'s ${ep.path} needs {id} where the record's id goes.`,
				});
	}
	return errors;
}
