/**
 * A fake Airtable (OAuth with PKCE, the metadata API, records with filterByFormula, writes) over in-memory bases, for
 * tests and local demos. Formulas run for real over the records: the subset the connector writes. `fakeAirtable()
 * .fetch` stands in for the network.
 */
import { createHash } from 'node:crypto';

interface Field {
	id: string;
	name: string;
	type: string;
	options?: Record<string, unknown>;
}
interface Table {
	id: string;
	name: string;
	primaryFieldId: string;
	fields: Field[];
	records: { id: string; createdTime: string; modified: string; fields: Record<string, unknown> }[];
}
interface Base {
	id: string;
	name: string;
	tables: Table[];
}

const STAMP = '2026-12-01T10:00:00.000Z';

// -----------------------------------------------------------------------------------------------
// A small formula evaluator
// -----------------------------------------------------------------------------------------------

type Tok = { t: 'str' | 'num' | 'field' | 'id' | 'op' | '(' | ')' | ','; v: string };

function lex(s: string): Tok[] {
	const out: Tok[] = [];
	let i = 0;
	while (i < s.length) {
		const c = s[i];
		if (/\s/.test(c)) {
			i++;
		} else if (c === "'" || c === '"') {
			let v = '';
			i++;
			while (i < s.length && s[i] !== c) {
				if (s[i] === '\\') i++;
				v += s[i++];
			}
			i++;
			out.push({ t: 'str', v });
		} else if (c === '{') {
			let v = '';
			i++;
			while (i < s.length && s[i] !== '}') {
				if (s[i] === '\\') i++;
				v += s[i++];
			}
			i++;
			out.push({ t: 'field', v });
		} else if (/[0-9.]/.test(c)) {
			let v = '';
			while (i < s.length && /[0-9.]/.test(s[i])) v += s[i++];
			out.push({ t: 'num', v });
		} else if (/[A-Z_]/i.test(c)) {
			let v = '';
			while (i < s.length && /[A-Z_0-9]/i.test(s[i])) v += s[i++];
			out.push({ t: 'id', v: v.toUpperCase() });
		} else if (c === '(' || c === ')' || c === ',') {
			out.push({ t: c, v: c });
			i++;
		} else {
			const two = s.slice(i, i + 2);
			const op = ['!=', '>=', '<='].includes(two) ? two : c;
			out.push({ t: 'op', v: op });
			i += op.length;
		}
	}
	return out;
}

type Env = { field: (name: string) => unknown; id: string; modified: string };

function evaluate(formula: string, env: Env): unknown {
	const toks = lex(formula);
	let p = 0;
	const peek = () => toks[p];
	const take = () => toks[p++];
	const toStr = (v: unknown) => (v === null || v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v));
	const truthy = (v: unknown) => Boolean(v) && v !== '' && !(Array.isArray(v) && !v.length);
	const date = (v: unknown) => Date.parse(toStr(v));
	const call = (name: string, args: unknown[]): unknown => {
		switch (name) {
			case 'AND':
				return args.every(truthy);
			case 'OR':
				return args.some(truthy);
			case 'NOT':
				return !truthy(args[0]);
			case 'TRUE':
				return true;
			case 'FALSE':
				return false;
			case 'LOWER':
				return toStr(args[0]).toLowerCase();
			case 'LEN':
				return toStr(args[0]).length;
			case 'LEFT':
				return toStr(args[0]).slice(0, Number(args[1]));
			case 'FIND': {
				const i = toStr(args[1]).indexOf(toStr(args[0]));
				return i + 1;
			}
			case 'RECORD_ID':
				return env.id;
			case 'LAST_MODIFIED_TIME':
				return env.modified;
			case 'NOW':
				return new Date().toISOString();
			case 'TODAY':
				return new Date().toISOString().slice(0, 10);
			case 'DATEADD': {
				const d = new Date(date(args[0]));
				d.setUTCDate(d.getUTCDate() + Number(args[1]));
				return d.toISOString();
			}
			case 'IS_AFTER':
				return date(args[0]) > date(args[1]);
			case 'IS_BEFORE':
				return date(args[0]) < date(args[1]);
			case 'IS_SAME':
				return toStr(args[0]).slice(0, 10) === toStr(args[1]).slice(0, 10);
			case 'BLANK':
				return null;
		}
		throw new Error(`Unknown function ${name}`);
	};
	const primary = (): unknown => {
		const t = take();
		if (t.t === 'str') return t.v;
		if (t.t === 'num') return Number(t.v);
		if (t.t === 'field') return env.field(t.v);
		if (t.t === '(') {
			const v = expr();
			take();
			return v;
		}
		if (t.t === 'id') {
			take(); // (
			const args: unknown[] = [];
			while (peek() && peek().t !== ')') {
				args.push(expr());
				if (peek()?.t === ',') take();
			}
			take(); // )
			return call(t.v, args);
		}
		throw new Error(`Unexpected ${t.v}`);
	};
	const concat = (): unknown => {
		let v = primary();
		while (peek()?.t === 'op' && peek().v === '&') {
			take();
			v = toStr(v) + toStr(primary());
		}
		return v;
	};
	const expr = (): unknown => {
		const left = concat();
		const t = peek();
		if (t?.t === 'op' && ['=', '!=', '>', '<', '>=', '<='].includes(t.v)) {
			take();
			const right = concat();
			const [a, b] =
				typeof right === 'number' ? [Number(left), right] : [Array.isArray(left) ? toStr(left) : left, right];
			if (t.v === '=') return (a ?? '') === b || toStr(a) === toStr(b);
			if (t.v === '!=') return toStr(a) !== toStr(b);
			if (a === null || a === undefined || a === '') return false;
			if (t.v === '>') return (a as number) > (b as number);
			if (t.v === '<') return (a as number) < (b as number);
			if (t.v === '>=') return (a as number) >= (b as number);
			return (a as number) <= (b as number);
		}
		return left;
	};
	return expr();
}

// -----------------------------------------------------------------------------------------------
// The fake
// -----------------------------------------------------------------------------------------------

export function fakeAirtable() {
	const f = (id: string, name: string, type: string, options?: Record<string, unknown>): Field => ({
		id,
		name,
		type,
		...(options ? { options } : {}),
	});
	const rec = (id: string, fields: Record<string, unknown>) => ({ id, createdTime: STAMP, modified: STAMP, fields });
	const bases: Base[] = [
		{
			id: 'appStudio',
			name: 'Yoga studio',
			tables: [
				{
					id: 'tblMembers',
					name: 'Members',
					primaryFieldId: 'fldName',
					fields: [
						f('fldName', 'Name', 'singleLineText'),
						f('fldEmail', 'Email', 'email'),
						f('fldPlan', 'Plan', 'singleSelect', {
							choices: [{ name: 'Drop-in' }, { name: 'Monthly' }, { name: 'Annual' }],
						}),
						f('fldVisits', 'Visits', 'number', { precision: 0 }),
						f('fldJoined', 'Joined', 'date'),
						f('fldActive', 'Active', 'checkbox'),
						f('fldClasses', 'Classes', 'multipleRecordLinks', { linkedTableId: 'tblClasses' }),
						f('fldPhoto', 'Photo', 'multipleAttachments'),
					],
					records: [
						rec('recAda', {
							fldName: 'Ada Park',
							fldEmail: 'ada@acme.example',
							fldPlan: 'Monthly',
							fldVisits: 12,
							fldJoined: '2026-03-01',
							fldActive: true,
							fldClasses: ['recFlow'],
						}),
						rec('recBen', {
							fldName: 'Ben Ortiz',
							fldEmail: 'ben@bluebird.example',
							fldPlan: 'Drop-in',
							fldVisits: 2,
							fldJoined: '2026-05-17',
						}),
						rec('recChen', {
							fldName: 'Chen Li',
							fldEmail: 'chen@cedar.example',
							fldPlan: 'Annual',
							fldVisits: 40,
							fldJoined: '2026-07-09',
							fldActive: true,
						}),
						rec('recDee', {
							fldName: 'Dee Ng',
							fldPlan: 'Monthly',
							fldVisits: 5,
							fldJoined: '2026-09-30',
							fldActive: true,
						}),
					],
				},
				{
					id: 'tblClasses',
					name: 'Classes',
					primaryFieldId: 'fldTitle',
					fields: [f('fldTitle', 'Title', 'singleLineText')],
					records: [rec('recFlow', { fldTitle: 'Morning flow' })],
				},
			],
		},
	];
	const challenges = new Map<string, string>();
	let next = 100;
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
		const method = (init?.method ?? 'GET').toUpperCase();
		if (url.pathname.endsWith('/oauth2/v1/token')) {
			const form = new URLSearchParams(String(init?.body ?? ''));
			if (form.get('grant_type') === 'authorization_code') {
				if (form.get('code') !== 'good-code') return json({ error: 'invalid_grant' }, 400);
				// PKCE: the verifier must hash to the challenge the sign-in started with, when one was recorded.
				const verifier = form.get('code_verifier') ?? '';
				const want = challenges.get('good-code');
				if (want && createHash('sha256').update(verifier).digest('base64url') !== want)
					return json({ error: 'invalid_grant', error_description: 'code_verifier does not match' }, 400);
			}
			return json({
				access_token: 'fake-airtable',
				refresh_token: `fake-airtable-refresh-${next++}`,
				expires_in: 3600,
			});
		}
		if (new Headers(init?.headers).get('authorization') !== 'Bearer fake-airtable')
			return json({ error: { type: 'AUTHENTICATION_REQUIRED', message: 'Authentication required' } }, 401);
		const path = url.pathname.replace(/^.*?\/v0/, '');
		if (path === '/meta/whoami') return json({ id: 'usrAda', email: 'ada@acme.example' });
		if (path === '/meta/bases')
			return json({ bases: bases.map((b) => ({ id: b.id, name: b.name, permissionLevel: 'create' })) });
		const meta = /^\/meta\/bases\/([^/]+)\/tables$/.exec(path);
		if (meta) {
			const b = bases.find((x) => x.id === meta[1]);
			return b
				? json({ tables: b.tables.map(({ records: _r, ...t }) => t) })
				: json({ error: { type: 'NOT_FOUND' } }, 404);
		}
		const m = /^\/([^/]+)\/([^/]+)$/.exec(path);
		const table = m ? bases.find((b) => b.id === m[1])?.tables.find((t) => t.id === m[2]) : undefined;
		if (!table) return json({ error: { type: 'NOT_FOUND', message: 'Could not find table' } }, 404);
		const byName = new Map(table.fields.map((x) => [x.name, x]));
		const out = (r: Table['records'][number], fields?: string[]) => ({
			id: r.id,
			createdTime: r.createdTime,
			fields: Object.fromEntries(
				Object.entries(r.fields).filter(
					([k, v]) => (!fields?.length || fields.includes(k)) && v !== undefined && v !== null && v !== '',
				),
			),
		});
		const unknownField = (values: Record<string, unknown>) =>
			Object.keys(values).find((k) => !table.fields.some((x) => x.id === k));
		if (method === 'GET') {
			const fields = url.searchParams.getAll('fields[]');
			const bad = fields.find((x) => !table.fields.some((y) => y.id === x));
			if (bad) return json({ error: { type: 'UNKNOWN_FIELD_NAME', message: `Unknown field name: "${bad}"` } }, 422);
			let rows = table.records;
			const formula = url.searchParams.get('filterByFormula');
			if (formula) {
				try {
					rows = rows.filter((r) =>
						Boolean(
							evaluate(formula, {
								field: (n) => r.fields[byName.get(n)?.id ?? ''] ?? null,
								id: r.id,
								modified: r.modified,
							}),
						),
					);
				} catch (e) {
					return json({ error: { type: 'INVALID_FILTER_BY_FORMULA', message: (e as Error).message } }, 422);
				}
			}
			const sortField = url.searchParams.get('sort[0][field]');
			if (sortField) {
				const dir = url.searchParams.get('sort[0][direction]') === 'desc' ? -1 : 1;
				rows = [...rows].sort((a, b) => {
					const x = a.fields[sortField];
					const y = b.fields[sortField];
					return (
						(x === y ? 0 : x === undefined ? 1 : y === undefined ? -1 : (x as number) < (y as number) ? -1 : 1) * dir
					);
				});
			}
			const size = Number(url.searchParams.get('pageSize') ?? 100);
			const offset = Number(url.searchParams.get('offset') ?? 0);
			const page = rows.slice(offset, offset + size);
			return json({
				records: page.map((r) => out(r, fields)),
				...(offset + size < rows.length ? { offset: String(offset + size) } : {}),
			});
		}
		if (method === 'DELETE') {
			const ids = url.searchParams.getAll('records[]');
			table.records = table.records.filter((r) => !ids.includes(r.id));
			return json({ records: ids.map((id) => ({ id, deleted: true })) });
		}
		const body = JSON.parse(String(init?.body)) as { records: { id?: string; fields: Record<string, unknown> }[] };
		const now = new Date().toISOString();
		for (const r of body.records) {
			const bad = unknownField(r.fields);
			if (bad) return json({ error: { type: 'UNKNOWN_FIELD_NAME', message: `Unknown field name: "${bad}"` } }, 422);
		}
		if (method === 'POST') {
			const made = body.records.map((r) => ({
				id: `recN${next++}`,
				createdTime: now,
				modified: now,
				fields: r.fields,
			}));
			table.records.push(...made);
			return json({ records: made.map((r) => out(r)) });
		}
		const changed = body.records.map((r) => {
			const row = table.records.find((x) => x.id === r.id);
			if (!row) return undefined;
			Object.assign(row.fields, r.fields);
			row.modified = now;
			return row;
		});
		if (changed.some((x) => !x)) return json({ error: { type: 'ROW_DOES_NOT_EXIST' } }, 404);
		return json({ records: changed.map((r) => out(r as Table['records'][number])) });
	}) as typeof fetch;
	return {
		bases,
		fetch: fetchImpl,
		credential: { accessToken: 'fake-airtable', refreshToken: 'fake-airtable-refresh' },
		/** The sign-in started with this PKCE challenge (the fake's sign-in page records it). */
		expectChallenge(challenge: string) {
			challenges.set('good-code', challenge);
		},
		/** Change a record as a person would in Airtable. */
		edit(table: string, id: string, fields: Record<string, unknown>) {
			const t = bases.flatMap((b) => b.tables).find((x) => x.id === table) as Table;
			const r = t.records.find((x) => x.id === id) as Table['records'][number];
			Object.assign(r.fields, fields);
			r.modified = new Date(Date.now() + 1).toISOString();
		},
	};
}
