/**
 * A fake Salesforce org for tests and local demos: OAuth, describe, SOQL (the subset the connector writes, run for
 * real over in-memory rows) and sObject Collections. `fakeSalesforce().fetch` stands in for the network.
 */
import type { SfDescribe, SfField } from './describe.ts';

type Row = Record<string, unknown>;

const f = (name: string, type: string, extra: Partial<SfField> = {}): SfField => ({
	name,
	label:
		extra.label ??
		(name === 'Id'
			? 'Record ID'
			: name
					.replace(/__c$/, '')
					.replace(/([a-z])([A-Z])/g, '$1 $2')
					.replace(/ Id$/, '')),
	type,
	nillable: true,
	createable: true,
	updateable: true,
	defaultedOnCreate: false,
	filterable: true,
	sortable: type !== 'textarea' && type !== 'multipicklist',
	groupable: type !== 'textarea',
	aggregatable: true,
	...extra,
});

const STAGES = ['Prospecting', 'Qualification', 'Proposal', 'Negotiation', 'Closed Won', 'Closed Lost'];

/** When the sample records last changed, as Salesforce writes date-times. */
const STAMP = '2026-12-01T10:00:00.000+0000';

/** Now, as Salesforce writes date-times. */
function stampNow(): string {
	return new Date().toISOString().replace('Z', '+0000');
}

export function fakeOrg() {
	const describes: Record<string, SfDescribe> = {
		Account: {
			name: 'Account',
			label: 'Account',
			labelPlural: 'Accounts',
			createable: true,
			updateable: true,
			deletable: true,
			queryable: true,
			fields: [
				f('Id', 'id', { createable: false, updateable: false, nillable: false, defaultedOnCreate: true }),
				f('Name', 'string', { nillable: false, nameField: true, length: 255 }),
				f('Industry', 'picklist', {
					picklistValues: ['Retail', 'Software', 'Healthcare'].map((v) => ({ value: v, label: v, active: true })),
				}),
				f('AnnualRevenue', 'currency', { scale: 0 }),
				f('Phone', 'phone'),
				f('OwnerId', 'reference', { referenceTo: ['User'], relationshipName: 'Owner' }),
				f('BillingAddress', 'address', { filterable: false }),
				f('SystemModstamp', 'datetime', { createable: false, updateable: false, defaultedOnCreate: true }),
			],
		},
		Opportunity: {
			name: 'Opportunity',
			label: 'Opportunity',
			labelPlural: 'Opportunities',
			createable: true,
			updateable: true,
			deletable: true,
			queryable: true,
			fields: [
				f('Id', 'id', { createable: false, updateable: false, nillable: false, defaultedOnCreate: true }),
				f('Name', 'string', { nillable: false, nameField: true, length: 120 }),
				f('AccountId', 'reference', { referenceTo: ['Account'], relationshipName: 'Account' }),
				f('StageName', 'picklist', {
					nillable: false,
					picklistValues: STAGES.map((v) => ({ value: v, label: v, active: true })),
				}),
				f('Amount', 'currency', { scale: 2 }),
				f('Probability', 'percent', { scale: 0 }),
				f('CloseDate', 'date', { nillable: false }),
				f('IsClosed', 'boolean', { createable: false, updateable: false, defaultedOnCreate: true, nillable: false }),
				f('Next_Step__c', 'string', { label: 'Next step', length: 255 }),
				f('LastModifiedDate', 'datetime', { createable: false, updateable: false, defaultedOnCreate: true }),
				f('SystemModstamp', 'datetime', { createable: false, updateable: false, defaultedOnCreate: true }),
			],
		},
		Case: {
			name: 'Case',
			label: 'Case',
			labelPlural: 'Cases',
			createable: true,
			updateable: true,
			deletable: true,
			queryable: true,
			fields: [
				f('Id', 'id', { createable: false, updateable: false, nillable: false, defaultedOnCreate: true }),
				f('CaseNumber', 'string', {
					label: 'Case Number',
					createable: false,
					updateable: false,
					autoNumber: true,
					defaultedOnCreate: true,
					nameField: true,
				}),
				f('Subject', 'string', { length: 255 }),
				f('Description', 'textarea', { sortable: false }),
				f('Status', 'picklist', {
					nillable: false,
					defaultedOnCreate: true,
					picklistValues: CASE_STATUSES.map((v) => ({ value: v, label: v, active: true })),
				}),
				f('Priority', 'picklist', {
					picklistValues: ['High', 'Medium', 'Low'].map((v) => ({ value: v, label: v, active: true })),
				}),
				f('Type', 'picklist', {
					picklistValues: ['Support', 'Billing', 'Feature Request'].map((v) => ({ value: v, label: v, active: true })),
				}),
				f('AccountId', 'reference', { referenceTo: ['Account'], relationshipName: 'Account' }),
				f('SuppliedName', 'string', { label: 'Web Name', length: 80 }),
				f('SuppliedEmail', 'email', { label: 'Web Email' }),
				f('Resolution__c', 'textarea', { label: 'Resolution', sortable: false }),
				f('IsClosed', 'boolean', { createable: false, updateable: false, defaultedOnCreate: true, nillable: false }),
				f('CreatedDate', 'datetime', { createable: false, updateable: false, defaultedOnCreate: true }),
				f('LastModifiedDate', 'datetime', { createable: false, updateable: false, defaultedOnCreate: true }),
				f('SystemModstamp', 'datetime', { createable: false, updateable: false, defaultedOnCreate: true }),
			],
		},
	};
	const rows: Record<string, Row[]> = {
		Account: [
			{
				Id: '001A',
				Name: 'Acme',
				Industry: 'Retail',
				AnnualRevenue: 5_000_000,
				Phone: '+1 555 0100',
				OwnerId: '005A',
				SystemModstamp: STAMP,
			},
			{
				Id: '001B',
				Name: 'Bolt',
				Industry: 'Software',
				AnnualRevenue: 1_200_000,
				Phone: null,
				OwnerId: '005A',
				SystemModstamp: STAMP,
			},
			{
				Id: '001C',
				Name: 'Cura',
				Industry: 'Healthcare',
				AnnualRevenue: null,
				Phone: '+1 555 0102',
				OwnerId: '005B',
				SystemModstamp: STAMP,
			},
		],
		Opportunity: [
			opp('006A', 'Shop fit-out', '001A', 'Proposal', 40_000, '2027-01-15'),
			opp('006B', 'Licences', '001B', 'Closed Won', 12_000, '2026-11-02'),
			opp('006C', 'Pilot', '001B', 'Qualification', 8_000, '2027-02-20'),
			opp('006D', 'Clinic rollout', '001C', 'Negotiation', 95_000, '2027-01-30'),
			opp('006E', "O'Brien's renewal", '001A', 'Closed Lost', 15_000, '2026-10-10'),
		],
		Case: [
			sfCase('500A', '00001001', 'Printer jams on page two', 'Support', 'New', 'High', '001A'),
			sfCase('500B', '00001002', 'Invoice shows the wrong total', 'Billing', 'Working', 'Medium', '001B'),
			sfCase('500C', '00001003', 'Cannot sign in after reset', 'Support', 'Escalated', 'High', '001C'),
		],
	};
	/** Deleted records, for getDeleted: id, object and when. */
	const deleted: { id: string; object: string; at: string }[] = [];
	return { describes, rows, deleted };
}

const CASE_STATUSES = ['New', 'Working', 'Escalated', 'Closed'];

function sfCase(
	Id: string,
	CaseNumber: string,
	Subject: string,
	Type: string,
	Status: string,
	Priority: string,
	AccountId: string,
): Row {
	return {
		Id,
		CaseNumber,
		Subject,
		Description: null,
		Status,
		Priority,
		Type,
		AccountId,
		SuppliedName: null,
		SuppliedEmail: null,
		Resolution__c: null,
		IsClosed: Status === 'Closed',
		CreatedDate: STAMP,
		LastModifiedDate: STAMP,
		SystemModstamp: STAMP,
	};
}

function opp(Id: string, Name: string, AccountId: string, StageName: string, Amount: number, CloseDate: string): Row {
	return {
		Id,
		Name,
		AccountId,
		StageName,
		Amount,
		Probability: StageName === 'Closed Won' ? 100 : StageName === 'Closed Lost' ? 0 : 50,
		CloseDate,
		IsClosed: StageName.startsWith('Closed'),
		Next_Step__c: null,
		LastModifiedDate: '2026-12-01T10:00:00Z',
		SystemModstamp: STAMP,
	};
}

// ---- a tiny SOQL interpreter --------------------------------------------------------------------

type Tok = { t: 'str' | 'num' | 'id' | 'op' | 'p'; v: string };

function tokenize(q: string): Tok[] {
	const out: Tok[] = [];
	let i = 0;
	while (i < q.length) {
		const c = q[i];
		if (/\s/.test(c)) {
			i++;
			continue;
		}
		if (c === "'") {
			let s = '';
			i++;
			while (q[i] !== "'") {
				if (q[i] === '\\') {
					const n = q[i + 1];
					s += n === 'n' ? '\n' : n === 'r' ? '\r' : n;
					i += 2;
				} else s += q[i++];
				if (i > q.length) throw new Error('unterminated string');
			}
			i++;
			out.push({ t: 'str', v: s });
			continue;
		}
		const two = q.slice(i, i + 2);
		if (['!=', '<=', '>='].includes(two)) {
			out.push({ t: 'op', v: two });
			i += 2;
			continue;
		}
		if ('=<>'.includes(c)) {
			out.push({ t: 'op', v: c });
			i++;
			continue;
		}
		if ('(),'.includes(c)) {
			out.push({ t: 'p', v: c });
			i++;
			continue;
		}
		const m = /^[A-Za-z0-9_.:+-]+/.exec(q.slice(i));
		if (!m) throw new Error(`unexpected '${c}'`);
		const w = m[0];
		out.push({ t: /^-?\d+(\.\d+)?$/.test(w) ? 'num' : 'id', v: w });
		i += w.length;
	}
	return out;
}

type Expr = (r: Row) => boolean;
type Value = unknown;

function likeToRegex(p: string): RegExp {
	let re = '';
	for (let i = 0; i < p.length; i++) {
		const c = p[i];
		if (c === '\\') re += p[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		else if (c === '%') re += '.*';
		else if (c === '_') re += '.';
		else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}
	return new RegExp(`^${re}$`, 'is');
}

/** A date-time in either of Salesforce's spellings (`…+0000` in rows, `…Z` in SOQL), as milliseconds. */
function instant(v: unknown): number | undefined {
	if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:/.test(v)) return undefined;
	const t = Date.parse(v.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
	return Number.isNaN(t) ? undefined : t;
}

function cmp(a: unknown, b: unknown): number {
	if (typeof a === 'number' && typeof b === 'number') return a - b;
	const ta = instant(a);
	const tb = instant(b);
	if (ta !== undefined && tb !== undefined) return ta - tb;
	return String(a).localeCompare(String(b));
}

function dayOf(v: unknown): string | undefined {
	return v === null || v === undefined ? undefined : String(v).slice(0, 10);
}

class Parser {
	i = 0;
	constructor(
		private toks: Tok[],
		private today = new Date(),
	) {}
	peek(v?: string) {
		const t = this.toks[this.i];
		return v ? t && t.v.toUpperCase() === v : t;
	}
	take(v?: string): Tok {
		const t = this.toks[this.i++];
		if (!t || (v && t.v.toUpperCase() !== v)) throw new Error(`expected ${v ?? 'token'} at ${t?.v}`);
		return t;
	}
	literal(): Value {
		const t = this.take();
		if (t.t === 'str') return t.v;
		if (t.t === 'num') return Number(t.v);
		const u = t.v.toUpperCase();
		if (u === 'NULL') return null;
		if (u === 'TRUE') return true;
		if (u === 'FALSE') return false;
		const n = /^(LAST|NEXT)_N_DAYS:(\d+)$/.exec(u);
		if (n) return { range: n[1], days: Number(n[2]) };
		return t.v; // dates and date-times
	}
	or(): Expr {
		let l = this.and();
		while (this.peek('OR')) {
			this.take();
			const r = this.and();
			const a = l;
			l = (x) => a(x) || r(x);
		}
		return l;
	}
	and(): Expr {
		let l = this.not();
		while (this.peek('AND')) {
			this.take();
			const r = this.not();
			const a = l;
			l = (x) => a(x) && r(x);
		}
		return l;
	}
	not(): Expr {
		if (this.peek('NOT')) {
			this.take();
			const e = this.not();
			return (x) => !e(x);
		}
		if (this.peek('(')) {
			this.take('(');
			const e = this.or();
			this.take(')');
			return e;
		}
		return this.cond();
	}
	cond(): Expr {
		const field = this.take().v;
		if (this.peek('NOT')) {
			this.take();
			this.take('IN');
			const list = this.list();
			return (r) => r[field] !== null && r[field] !== undefined && !list.includes(r[field]);
		}
		if (this.peek('IN')) {
			this.take();
			const list = this.list();
			return (r) => list.includes(r[field]);
		}
		if (this.peek('LIKE')) {
			this.take();
			const re = likeToRegex(String(this.literal()));
			return (r) => r[field] !== null && r[field] !== undefined && re.test(String(r[field]));
		}
		const op = this.take().v;
		const v = this.literal();
		if (v && typeof v === 'object' && 'range' in v) {
			const { range, days } = v as { range: string; days: number };
			const now = this.today.getTime();
			return (r) => {
				const d = dayOf(r[field]);
				if (!d) return false;
				const t = Date.parse(`${d}T00:00:00Z`);
				return range === 'LAST'
					? t <= now && t >= now - days * 86_400_000
					: t >= now - 86_400_000 && t <= now + days * 86_400_000;
			};
		}
		return (r) => {
			const x = r[field];
			if (v === null) return op === '=' ? x === null || x === undefined : x !== null && x !== undefined;
			if (x === null || x === undefined) return op === '!=';
			const c = cmp(x, v);
			return op === '='
				? c === 0
				: op === '!='
					? c !== 0
					: op === '<'
						? c < 0
						: op === '<='
							? c <= 0
							: op === '>'
								? c > 0
								: c >= 0;
		};
	}
	list(): Value[] {
		this.take('(');
		const out: Value[] = [];
		while (!this.peek(')')) {
			out.push(this.literal());
			if (this.peek(',')) this.take();
		}
		this.take(')');
		return out;
	}
}

type SelectItem = { fn?: string; arg: string; alias: string };

function parseSelect(toks: Tok[], p: Parser): SelectItem[] {
	const items: SelectItem[] = [];
	let n = 0;
	while (!p.peek('FROM')) {
		const first = p.take().v;
		let item: SelectItem;
		if (p.peek('(')) {
			p.take('(');
			const arg = p.take().v;
			p.take(')');
			item = { fn: first.toUpperCase(), arg, alias: `expr${n++}` };
		} else item = { arg: first, alias: first };
		if (p.peek() && !p.peek(',') && !p.peek('FROM')) item.alias = p.take().v;
		items.push(item);
		if (p.peek(',')) p.take();
	}
	void toks;
	return items;
}

function apply(fn: string | undefined, arg: string, r: Row): unknown {
	const v = r[arg];
	if (!fn) return v ?? null;
	const day = dayOf(v);
	if (!day) return null;
	const d = new Date(`${day}T00:00:00Z`);
	switch (fn) {
		case 'DAY_ONLY':
			return day;
		case 'CALENDAR_YEAR':
			return d.getUTCFullYear();
		case 'CALENDAR_MONTH':
			return d.getUTCMonth() + 1;
		case 'CALENDAR_QUARTER':
			return Math.floor(d.getUTCMonth() / 3) + 1;
	}
	return v ?? null;
}

const AGG = new Set(['COUNT', 'COUNT_DISTINCT', 'SUM', 'AVG', 'MIN', 'MAX']);

export function runSoql(org: ReturnType<typeof fakeOrg>, q: string, today = new Date()): { records: Row[] } {
	const toks = tokenize(q);
	const p = new Parser(toks, today);
	p.take('SELECT');
	const items = parseSelect(toks, p);
	p.take('FROM');
	const object = p.take().v;
	const table = org.rows[object];
	if (!table) throw Object.assign(new Error(`sObject type '${object}' is not supported.`), { code: 'INVALID_TYPE' });
	const known = new Set(org.describes[object].fields.map((x) => x.name));
	for (const it of items)
		if (!known.has(it.arg)) throw Object.assign(new Error(`No such column '${it.arg}'`), { code: 'INVALID_FIELD' });
	let filter: Expr = () => true;
	if (p.peek('WHERE')) {
		p.take();
		filter = p.or();
	}
	let groupBy: { fn?: string; arg: string }[] = [];
	if (p.peek('GROUP')) {
		p.take();
		p.take('BY');
		for (;;) {
			const w = p.take().v;
			if (p.peek('(')) {
				p.take('(');
				const arg = p.take().v;
				p.take(')');
				groupBy.push({ fn: w.toUpperCase(), arg });
			} else groupBy.push({ arg: w });
			if (!p.peek(',')) break;
			p.take();
		}
	}
	const order: { field: string; desc: boolean }[] = [];
	if (p.peek('ORDER')) {
		p.take();
		p.take('BY');
		for (;;) {
			const field = p.take().v;
			let desc = false;
			if (p.peek('ASC')) p.take();
			else if (p.peek('DESC')) {
				p.take();
				desc = true;
			}
			if (p.peek('NULLS')) {
				p.take();
				p.take();
			}
			order.push({ field, desc });
			if (!p.peek(',')) break;
			p.take();
		}
	}
	let limit = Number.POSITIVE_INFINITY;
	let offset = 0;
	if (p.peek('LIMIT')) {
		p.take();
		limit = Number(p.take().v);
	}
	if (p.peek('OFFSET')) {
		p.take();
		offset = Number(p.take().v);
	}
	const matched = table.filter(filter);
	const aggregate = items.some((it) => it.fn && AGG.has(it.fn));
	let out: Row[];
	if (aggregate || groupBy.length) {
		const groups = new Map<string, Row[]>();
		for (const r of matched) {
			const key = JSON.stringify(groupBy.map((g) => apply(g.fn, g.arg, r)));
			groups.set(key, [...(groups.get(key) ?? []), r]);
		}
		if (!groupBy.length && !groups.size) groups.set('[]', []);
		out = [...groups.values()].map((rs) => {
			const row: Row = {};
			for (const it of items) {
				if (it.fn && AGG.has(it.fn)) {
					const vals = rs.map((r) => r[it.arg]).filter((v) => v !== null && v !== undefined) as number[];
					row[it.alias] =
						it.fn === 'COUNT'
							? vals.length
							: it.fn === 'COUNT_DISTINCT'
								? new Set(vals).size
								: !vals.length
									? null
									: it.fn === 'SUM'
										? vals.reduce((a, b) => a + b, 0)
										: it.fn === 'AVG'
											? vals.reduce((a, b) => a + b, 0) / vals.length
											: it.fn === 'MIN'
												? Math.min(...vals)
												: Math.max(...vals);
				} else row[it.alias] = apply(it.fn, it.arg, rs[0] ?? {});
			}
			return row;
		});
	} else {
		const sorted = [...matched].sort((a, b) => {
			for (const o of order) {
				const x = a[o.field];
				const y = b[o.field];
				if (x === y) continue;
				if (x === null || x === undefined) return 1;
				if (y === null || y === undefined) return -1;
				const c = cmp(x, y);
				return o.desc ? -c : c;
			}
			return 0;
		});
		out = sorted.map((r) => Object.fromEntries(items.map((it) => [it.alias, r[it.arg] ?? null])));
	}
	groupBy = [];
	return { records: out.slice(offset, offset + limit) };
}

// ---- the org over HTTP --------------------------------------------------------------------------

export interface FakeSalesforce {
	org: ReturnType<typeof fakeOrg>;
	/** Every SOQL query run, for assertions. */
	queries: string[];
	fetch: typeof fetch;
	credential: { accessToken: string; refreshToken: string; instanceUrl: string; identityUrl: string };
}

export function fakeSalesforce(opts: { instanceUrl?: string; today?: Date } = {}): FakeSalesforce {
	const org = fakeOrg();
	const instanceUrl = opts.instanceUrl ?? 'https://fake.my.salesforce.com';
	const queries: string[] = [];
	let nextId = 100;
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	const err = (status: number, errorCode: string, message: string) => json([{ errorCode, message }], status);
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
		const method = (init?.method ?? 'GET').toUpperCase();
		// Salesforce's own paths, wherever the fake is mounted (locally, under the API).
		const path = url.pathname.replace(/^.*?(?=\/services\/|\/id\/)/, '');
		if (path === '/services/oauth2/token') {
			const form = new URLSearchParams(String(init?.body ?? ''));
			if (form.get('grant_type') === 'authorization_code' && form.get('code') !== 'good-code')
				return json({ error: 'invalid_grant', error_description: 'expired authorization code' }, 400);
			return json({
				access_token: 'fake-access',
				refresh_token: form.get('grant_type') === 'authorization_code' ? 'fake-refresh' : undefined,
				instance_url: instanceUrl,
				id: `${instanceUrl}/id/00D/005A`,
				token_type: 'Bearer',
			});
		}
		if (path === '/services/oauth2/introspect')
			return json({ active: true, exp: Math.floor(Date.now() / 1000) + 3600 });
		const auth = new Headers(init?.headers).get('authorization');
		if (auth !== 'Bearer fake-access') return err(401, 'INVALID_SESSION_ID', 'Session expired or invalid');
		if (path.startsWith('/id/')) return json({ username: 'ada@example.com', display_name: 'Ada Admin' });
		const base = '/services/data/v62.0';
		if (path === `${base}/sobjects`)
			return json({
				sobjects: Object.values(org.describes).map((d) => ({
					name: d.name,
					label: d.label,
					labelPlural: d.labelPlural,
					queryable: true,
					layoutable: true,
					createable: d.createable,
					updateable: d.updateable,
					deletable: d.deletable,
				})),
			});
		const m = new RegExp(`^${base}/sobjects/([A-Za-z_]+)/describe$`).exec(path);
		if (m)
			return org.describes[m[1]]
				? json(org.describes[m[1]])
				: err(404, 'NOT_FOUND', 'The requested resource does not exist');
		const del = new RegExp(`^${base}/sobjects/([A-Za-z_]+)/deleted/?$`).exec(path);
		if (del) {
			const start = Date.parse(url.searchParams.get('start') ?? '');
			const end = Date.parse(url.searchParams.get('end') ?? '');
			if (Number.isNaN(start) || Number.isNaN(end)) return err(400, 'MALFORMED_QUERY', 'start and end are required');
			if (Date.now() - start > 30 * 86_400_000)
				return err(400, 'INVALID_REPLICATION_DATE', 'startDate cannot be more than 30 days ago');
			return json({
				deletedRecords: org.deleted
					.filter((d) => d.object === del[1] && Date.parse(d.at) >= start && Date.parse(d.at) <= end)
					.map((d) => ({ id: d.id, deletedDate: d.at })),
				earliestDateAvailable: new Date(Date.now() - 15 * 86_400_000).toISOString(),
				latestDateCovered: new Date(end).toISOString(),
			});
		}
		if (path === `${base}/query`) {
			const q = url.searchParams.get('q') ?? '';
			queries.push(q);
			try {
				const r = runSoql(org, q, opts.today);
				return json({ totalSize: r.records.length, done: true, records: r.records });
			} catch (e) {
				const code = (e as { code?: string }).code ?? 'MALFORMED_QUERY';
				return err(400, code, (e as Error).message);
			}
		}
		if (path === `${base}/composite/sobjects`) {
			if (method === 'DELETE') {
				const ids = (url.searchParams.get('ids') ?? '').split(',');
				return json(
					ids.map((id) => {
						for (const rows of Object.values(org.rows)) {
							const i = rows.findIndex((r) => r.Id === id);
							if (i >= 0) {
								rows.splice(i, 1);
								const object = Object.keys(org.rows).find((k) => org.rows[k] === rows) as string;
								org.deleted.push({ id, object, at: new Date().toISOString() });
								return { id, success: true, errors: [] };
							}
						}
						return { id, success: false, errors: [{ message: 'entity is deleted', fields: [] }] };
					}),
				);
			}
			const body = JSON.parse(String(init?.body)) as { records: Row[] };
			return json(
				body.records.map((rec) => {
					const { attributes, id, ...values } = rec as { attributes: { type: string }; id?: string } & Row;
					const rows = org.rows[attributes.type];
					if (method === 'POST') {
						if (attributes.type === 'Opportunity' && !values.CloseDate)
							return {
								success: false,
								errors: [{ message: 'Required fields are missing: [CloseDate]', fields: ['CloseDate'] }],
							};
						const prefix = { Account: '001', Opportunity: '006', Case: '500' }[attributes.type] ?? 'a00';
						const newId = `${prefix}N${nextId++}`;
						const stamp = stampNow();
						const made: Row = {
							...values,
							Id: newId,
							CreatedDate: stamp,
							SystemModstamp: stamp,
							LastModifiedDate: stamp,
						};
						if (attributes.type === 'Case') {
							made.CaseNumber = String(1000 + nextId).padStart(8, '0');
							made.Status ??= 'New';
							made.IsClosed = made.Status === 'Closed';
						}
						rows.push(made);
						return { id: newId, success: true, errors: [] };
					}
					const row = rows.find((r) => r.Id === id);
					if (!row) return { id, success: false, errors: [{ message: 'entity is deleted', fields: [] }] };
					// A validation rule of the org's own, which Sharable doesn't know about.
					if (
						attributes.type === 'Case' &&
						values.Status === 'Escalated' &&
						(values.Priority ?? row.Priority) !== 'High'
					)
						return {
							id,
							success: false,
							errors: [
								{
									statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
									message: 'Escalated cases must be High priority.',
									fields: ['Priority'],
								},
							],
						};
					Object.assign(row, values, { SystemModstamp: stampNow(), LastModifiedDate: stampNow() });
					if (attributes.type === 'Case') row.IsClosed = row.Status === 'Closed';
					return { id, success: true, errors: [] };
				}),
			);
		}
		return err(404, 'NOT_FOUND', `No route ${method} ${path}`);
	}) as typeof fetch;
	return {
		org,
		queries,
		fetch: fetchImpl,
		credential: {
			accessToken: 'fake-access',
			refreshToken: 'fake-refresh',
			instanceUrl,
			identityUrl: `${instanceUrl}/id/00D/005A`,
		},
	};
}
