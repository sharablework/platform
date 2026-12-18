/**
 * Moving a data type onto another table (§10.9 "switching to real data later", `rebind_record_type`): typically
 * from sample data onto a connected table ("use my Salesforce accounts instead"). Each field the data type uses is
 * matched to a field of the new table (by name, then label, then a looser match of the same kind); the person sees
 * the matches in plain words and can change them. Applying moves the data type and every view and summary built on
 * it: columns, filters, sorts, groupings, board and calendar fields, cards, titles and rules follow their field.
 * What has no match is left out, and the plan says so. Pages keep working: they name views and summaries, which
 * keep their names.
 */
import { analyze, renameIdentifiers } from '@sharablework/expressions';
import {
	type FieldDef,
	type Filter,
	type Principal,
	ProblemError,
	type RecordTypeDef,
	type TableDef,
	titleField,
} from '@sharablework/metadata';
import type { DefinitionsService, WriteOptions } from './definitions.ts';
import type { Snapshot } from './snapshot.ts';

/** Old field name → new field name, or null to leave it out. */
export type FieldMapping = Record<string, string | null>;

export interface RebindPlan {
	recordType: string;
	from: string;
	to: string;
	/** Matches in words, e.g. "Company name → Account Name". */
	matches: { from: string; to: string; fromLabel: string; toLabel: string; note?: string }[];
	/** Fields the data type uses that have no match: left out. */
	leftOut: { field: string; label: string }[];
	/** Views and summaries that move with it. */
	moves: { kind: 'view' | 'query'; name: string; label: string }[];
	mapping: FieldMapping;
	/** After applying: what could not be moved, in words. */
	problems?: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const TEXTY = new Set(['text', 'longText', 'richText', 'email', 'phone', 'url', 'select']);
const NUMBERY = new Set(['number', 'currency', 'percent']);
const compatible = (a: FieldDef, b: FieldDef) =>
	a.type === b.type ||
	(TEXTY.has(a.type) && TEXTY.has(b.type)) ||
	(NUMBERY.has(a.type) && NUMBERY.has(b.type)) ||
	(a.type === 'date' && b.type === 'datetime') ||
	(a.type === 'datetime' && b.type === 'date');

/** The best match in `to` for a field of `from`, or undefined. */
function suggest(f: FieldDef, to: FieldDef[], taken: Set<string>): FieldDef | undefined {
	const free = to.filter((t) => !taken.has(t.name) && !t.source?.unavailable);
	const tries: ((t: FieldDef) => boolean)[] = [
		(t) => t.name === f.name,
		(t) => t.label.toLowerCase() === f.label.toLowerCase(),
		(t) => norm(t.name) === norm(f.name) || norm(t.label) === norm(f.label),
		// "Company name" ↔ "Account Name": a title for a title.
		(t) => Boolean(f.role && t.role === f.role && ['title', 'name', 'status', 'owner'].includes(f.role)),
		(t) => norm(t.label).includes(norm(f.label)) || norm(f.label).includes(norm(t.label)),
	];
	for (const test of tries) {
		const hit = free.find((t) => test(t) && compatible(f, t));
		if (hit) return hit;
	}
	return undefined;
}

/** Field names a data type, its views and its summaries use. */
function used(rt: RecordTypeDef, views: Record<string, unknown>[], queries: Record<string, unknown>[], from: TableDef) {
	const names = new Set<string>();
	const known = new Set(from.fields.map((f) => f.name));
	const visit = (x: unknown) => {
		if (typeof x === 'string') {
			if (known.has(x)) names.add(x);
			return;
		}
		if (Array.isArray(x)) for (const v of x) visit(v);
		else if (x && typeof x === 'object') for (const v of Object.values(x)) visit(v);
	};
	for (const f of rt.fields) names.add(f.field);
	visit([rt.scope, rt.display, views, queries]);
	for (const v of rt.validations ?? []) for (const id of safeIdentifiers(v.rule)) if (known.has(id)) names.add(id);
	return [...names];
}

function safeIdentifiers(expr: string): string[] {
	try {
		return analyze(expr).identifiers.map((i) => i.name);
	} catch {
		return [];
	}
}

/** A filter with its fields renamed; conditions on fields left out are dropped. */
function mapFilter(f: Filter | undefined, m: (n: string) => string | null | undefined): Filter | undefined {
	if (!f) return undefined;
	if ('and' in f) {
		const and = f.and.map((x) => mapFilter(x, m)).filter((x): x is Filter => Boolean(x));
		return and.length ? { and } : undefined;
	}
	if ('or' in f) {
		const or = f.or.map((x) => mapFilter(x, m)).filter((x): x is Filter => Boolean(x));
		return or.length ? { or } : undefined;
	}
	if ('not' in f) {
		const inner = mapFilter(f.not, m);
		return inner ? { not: inner } : undefined;
	}
	const to = m(f.field);
	return to === null ? undefined : { ...f, field: to ?? f.field };
}

/**
 * Rewrite one definition: every place a field is named follows the mapping. Filters keep their other conditions;
 * lists of fields drop the ones left out; a single setting whose field is left out is removed.
 */
function rewrite(def: Record<string, unknown>, m: (n: string) => string | null | undefined): Record<string, unknown> {
	const FILTER_KEYS = new Set(['filter', 'scope', 'when']);
	const NAME_LISTS = new Set(['cardFields', 'userFilters', 'quickSearch', 'badges', 'fields']);
	const NAME_KEYS = new Set(['field', 'groupBy', 'groupField', 'startField', 'endField', 'via']);
	const walk = (x: unknown, key?: string): unknown => {
		if (key && FILTER_KEYS.has(key) && x && typeof x === 'object' && !Array.isArray(x))
			return mapFilter(x as Filter, m);
		if (Array.isArray(x)) {
			if (key && NAME_LISTS.has(key) && x.every((v) => typeof v === 'string'))
				return x.map((v) => m(v as string) ?? (m(v as string) === null ? null : v)).filter((v) => v !== null);
			// Items that name a field left out go (columns, cells, sorts, totals); the rest are rewritten.
			return x
				.filter(
					(v) =>
						!(
							v &&
							typeof v === 'object' &&
							typeof (v as { field?: unknown }).field === 'string' &&
							m((v as { field: string }).field) === null
						),
				)
				.map((v) => walk(v));
		}
		if (x && typeof x === 'object') {
			const out: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(x)) {
				if (NAME_KEYS.has(k) && typeof v === 'string') {
					const to = m(v);
					if (to === null) continue;
					out[k] = to ?? v;
					continue;
				}
				const next = walk(v, k);
				if (next !== undefined) out[k] = next;
			}
			return out;
		}
		return x;
	};
	return walk(def) as Record<string, unknown>;
}

/** Board and calendar modes need their field; without it, the mode goes. */
function fixModes(v: Record<string, unknown>): void {
	if (!Array.isArray(v.modes)) return;
	let modes = v.modes as string[];
	if (!v.board || !(v.board as { groupField?: string }).groupField) modes = modes.filter((x) => x !== 'board');
	if (!v.calendar || !(v.calendar as { startField?: string }).startField) modes = modes.filter((x) => x !== 'calendar');
	if (!modes.length) modes = ['table'];
	v.modes = modes;
	if (!modes.includes(v.defaultMode as string)) v.defaultMode = modes[0];
}

export async function planRebind(
	definitions: DefinitionsService,
	p: Principal,
	a: { recordType: string; table: string; mapping?: FieldMapping },
): Promise<RebindPlan & { snap: Snapshot }> {
	const snap = await definitions.snapshot(p);
	const rt = snap.recordType(a.recordType);
	if (!rt) throw new ProblemError('notFound', `There is no data type '${a.recordType}'.`);
	const from = snap.table(rt.table) as TableDef;
	const to = snap.table(a.table);
	if (!to) throw new ProblemError('notFound', `There is no table '${a.table}'.`);
	if (to.name === from.name) throw new ProblemError('validation', `${rt.label} already uses ${to.label}.`);
	const views = [...snap.storedViews.values()]
		.filter((v) => v.recordType === rt.name)
		.map((v) => snap.view(v.name) as unknown as Record<string, unknown>);
	const queries = [...snap.storedQueries.values()]
		.filter((q) => q.recordType === rt.name)
		.map((q) => snap.query(q.name) as unknown as Record<string, unknown>);
	const names = used(rt, views, queries, from);
	const mapping: FieldMapping = {};
	const taken = new Set<string>();
	for (const [k, v] of Object.entries(a.mapping ?? {})) {
		if (v && !to.fields.some((f) => f.name === v))
			throw new ProblemError('validation', `${to.label} has no field '${v}'.`);
		mapping[k] = v;
		if (v) taken.add(v);
	}
	for (const n of names) {
		if (n in mapping) continue;
		const f = from.fields.find((x) => x.name === n);
		const hit = f ? suggest(f, to.fields, taken) : undefined;
		mapping[n] = hit?.name ?? null;
		if (hit) taken.add(hit.name);
	}
	const label = (t: TableDef, n: string) => t.fields.find((f) => f.name === n)?.label ?? n;
	const matches = names
		.filter((n) => mapping[n])
		.map((n) => {
			const f = from.fields.find((x) => x.name === n) as FieldDef;
			const t = to.fields.find((x) => x.name === mapping[n]) as FieldDef;
			return {
				from: n,
				to: t.name,
				fromLabel: f.label,
				toLabel: t.label,
				...(f.type !== t.type ? { note: `was ${f.type}, becomes ${t.type}` } : {}),
			};
		});
	return {
		snap,
		recordType: rt.name,
		from: from.name,
		to: to.name,
		matches,
		leftOut: names.filter((n) => !mapping[n]).map((n) => ({ field: n, label: label(from, n) })),
		moves: [
			...views.map((v) => ({ kind: 'view' as const, name: String(v.name), label: String(v.label) })),
			...queries.map((q) => ({ kind: 'query' as const, name: String(q.name), label: String(q.name) })),
		],
		mapping,
	};
}

/** Apply a plan: the data type first, then its views and summaries. Returns what couldn't be moved. */
export async function applyRebind(
	definitions: DefinitionsService,
	p: Principal,
	a: { recordType: string; table: string; mapping?: FieldMapping },
	opts: WriteOptions = {},
): Promise<RebindPlan> {
	const { snap, ...plan } = await planRebind(definitions, p, a);
	const rt = snap.recordType(plan.recordType) as RecordTypeDef;
	const to = snap.table(plan.to) as TableDef;
	const m = (n: string) => (n in plan.mapping ? plan.mapping[n] : undefined);
	const renames = Object.fromEntries(Object.entries(plan.mapping).filter((e): e is [string, string] => Boolean(e[1])));
	// Captured before the data type moves: they are read through it.
	const views = plan.moves
		.filter((x) => x.kind === 'view')
		.map((x) => snap.view(x.name) as unknown as Record<string, unknown>);
	const queries = plan.moves
		.filter((x) => x.kind === 'query')
		.map((x) => snap.query(x.name) as unknown as Record<string, unknown>);
	const problems: string[] = [];

	// The data type: its fields, rules and display follow; rules on fields left out go.
	const next = rewrite(rt as unknown as Record<string, unknown>, m) as unknown as RecordTypeDef;
	next.table = to.name;
	next.fields = rt.fields
		.filter((f) => m(f.field) !== null)
		.map((f) => ({
			...f,
			field: m(f.field) ?? f.field,
			...(f.visibleWhen ? { visibleWhen: renameIdentifiers(f.visibleWhen, renames) } : {}),
			...(f.requiredWhen ? { requiredWhen: renameIdentifiers(f.requiredWhen, renames) } : {}),
			// Choices were the sample table's; the new field has its own.
			options: undefined,
		}));
	// Fields the new table needs for a new record come along, so adding one still works.
	for (const f of to.fields)
		if (f.required && f.createable && !f.computed && !next.fields.some((x) => x.field === f.name))
			next.fields.push({ field: f.name, visible: true });
	next.validations = (rt.validations ?? []).flatMap((v) => {
		const ids = safeIdentifiers(v.rule);
		if (ids.some((id) => plan.mapping[id] === null)) {
			problems.push(`The rule "${v.message}" uses fields ${to.label} doesn't have, so it was left out.`);
			return [];
		}
		return [
			{
				...v,
				rule: renameIdentifiers(v.rule, renames),
				...(v.fields ? { fields: v.fields.map((f) => m(f) ?? f).filter(Boolean) as string[] } : {}),
			},
		];
	});
	const title = rt.display.title;
	next.display = {
		...next.display,
		title:
			'template' in title
				? {
						template: title.template.replace(/\{\{\s*([a-z_][a-z0-9_]*)/g, (all, n: string) =>
							plan.mapping[n] ? all.replace(n, plan.mapping[n] as string) : all,
						),
					}
				: m(title.field) === null || !next.display.title
					? { field: titleField(to)?.name ?? to.fields[0].name }
					: { field: m(title.field) ?? title.field },
	};
	await definitions.put(
		p,
		'recordType',
		rt.name,
		{ ...next, scope: next.scope ?? null, validations: next.validations } as unknown as Record<string, unknown>,
		{ ...opts, summary: `Moved ${rt.label} onto ${to.label}` },
	);

	for (const [kind, defs] of [
		['view', views],
		['query', queries],
	] as const) {
		for (const d of defs) {
			const out = rewrite(d, m);
			if (kind === 'view') fixModes(out);
			// Settings that were there and are now gone are cleared (a top-level null removes one).
			for (const k of Object.keys(d)) if (!(k in out)) out[k] = null;
			try {
				await definitions.put(p, kind, String(d.name), out, { ...opts, summary: `Moved onto ${to.label}` });
			} catch (e) {
				problems.push(
					`${kind === 'view' ? 'The view' : 'The summary'} "${String(d.label ?? d.name)}" couldn't move: ${(e as Error).message}`,
				);
			}
		}
	}
	return { ...plan, ...(problems.length ? { problems } : {}) };
}
