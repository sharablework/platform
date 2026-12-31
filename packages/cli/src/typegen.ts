/**
 * `sharable typegen`: generates clean TypeScript record, query, action, and function types plus a
 * typed `@sharablework/client` helper from either an app's OpenAPI 3.1 document (`/openapi.json`)
 * or a local pulled Sharable package directory (`sharable.yaml` + `tables/*.yaml`).
 *
 * Zero runtime dependencies (Node built-ins only) so `@sharablework/cli` stays lightweight.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Api, FetchLike } from './index.ts';

interface JsonSchema {
	type?: string | string[];
	enum?: unknown[];
	properties?: Record<string, JsonSchema>;
	required?: string[];
	items?: JsonSchema;
	additionalProperties?: boolean | JsonSchema;
	$ref?: string;
	description?: string;
	oneOf?: JsonSchema[];
	anyOf?: JsonSchema[];
}

export interface OpenApiDocument {
	openapi?: string;
	info?: { title?: string; description?: string };
	servers?: { url?: string }[];
	paths?: Record<string, Record<string, unknown>>;
	components?: {
		schemas?: Record<string, JsonSchema>;
	};
}

export interface TypegenOptions {
	baseUrl?: string;
	workspace?: string;
	app?: string;
	oauthClientId?: string;
}

export interface TypegenResult {
	code: string;
	recordTypes: string[];
	queries: string[];
	actions: string[];
	functions: string[];
}

function pascal(s: string): string {
	return s.replace(/[^a-zA-Z0-9]+/g, '_').replace(/(^|_)([a-zA-Z0-9])/g, (_, __, ch: string) => ch.toUpperCase());
}

function safePropKey(key: string): string {
	return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function schemaToTs(schema: JsonSchema | undefined, allSchemas: Record<string, JsonSchema>, indent = 1): string {
	if (!schema) return 'unknown';
	if (schema.$ref) {
		const name = schema.$ref.split('/').pop();
		if (name && allSchemas[name]) return name;
		return 'unknown';
	}
	if (schema.enum?.length) {
		return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
	}
	if (schema.oneOf?.length) {
		return schema.oneOf.map((s) => schemaToTs(s, allSchemas, indent)).join(' | ');
	}
	if (schema.anyOf?.length) {
		return schema.anyOf.map((s) => schemaToTs(s, allSchemas, indent)).join(' | ');
	}

	const rawType = schema.type;
	if (Array.isArray(rawType)) {
		const nonNull = rawType.filter((t) => t !== 'null');
		const nullable = rawType.includes('null');
		const mapped = nonNull.map((t) => schemaToTs({ ...schema, type: t }, allSchemas, indent));
		const unique = [...new Set(mapped)];
		if (nullable) unique.push('null');
		return unique.length ? unique.join(' | ') : 'unknown';
	}

	switch (rawType) {
		case 'string':
			return 'string';
		case 'number':
		case 'integer':
			return 'number';
		case 'boolean':
			return 'boolean';
		case 'null':
			return 'null';
		case 'array': {
			const itemTs = schemaToTs(schema.items, allSchemas, indent);
			return itemTs.includes('|') ? `(${itemTs})[]` : `${itemTs}[]`;
		}
		case 'object': {
			const props = schema.properties;
			if (!props || Object.keys(props).length === 0) {
				if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
					return `Record<string, ${schemaToTs(schema.additionalProperties, allSchemas, indent)}>`;
				}
				return 'Record<string, unknown>';
			}
			const reqSet = new Set(schema.required ?? []);
			const pad = '\t'.repeat(indent);
			const closePad = '\t'.repeat(Math.max(0, indent - 1));
			const lines = Object.entries(props).map(([k, v]) => {
				const opt = reqSet.has(k) ? '' : '?';
				return `${pad}${safePropKey(k)}${opt}: ${schemaToTs(v, allSchemas, indent + 1)};`;
			});
			return `{\n${lines.join('\n')}\n${closePad}}`;
		}
		default:
			if (schema.properties) return schemaToTs({ ...schema, type: 'object' }, allSchemas, indent);
			return 'unknown';
	}
}

function renderInterface(name: string, schema: JsonSchema | undefined, allSchemas: Record<string, JsonSchema>): string {
	const props = schema?.properties ?? {};
	const reqSet = new Set(schema?.required ?? []);
	if (Object.keys(props).length === 0) {
		return `export type ${name} = Record<string, unknown>;`;
	}
	const lines = Object.entries(props).map(([k, v]) => {
		const opt = reqSet.has(k) ? '' : '?';
		return `\t${safePropKey(k)}${opt}: ${schemaToTs(v, allSchemas, 2)};`;
	});
	return `export interface ${name} {\n${lines.join('\n')}\n}`;
}

function parseServerUrl(url: string | undefined): { baseUrl?: string; workspace?: string; app?: string } {
	if (!url) return {};
	try {
		const u = new URL(url);
		const m = /^\/api\/w\/([^/]+)\/apps\/([^/]+)\/(?:preview\/)?v1\/?$/.exec(u.pathname);
		if (!m) return { baseUrl: u.origin };
		return {
			baseUrl: u.origin,
			workspace: decodeURIComponent(m[1] ?? ''),
			app: decodeURIComponent(m[2] ?? ''),
		};
	} catch {
		return {};
	}
}

/** Generate clean TypeScript types and a typed `@sharablework/client` factory from an OpenAPI 3.1 spec. */
export function generateTypesFromOpenApi(spec: OpenApiDocument, opts: TypegenOptions = {}): TypegenResult {
	const allSchemas = spec.components?.schemas ?? {};
	const paths = spec.paths ?? {};
	const fromServer = parseServerUrl(spec.servers?.[0]?.url);
	const baseUrl = opts.baseUrl ?? fromServer.baseUrl ?? 'https://api.sharable.work';
	const workspace = opts.workspace ?? fromServer.workspace ?? 'your-workspace';
	const app = opts.app ?? fromServer.app ?? 'your-app';

	const recordTypes: string[] = [];
	const queries: string[] = [];
	const actions: string[] = [];
	const functions: string[] = [];

	for (const p of Object.keys(paths)) {
		if (/^\/[a-z][a-z0-9_]*$/.test(p) && !p.startsWith('/_')) {
			recordTypes.push(p.slice(1));
		} else if (/^\/_queries\/[a-z][a-z0-9_]*$/.test(p)) {
			queries.push(p.slice('/_queries/'.length));
		} else if (/^\/_actions\/[a-z][a-z0-9_]*$/.test(p)) {
			actions.push(p.slice('/_actions/'.length));
		} else if (/^\/fn\/[a-z][a-z0-9_]*$/.test(p)) {
			functions.push(p.slice('/fn/'.length));
		}
	}

	const blocks: string[] = [
		'/*',
		` * Generated by \`sharable typegen\` for ${spec.info?.title ?? app}.`,
		' * Do not edit manually — re-run `sharable typegen` after publishing schema changes.',
		' */',
		"import { createClient, type SharableClient, type SharableClientOptions } from '@sharablework/client';",
		'',
	];

	for (const rt of recordTypes) {
		const P = pascal(rt);
		blocks.push(renderInterface(P, allSchemas[P], allSchemas));
		blocks.push('');
		blocks.push(
			allSchemas[`${P}Create`]
				? renderInterface(`${P}Create`, allSchemas[`${P}Create`], allSchemas)
				: `export type ${P}Create = Partial<Omit<${P}, 'id' | 'version' | 'created_at' | 'updated_at' | 'created_by' | 'updated_by' | 'archived_at'>>;`,
		);
		blocks.push('');
		blocks.push(
			allSchemas[`${P}Update`]
				? renderInterface(`${P}Update`, allSchemas[`${P}Update`], allSchemas)
				: `export type ${P}Update = Partial<${P}Create>;`,
		);
		blocks.push('');
	}

	for (const q of queries) {
		const rowName = `${pascal(q)}QueryRow`;
		blocks.push(renderInterface(rowName, allSchemas[rowName], allSchemas));
		blocks.push('');
	}

	for (const a of actions) {
		const inpName = `${pascal(a)}ActionInput`;
		blocks.push(renderInterface(inpName, allSchemas[inpName], allSchemas));
		blocks.push('');
	}

	// Build SharableAppSchema
	const recordEntries = recordTypes.map((rt) => {
		const P = pascal(rt);
		return `\t\t${safePropKey(rt)}: { record: ${P}; create: ${P}Create; update: ${P}Update };`;
	});
	const queryEntries = queries.map((q) => {
		const rowName = `${pascal(q)}QueryRow`;
		return `\t\t${safePropKey(q)}: { params: Record<string, unknown>; row: ${rowName} };`;
	});
	const actionEntries = actions.map((a) => {
		const inpName = `${pascal(a)}ActionInput`;
		return `\t\t${safePropKey(a)}: { input: ${inpName}; output: unknown };`;
	});
	const fnEntries = functions.map((f) => `\t\t${safePropKey(f)}: { body: unknown; response: unknown };`);

	blocks.push('export interface SharableAppSchema {');
	blocks.push(`\trecords: {${recordEntries.length ? `\n${recordEntries.join('\n')}\n\t` : ''}};`);
	blocks.push(`\tqueries: {${queryEntries.length ? `\n${queryEntries.join('\n')}\n\t` : ''}};`);
	blocks.push(`\tactions: {${actionEntries.length ? `\n${actionEntries.join('\n')}\n\t` : ''}};`);
	blocks.push(`\tfunctions: {${fnEntries.length ? `\n${fnEntries.join('\n')}\n\t` : ''}};`);
	blocks.push('}');
	blocks.push('');
	blocks.push(`export const SHARABLE_BASE_URL = ${JSON.stringify(baseUrl)};`);
	blocks.push(`export const SHARABLE_WORKSPACE = ${JSON.stringify(workspace)};`);
	blocks.push(`export const SHARABLE_APP = ${JSON.stringify(app)};`);
	if (opts.oauthClientId) {
		blocks.push(`export const SHARABLE_OAUTH_CLIENT_ID = ${JSON.stringify(opts.oauthClientId)};`);
	}
	blocks.push('');
	blocks.push('export type AppClientOptions = Partial<Pick<SharableClientOptions, "baseUrl" | "workspace" | "app">> &');
	blocks.push('\tOmit<SharableClientOptions, "baseUrl" | "workspace" | "app">;');
	blocks.push('');
	blocks.push('export function createAppClient(options: AppClientOptions = {}): SharableClient<SharableAppSchema> {');
	blocks.push('\treturn createClient<SharableAppSchema>({');
	blocks.push('\t\tbaseUrl: SHARABLE_BASE_URL,');
	blocks.push('\t\tworkspace: SHARABLE_WORKSPACE,');
	blocks.push('\t\tapp: SHARABLE_APP,');
	blocks.push('\t\t...options,');
	blocks.push('\t});');
	blocks.push('}');
	blocks.push('');

	return {
		code: blocks.join('\n'),
		recordTypes,
		queries,
		actions,
		functions,
	};
}

// ---------------------------------------------------------------------------------------------
// Local `sharable.yaml` package fallback (zero-dependency structured YAML extraction)
// ---------------------------------------------------------------------------------------------

function unquoteYaml(raw: string): string {
	const s = raw.trim();
	if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
		return s.slice(1, -1);
	}
	return s;
}

function fieldTypeToJsonSchema(type: string, options?: string[]): JsonSchema {
	if (options?.length) return { type: ['string', 'null'], enum: options };
	switch (type) {
		case 'number':
		case 'currency':
		case 'percent':
		case 'rating':
			return { type: ['number', 'null'] };
		case 'boolean':
			return { type: ['boolean', 'null'] };
		case 'multiSelect':
			return { type: 'array', items: { type: 'string' } };
		case 'json':
			return { type: ['object', 'null'], additionalProperties: true };
		default:
			return { type: ['string', 'null'] };
	}
}

interface ParsedLocalTable {
	name: string;
	fields: { name: string; type: string; required?: boolean; options?: string[] }[];
}

function parseTableYaml(yaml: string): ParsedLocalTable | null {
	const nameMatch = /^name:\s*(.+)$/m.exec(yaml);
	if (!nameMatch) return null;
	const name = unquoteYaml(nameMatch[1] ?? '');
	const fields: ParsedLocalTable['fields'] = [];
	const fieldsIdx = yaml.search(/^fields:\s*$/m);
	if (fieldsIdx !== -1) {
		const rest = yaml.slice(fieldsIdx).split(/\r?\n/).slice(1);
		let current: { name?: string; type?: string; required?: boolean; options?: string[] } | null = null;
		let inOptions = false;
		const flush = () => {
			if (current?.name) {
				fields.push({
					name: current.name,
					type: current.type ?? 'text',
					...(current.required ? { required: true } : {}),
					...(current.options?.length ? { options: current.options } : {}),
				});
			}
			current = null;
			inOptions = false;
		};
		for (const line of rest) {
			if (line && !/^\s/.test(line)) break; // next top-level key
			const itemStart = /^\s{2}-\s+(\w+):\s*(.*)$/.exec(line);
			if (itemStart) {
				flush();
				current = {};
				const k = itemStart[1];
				const v = unquoteYaml(itemStart[2] ?? '');
				if (k === 'name') current.name = v;
				else if (k === 'type') current.type = v;
				else if (k === 'required') current.required = v === 'true';
				continue;
			}
			if (!current) continue;
			const prop = /^\s{4}(\w+):\s*(.*)$/.exec(line);
			if (prop) {
				inOptions = false;
				const k = prop[1];
				const v = prop[2]?.trim() ?? '';
				if (k === 'name') current.name = unquoteYaml(v);
				else if (k === 'type') current.type = unquoteYaml(v);
				else if (k === 'required') current.required = v === 'true';
				else if (k === 'options') {
					inOptions = true;
					current.options = [];
					if (v.startsWith('[') && v.endsWith(']')) {
						current.options = v
							.slice(1, -1)
							.split(',')
							.map((x) => unquoteYaml(x))
							.filter(Boolean);
						inOptions = false;
					}
				}
				continue;
			}
			if (inOptions) {
				const optVal = /^\s{6,}-\s+(?:value:\s*)?(.+)$/.exec(line);
				if (optVal) {
					const val = unquoteYaml(optVal[1] ?? '');
					if (val) current.options?.push(val);
				}
			}
		}
		flush();
	}
	return { name, fields };
}

/** Generate client types from a local pulled Sharable app package (`sharable.yaml` + `tables/*.yaml`). */
export async function generateTypesFromLocalPackage(dir: string, opts: TypegenOptions = {}): Promise<TypegenResult> {
	const appYaml = await readFile(join(dir, 'sharable.yaml'), 'utf8');
	const appSlug = opts.app ?? unquoteYaml(/^slug:\s*(.+)$/m.exec(appYaml)?.[1] ?? 'app');
	const appTitle = unquoteYaml(/^name:\s*(.+)$/m.exec(appYaml)?.[1] ?? appSlug);
	const oauthClientId =
		opts.oauthClientId ?? (unquoteYaml(/oauthClientId:\s*(.+)$/m.exec(appYaml)?.[1] ?? '') || undefined);

	let state: { workspace?: string; url?: string } = {};
	try {
		state = JSON.parse(await readFile(join(dir, '.sharable', 'app.json'), 'utf8')) as {
			workspace?: string;
			url?: string;
		};
	} catch {
		// local folder may not have .sharable/app.json
	}

	const tables = new Map<string, ParsedLocalTable>();
	for (const sub of ['tables', 'shared/tables']) {
		const files = await readdir(join(dir, sub)).catch(() => []);
		for (const f of files.filter((x) => x.endsWith('.yaml'))) {
			const parsed = parseTableYaml(await readFile(join(dir, sub, f), 'utf8'));
			if (parsed) tables.set(parsed.name, parsed);
		}
	}

	const rtNames: { name: string; table: string }[] = [];
	for (const sub of ['record-types', 'shared/record-types']) {
		const files = await readdir(join(dir, sub)).catch(() => []);
		for (const f of files.filter((x) => x.endsWith('.yaml'))) {
			const text = await readFile(join(dir, sub, f), 'utf8');
			const name = unquoteYaml(/^name:\s*(.+)$/m.exec(text)?.[1] ?? f.replace(/\.yaml$/, '').replace(/-/g, '_'));
			const table = unquoteYaml(/^table:\s*(.+)$/m.exec(text)?.[1] ?? name);
			rtNames.push({ name, table });
		}
	}
	if (rtNames.length === 0) {
		for (const t of tables.values()) rtNames.push({ name: t.name, table: t.name });
	}

	const schemas: Record<string, JsonSchema> = {};
	const paths: Record<string, Record<string, unknown>> = {};
	const systemProps: Record<string, JsonSchema> = {
		id: { type: 'string' },
		version: { type: 'integer' },
		created_at: { type: 'string' },
		updated_at: { type: 'string' },
		created_by: { type: 'string' },
		updated_by: { type: 'string' },
		archived_at: { type: ['string', 'null'] },
	};

	for (const rt of rtNames) {
		const table = tables.get(rt.table);
		const P = pascal(rt.name);
		const readProps: Record<string, JsonSchema> = { ...systemProps };
		const createProps: Record<string, JsonSchema> = {};
		const createReq: string[] = [];
		for (const f of table?.fields ?? []) {
			const s = fieldTypeToJsonSchema(f.type, f.options);
			readProps[f.name] = s;
			createProps[f.name] = s;
			if (f.required) createReq.push(f.name);
		}
		schemas[P] = { type: 'object', properties: readProps, required: ['id', 'version', 'created_at', 'updated_at'] };
		schemas[`${P}Create`] = {
			type: 'object',
			properties: createProps,
			...(createReq.length ? { required: createReq } : {}),
		};
		schemas[`${P}Update`] = { type: 'object', properties: createProps };
		paths[`/${rt.name}`] = { get: {} };
	}

	const queryFiles = await readdir(join(dir, 'queries')).catch(() => []);
	for (const f of queryFiles.filter((x) => x.endsWith('.yaml'))) {
		const text = await readFile(join(dir, 'queries', f), 'utf8');
		const name = unquoteYaml(/^name:\s*(.+)$/m.exec(text)?.[1] ?? f.replace(/\.yaml$/, '').replace(/-/g, '_'));
		paths[`/_queries/${name}`] = { get: {} };
	}

	const fnFiles = await readdir(join(dir, 'functions')).catch(() => []);
	for (const f of fnFiles.filter((x) => x.endsWith('.yaml'))) {
		const text = await readFile(join(dir, 'functions', f), 'utf8');
		const name = unquoteYaml(/^name:\s*(.+)$/m.exec(text)?.[1] ?? f.replace(/\.yaml$/, '').replace(/-/g, '_'));
		const triggerKind = unquoteYaml(/kind:\s*(.+)$/m.exec(text)?.[1] ?? '');
		if (triggerKind === 'action') paths[`/_actions/${name}`] = { post: {} };
		else if (triggerKind === 'http') paths[`/fn/${name}`] = { post: {} };
	}

	const baseUrl = opts.baseUrl ?? state.url ?? 'https://api.sharable.work';
	const workspace = opts.workspace ?? state.workspace ?? 'your-workspace';
	return generateTypesFromOpenApi(
		{
			openapi: '3.1.0',
			info: { title: appTitle },
			servers: [{ url: `${baseUrl.replace(/\/$/, '')}/api/w/${workspace}/apps/${appSlug}/v1` }],
			paths,
			components: { schemas },
		},
		{ baseUrl, workspace, app: appSlug, oauthClientId },
	);
}

/** Run `sharable typegen` end-to-end and write the output TypeScript file. */
export async function runTypegen(opts: {
	app?: string;
	openapi?: string;
	dir?: string;
	out?: string;
	workspace?: string;
	api?: Api;
	fetchImpl?: FetchLike;
}): Promise<TypegenResult & { outPath: string }> {
	let result: TypegenResult;
	const fetchImpl = opts.fetchImpl ?? ((u, i) => fetch(u, i));

	if (opts.openapi) {
		let doc: OpenApiDocument;
		if (/^https?:\/\//i.test(opts.openapi)) {
			const headers: Record<string, string> = {};
			if (opts.api?.creds.token) headers.authorization = `Bearer ${opts.api.creds.token}`;
			const res = await fetchImpl(opts.openapi, { method: 'GET', headers });
			if (!res.ok) throw new Error(`Failed to fetch OpenAPI spec (${res.status}) from ${opts.openapi}`);
			doc = (await res.json()) as OpenApiDocument;
		} else {
			doc = JSON.parse(await readFile(opts.openapi, 'utf8')) as OpenApiDocument;
		}
		result = generateTypesFromOpenApi(doc, {
			workspace: opts.workspace,
			app: opts.app,
		});
	} else if (opts.app && opts.api) {
		const ws = opts.workspace ?? (await opts.api.workspace());
		let doc: OpenApiDocument;
		try {
			doc = await opts.api.request<OpenApiDocument>(
				'GET',
				`/api/w/${encodeURIComponent(ws)}/apps/${encodeURIComponent(opts.app)}/v1/openapi.json`,
			);
		} catch {
			doc = await opts.api.request<OpenApiDocument>(
				'GET',
				`/api/w/${encodeURIComponent(ws)}/apps/${encodeURIComponent(opts.app)}/preview/v1/openapi.json`,
			);
		}
		result = generateTypesFromOpenApi(doc, {
			baseUrl: opts.api.creds.url,
			workspace: ws,
			app: opts.app,
		});
	} else {
		const dir = opts.dir ?? '.';
		result = await generateTypesFromLocalPackage(dir, {
			workspace: opts.workspace,
			app: opts.app,
		});
	}

	const outPath = opts.out ?? 'sharable.types.ts';
	await mkdir(dirname(outPath), { recursive: true });
	await writeFile(outPath, result.code, 'utf8');
	return { ...result, outPath };
}
