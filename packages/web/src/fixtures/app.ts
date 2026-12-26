/**
 * The fixtures app (§7.9.10): a studio's bookings, resolved the way the server resolves an app, with an in-memory data
 * API behind `fetch`. The UI checks render it in every theme, scheme and size; nothing here talks to a server.
 */
import {
	type AppTheme,
	CHART_KIND_CONFORMANCE,
	CHART_KINDS,
	conformanceContext,
	defaultRecordType,
	FIELD_TYPE_CONFORMANCE,
	FIELD_TYPES,
	LIST_MODES,
	MEMBER_TARGET,
	makeNativeTable,
	PAGE_BLOCK_CONFORMANCE,
	PAGE_BLOCK_KINDS,
	type PageDef,
	type ResolvedView,
	resolveRecordType,
	resolveView,
	scaffoldViews,
} from '@sharablework/metadata';
import type { AppRuntime, ListPage, QueryResult, RecordRow } from '@sharablework/renderer';

const WS = 'demo';
const APP = 'bookings';
export const BASE = `/api/w/${WS}/apps/${APP}/v1`;
export const ROOT = `/fx/w/${WS}/a/${APP}`;

const members = [
	{ id: 'mem_ana', displayName: 'Ana Lopez' },
	{ id: 'mem_ben', displayName: 'Ben Carter' },
	{ id: 'mem_chi', displayName: 'Chioma Obi' },
	{ id: 'mem_dev', displayName: 'Dev Patel' },
];

const table = makeNativeTable({
	label: 'Booking',
	fields: [
		{ label: 'Client', name: 'client', type: 'text', required: true },
		{ label: 'Class', name: 'class', type: 'select', options: ['Yoga', 'Pilates', 'Spin', 'Barre', 'HIIT'] },
		{
			label: 'Status',
			name: 'status',
			type: 'select',
			options: ['Requested', 'Confirmed', 'Waiting', 'Done', 'Cancelled'],
		},
		{ label: 'Starts', name: 'starts', type: 'datetime' },
		{ label: 'Price', name: 'price', type: 'currency', constraints: { currencyCode: 'USD', scale: 2, min: 0 } },
		{ label: 'Paid', name: 'paid', type: 'boolean' },
		{
			label: 'Instructor',
			name: 'instructor',
			type: 'reference',
			reference: { targets: [MEMBER_TARGET], cardinality: 'one' },
		},
		{ label: 'Attendance', name: 'attendance', type: 'percent', constraints: { scale: 0 } },
		{ label: 'Email', name: 'email', type: 'email' },
		{ label: 'Notes', name: 'notes', type: 'longText' },
	],
});
const rtDef = defaultRecordType(table, { name: 'booking' });
const views = scaffoldViews(rtDef, table);
views.list.columns = ['client', 'class', 'status', 'starts', 'instructor', 'price', 'paid', 'attendance', 'email'].map(
	(field) => ({ field }),
);
views.list.modes = ['table', 'cards', 'board', 'calendar'];
views.list.totals = [{ field: 'price', fn: 'sum' }];
views.list.highlights = [{ when: { field: 'status', op: 'eq', value: 'Cancelled' }, color: 'red' }];
views.list.emptyState = {
	title: 'No bookings yet',
	description: 'Bookings people make on your page show up here.',
	action: 'Add a booking',
};
views.list.tabs = [{ label: 'Unpaid', filter: { field: 'paid', op: 'eq', value: false } }];
views.list.userFilters = ['status', 'paid'];

const page: PageDef = {
	id: 'pg_overview',
	name: 'overview',
	label: 'Overview',
	path: '/overview',
	kind: 'dashboard',
	parameters: [{ name: 'class', label: 'Class', type: 'select', field: 'class' }],
	layout: {
		columns: 12,
		rows: [
			{
				cells: [
					{
						block: {
							kind: 'metric',
							query: 'revenue',
							measure: 'total',
							title: 'Revenue',
							format: 'currency',
							compare: { query: 'revenue_before', measure: 'total' },
						},
						span: 4,
					},
					{ block: { kind: 'metric', query: 'count', measure: 'n', title: 'Bookings' }, span: 4 },
					{
						block: {
							kind: 'metric',
							query: 'attendance',
							measure: 'avg',
							title: 'Average attendance',
							format: 'percent',
						},
						span: 4,
					},
				],
			},
			{
				cells: [
					{
						block: {
							kind: 'chart',
							query: 'by_week',
							chart: 'area',
							x: 'week',
							series: ['n'],
							title: 'Bookings by week',
						},
						span: 8,
					},
					{
						block: { kind: 'chart', query: 'by_class', chart: 'donut', x: 'class', series: ['n'], title: 'By class' },
						span: 4,
					},
				],
			},
			{ cells: [{ block: { kind: 'table', query: 'by_class', title: 'Classes' }, span: 12 }] },
		],
	},
};

const narrowEmbeddedPage: PageDef = {
	id: 'pg_narrow_embedded',
	name: 'narrow_embedded',
	label: 'Split Dashboard',
	path: '/narrow-embedded',
	kind: 'dashboard',
	layout: {
		columns: 12,
		rows: [
			{
				cells: [
					{ block: { kind: 'view', view: 'booking_list', title: 'Left Bookings' }, span: 6 },
					{ block: { kind: 'view', view: 'booking_list', title: 'Right Bookings' }, span: 6 },
				],
			},
		],
	},
};

const embeddedListPage: PageDef = {
	id: 'pg_embedded_list',
	name: 'embedded_list',
	label: 'Bookings Dashboard',
	path: '/embedded-list',
	kind: 'dashboard',
	layout: {
		columns: 12,
		rows: [
			{
				cells: [
					{ block: { kind: 'metric', query: 'count', measure: 'n', title: 'Total Bookings' }, span: 4 },
					{
						block: {
							kind: 'chart',
							query: 'by_week',
							chart: 'area',
							x: 'week',
							series: ['n'],
							title: 'Bookings by week',
						},
						span: 8,
					},
				],
			},
			{ cells: [{ block: { kind: 'view', view: 'booking_list', title: 'Bookings Overview' }, span: 12 }] },
		],
	},
};

/** A small, repeatable random sequence, so screenshots are the same every run. */
function prng(seed: number) {
	let s = seed;
	return () => {
		s = (s * 1664525 + 1013904223) % 4294967296;
		return s / 4294967296;
	};
}

const FIRST = [
	'Maya',
	'Leo',
	'Priya',
	'Sam',
	'Noah',
	'Ivy',
	'Omar',
	'Zoe',
	'Kai',
	'Lena',
	'Theo',
	'Aisha',
	'Finn',
	'Rosa',
	'Jude',
	'Mila',
];
const LAST = [
	'Rivera',
	'Nguyen',
	'Shah',
	'Kim',
	'Okafor',
	'Rossi',
	'Haddad',
	'Berg',
	'Tanaka',
	'Silva',
	'Novak',
	'Hughes',
];
const CLASSES = ['Yoga', 'Pilates', 'Spin', 'Barre', 'HIIT'];
const STATUSES = ['Requested', 'Confirmed', 'Confirmed', 'Waiting', 'Done', 'Done', 'Cancelled'];

/** Monday of this week, 00:00 local; records are spread around it so the calendar always has something. */
const now = new Date(2026, 11, 14, 10, 0);

function makeRows(n: number): RecordRow[] {
	const r = prng(7);
	return Array.from({ length: n }, (_, i) => {
		const first = FIRST[Math.floor(r() * FIRST.length)];
		const last = LAST[Math.floor(r() * LAST.length)];
		const day = Math.floor(r() * 28) - 10;
		const start = new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate() + day,
			7 + Math.floor(r() * 12),
			r() > 0.5 ? 30 : 0,
		);
		const m = members[Math.floor(r() * members.length)];
		const status = STATUSES[Math.floor(r() * STATUSES.length)];
		return {
			id: `rec_${String(i + 1).padStart(5, '0')}`,
			version: 1,
			created_at: now.toISOString(),
			updated_at: now.toISOString(),
			created_by: 'member:mem_ana',
			updated_by: 'member:mem_ana',
			archived_at: null,
			client: `${first} ${last}`,
			class: CLASSES[Math.floor(r() * CLASSES.length)],
			status,
			starts: start.toISOString(),
			price: Math.round((18 + r() * 40) * 100) / 100,
			paid: status === 'Done' || r() > 0.55,
			instructor: { id: m.id, display: m.displayName },
			attendance: Math.round(40 + r() * 60),
			email: `${first.toLowerCase()}.${last.toLowerCase()}@example.com`,
			notes: r() > 0.7 ? 'Prefers a mat near the window.' : null,
		};
	});
}

export interface FixtureOptions {
	theme?: AppTheme;
	rows?: number;
	/** Network delay, ms. */
	latency?: number;
	empty?: boolean;
}

const conformanceApp = conformanceContext();
const conformanceRt = resolveRecordType(conformanceApp.table, conformanceApp.recordType);
const conformanceListDef = {
	...conformanceApp.listView,
	modes: [...LIST_MODES],
	defaultMode: 'table' as const,
	board: { groupField: 'stage', aggregate: { field: 'amount', fn: 'sum' as const } },
	calendar: { startField: 'start_date', endField: 'end_date' },
	timeline: { startField: 'start_date', endField: 'end_date', groupField: 'stage' },
	tree: { parentField: 'parent' },
};
const conformanceDetailDef = {
	...conformanceApp.detailView,
	sections: [
		{
			kind: 'fields' as const,
			label: 'All 18 field types',
			layout: {
				columns: 12,
				rows: FIELD_TYPES.map((t) => ({
					cells: [{ span: 6, field: FIELD_TYPE_CONFORMANCE[t].fieldName }],
				})),
			},
		},
	],
};

/** Kitchen-sink conformance page covering all 15 PageBlockKinds (unlisted in nav so existing screenshots stay identical). */
const conformanceBlocksPage: PageDef = {
	id: 'pg_conformance',
	name: 'conformance',
	label: 'Conformance Blocks',
	path: '/conformance',
	kind: 'dashboard',
	parameters: [
		{ name: 'stage', label: 'Stage', type: 'select', field: 'stage', options: ['Open', 'In Progress', 'Done'] },
	],
	layout: {
		columns: 12,
		rows: PAGE_BLOCK_KINDS.map((kind) => ({
			cells: [{ span: 12, block: PAGE_BLOCK_CONFORMANCE[kind].valid }],
		})),
	},
};

/** Kitchen-sink chart conformance page covering all 10 ChartKinds. */
const conformanceChartsPage: PageDef = {
	id: 'pg_conformance_charts',
	name: 'conformance_charts',
	label: 'Conformance Charts',
	path: '/conformance-charts',
	kind: 'dashboard',
	layout: {
		columns: 12,
		rows: CHART_KINDS.map((chart) => ({
			cells: [{ span: 6, block: CHART_KIND_CONFORMANCE[chart] }],
		})),
	},
};

function makeConformanceItems(): RecordRow[] {
	const base = Object.fromEntries(
		FIELD_TYPES.map((t) => [FIELD_TYPE_CONFORMANCE[t].fieldName, FIELD_TYPE_CONFORMANCE[t].validValue]),
	);
	return [
		{
			id: 'itm_00001',
			version: 1,
			created_at: now.toISOString(),
			updated_at: now.toISOString(),
			created_by: 'member:mem_ana',
			updated_by: 'member:mem_ana',
			archived_at: null,
			...base,
			title: 'Root conformance item',
			stage: 'Open',
			region: 'NA',
			amount: 2500,
			start_date: '2026-12-12',
			end_date: '2026-12-18',
			parent: null,
			owner: { id: 'mem_ana', display: 'Ana Lopez' },
		},
		{
			id: 'itm_00002',
			version: 1,
			created_at: now.toISOString(),
			updated_at: now.toISOString(),
			created_by: 'member:mem_ben',
			updated_by: 'member:mem_ben',
			archived_at: null,
			...base,
			title: 'Child conformance item',
			stage: 'In Progress',
			region: 'EMEA',
			amount: 1400,
			start_date: '2026-12-14',
			end_date: '2026-12-20',
			parent: { id: 'itm_00001', display: 'Root conformance item' },
			owner: { id: 'mem_ben', display: 'Ben Carter' },
		},
	];
}

export function fixtureRuntime(theme?: AppTheme): AppRuntime {
	const rt = resolveRecordType(table, rtDef);
	const v = (def: typeof views.list | typeof views.detail | typeof views.form): ResolvedView => resolveView(def, rt);
	return {
		app: {
			id: 'app_bookings',
			slug: APP,
			name: 'Studio Bookings',
			description: 'Classes, clients and who is teaching.',
			theme: theme ?? { personality: 'calm' },
			navigation: [
				{ kind: 'page', page: 'overview', icon: 'dashboard' },
				{ kind: 'view', view: 'booking_list', icon: 'calendar' },
			],
			home: 'overview',
		},
		canBuild: false,
		roles: [],
		recordTypes: { booking: rt, item: conformanceRt },
		views: {
			booking_list: v(views.list),
			booking_detail: v(views.detail),
			booking_form: v(views.form),
			items_list: resolveView(conformanceListDef, conformanceRt),
			items_detail: resolveView(conformanceDetailDef, conformanceRt),
			items_form: resolveView(conformanceApp.formView, conformanceRt),
		},
		pages: {
			overview: page,
			embedded_list: embeddedListPage,
			narrow_embedded: narrowEmbeddedPage,
			conformance: conformanceBlocksPage,
			conformance_charts: conformanceChartsPage,
		},
		members,
		timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		environment: 'production',
		currentMember: 'mem_ana',
		actions: [{ name: 'quick_create', label: 'Quick create', bulk: false, inputs: [] }],
		components: {
			summary_card: {
				code: '/* conformance fixture stub */',
				hash: 'fx001',
				slots: ['block'],
				capabilities: {},
			},
		},
	};
}

type Json = Record<string, unknown>;

function problem(status: number, title: string, extra: Json = {}) {
	return new Response(JSON.stringify({ type: 'about:blank', title, status, ...extra }), {
		status,
		headers: { 'content-type': 'application/problem+json' },
	});
}

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type Filter = { field?: string; op?: string; value?: unknown; and?: Filter[] };

function matches(row: RecordRow, f: Filter | undefined): boolean {
	if (!f) return true;
	if (f.and) return f.and.every((x) => matches(row, x));
	const v = row[f.field ?? ''];
	const plain = v && typeof v === 'object' && 'id' in (v as object) ? (v as { id: string }).id : v;
	switch (f.op) {
		case 'eq':
			return plain === f.value;
		case 'between': {
			const [a, b] = f.value as [string, string];
			return typeof plain === 'string' && plain >= a && plain <= b;
		}
		default:
			return true;
	}
}

/** Install the fake data API: every call the runtime makes for this app is answered from memory. */
export function installFakeApi(o: FixtureOptions = {}) {
	const rows = o.empty ? [] : makeRows(o.rows ?? 60);
	const history = new Map<string, Json[]>();
	const log: { method: string; url: string; body?: unknown }[] = [];
	const runtime = fixtureRuntime(o.theme);
	const latency = o.latency ?? 60;
	const real = window.fetch.bind(window);
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
	const enrich = (values: Json): Json => {
		const out = { ...values };
		if (typeof out.instructor === 'string') {
			const m = members.find((x) => x.id === out.instructor);
			out.instructor = m ? { id: m.id, display: m.displayName } : null;
		}
		return out;
	};
	(window as unknown as { __fx: unknown }).__fx = {
		log,
		rows,
		/** Someone else changes a record: its version moves on. */
		bump(id: string, values: Json = {}) {
			const r = rows.find((x) => x.id === id);
			if (r) Object.assign(r, enrich(values), { version: r.version + 1 });
		},
	};
	window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(
			typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
			location.href,
		);
		if (!url.pathname.startsWith(BASE)) return real(input, init);
		const method = (init?.method ?? 'GET').toUpperCase();
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		log.push({ method, url: url.pathname + url.search, body });
		await sleep(latency);
		const path = url.pathname.slice(BASE.length).split('/').filter(Boolean);
		if (path[0] === '_runtime') return json(runtime);
		if (path[0] === '_queries') return json(query(path[1], rows, url.searchParams));
		if (path[0] === 'item') {
			const itemRows = makeConformanceItems();
			if (!path[1]) return json({ items: itemRows, nextCursor: null, total: itemRows.length });
			const found = itemRows.find((x) => x.id === path[1]);
			return found ? json(found) : problem(404, 'There is no such record.');
		}
		if (path[0] !== 'booking') return problem(404, 'Not found');
		const id = path[1];
		if (!id) {
			if (method === 'POST') {
				const row: RecordRow = {
					id: `rec_n${Date.now()}`,
					version: 1,
					created_at: new Date().toISOString(),
					updated_at: new Date().toISOString(),
					created_by: 'member:mem_ana',
					updated_by: 'member:mem_ana',
					archived_at: null,
					...enrich(body ?? {}),
				};
				rows.unshift(row);
				return json(row, 201);
			}
			const p = url.searchParams;
			let items = rows.filter(
				(r) => !r.archived_at && matches(r, p.get('filter') ? JSON.parse(p.get('filter') ?? '') : undefined),
			);
			const q = p.get('q')?.toLowerCase();
			if (q) items = items.filter((r) => String(r.client).toLowerCase().includes(q));
			const sort = p.get('sort');
			if (sort) {
				const desc = sort.startsWith('-');
				const key = sort.replace(/^-/, '');
				items = [...items].sort((a, b) => {
					const x = a[key] as never;
					const y = b[key] as never;
					return (x > y ? 1 : x < y ? -1 : 0) * (desc ? -1 : 1);
				});
			}
			const limit = Number(p.get('limit') ?? 50);
			const offset = Number(p.get('cursor') ?? 0);
			const page: ListPage = {
				items: items.slice(offset, offset + limit),
				nextCursor: offset + limit < items.length ? String(offset + limit) : null,
				...(p.get('count') ? { total: items.length } : {}),
			};
			const totals = p.get('totals');
			if (totals)
				page.totals = Object.fromEntries(
					totals.split(',').map((t) => {
						const [fn, field] = t.split(':');
						const values = items.map((r) => r[field]).filter((v): v is number => typeof v === 'number');
						const sum = values.reduce((a, b) => a + b, 0);
						return [t, fn === 'avg' ? (values.length ? sum / values.length : null) : sum];
					}),
				);
			return json(page);
		}
		const row = rows.find((r) => r.id === id);
		if (!row) return problem(404, 'There is no such record.');
		if (path[2] === 'history')
			return json({
				items: history.get(id) ?? [
					{
						id: 'h1',
						at: row.created_at,
						principal: 'member:mem_ana',
						operation: 'create',
						changed: [],
						before: null,
						after: null,
					},
				],
			});
		if (path[2] === 'restore') {
			row.archived_at = null;
			return json(row);
		}
		if (method === 'DELETE') {
			row.archived_at = new Date().toISOString();
			return new Response(null, { status: 204 });
		}
		if (method === 'PATCH') {
			const ifMatch = new Headers(init?.headers).get('if-match')?.replace(/"/g, '');
			if (ifMatch && Number(ifMatch) !== row.version)
				return problem(409, 'Changed by someone else', {
					detail: 'Someone else changed this record. Reload to see their changes.',
				});
			if (typeof body?.price === 'number' && body.price < 0)
				return problem(422, "Can't save", {
					errors: [{ path: 'price', code: 'min', message: "The price can't be negative." }],
				});
			Object.assign(row, enrich(body ?? {}), { version: row.version + 1, updated_at: new Date().toISOString() });
			history.set(id, [
				{
					id: `h${row.version}`,
					at: row.updated_at,
					principal: 'member:mem_ana',
					operation: 'update',
					changed: Object.keys(body ?? {}),
					before: null,
					after: null,
				},
				...(history.get(id) ?? []),
			]);
			return json(row);
		}
		return json(row);
	};
}

function query(name: string, rows: RecordRow[], params: URLSearchParams): QueryResult {
	const filter = params.get('pageFilter') ? (JSON.parse(params.get('pageFilter') ?? '[]') as Filter[]) : [];
	const live = rows.filter((r) => !r.archived_at && filter.every((f) => matches(r, f)));
	const base = { recordType: 'booking', labels: {} };
	if (name === 'item_summary') {
		return {
			recordType: 'item',
			labels: {},
			columns: [
				{ name: 'stage', label: 'Stage', type: 'select', kind: 'group', field: 'stage' },
				{ name: 'region', label: 'Region', type: 'select', kind: 'group', field: 'region' },
				{ name: 'count', label: 'Count', type: 'number', kind: 'measure', fn: 'count' },
				{ name: 'total', label: 'Total amount', type: 'currency', kind: 'measure', field: 'amount', fn: 'sum' },
			],
			rows: [
				{ stage: 'Open', region: 'NA', count: 3, total: 2500 },
				{ stage: 'In Progress', region: 'EMEA', count: 2, total: 1400 },
				{ stage: 'Done', region: 'APAC', count: 4, total: 3200 },
			],
		};
	}
	if (name === 'revenue' || name === 'revenue_before') {
		const total = live.filter((r) => r.paid).reduce((a, r) => a + Number(r.price), 0) * (name === 'revenue' ? 1 : 0.86);
		return {
			...base,
			columns: [{ name: 'total', label: 'Revenue', type: 'currency', kind: 'measure', field: 'price', fn: 'sum' }],
			rows: [{ total }],
		};
	}
	if (name === 'count')
		return {
			...base,
			columns: [{ name: 'n', label: 'Bookings', type: 'number', kind: 'measure', fn: 'count' }],
			rows: [{ n: live.length }],
		};
	if (name === 'attendance') {
		const avg = live.reduce((a, r) => a + Number(r.attendance), 0) / Math.max(1, live.length);
		return {
			...base,
			columns: [{ name: 'avg', label: 'Attendance', type: 'percent', kind: 'measure', field: 'attendance', fn: 'avg' }],
			rows: [{ avg: Math.round(avg) }],
		};
	}
	if (name === 'by_class') {
		const counts = new Map<string, number>();
		for (const r of live) counts.set(String(r.class), (counts.get(String(r.class)) ?? 0) + 1);
		return {
			...base,
			columns: [
				{ name: 'class', label: 'Class', type: 'select', kind: 'group', field: 'class' },
				{ name: 'n', label: 'Bookings', type: 'number', kind: 'measure', fn: 'count' },
			],
			rows: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => ({ class: c, n })),
		};
	}
	// by_week
	const weeks = new Map<string, number>();
	for (const r of live) {
		const d = new Date(String(r.starts));
		d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
		const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
		weeks.set(k, (weeks.get(k) ?? 0) + 1);
	}
	return {
		...base,
		columns: [
			{ name: 'week', label: 'Week', type: 'date', kind: 'group', field: 'starts', bucket: 'week' },
			{ name: 'n', label: 'Bookings', type: 'number', kind: 'measure', fn: 'count' },
		],
		rows: [...weeks.entries()].sort().map(([week, n]) => ({ week, n })),
	};
}
