/**
 * OpenAPI 3.1 for one app's Data API (§14.2), generated from the same resolved record types, queries, actions,
 * approvals, files, comments, and HTTP functions the server enforces: what the document says is exactly what the
 * API accepts, for the person who asked.
 */
import type { AppRuntime } from '@sharablework/core';
import { type ActionInput, type FunctionDef, jsonSchemaFor, type QueryDef } from '@sharablework/metadata';

const problem = { $ref: '#/components/schemas/Problem' };

function errors(...codes: number[]) {
	const out: Record<string, unknown> = {};
	for (const code of codes)
		out[code] = { description: 'Problem', content: { 'application/problem+json': { schema: problem } } };
	return out;
}

export interface OpenApiExtras {
	queries?: QueryDef[];
	endpoints?: FunctionDef[];
	/** Base API URL (e.g. `https://api.sharable.work`), used to advertise OAuth 2.1 authorization & token URLs. */
	apiOrigin?: string;
}

function fieldTypeToJsonSchema(type: string, options?: string[]): Record<string, unknown> {
	if (options?.length) return { type: 'string', enum: options };
	switch (type) {
		case 'number':
		case 'currency':
		case 'percent':
		case 'rating':
			return { type: 'number' };
		case 'boolean':
			return { type: 'boolean' };
		case 'date':
			return { type: 'string', format: 'date' };
		case 'datetime':
			return { type: 'string', format: 'date-time' };
		case 'email':
			return { type: 'string', format: 'email' };
		case 'url':
			return { type: 'string', format: 'uri' };
		case 'multiSelect':
			return { type: 'array', items: { type: 'string' } };
		case 'json':
			return { type: 'object', additionalProperties: true };
		default:
			return { type: 'string' };
	}
}

function actionInputSchema(inputs: ActionInput[]): Record<string, unknown> {
	const properties: Record<string, unknown> = {};
	const required: string[] = [];
	for (const inp of inputs) {
		properties[inp.name] = {
			...fieldTypeToJsonSchema(inp.type, inp.options),
			...(inp.label ? { title: inp.label } : {}),
		};
		if (inp.required) required.push(inp.name);
	}
	return {
		type: 'object',
		properties,
		...(required.length ? { required } : {}),
		additionalProperties: true,
	};
}

export function openApiFor(rt: AppRuntime, baseUrl: string, extras: OpenApiExtras = {}): Record<string, unknown> {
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
		RecordComment: {
			type: 'object',
			properties: {
				id: { type: 'string' },
				recordId: { type: 'string' },
				recordType: { type: 'string' },
				authorId: { type: 'string' },
				authorName: { type: 'string' },
				body: { type: 'string' },
				mentions: { type: 'array', items: { type: 'string' } },
				createdAt: { type: 'string', format: 'date-time' },
			},
			required: ['id', 'body', 'createdAt'],
		},
		Approval: {
			type: 'object',
			properties: {
				id: { type: 'string' },
				recordType: { type: 'string' },
				recordId: { type: 'string' },
				field: { type: 'string' },
				fromState: { type: ['string', 'null'] },
				toState: { type: 'string' },
				status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'cancelled'] },
				requestedBy: { type: 'string' },
				note: { type: ['string', 'null'] },
				decisionNote: { type: ['string', 'null'] },
				decidedBy: { type: ['string', 'null'] },
				createdAt: { type: 'string', format: 'date-time' },
				decidedAt: { type: ['string', 'null'], format: 'date-time' },
			},
			required: ['id', 'recordType', 'recordId', 'toState', 'status', 'createdAt'],
		},
		RecordFileRef: {
			type: 'object',
			properties: {
				id: { type: 'string' },
				name: { type: 'string' },
				mime: { type: 'string' },
				size: { type: 'integer' },
				url: { type: 'string' },
			},
			required: ['id', 'name', 'mime', 'size'],
		},
		ActionRunResult: {
			type: 'object',
			properties: {
				status: { type: 'string', enum: ['succeeded', 'failed'] },
				output: {},
				error: { type: 'string' },
				run: { type: 'string' },
			},
			required: ['status', 'run'],
		},
		QueryResult: {
			type: 'object',
			properties: {
				rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
			},
			required: ['rows'],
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

	const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };

	// -----------------------------------------------------------------------------------------
	// Record CRUD, comments, and lifecycle approval requests
	// -----------------------------------------------------------------------------------------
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

		// Comments on this record type
		paths[`/${r.name}/{id}/_comments`] = {
			parameters: [idParam],
			get: {
				tags: ['Comments'],
				operationId: `list_${r.name}_comments`,
				summary: `List comments on a ${r.label.toLowerCase()}`,
				responses: {
					200: {
						description: 'Comments',
						content: {
							'application/json': {
								schema: {
									type: 'object',
									properties: { items: { type: 'array', items: { $ref: '#/components/schemas/RecordComment' } } },
									required: ['items'],
								},
							},
						},
					},
					...errors(401, 403, 404),
				},
			},
			post: {
				tags: ['Comments'],
				operationId: `create_${r.name}_comment`,
				summary: `Add a comment on a ${r.label.toLowerCase()}`,
				requestBody: {
					required: true,
					content: {
						'application/json': {
							schema: {
								type: 'object',
								properties: {
									body: { type: 'string', minLength: 1 },
									mentions: { type: 'array', items: { type: 'string' } },
								},
								required: ['body'],
							},
						},
					},
				},
				responses: {
					201: {
						description: 'Comment created',
						content: { 'application/json': { schema: { $ref: '#/components/schemas/RecordComment' } } },
					},
					...errors(400, 401, 403, 404, 422),
				},
			},
		};
		paths[`/${r.name}/{id}/_comments/{commentId}`] = {
			parameters: [idParam, { name: 'commentId', in: 'path', required: true, schema: { type: 'string' } }],
			delete: {
				tags: ['Comments'],
				operationId: `delete_${r.name}_comment`,
				summary: `Delete a comment on a ${r.label.toLowerCase()}`,
				responses: { 204: { description: 'Deleted' }, ...errors(401, 403, 404) },
			},
		};

		// Approval request on a record
		if (r.lifecycle || r.operations.update) {
			paths[`/${r.name}/{id}/_approvals`] = {
				parameters: [idParam],
				post: {
					tags: ['Approvals'],
					operationId: `request_${r.name}_approval`,
					summary: `Request a governed lifecycle approval for a ${r.label.toLowerCase()}`,
					requestBody: {
						required: true,
						content: {
							'application/json': {
								schema: {
									type: 'object',
									properties: {
										to: { type: 'string', description: 'Target lifecycle state.' },
										note: { type: 'string', description: 'Optional note for approvers.' },
									},
									required: ['to'],
								},
							},
						},
					},
					responses: {
						201: {
							description: 'Approval requested',
							content: { 'application/json': { schema: { $ref: '#/components/schemas/Approval' } } },
						},
						...errors(400, 401, 403, 404, 422),
					},
				},
			};
		}
	}

	// -----------------------------------------------------------------------------------------
	// Queries (`/_queries/:query`)
	// -----------------------------------------------------------------------------------------
	const queryParams = [
		{
			name: 'params',
			in: 'query',
			schema: { type: 'string' },
			description: 'JSON object of named query parameters.',
		},
		{
			name: 'pageFilter',
			in: 'query',
			schema: { type: 'string' },
			description: 'JSON array of filter conditions: [{"field","op","value"}].',
		},
	];
	const queries = extras.queries ?? [];
	if (queries.length > 0) {
		for (const q of queries) {
			const rowProps: Record<string, unknown> = {};
			for (const g of q.groupBy ?? []) rowProps[g.field] = { type: ['string', 'number', 'boolean', 'null'] };
			for (const m of q.measures) rowProps[m.name] = { type: ['number', 'null'] };
			const rowSchemaName = `${pascal(q.name)}QueryRow`;
			schemas[rowSchemaName] = {
				type: 'object',
				properties: rowProps,
				additionalProperties: true,
			};
			paths[`/_queries/${q.name}`] = {
				get: {
					tags: ['Queries'],
					operationId: `run_query_${q.name}`,
					summary: `Run query '${q.name}'`,
					parameters: queryParams,
					responses: {
						200: {
							description: 'Aggregated query rows',
							content: {
								'application/json': {
									schema: {
										type: 'object',
										properties: {
											rows: { type: 'array', items: { $ref: `#/components/schemas/${rowSchemaName}` } },
										},
										required: ['rows'],
									},
								},
							},
						},
						...errors(400, 401, 403, 404),
					},
				},
			};
		}
	} else {
		paths['/_queries/{query}'] = {
			parameters: [{ name: 'query', in: 'path', required: true, schema: { type: 'string' } }],
			get: {
				tags: ['Queries'],
				operationId: 'run_query',
				summary: 'Run a named aggregate query',
				parameters: queryParams,
				responses: {
					200: {
						description: 'Aggregated query rows',
						content: { 'application/json': { schema: { $ref: '#/components/schemas/QueryResult' } } },
					},
					...errors(400, 401, 403, 404),
				},
			},
		};
	}

	// -----------------------------------------------------------------------------------------
	// Actions (`/_actions/:name`)
	// -----------------------------------------------------------------------------------------
	const actions = rt.actions ?? [];
	if (actions.length > 0) {
		for (const a of actions) {
			const inputSchemaName = `${pascal(a.name)}ActionInput`;
			schemas[inputSchemaName] = actionInputSchema(a.inputs ?? []);
			paths[`/_actions/${a.name}`] = {
				post: {
					tags: ['Actions'],
					operationId: `run_action_${a.name}`,
					summary: a.label,
					...(a.description ? { description: a.description } : {}),
					requestBody: {
						required: false,
						content: {
							'application/json': {
								schema: {
									type: 'object',
									properties: {
										...(a.recordType
											? a.bulk
												? { recordIds: { type: 'array', items: { type: 'string' } }, recordId: { type: 'string' } }
												: { recordId: { type: 'string' }, recordIds: { type: 'array', items: { type: 'string' } } }
											: {}),
										input: { $ref: `#/components/schemas/${inputSchemaName}` },
										steps: { type: 'object', additionalProperties: true },
									},
								},
							},
						},
					},
					responses: {
						200: {
							description: 'Action succeeded',
							content: { 'application/json': { schema: { $ref: '#/components/schemas/ActionRunResult' } } },
						},
						422: {
							description: 'Action failed',
							content: { 'application/json': { schema: { $ref: '#/components/schemas/ActionRunResult' } } },
						},
						...errors(400, 401, 403, 404),
					},
				},
			};
		}
	} else {
		paths['/_actions/{name}'] = {
			parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
			post: {
				tags: ['Actions'],
				operationId: 'run_action',
				summary: 'Run a named app action',
				requestBody: {
					required: false,
					content: {
						'application/json': {
							schema: {
								type: 'object',
								properties: {
									recordId: { type: 'string' },
									recordIds: { type: 'array', items: { type: 'string' } },
									input: { type: 'object', additionalProperties: true },
									steps: { type: 'object', additionalProperties: true },
								},
							},
						},
					},
				},
				responses: {
					200: {
						description: 'Action succeeded',
						content: { 'application/json': { schema: { $ref: '#/components/schemas/ActionRunResult' } } },
					},
					422: {
						description: 'Action failed',
						content: { 'application/json': { schema: { $ref: '#/components/schemas/ActionRunResult' } } },
					},
					...errors(400, 401, 403, 404),
				},
			},
		};
	}

	// -----------------------------------------------------------------------------------------
	// Approvals (`/_approvals`)
	// -----------------------------------------------------------------------------------------
	paths['/_approvals'] = {
		get: {
			tags: ['Approvals'],
			operationId: 'list_approvals',
			summary: 'List lifecycle approval requests',
			parameters: [
				{
					name: 'status',
					in: 'query',
					schema: { type: 'string', enum: ['pending', 'approved', 'rejected', 'cancelled'] },
				},
				{ name: 'recordType', in: 'query', schema: { type: 'string' } },
				{ name: 'recordId', in: 'query', schema: { type: 'string' } },
			],
			responses: {
				200: {
					description: 'Approvals',
					content: {
						'application/json': {
							schema: {
								type: 'object',
								properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Approval' } } },
								required: ['items'],
							},
						},
					},
				},
				...errors(401, 403, 404),
			},
		},
	};
	const decisionBody = {
		required: false,
		content: {
			'application/json': {
				schema: { type: 'object', properties: { note: { type: 'string' } } },
			},
		},
	};
	paths['/_approvals/{id}/approve'] = {
		parameters: [idParam],
		post: {
			tags: ['Approvals'],
			operationId: 'approve_approval',
			summary: 'Approve a pending approval request',
			requestBody: decisionBody,
			responses: {
				200: {
					description: 'Approved',
					content: { 'application/json': { schema: { $ref: '#/components/schemas/Approval' } } },
				},
				...errors(400, 401, 403, 404, 422),
			},
		},
	};
	paths['/_approvals/{id}/reject'] = {
		parameters: [idParam],
		post: {
			tags: ['Approvals'],
			operationId: 'reject_approval',
			summary: 'Reject a pending approval request',
			requestBody: decisionBody,
			responses: {
				200: {
					description: 'Rejected',
					content: { 'application/json': { schema: { $ref: '#/components/schemas/Approval' } } },
				},
				...errors(400, 401, 403, 404, 422),
			},
		},
	};
	paths['/_approvals/{id}/cancel'] = {
		parameters: [idParam],
		post: {
			tags: ['Approvals'],
			operationId: 'cancel_approval',
			summary: 'Cancel a pending approval request',
			responses: {
				200: {
					description: 'Cancelled',
					content: { 'application/json': { schema: { $ref: '#/components/schemas/Approval' } } },
				},
				...errors(400, 401, 403, 404),
			},
		},
	};

	// -----------------------------------------------------------------------------------------
	// Files (`/_files`)
	// -----------------------------------------------------------------------------------------
	paths['/_files'] = {
		post: {
			tags: ['Files'],
			operationId: 'upload_file',
			summary: 'Upload a governed file attachment (up to 25 MB)',
			parameters: [
				{
					name: 'name',
					in: 'query',
					schema: { type: 'string' },
					description: 'Filename when uploading raw binary bytes instead of multipart/form-data.',
				},
			],
			requestBody: {
				required: true,
				content: {
					'multipart/form-data': {
						schema: {
							type: 'object',
							properties: { file: { type: 'string', format: 'binary' } },
							required: ['file'],
						},
					},
					'application/octet-stream': {
						schema: { type: 'string', format: 'binary' },
					},
				},
			},
			responses: {
				201: {
					description: 'Uploaded file metadata',
					content: { 'application/json': { schema: { $ref: '#/components/schemas/RecordFileRef' } } },
				},
				...errors(400, 401, 403),
			},
		},
	};
	paths['/_files/{id}'] = {
		parameters: [idParam],
		get: {
			tags: ['Files'],
			operationId: 'download_file',
			summary: 'Download a governed file attachment',
			parameters: [
				{
					name: 'download',
					in: 'query',
					schema: { type: 'string', enum: ['1'] },
					description: 'Pass download=1 to force Content-Disposition: attachment.',
				},
			],
			responses: {
				200: {
					description: 'File content',
					content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
				},
				...errors(401, 403, 404),
			},
		},
	};

	// -----------------------------------------------------------------------------------------
	// HTTP Endpoint Functions (`/fn/:name`)
	// -----------------------------------------------------------------------------------------
	const endpoints = extras.endpoints ?? [];
	const buildEndpointItem = (
		fnName: string,
		label: string,
		description: string | undefined,
		methods: ('GET' | 'POST')[],
	) => {
		const item: Record<string, unknown> = {};
		if (methods.includes('GET')) {
			item.get = {
				tags: ['Functions'],
				operationId: `call_fn_get_${fnName}`,
				summary: label,
				...(description ? { description } : {}),
				responses: {
					200: {
						description: 'Function response',
						content: {
							'application/json': { schema: {} },
							'text/plain': { schema: { type: 'string' } },
						},
					},
					...errors(400, 401, 403, 404, 502),
				},
			};
		}
		if (methods.includes('POST')) {
			item.post = {
				tags: ['Functions'],
				operationId: `call_fn_post_${fnName}`,
				summary: label,
				...(description ? { description } : {}),
				requestBody: {
					required: false,
					content: {
						'application/json': { schema: { type: 'object', additionalProperties: true } },
						'text/plain': { schema: { type: 'string' } },
					},
				},
				responses: {
					200: {
						description: 'Function response',
						content: {
							'application/json': { schema: {} },
							'text/plain': { schema: { type: 'string' } },
						},
					},
					...errors(400, 401, 403, 404, 502),
				},
			};
		}
		return item;
	};
	if (endpoints.length > 0) {
		for (const fn of endpoints) {
			const methods =
				fn.trigger.kind === 'http' && fn.trigger.methods?.length
					? fn.trigger.methods
					: (['GET', 'POST'] as ('GET' | 'POST')[]);
			paths[`/fn/${fn.name}`] = buildEndpointItem(fn.name, fn.label, fn.description, methods);
		}
	} else {
		paths['/fn/{name}'] = {
			parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
			...buildEndpointItem('endpoint', 'Call a governed HTTP function endpoint', undefined, ['GET', 'POST']),
		};
	}

	// -----------------------------------------------------------------------------------------
	// Realtime SSE (`/_events`)
	// -----------------------------------------------------------------------------------------
	paths['/_events'] = {
		get: {
			tags: ['Realtime'],
			operationId: 'subscribe_events',
			summary: 'Subscribe to live app invalidation events (Server-Sent Events)',
			responses: {
				200: {
					description: 'SSE event stream (`ready`, `record.changed`, `comment.created`, `ping`)',
					content: { 'text/event-stream': { schema: { type: 'string' } } },
				},
				...errors(401, 403, 404, 503),
			},
		},
	};

	const apiOrigin =
		extras.apiOrigin ??
		(() => {
			try {
				return new URL(baseUrl).origin;
			} catch {
				return '';
			}
		})();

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
					bearerFormat: 'JWT',
					description:
						'An OAuth 2.1 PKCE JWT access token issued for this app, a Data API key (Studio → Connect & API), or a signed-in session token.',
				},
				...(apiOrigin
					? {
							oauth2: {
								type: 'oauth2',
								description: 'OAuth 2.1 Authorization Code + PKCE for browser SPAs and external frontends.',
								flows: {
									authorizationCode: {
										authorizationUrl: `${apiOrigin}/api/auth/oauth2/authorize`,
										tokenUrl: `${apiOrigin}/api/auth/oauth2/token`,
										scopes: {
											openid: 'Verify identity',
											profile: 'Read profile name',
											email: 'Read email address',
											offline_access: 'Issue refresh tokens',
											sharable: 'Access this Sharable app Data API with your permissions',
										},
									},
								},
							},
						}
					: {}),
			},
		},
	};
}

function pascal(s: string): string {
	return s.replace(/(^|_)([a-z0-9])/g, (_, __, ch: string) => ch.toUpperCase());
}
