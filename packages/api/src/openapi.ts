/**
 * OpenAPI 3.1 for one app's Data API (§14.2), generated from the same resolved record types the server enforces:
 * what the document says is exactly what the API accepts, for the person who asked.
 */
import type { AppRuntime } from '@sharablework/core';
import { jsonSchemaFor } from '@sharablework/metadata';

const problem = { $ref: '#/components/schemas/Problem' };

function errors(...codes: number[]) {
	const out: Record<string, unknown> = {};
	for (const code of codes)
		out[code] = { description: 'Problem', content: { 'application/problem+json': { schema: problem } } };
	return out;
}

export function openApiFor(rt: AppRuntime, baseUrl: string): Record<string, unknown> {
	const paths: Record<string, unknown> = {};
	const schemas: Record<string, unknown> = {
		Problem: {
			type: 'object',
			properties: {
				type: { type: 'string' },
				title: { type: 'string' },
				status: { type: 'integer' },
				detail: { type: 'string' },
				errors: {
					type: 'array',
					items: {
						type: 'object',
						properties: { path: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } },
					},
				},
			},
			required: ['type', 'title', 'status'],
		},
	};
	const system = {
		id: { type: 'string' },
		version: { type: 'integer' },
		created_at: { type: 'string', format: 'date-time' },
		updated_at: { type: 'string', format: 'date-time' },
		created_by: { type: 'string' },
		updated_by: { type: 'string' },
		archived_at: { type: ['string', 'null'], format: 'date-time' },
	};
	for (const r of Object.values(rt.recordTypes)) {
		const name = pascal(r.name);
		const read = jsonSchemaFor(r, 'read') as { properties?: Record<string, unknown> };
		schemas[name] = {
			...read,
			properties: { ...system, ...(read.properties ?? {}) },
			description: r.description ?? r.label,
		};
		if (r.operations.create) schemas[`${name}Create`] = jsonSchemaFor(r, 'create');
		if (r.operations.update) schemas[`${name}Update`] = jsonSchemaFor(r, 'update');
		const ref = { $ref: `#/components/schemas/${name}` };
		const tag = r.pluralLabel;
		const collection: Record<string, unknown> = {
			get: {
				tags: [tag],
				operationId: `list_${r.name}`,
				summary: `List ${r.pluralLabel.toLowerCase()}`,
				parameters: [
					{
						name: 'filter',
						in: 'query',
						schema: { type: 'string' },
						description: 'Filter as JSON: {"field","op","value"} or {"and":[…]}.',
					},
					{
						name: 'sort',
						in: 'query',
						schema: { type: 'string' },
						description: 'Comma-separated fields; prefix with - for descending.',
					},
					{ name: 'q', in: 'query', schema: { type: 'string' }, description: 'Search text.' },
					{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500 } },
					{ name: 'cursor', in: 'query', schema: { type: 'string' } },
					{
						name: 'totals',
						in: 'query',
						schema: { type: 'string' },
						description: 'Totals over every matching record, e.g. sum:amount,avg:discount (sum, avg, min, max).',
					},
				],
				responses: {
					200: {
						description: 'A page of records',
						content: {
							'application/json': {
								schema: {
									type: 'object',
									properties: { items: { type: 'array', items: ref }, nextCursor: { type: ['string', 'null'] } },
								},
							},
						},
					},
					...errors(400, 401, 403, 404),
				},
			},
		};
		if (r.operations.create) {
			collection.post = {
				tags: [tag],
				operationId: `create_${r.name}`,
				summary: `Add a ${r.label.toLowerCase()}`,
				requestBody: {
					required: true,
					content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}Create` } } },
				},
				responses: {
					201: { description: 'Created', content: { 'application/json': { schema: ref } } },
					...errors(400, 401, 403, 422),
				},
			};
		}
		paths[`/${r.name}`] = collection;
		const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
		const item: Record<string, unknown> = {
			parameters: [idParam],
			get: {
				tags: [tag],
				operationId: `get_${r.name}`,
				summary: `Get a ${r.label.toLowerCase()}`,
				responses: {
					200: { description: 'The record', content: { 'application/json': { schema: ref } } },
					...errors(401, 403, 404),
				},
			},
		};
		if (r.operations.update) {
			item.patch = {
				tags: [tag],
				operationId: `update_${r.name}`,
				summary: `Change a ${r.label.toLowerCase()}`,
				parameters: [
					{
						name: 'If-Match',
						in: 'header',
						schema: { type: 'string' },
						description: 'The version you read, to avoid overwriting.',
					},
				],
				requestBody: {
					required: true,
					content: { 'application/json': { schema: { $ref: `#/components/schemas/${name}Update` } } },
				},
				responses: {
					200: { description: 'Updated', content: { 'application/json': { schema: ref } } },
					...errors(400, 401, 403, 404, 409, 422),
				},
			};
		}
		if (r.operations.delete) {
			item.delete = {
				tags: [tag],
				operationId: `delete_${r.name}`,
				summary: `Delete a ${r.label.toLowerCase()} (it can be restored)`,
				responses: { 204: { description: 'Deleted' }, ...errors(401, 403, 404) },
			};
			paths[`/${r.name}/{id}/restore`] = {
				parameters: [idParam],
				post: {
					tags: [tag],
					operationId: `restore_${r.name}`,
					summary: `Restore a deleted ${r.label.toLowerCase()}`,
					responses: {
						200: { description: 'Restored', content: { 'application/json': { schema: ref } } },
						...errors(401, 403, 404, 422),
					},
				},
			};
		}
		paths[`/${r.name}/{id}`] = item;
	}
	return {
		openapi: '3.1.0',
		info: { title: rt.app.name, version: '1', description: rt.app.description },
		servers: [{ url: baseUrl }],
		security: [{ bearer: [] }],
		paths,
		components: {
			schemas,
			securitySchemes: {
				bearer: {
					type: 'http',
					scheme: 'bearer',
					description: "A data API key for this app (Studio → the app → API keys), or a signed-in person's token.",
				},
			},
		},
	};
}

function pascal(s: string): string {
	return s.replace(/(^|_)([a-z0-9])/g, (_, __, ch: string) => ch.toUpperCase());
}
