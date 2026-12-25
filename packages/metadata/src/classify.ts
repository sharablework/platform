/**
 * Change classification (§8.8): compare two snapshots of an asset and say whether a consumer may break (`major`),
 * gets compatible additions (`minor`), or only presentation changed (`patch`). Pure and deterministic.
 *
 * Arrays are keyed by identity first (fields by id, options by value, columns by field…), so a removed field is
 * one "removed" item rather than a shift of every later index. Each difference is then matched against the rules
 * of its kind. **Anything not listed is `major`.**
 */
import type { Level } from './semver.ts';

export type AssetKind =
	| 'table'
	| 'recordType'
	| 'view'
	| 'query'
	| 'page'
	| 'function'
	| 'component'
	| 'pipeline'
	| 'connector';

export interface ChangeItem {
	path: string;
	kind: 'added' | 'removed' | 'changed' | 'renamed';
	breaking: boolean;
	reason: string;
	level: Level;
}

export interface ChangeClassification {
	level: Level | 'none';
	items: ChangeItem[];
}

interface Diff {
	op: 'add' | 'remove' | 'replace';
	path: string[];
	from?: unknown;
	to?: unknown;
}

const RANK: Record<Level, number> = { patch: 0, minor: 1, major: 2 };

// ---------------------------------------------------------------------------------------------
// Keyed normalisation
// ---------------------------------------------------------------------------------------------

type Keyer = Record<string, (item: Record<string, unknown>) => string>;

/** Which arrays are sets keyed by identity, per kind; dotted paths, `*` for any key. */
const KEYED: Record<string, Keyer> = {
	table: {
		fields: (f) => String(f.id),
		'fields.*.options': (o) => String(o.value),
		'fields.*.reference.targets': (t) => String(t),
		'fields.*.capabilities.filter': (o) => String(o),
	},
	recordType: {
		fields: (f) => String(f.field),
		'fields.*.options': (o) => String(o),
		validations: (v) => String(v.rule),
		hooks: (h) => `${h.event}:${h.function}`,
		actions: (a) => String(a),
		'display.cardFields': (f) => String(f),
	},
	view: {
		modes: (m) => String(m),
		columns: (c) => String(c.field),
		userFilters: (f) => String(f),
		quickSearch: (f) => String(f),
		rowActions: (a) => JSON.stringify(a),
		bulkActions: (a) => JSON.stringify(a),
	},
	query: {
		measures: (m) => String(m.name),
		groupBy: (g) => String(g.field),
		parameters: (p) => String(p.name),
	},
	page: { parameters: (p) => String(p.name) },
};

function keyed(kind: string, value: unknown, path: string[] = []): unknown {
	if (Array.isArray(value)) {
		const pattern = path.map((p, i) => (i % 2 === 1 && path[i - 1] === 'fields' ? '*' : p)).join('.');
		const keyer = KEYED[kind]?.[pattern];
		if (keyer) {
			const out: Record<string, unknown> = {};
			value.forEach((item, i) => {
				const k = typeof item === 'object' && item ? keyer(item as Record<string, unknown>) : String(item);
				out[k] = keyed(kind, item, [...path, k]);
				// Keep order as data, so reordering is visible (as a patch-level change).
				if (typeof item === 'object' && item) (out[k] as Record<string, unknown>)['@order'] = i;
			});
			return out;
		}
		return value.map((v, i) => keyed(kind, v, [...path, String(i)]));
	}
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) out[k] = keyed(kind, v, [...path, k]);
		return out;
	}
	return value;
}

function diff(a: unknown, b: unknown, path: string[] = [], out: Diff[] = []): Diff[] {
	if (JSON.stringify(a) === JSON.stringify(b)) return out;
	const objA = a && typeof a === 'object' && !Array.isArray(a);
	const objB = b && typeof b === 'object' && !Array.isArray(b);
	if (objA && objB) {
		const ka = a as Record<string, unknown>;
		const kb = b as Record<string, unknown>;
		for (const k of new Set([...Object.keys(ka), ...Object.keys(kb)])) {
			if (!(k in kb) || kb[k] === undefined) {
				if (ka[k] !== undefined) out.push({ op: 'remove', path: [...path, k], from: ka[k] });
			} else if (!(k in ka) || ka[k] === undefined) out.push({ op: 'add', path: [...path, k], to: kb[k] });
			else diff(ka[k], kb[k], [...path, k], out);
		}
		return out;
	}
	out.push({ op: a === undefined ? 'add' : b === undefined ? 'remove' : 'replace', path, from: a, to: b });
	return out;
}

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------

interface Rule {
	/** Path pattern: segments, `*` for one key, `**` for the rest. */
	match: string;
	op?: Diff['op'] | Diff['op'][];
	level: Level | ((d: Diff, ctx: { from: Record<string, unknown>; to: Record<string, unknown> }) => Level);
	reason: string | ((d: Diff) => string);
	kind?: ChangeItem['kind'];
}

function matches(pattern: string, path: string[]): boolean {
	const p = pattern.split('.');
	for (let i = 0; i < p.length; i++) {
		if (p[i] === '**') return true;
		if (i >= path.length) return false;
		if (p[i] !== '*' && p[i] !== path[i]) return false;
	}
	return p.length === path.length;
}

const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

/** Constraint changes: tighter is major, looser is minor. */
function constraintLevel(d: Diff): Level {
	const key = d.path.at(-1);
	const a = d.from;
	const b = d.to;
	if (key === 'maxLength' || key === 'max') {
		if (b === undefined) return 'minor';
		if (a === undefined) return 'major';
		return (num(b) ?? 0) < (num(a) ?? 0) ? 'major' : 'minor';
	}
	if (key === 'min') {
		if (b === undefined) return 'minor';
		if (a === undefined) return 'major';
		return (num(b) ?? 0) > (num(a) ?? 0) ? 'major' : 'minor';
	}
	if (key === 'allowCustom') return b ? 'minor' : 'major';
	if (key === 'scale' || key === 'currencyCode') return 'patch';
	return 'major';
}

const ORDER: Rule = { match: '**', level: 'patch', reason: 'Order changed' };

const PRESENTATION = ['label', 'pluralLabel', 'description', 'icon', 'color'];

const TABLE_RULES: Rule[] = [
	{
		match: 'fields.*',
		op: 'remove',
		level: 'major',
		reason: (d) => `Field '${fieldName(d.from)}' removed`,
		kind: 'removed',
	},
	{
		match: 'fields.*',
		op: 'add',
		level: (d) => {
			const f = d.to as Record<string, unknown>;
			return f.required && f.defaultValue === undefined && !f.formula && !f.lookup && !f.rollup ? 'major' : 'minor';
		},
		reason: (d) => `Field '${fieldName(d.to)}' added`,
		kind: 'added',
	},
	{
		match: 'fields.*.name',
		level: 'major',
		reason: (d) => `Field renamed from '${d.from}' to '${d.to}'`,
		kind: 'renamed',
	},
	{ match: 'fields.*.type', level: 'major', reason: (d) => `Field type changed from ${d.from} to ${d.to}` },
	{
		match: 'fields.*.required',
		level: (d) => (d.to ? 'major' : 'minor'),
		reason: (d) => (d.to ? 'Field made required' : 'Field no longer required'),
	},
	{
		match: 'fields.*.options.*',
		op: 'remove',
		level: 'major',
		reason: (d) => `Option '${optionValue(d)}' removed`,
		kind: 'removed',
	},
	{
		match: 'fields.*.options.*',
		op: 'add',
		level: 'minor',
		reason: (d) => `Option '${optionValue(d)}' added`,
		kind: 'added',
	},
	{ match: 'fields.*.options.*.label', level: 'patch', reason: 'Option label changed' },
	{ match: 'fields.*.options.*.color', level: 'patch', reason: 'Option colour changed' },
	{ match: 'fields.*.options.*.@order', level: 'patch', reason: 'Options reordered' },
	{ match: 'fields.*.constraints.*', level: constraintLevel, reason: (d) => `Constraint '${d.path.at(-1)}' changed` },
	{ match: 'fields.*.reference.targets.**', level: 'major', reason: 'Reference targets changed' },
	{
		match: 'fields.*.capabilities.filter.*',
		op: 'remove',
		level: 'major',
		reason: 'Filter operator removed',
		kind: 'removed',
	},
	{
		match: 'fields.*.capabilities.filter.*',
		op: 'add',
		level: 'minor',
		reason: 'Filter operator added',
		kind: 'added',
	},
	{
		match: 'fields.*.capabilities.*',
		level: (d) => (d.to === true ? 'minor' : 'major'),
		reason: (d) => `Capability '${d.path.at(-1)}' ${d.to === true ? 'added' : 'removed'}`,
	},
	{ match: 'fields.*.label', level: 'patch', reason: 'Field label changed' },
	{ match: 'fields.*.description', level: 'patch', reason: 'Field description changed' },
	{ match: 'fields.*.@order', level: 'patch', reason: 'Fields reordered' },
	// Classification is a workspace setting (§8.12): it applies live and never versions an asset.
	{ match: 'fields.*.classification.**', level: 'patch', reason: 'Classification changed (applies live)' },
	{ match: 'storage', level: 'major', reason: 'Storage mode changed' },
	{
		match: 'capabilities.*',
		level: (d) => (d.to === true ? 'minor' : 'major'),
		reason: (d) => `Table capability '${d.path.at(-1)}' ${d.to === true ? 'added' : 'removed'}`,
	},
	...PRESENTATION.map((p) => ({ match: p, level: 'patch' as const, reason: `${p} changed` })),
];

const RT_RULES: Rule[] = [
	{ match: 'fields.*', op: 'remove', level: 'major', reason: (d) => `Field '${d.path[1]}' removed`, kind: 'removed' },
	{
		match: 'fields.*',
		op: 'add',
		level: (d) => ((d.to as { visible?: boolean }).visible ? 'minor' : 'patch'),
		reason: (d) => `Field '${d.path[1]}' added`,
		kind: 'added',
	},
	{
		match: 'fields.*.visible',
		level: (d) => (d.to ? 'minor' : 'major'),
		reason: (d) => (d.to ? `Field '${d.path[1]}' shown` : `Field '${d.path[1]}' hidden`),
	},
	{
		match: 'fields.*.required',
		level: 'major',
		reason: (d) => `Field '${d.path[1]}' ${d.to ? 'made required' : 'no longer required'}`,
	},
	{ match: 'fields.*.readOnly', level: 'major', reason: (d) => `Field '${d.path[1]}' read-only changed` },
	{
		match: 'fields.*.options.*',
		op: 'remove',
		level: 'major',
		reason: 'Option removed from the subset',
		kind: 'removed',
	},
	{ match: 'fields.*.options.*', op: 'add', level: 'minor', reason: 'Option added to the subset', kind: 'added' },
	{ match: 'fields.*.options', op: 'add', level: 'major', reason: 'Options narrowed to a subset' },
	{ match: 'fields.*.options', op: 'remove', level: 'minor', reason: 'All options allowed' },
	{ match: 'fields.*.label', level: 'patch', reason: 'Field label changed' },
	{ match: 'fields.*.helpText', level: 'patch', reason: 'Help text changed' },
	{ match: 'fields.*.component.**', level: 'patch', reason: 'Display component changed' },
	{ match: 'fields.*.ai.**', level: 'patch', reason: 'AI guidance changed' },
	{ match: 'fields.*.@order', level: 'patch', reason: 'Fields reordered' },
	{
		match: 'operations.*',
		level: (d) => (d.to ? 'minor' : 'major'),
		reason: (d) => `Operation '${d.path[1]}' ${d.to ? 'added' : 'removed'}`,
	},
	{ match: 'scope.**', level: 'major', reason: 'Scope changed' },
	{ match: 'scope', level: 'major', reason: 'Scope changed' },
	{ match: 'validations.*', op: 'add', level: 'major', reason: 'Validation rule added', kind: 'added' },
	{ match: 'validations.*.message', level: 'patch', reason: 'Validation message changed' },
	{ match: 'validations.*.@order', level: 'patch', reason: 'Validations reordered' },
	{
		match: 'hooks.*',
		op: 'add',
		level: (d) => (String((d.to as { event?: string }).event).startsWith('after') ? 'minor' : 'major'),
		reason: 'Hook added',
		kind: 'added',
	},
	{
		match: 'ai.expose',
		level: (d) => (d.to ? 'minor' : 'major'),
		reason: (d) => (d.to ? 'Exposed to AI' : 'No longer exposed to AI'),
	},
	{ match: 'ai.guidance.**', level: 'patch', reason: 'AI guidance changed' },
	{ match: 'display.**', level: 'patch', reason: 'Display settings changed' },
	{ match: 'display', level: 'patch', reason: 'Display settings changed' },
	...PRESENTATION.map((p) => ({ match: p, level: 'patch' as const, reason: `${p} changed` })),
];

const VIEW_RULES: Rule[] = [
	{ match: 'kind', level: 'major', reason: 'View kind changed' },
	{ match: 'recordType', level: 'major', reason: 'Data type changed' },
	{ match: 'modes.*', op: 'remove', level: 'major', reason: (d) => `Mode '${d.path[1]}' removed`, kind: 'removed' },
	{ match: 'modes.*', op: 'add', level: 'minor', reason: (d) => `Mode '${d.path[1]}' added`, kind: 'added' },
	{ match: 'columns.*', op: 'add', level: 'minor', reason: (d) => `Column '${d.path[1]}' added`, kind: 'added' },
	{ match: 'userFilters.*', op: 'add', level: 'minor', reason: 'Filter added', kind: 'added' },
	{ match: 'rowActions.*', op: 'add', level: 'minor', reason: 'Action added', kind: 'added' },
	{ match: 'bulkActions.*', op: 'add', level: 'minor', reason: 'Action added', kind: 'added' },
	{ match: 'columns.*.width', level: 'patch', reason: 'Column width changed' },
	{ match: 'columns.*.pinned', level: 'patch', reason: 'Column pinning changed' },
	{ match: 'columns.*.@order', level: 'patch', reason: 'Columns reordered' },
	{ match: 'sections.**', level: 'patch', reason: 'Layout changed' },
	{ match: 'defaultMode', level: 'patch', reason: 'Default mode changed' },
	{ match: 'sort.**', level: 'patch', reason: 'Order changed' },
	{ match: 'pageSize', level: 'patch', reason: 'Page size changed' },
	{ match: 'submitLabel', level: 'patch', reason: 'Button label changed' },
	{ match: 'header.**', level: 'patch', reason: 'Header changed' },
	...PRESENTATION.map((p) => ({ match: p, level: 'patch' as const, reason: `${p} changed` })),
];

const QUERY_RULES: Rule[] = [
	{ match: 'measures.*', op: 'remove', level: 'major', reason: 'Measure removed', kind: 'removed' },
	{ match: 'measures.*', op: 'add', level: 'minor', reason: 'Measure added', kind: 'added' },
	{ match: 'groupBy.*', op: 'remove', level: 'major', reason: 'Grouping removed', kind: 'removed' },
	{ match: 'parameters.*', op: 'remove', level: 'major', reason: 'Parameter removed', kind: 'removed' },
	{
		match: 'parameters.*',
		op: 'add',
		level: (d) => ((d.to as { default?: unknown }).default !== undefined ? 'minor' : 'major'),
		reason: 'Parameter added',
		kind: 'added',
	},
	{ match: 'filter.**', level: 'minor', reason: 'Filter changed (results change)' },
	{ match: 'filter', level: 'minor', reason: 'Filter changed (results change)' },
	{ match: '*.*.@order', level: 'patch', reason: 'Order changed' },
	...PRESENTATION.map((p) => ({ match: p, level: 'patch' as const, reason: `${p} changed` })),
];

const PAGE_RULES: Rule[] = [
	{ match: 'path', level: 'major', reason: 'Page address changed' },
	{ match: 'parameters.*', op: 'remove', level: 'major', reason: 'Parameter removed', kind: 'removed' },
	{
		match: 'parameters.*',
		op: 'add',
		level: (d) => ((d.to as { default?: unknown }).default !== undefined ? 'minor' : 'major'),
		reason: 'Parameter added',
		kind: 'added',
	},
	{ match: 'blocks.**', op: 'add', level: 'minor', reason: 'Block added', kind: 'added' },
	{ match: 'layout.**', level: 'patch', reason: 'Layout changed' },
	...PRESENTATION.map((p) => ({ match: p, level: 'patch' as const, reason: `${p} changed` })),
];

const PIPELINE_RULES: Rule[] = [
	{ match: 'output', level: 'major', reason: 'Output table changed' },
	{ match: 'sources.**', level: 'major', reason: 'Source tables or columns changed' },
	{ match: 'steps.**', level: 'major', reason: 'Transform steps changed' },
	{ match: 'refresh.**', level: 'patch', reason: 'Refresh schedule changed' },
	...PRESENTATION.map((p) => ({ match: p, level: 'patch' as const, reason: `${p} changed` })),
];

const RULES: Partial<Record<AssetKind, Rule[]>> = {
	table: TABLE_RULES,
	recordType: RT_RULES,
	view: VIEW_RULES,
	query: QUERY_RULES,
	page: PAGE_RULES,
	pipeline: PIPELINE_RULES,
};

function fieldName(f: unknown): string {
	return String((f as { name?: string })?.name ?? '?');
}

function optionValue(d: Diff): string {
	const v = (d.to ?? d.from) as { value?: string } | string;
	return typeof v === 'string' ? v : String(v?.value ?? d.path.at(-1));
}

/** Ids and names that never change a version: identity, not content. */
const IGNORED = new Set(['id', 'name']);

export function classifyChange(kind: AssetKind, from: unknown, to: unknown): ChangeClassification {
	if (!from)
		return {
			level: 'major',
			items: [{ path: '', kind: 'added', breaking: false, reason: 'First version', level: 'major' }],
		};
	const a = keyed(kind, from) as Record<string, unknown>;
	const b = keyed(kind, to) as Record<string, unknown>;
	const diffs = diff(a, b).filter((d) => !(d.path.length === 1 && IGNORED.has(d.path[0])));
	const rules = RULES[kind] ?? [];
	const items: ChangeItem[] = [];
	for (const d of diffs) {
		const rule =
			rules.find((r) => matches(r.match, d.path) && (!r.op || (Array.isArray(r.op) ? r.op : [r.op]).includes(d.op))) ??
			(d.path.at(-1) === '@order' ? ORDER : undefined);
		const level = rule ? (typeof rule.level === 'function' ? rule.level(d, { from: a, to: b }) : rule.level) : 'major';
		const reason = rule
			? typeof rule.reason === 'function'
				? rule.reason(d)
				: rule.reason
			: `${pathText(d.path)} changed`;
		items.push({
			path: pathText(d.path),
			kind: rule?.kind ?? (d.op === 'add' ? 'added' : d.op === 'remove' ? 'removed' : 'changed'),
			breaking: level === 'major',
			reason,
			level,
		});
	}
	// One item per path: the order bookkeeping of an added or removed entry is part of that entry.
	// Adding or removing an entry shifts the order of the others; that shift is not a change of its own.
	const collection = (path: string) => path.split('.').slice(0, -1).join('.');
	const reshaped = new Set(
		items.filter((i) => i.kind === 'added' || i.kind === 'removed').map((i) => collection(i.path)),
	);
	const dedup = items.filter((i) => !(i.path.endsWith('.@order') && reshaped.has(collection(collection(i.path)))));
	if (!dedup.length) return { level: 'none', items: [] };
	const level = dedup.reduce<Level>((l, i) => (RANK[i.level] > RANK[l] ? i.level : l), 'patch');
	return { level, items: dedup };
}

function pathText(path: string[]): string {
	return path.join('.');
}

/** An author may raise a computed level, never lower it (§8.8). */
export function raiseLevel(computed: Level, requested?: Level): Level {
	if (!requested) return computed;
	return RANK[requested] > RANK[computed] ? requested : computed;
}

export function levelWords(level: Level | 'none'): string {
	return level === 'major' ? 'Breaking update' : level === 'minor' ? 'Update' : level === 'patch' ? 'Fix' : 'No change';
}
