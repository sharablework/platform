/** Record CRUD routes, shared by the Data API (through an app) and the Admin API (builders, on the draft). */
import type { CallOptions, Core, ListOptions } from '@sharablework/core';
import { canBuild, Filter, newId, ProblemError, type SortSpec } from '@sharablework/metadata';
import { type Context, Hono } from 'hono';
import { type Env, jsonBody } from './context.ts';

/** `?sort=-amount,name` → sort specs. */
export function parseSort(s: string | undefined): SortSpec[] | undefined {
	if (!s) return undefined;
	return s
		.split(',')
		.map((x) => x.trim())
		.filter(Boolean)
		.map((x) =>
			x.startsWith('-') ? { field: x.slice(1), direction: 'desc' as const } : { field: x, direction: 'asc' as const },
		);
}

/** `?pageFilter=[{field, op, value}]`: a dashboard's filter bar; each condition is checked against the query's columns. */
export function parsePageFilter(s: string | undefined): { field: string; op: string; value?: unknown }[] | undefined {
	if (!s) return undefined;
	const raw = (() => {
		try {
			return JSON.parse(s);
		} catch {
			throw new ProblemError('badRequest', "'pageFilter' must be a JSON list of conditions.");
		}
	})();
	if (!Array.isArray(raw) || raw.length > 20)
		throw new ProblemError('badRequest', "'pageFilter' must be a list of conditions.");
	return raw.map((c) => {
		const r = Filter.safeParse(c);
		if (!r.success || !('field' in r.data))
			throw new ProblemError('badRequest', "'pageFilter' holds a condition that isn't valid.");
		return r.data as { field: string; op: string; value?: unknown };
	});
}

export function parseFilter(s: string | undefined): Filter | undefined {
	if (!s) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(s);
	} catch {
		throw new ProblemError(
			'badRequest',
			'\'filter\' must be JSON, for example {"field":"stage","op":"eq","value":"won"}.',
		);
	}
	const r = Filter.safeParse(raw);
	if (!r.success) throw new ProblemError('badRequest', "'filter' is not a valid filter.");
	return r.data;
}

/** `totals=sum:amount,avg:discount`. */
function parseTotals(raw: string | undefined): ListOptions['totals'] {
	if (!raw) return undefined;
	return raw.split(',').map((part) => {
		const [fn, field] = part.split(':');
		if (!['sum', 'avg', 'min', 'max'].includes(fn) || !field)
			throw new ProblemError('badRequest', "'totals' looks like sum:amount,avg:discount.");
		return { fn: fn as 'sum', field };
	});
}

function parseParams(s: string | undefined): Record<string, unknown> | undefined {
	if (!s) return undefined;
	try {
		const v = JSON.parse(s);
		if (v && typeof v === 'object' && !Array.isArray(v)) return v;
	} catch {
		// fall through
	}
	throw new ProblemError('badRequest', "'params' must be a JSON object.");
}

/**
 * Routes under `/:recordType`. `options(c)` supplies the app and channel; the principal is already on the context.
 */
export function recordRoutes(
	core: Core,
	options: (appParam: string | undefined, c: Context<Env>) => CallOptions,
): Hono<Env> {
	const r = new Hono<Env>();
	// The web app says it is the UI; anything else is an API client. Channel feeds history and policies, not access.
	// Code (channel `function`) can't say it is anything else: data rules for code depend on it.
	const opts = (c: Context<Env>) => {
		const base = options(c.req.param('app'), c);
		// The view a change comes from names it on its record trail (§12.9): a hint, never a permission.
		const view = c.req.header('sharable-view');
		let o = view && /^[a-z][a-z0-9_]{0,80}$/.test(view) ? { ...base, view } : base;
		// A builder's change says which trail it made, refused or not, so the app can offer "See why" (§7.11.3).
		if (c.req.method !== 'GET' && canBuild(c.get('principal'))) {
			const trailId = newId('trl');
			c.header('sharable-trail', trailId);
			o = { ...o, trailId };
		}
		// A data API key is always the data API, whatever it says.
		return c.req.header('sharable-channel') === 'ui' && o.channel !== 'function' && !c.get('principal').apiKey
			? { ...o, channel: 'ui' as const }
			: o;
	};

	// Queries (§7.3), before the record routes so `_queries` is never read as a data type.
	r.get('/_queries/:query', async (c) =>
		c.json(
			await core.records.aggregate(c.get('principal'), c.req.param('query'), {
				...opts(c),
				params: parseParams(c.req.query('params')),
				pageFilter: parsePageFilter(c.req.query('pageFilter')),
			}),
		),
	);

	r.get('/:recordType', async (c) => {
		const q = c.req.query();
		const list: ListOptions = {
			...opts(c),
			filter: parseFilter(q.filter),
			sort: parseSort(q.sort),
			search: q.q ?? q.search,
			limit: q.limit ? Number(q.limit) : undefined,
			cursor: q.cursor,
			params: parseParams(q.params),
			includeArchived: q.archived === 'true',
			count: q.count === 'true',
			totals: parseTotals(q.totals),
		};
		return c.json(await core.records.list(c.get('principal'), c.req.param('recordType'), list));
	});

	r.post('/:recordType', async (c) => {
		const rec = await core.records.create(c.get('principal'), c.req.param('recordType'), await jsonBody(c), opts(c));
		return c.json(rec, 201, { location: `${c.req.path}/${rec.id}`, etag: `"${rec.version}"` });
	});

	r.get('/:recordType/:id', async (c) => {
		const rec = await core.records.get(c.get('principal'), c.req.param('recordType'), c.req.param('id'), {
			...opts(c),
			includeArchived: c.req.query('archived') === 'true',
		});
		return c.json(rec, 200, { etag: `"${rec.version}"` });
	});

	r.patch('/:recordType/:id', async (c) => {
		const ifMatch = c.req.header('if-match')?.replace(/"/g, '');
		const rec = await core.records.update(
			c.get('principal'),
			c.req.param('recordType'),
			c.req.param('id'),
			await jsonBody(c),
			{
				...opts(c),
				expectedVersion: ifMatch ? Number(ifMatch) : undefined,
			},
		);
		return c.json(rec, 200, { etag: `"${rec.version}"` });
	});

	r.delete('/:recordType/:id', async (c) => {
		await core.records.delete(c.get('principal'), c.req.param('recordType'), c.req.param('id'), opts(c));
		return c.body(null, 204);
	});

	r.post('/:recordType/:id/restore', async (c) => {
		return c.json(
			await core.records.restore(c.get('principal'), c.req.param('recordType'), c.req.param('id'), opts(c)),
		);
	});

	r.get('/:recordType/:id/history', async (c) => {
		return c.json({
			items: await core.records.history(c.get('principal'), c.req.param('recordType'), c.req.param('id'), opts(c)),
		});
	});

	return r;
}
