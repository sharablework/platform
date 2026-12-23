/**
 * The data API for functions (§9.5 `data`): `/api/fn/v1/records/:dataType[/:id]`, reached only with the
 * per-invocation data token. The token names the app, the function, the app owner it acts as and the data it
 * declared; each request is checked against those capabilities, then runs through the data plane as the owner on
 * channel `function`, so the owner's own access and the data rules apply as well. No other route takes the token.
 */
import { type Core, type EgressRequest, egress } from '@sharablework/core';
import { ProblemError } from '@sharablework/metadata';
import { Hono } from 'hono';
import type { Env } from './context.ts';
import { recordRoutes } from './records-routes.ts';

const OPS: Record<string, string> = { GET: 'read', HEAD: 'read', POST: 'create', PATCH: 'update', DELETE: 'delete' };

/**
 * The egress proxy for functions (§9.3 `fetch`): `POST /api/fn/v1/fetch` with the data token. Only the hosts the
 * function declared, over https, never private addresses; each call is in the usage log.
 */
export function functionFetchRoute(core: Core): Hono<Env> {
	const r = new Hono<Env>();
	r.post('/', async (c) => {
		const auth = c.req.header('authorization') ?? '';
		const token = auth.startsWith('Bearer sfn.') ? auth.slice('Bearer '.length) : '';
		if (!token) throw new ProblemError('unauthorized', 'Send the function’s data token.');
		const claims = core.functions.verifyToken(token);
		const body = (await c.req.json().catch(() => ({}))) as EgressRequest;
		if (typeof body.url !== 'string') throw new ProblemError('badRequest', 'Send the url to call.');
		const res = await egress(core.host, body, claims.n ?? []);
		await core.functions.noteEgress(claims, new URL(body.url).hostname, res.status);
		return c.json(res);
	});
	return r;
}

/** Models for functions (§9.3 `ai.generate`): `POST /api/fn/v1/ai` with the data token. */
export function functionAiRoute(core: Core): Hono<Env> {
	const r = new Hono<Env>();
	r.post('/', async (c) => {
		const auth = c.req.header('authorization') ?? '';
		const token = auth.startsWith('Bearer sfn.') ? auth.slice('Bearer '.length) : '';
		if (!token) throw new ProblemError('unauthorized', 'Send the function’s data token.');
		const claims = core.functions.verifyToken(token);
		return c.json(await core.functions.generate(claims, (await c.req.json().catch(() => ({}))) as never));
	});
	return r;
}

/** Governed app file reads for functions (`ctx.files.read`): `GET /api/fn/v1/files/:id` with the data token. */
export function functionFilesRoute(core: Core): Hono<Env> {
	const r = new Hono<Env>();
	r.get('/:id', async (c) => {
		const auth = c.req.header('authorization') ?? '';
		const token = auth.startsWith('Bearer sfn.') ? auth.slice('Bearer '.length) : '';
		if (!token) throw new ProblemError('unauthorized', 'Send the function’s data token.');
		const claims = core.functions.verifyToken(token);
		const id = c.req.param('id') ?? '';
		const f = await core.functions.readFile(claims, id);
		return c.json({
			id: f.id,
			name: f.name,
			size: f.size,
			mime: f.mime,
			base64: Buffer.from(f.bytes).toString('base64'),
		});
	});
	return r;
}

export function functionRoutes(core: Core): Hono<Env> {
	const fn = new Hono<Env>();
	fn.use('*', async (c, next) => {
		const auth = c.req.header('authorization') ?? '';
		const token = auth.startsWith('Bearer sfn.') ? auth.slice('Bearer '.length) : '';
		if (!token) throw new ProblemError('unauthorized', 'Send the function’s data token.');
		const claims = core.functions.verifyToken(token);
		// Only plain record reads and writes: no summaries, history or restore.
		const parts = c.req.path
			.replace(/^.*\/api\/fn\/v1\/records\/?/, '')
			.split('/')
			.filter(Boolean);
		const op = OPS[c.req.method];
		const shapeOk =
			op &&
			parts.length >= 1 &&
			parts.length <= 2 &&
			!parts[0].startsWith('_') &&
			(parts.length === 1 ? op === 'read' || op === 'create' : op !== 'create');
		if (!shapeOk) throw new ProblemError('notFound', 'Functions can list, read, add, change and delete records only.');
		const dataType = decodeURIComponent(parts[0]);
		if (!core.functions.allows(claims, dataType, undefined, op))
			throw new ProblemError(
				'forbidden',
				`This automation didn’t declare '${op}' on '${dataType}'. Add it to its capabilities.`,
			);
		const p = await core.functions.principalForToken(claims);
		c.set('principal', { ...p, workspaceSlug: '' });
		c.set('fnToken', claims);
		await next();
	});
	fn.route(
		'/',
		recordRoutes(core, (_app, c) => {
			const t = c.get('fnToken') as NonNullable<Env['Variables']['fnToken']>;
			// Code that may call AI reads under the rules for AI: data kept from AI never reaches a prompt.
			return { app: t.a, draft: t.d, channel: t.g ? 'ai' : 'function', origin: 'system' };
		}),
	);
	return fn;
}
