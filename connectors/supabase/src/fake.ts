/**
 * In-memory fake Supabase PostgREST server (`SHARABLE_FAKE_SUPABASE=1`) for local development and tests.
 * Project URL: `acme-demo.supabase.co`, service_role key: `fake-supabase-service-role`.
 */

export interface FakeSupabase {
	host: string;
	token: string;
	tables: Map<string, Record<string, unknown>[]>;
	fetch: typeof fetch;
}

const OPENAPI_SPEC = {
	swagger: '2.0',
	paths: {
		'/': {},
		'/customers': {},
		'/invoices': {},
	},
	definitions: {
		customers: {
			required: ['id', 'email', 'company'],
			properties: {
				id: { type: 'string', format: 'uuid', description: 'Note:\nThis is a Primary Key.<pk/>' },
				company: { type: 'string', format: 'text' },
				email: { type: 'string', format: 'text' },
				phone: { type: 'string', format: 'text' },
				plan: { type: 'string', format: 'text', enum: ['free', 'pro', 'enterprise'] },
				annual_revenue: { type: 'number', format: 'numeric' },
				created_at: { type: 'string', format: 'timestamp with time zone' },
			},
		},
		invoices: {
			required: ['id', 'customer_id', 'amount', 'status'],
			properties: {
				id: { type: 'string', format: 'uuid', description: 'Note:\nThis is a Primary Key.<pk/>' },
				customer_id: { type: 'string', format: 'uuid' },
				amount: { type: 'number', format: 'numeric' },
				status: { type: 'string', format: 'text', enum: ['draft', 'sent', 'paid'] },
				issued_on: { type: 'string', format: 'date' },
			},
		},
	},
};

function unquotePostgrest(s: string): string {
	if (s.startsWith('"') && s.endsWith('"') && s.length >= 2)
		return s.slice(1, -1).replace(/\\(.)/g, '$1');
	return s;
}

function splitTopLevelCommas(s: string): string[] {
	const parts: string[] = [];
	let cur = '';
	let inQuote = false;
	let depth = 0;
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (ch === '\\' && inQuote && i + 1 < s.length) {
			cur += ch + s[++i];
			continue;
		}
		if (ch === '"') inQuote = !inQuote;
		else if (!inQuote && ch === '(') depth++;
		else if (!inQuote && ch === ')') depth = Math.max(0, depth - 1);
		else if (!inQuote && depth === 0 && ch === ',') {
			parts.push(cur);
			cur = '';
			continue;
		}
		cur += ch;
	}
	if (cur) parts.push(cur);
	return parts;
}

function matchesCondition(row: Record<string, unknown>, field: string, expr: string): boolean {
	const raw = row[field];
	if (expr.startsWith('eq.')) return String(raw ?? '') === unquotePostgrest(expr.slice(3));
	if (expr.startsWith('neq.')) return String(raw ?? '') !== unquotePostgrest(expr.slice(4));
	if (expr.startsWith('gt.')) return Number(raw) > Number(unquotePostgrest(expr.slice(3)));
	if (expr.startsWith('gte.')) return Number(raw) >= Number(unquotePostgrest(expr.slice(4)));
	if (expr.startsWith('lt.')) return Number(raw) < Number(unquotePostgrest(expr.slice(3)));
	if (expr.startsWith('lte.')) return Number(raw) <= Number(unquotePostgrest(expr.slice(4)));
	if (expr.startsWith('ilike.')) {
		const needle = unquotePostgrest(expr.slice(6)).replace(/\*/g, '').toLowerCase();
		return String(raw ?? '')
			.toLowerCase()
			.includes(needle);
	}
	if (expr.startsWith('in.(') && expr.endsWith(')')) {
		const vals = splitTopLevelCommas(expr.slice(4, -1)).map((s) => unquotePostgrest(s.trim()));
		return vals.includes(String(raw ?? ''));
	}
	if (expr === 'is.null') return raw === null || raw === undefined;
	if (expr === 'not.is.null') return raw !== null && raw !== undefined;
	return true;
}

export function fakeSupabase(): FakeSupabase {
	const host = 'acme-demo.supabase.co';
	const token = 'fake-supabase-service-role';
	let seq = 100;

	const tables = new Map<string, Record<string, unknown>[]>([
		[
			'customers',
			[
				{
					id: 'cust-1',
					company: 'Acme Corp',
					email: 'ops@acme.example',
					phone: '+1-555-0101',
					plan: 'enterprise',
					annual_revenue: 120000,
					created_at: '2026-01-15T10:00:00Z',
				},
				{
					id: 'cust-2',
					company: 'Northwind Labs',
					email: 'team@northwind.example',
					phone: '+1-555-0102',
					plan: 'pro',
					annual_revenue: 48000,
					created_at: '2026-02-10T10:00:00Z',
				},
				{
					id: 'cust-3',
					company: 'Globex Retail',
					email: 'hello@globex.example',
					phone: '+1-555-0103',
					plan: 'enterprise',
					annual_revenue: 95000,
					created_at: '2026-02-20T10:00:00Z',
				},
				{
					id: 'cust-4',
					company: 'Initech Studio',
					email: 'admin@initech.example',
					phone: '+1-555-0104',
					plan: 'free',
					annual_revenue: 0,
					created_at: '2026-03-05T10:00:00Z',
				},
			],
		],
		[
			'invoices',
			[
				{ id: 'inv-1', customer_id: 'cust-1', amount: 10000, status: 'paid', issued_on: '2026-01-20' },
				{ id: 'inv-2', customer_id: 'cust-2', amount: 4000, status: 'paid', issued_on: '2026-02-15' },
				{ id: 'inv-3', customer_id: 'cust-3', amount: 8500, status: 'sent', issued_on: '2026-02-25' },
			],
		],
	]);

	const fakeFetch: typeof fetch = async (input, init) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
		const headers = new Headers(init?.headers);
		if (headers.get('apikey') !== token) {
			return new Response(JSON.stringify({ message: 'Invalid API key' }), {
				status: 401,
				headers: { 'content-type': 'application/json' },
			});
		}

		const method = (init?.method ?? 'GET').toUpperCase();
		if (url.pathname === '/rest/v1/' || url.pathname === '/rest/v1') {
			return new Response(JSON.stringify(OPENAPI_SPEC), {
				status: 200,
				headers: { 'content-type': 'application/openapi+json' },
			});
		}

		const tableName = decodeURIComponent(url.pathname.replace(/^\/rest\/v1\//, ''));
		const rows = tables.get(tableName);
		if (!rows) {
			return new Response(JSON.stringify({ message: `Table ${tableName} not found` }), {
				status: 404,
				headers: { 'content-type': 'application/json' },
			});
		}

		if (method === 'GET') {
			let filtered = [...rows];
			for (const [k, v] of url.searchParams.entries()) {
				if (k === 'select' || k === 'order' || k === 'limit' || k === 'offset') continue;
				if (k === 'or' && v.startsWith('(') && v.endsWith(')')) {
					const parts = splitTopLevelCommas(v.slice(1, -1));
					filtered = filtered.filter((row) =>
						parts.some((p) => {
							const dot = p.indexOf('.');
							return matchesCondition(row, p.slice(0, dot), p.slice(dot + 1));
						}),
					);
				} else if (k === 'and' && v.startsWith('(') && v.endsWith(')')) {
					const parts = splitTopLevelCommas(v.slice(1, -1));
					filtered = filtered.filter((row) =>
						parts.every((p) => {
							const dot = p.indexOf('.');
							return matchesCondition(row, p.slice(0, dot), p.slice(dot + 1));
						}),
					);
				} else {
					filtered = filtered.filter((row) => matchesCondition(row, k, v));
				}
			}

			const order = url.searchParams.get('order');
			if (order) {
				const specs = order.split(',').map((s) => {
					const [field, dir] = s.split('.');
					return { field, desc: dir === 'desc' };
				});
				filtered.sort((a, b) => {
					for (const s of specs) {
						const av = a[s.field];
						const bv = b[s.field];
						if (av === bv) continue;
						if (av === null || av === undefined) return 1;
						if (bv === null || bv === undefined) return -1;
						return av < bv ? (s.desc ? 1 : -1) : s.desc ? -1 : 1;
					}
					return 0;
				});
			}

			const offset = Number(url.searchParams.get('offset') ?? 0);
			const limit = Number(url.searchParams.get('limit') ?? 500);
			const page = filtered.slice(offset, offset + limit);
			const select = url.searchParams.get('select');
			const cols = select && select !== '*' ? select.split(',') : null;
			const projected = cols
				? page.map((r) => Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, r[c]])))
				: page;

			return new Response(JSON.stringify(projected), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}

		if (method === 'POST') {
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
			const row = { id: body.id ?? `${tableName}-${++seq}`, ...body };
			rows.push(row);
			return new Response(JSON.stringify([row]), {
				status: 201,
				headers: { 'content-type': 'application/json' },
			});
		}

		if (method === 'PATCH') {
			const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
			const updated: Record<string, unknown>[] = [];
			for (const row of rows) {
				let match = true;
				for (const [k, v] of url.searchParams.entries()) {
					if (!matchesCondition(row, k, v)) match = false;
				}
				if (match) {
					Object.assign(row, body);
					updated.push(row);
				}
			}
			return new Response(JSON.stringify(updated), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}

		if (method === 'DELETE') {
			const kept = rows.filter((row) => {
				for (const [k, v] of url.searchParams.entries()) {
					if (!matchesCondition(row, k, v)) return true;
				}
				return false;
			});
			tables.set(tableName, kept);
			return new Response(null, { status: 204 });
		}

		return new Response('Method not allowed', { status: 405 });
	};

	return { host, token, tables, fetch: fakeFetch };
}
