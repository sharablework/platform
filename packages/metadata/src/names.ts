/**
 * Names in definitions, ids in storage (spec §5.2). Authored definitions (files, API bodies, builder tools) name
 * fields; stored definitions hold field ids, so a rename never breaks a stored definition.
 *
 * Covered: record types, views and queries — every place §5.2 lists (filters, RecordTypeField.field, view columns,
 * query fields) plus the other field slots in those definitions. CEL and Liquid text keep field *names*; a field
 * rename rewrites them with `renameIdentifiers` (expressions package).
 */
import type { QueryDef, RecordTypeDef, TableDef, ViewDef } from './definitions.ts';
import { type Filter, mapFilterFields } from './filter.ts';

export type FieldMap = (ref: string) => string;

/** name → id. Unknown names are left unchanged (validation reports them before anything is stored). */
export function nameToId(table: Pick<TableDef, 'fields'>): FieldMap {
	const m = new Map(table.fields.map((f) => [f.name, f.id]));
	return (ref) => m.get(ref) ?? ref;
}

/** id → name. Unknown ids are left unchanged. */
export function idToName(table: Pick<TableDef, 'fields'>): FieldMap {
	const m = new Map(table.fields.map((f) => [f.id, f.name]));
	return (ref) => m.get(ref) ?? ref;
}

const mf = (f: Filter | undefined, map: FieldMap) => (f ? mapFilterFields(f, map) : undefined);

export function mapRecordTypeFields(rt: RecordTypeDef, map: FieldMap): RecordTypeDef {
	const title = 'field' in rt.display.title ? { field: map(rt.display.title.field) } : rt.display.title;
	const subtitle =
		rt.display.subtitle && 'field' in rt.display.subtitle
			? { field: map(rt.display.subtitle.field) }
			: rt.display.subtitle;
	return {
		...rt,
		...(rt.scope ? { scope: mf(rt.scope, map) } : {}),
		fields: rt.fields.map((f) => ({ ...f, field: map(f.field) })),
		...(rt.validations
			? { validations: rt.validations.map((v) => ({ ...v, ...(v.fields ? { fields: v.fields.map(map) } : {}) })) }
			: {}),
		...(rt.lifecycle
			? {
					lifecycle: {
						...rt.lifecycle,
						field: map(rt.lifecycle.field),
						transitions: rt.lifecycle.transitions.map((t) => ({
							...t,
							...(t.requireFields ? { requireFields: t.requireFields.map(map) } : {}),
							...(t.approval?.approverField
								? { approval: { ...t.approval, approverField: map(t.approval.approverField) } }
								: {}),
						})),
					},
				}
			: {}),
		display: { ...rt.display, title, ...(subtitle ? { subtitle } : {}), cardFields: rt.display.cardFields.map(map) },
	};
}

/**
 * Map a view's field slots. `relatedMap` maps fields of a related record type's table (for `related.via`), keyed by
 * the related record type name.
 */
export function mapViewFields(
	view: ViewDef,
	map: FieldMap,
	relatedMap: (recordType: string) => FieldMap = () => (x) => x,
): ViewDef {
	if (view.kind === 'list') {
		return {
			...view,
			columns: view.columns.map((c) => ({ ...c, field: map(c.field) })),
			...(view.filter ? { filter: mf(view.filter, map) } : {}),
			...(view.userFilters ? { userFilters: view.userFilters.map(map) } : {}),
			...(view.quickSearch ? { quickSearch: view.quickSearch.map(map) } : {}),
			...(view.sort ? { sort: view.sort.map((s) => ({ ...s, field: map(s.field) })) } : {}),
			...(view.groupBy ? { groupBy: map(view.groupBy) } : {}),
			...(view.board
				? {
						board: {
							...view.board,
							groupField: map(view.board.groupField),
							...(view.board.aggregate
								? { aggregate: { ...view.board.aggregate, field: map(view.board.aggregate.field) } }
								: {}),
						},
					}
				: {}),
			...(view.highlights
				? { highlights: view.highlights.map((h) => ({ ...h, when: mapFilterFields(h.when, map) })) }
				: {}),
			...(view.totals ? { totals: view.totals.map((t) => ({ ...t, field: map(t.field) })) } : {}),
			...(view.tabs
				? {
						tabs: view.tabs.map((t) => ({
							...t,
							...(t.filter ? { filter: mapFilterFields(t.filter, map) } : {}),
							...(t.sort ? { sort: t.sort.map((s) => ({ ...s, field: map(s.field) })) } : {}),
						})),
					}
				: {}),
			...(view.calendar
				? {
						calendar: {
							startField: map(view.calendar.startField),
							...(view.calendar.endField ? { endField: map(view.calendar.endField) } : {}),
						},
					}
				: {}),
			...(view.timeline
				? {
						timeline: {
							startField: map(view.timeline.startField),
							endField: map(view.timeline.endField),
							...(view.timeline.groupField ? { groupField: map(view.timeline.groupField) } : {}),
						},
					}
				: {}),
			...(view.tree ? { tree: { parentField: map(view.tree.parentField) } } : {}),
			...(view.feed
				? {
						feed: {
							dateField: map(view.feed.dateField),
							...(view.feed.kindField ? { kindField: map(view.feed.kindField) } : {}),
							...(view.feed.bodyField ? { bodyField: map(view.feed.bodyField) } : {}),
							...(view.feed.actorField ? { actorField: map(view.feed.actorField) } : {}),
							...(view.feed.metaFields ? { metaFields: view.feed.metaFields.map(map) } : {}),
						},
					}
				: {}),
		};
	}
	const sections = view.sections.map((s) => {
		if (s.kind === 'fields') {
			return {
				...s,
				layout: {
					...s.layout,
					rows: s.layout.rows.map((r) => ({
						cells: r.cells.map((c) => (c.field ? { ...c, field: map(c.field) } : c)),
					})),
				},
			};
		}
		if (s.kind === 'related') return { ...s, via: relatedMap(s.recordType)(s.via) };
		return s;
	});
	if (view.kind === 'detail') {
		return {
			...view,
			...(view.header
				? { header: { ...view.header, ...(view.header.badges ? { badges: view.header.badges.map(map) } : {}) } }
				: {}),
			sections,
		};
	}
	return { ...view, sections };
}

export function mapQueryFields(q: QueryDef, map: FieldMap): QueryDef {
	const rawMeasures = Array.isArray(q.measures) ? q.measures : [];
	const measures = new Set(rawMeasures.map((m) => m.name));
	const mapRef = (ref: string) => (ref.includes('.') ? ref : map(ref));
	return {
		...q,
		...(Array.isArray(q.joins) ? { joins: q.joins.map((j) => ({ ...j, via: map(j.via) })) } : {}),
		...(q.filter ? { filter: mf(q.filter, map) } : {}),
		...(Array.isArray(q.groupBy) ? { groupBy: q.groupBy.map((g) => ({ ...g, field: mapRef(g.field) })) } : {}),
		measures: rawMeasures.map((m) => ({ ...m, ...(m.field ? { field: mapRef(m.field) } : {}) })),
		...(Array.isArray(q.sort)
			? { sort: q.sort.map((s) => ({ ...s, field: measures.has(s.field) ? s.field : mapRef(s.field) })) }
			: {}),
	};
}
