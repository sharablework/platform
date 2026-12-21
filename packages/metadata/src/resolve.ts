/**
 * `resolve()` (spec §7.2): merge Table + Record Type + View + effective access (roles, policies, masking) into a
 * flat model. Every client renders only resolved models; none re-derives permissions, overrides or masking.
 */
import { check } from '@sharablework/expressions';
import { celSchemaFor } from './cel-values.ts';
import type { CrudFlags, RecordTypeDef, TableDef, ValueSource, ViewDef } from './definitions.ts';
import type {
	Classification,
	FieldCapabilities,
	FieldConstraints,
	FieldDef,
	FieldRole,
	FieldType,
	LookupSpec,
	RollupSpec,
	SelectOption,
} from './fields.ts';
import type { Filter } from './filter.ts';
import { ProblemError } from './problem.ts';

export type MaskStrategy = 'full' | 'partial' | 'hash';

/** What one principal may do with one record type, after roles and policies (computed by core). */
export interface EffectiveAccess {
	operations: CrudFlags;
	rowFilter?: Filter;
	/** Field names hidden by the role. */
	hiddenFields?: string[];
	readOnlyFields?: string[];
	/** Field name → mask, from policies (Phase 3). */
	masks?: Record<string, MaskStrategy>;
	/** Field names excluded on this channel, from policies (Phase 3). */
	excluded?: string[];
	/**
	 * Records shared with this person one by one (§11.6.3), seen (`read`) or changed (`update`) beside the row filter.
	 * `base*` say whether the role reaches any rows at all for that operation, or only the granted ones.
	 */
	granted?: { read: string[]; update: string[]; baseRead: boolean; baseUpdate: boolean };
}

export const FULL_ACCESS: EffectiveAccess = { operations: { create: true, read: true, update: true, delete: true } };

export interface ResolvedField {
	id: string;
	name: string;
	label: string;
	description?: string;
	helpText?: string;
	type: FieldType;
	constraints: FieldConstraints;
	/** Options in display order, narrowed to the record type's subset. */
	options?: SelectOption[];
	allowCustom: boolean;
	reference?: FieldDef['reference'];
	required: boolean;
	requiredWhen?: string;
	createable: boolean;
	updateable: boolean;
	readOnly: boolean;
	visibleWhen?: string;
	default?: ValueSource;
	tableDefault?: FieldDef['defaultValue'];
	computed: boolean;
	formula?: string;
	lookup?: LookupSpec;
	rollup?: RollupSpec;
	/** Computed at read time (volatile formula using today()/now(), lookup, or rollup): never filtered or sorted (§5.5). */
	volatile: boolean;
	role?: FieldRole;
	capabilities: FieldCapabilities;
	classification: Classification;
	mask?: MaskStrategy;
	renderer?: string;
	editor?: string;
	ai?: { description?: string; prompt?: string };
	unique?: boolean;
	/** Gone from its connection's system, in words (§8.12): it reads as empty and can't be set. */
	unavailable?: string;
}

export interface ResolvedRecordType {
	id: string;
	name: string;
	label: string;
	pluralLabel: string;
	description?: string;
	table: { id: string; name: string; storage: TableDef['storage'] };
	operations: CrudFlags;
	scope?: Filter;
	rowFilter?: Filter;
	/** Fields the principal can see, in record type order. */
	fields: ResolvedField[];
	display: RecordTypeDef['display'];
	ai: RecordTypeDef['ai'];
	validations: NonNullable<RecordTypeDef['validations']>;
	lifecycle?: RecordTypeDef['lifecycle'];
	actions: string[];
	/**
	 * For the app's screens: where the person can't change these in general but some were shared with them to change
	 * (§11.6.3), the ids of those, and the fields that stay as they are on them (who the record belongs to).
	 */
	editableRecords?: { ids: string[]; lockedFields: string[] };
}

/** Resolve a record type for a principal's effective access. Definitions must be in authored (name) form. */
export function resolveRecordType(
	table: TableDef,
	rt: RecordTypeDef,
	access: EffectiveAccess = FULL_ACCESS,
): ResolvedRecordType {
	const byName = new Map(table.fields.map((f) => [f.name, f]));
	const hidden = new Set([...(access.hiddenFields ?? []), ...(access.excluded ?? [])]);
	const roReadOnly = new Set(access.readOnlyFields ?? []);
	const celSchema = celSchemaFor(table.fields);
	const fields: ResolvedField[] = [];
	for (const rf of rt.fields) {
		const f = byName.get(rf.field);
		if (!f) throw new ProblemError('invalidDefinition', `Record type '${rt.name}' uses unknown field '${rf.field}'.`);
		if (!rf.visible || hidden.has(f.name)) continue;
		let options = f.options;
		if (rf.options && f.options) {
			const pick = new Map(f.options.map((o) => [o.value, o]));
			options = rf.options.map((v) => pick.get(v)).filter((o): o is SelectOption => o !== undefined);
		}
		const computed = Boolean(f.computed || f.formula || f.lookup || f.rollup);
		const volatile = Boolean((f.formula && check(f.formula, celSchema).volatile) || f.lookup || f.rollup);
		const gone = f.source?.unavailable;
		const readOnly =
			computed || Boolean(gone) || Boolean(rf.readOnly) || roReadOnly.has(f.name) || (!f.updateable && !f.createable);
		fields.push({
			id: f.id,
			name: f.name,
			label: rf.label ?? f.label,
			description: f.description,
			helpText: rf.helpText,
			type: f.type,
			constraints: f.constraints ?? {},
			options,
			allowCustom: Boolean(f.constraints?.allowCustom) && !rf.options,
			reference: f.reference,
			required: f.required || Boolean(rf.required),
			requiredWhen: rf.requiredWhen,
			// A table that can't take new records or changes (a read-only live table) makes its fields read-only too.
			createable:
				f.createable && !computed && !gone && !rf.readOnly && !roReadOnly.has(f.name) && table.capabilities.create,
			updateable:
				f.updateable && !computed && !gone && !rf.readOnly && !roReadOnly.has(f.name) && table.capabilities.update,
			readOnly,
			visibleWhen: rf.visibleWhen,
			default: rf.default,
			tableDefault: f.defaultValue,
			computed,
			formula: f.formula,
			lookup: f.lookup,
			rollup: f.rollup,
			volatile,
			role: f.role,
			// A masked value can't be filtered, sorted, searched or summarised: that would reveal it (§12.5).
			capabilities:
				volatile || access.masks?.[f.name]
					? { filter: [], sort: false, search: false, aggregate: false }
					: f.capabilities,
			classification: f.classification,
			mask: access.masks?.[f.name],
			renderer: rf.component?.display,
			editor: rf.component?.edit,
			ai: rf.ai,
			unique: f.unique,
			...(gone ? { unavailable: gone.reason } : {}),
		});
	}
	const ops = (k: keyof CrudFlags) => rt.operations[k] && access.operations[k] && tableAllows(table, k);
	return {
		id: rt.id,
		name: rt.name,
		label: rt.label,
		pluralLabel: rt.pluralLabel,
		description: rt.description,
		table: { id: table.id, name: table.name, storage: table.storage },
		operations: { create: ops('create'), read: ops('read'), update: ops('update'), delete: ops('delete') },
		scope: rt.scope,
		rowFilter: access.rowFilter,
		fields,
		display: rt.display,
		ai: rt.ai,
		validations: rt.validations ?? [],
		...(rt.lifecycle ? { lifecycle: rt.lifecycle } : {}),
		actions: rt.actions ?? [],
	};
}

function tableAllows(table: TableDef, op: keyof CrudFlags): boolean {
	if (op === 'read') return true;
	return table.capabilities[op];
}

export interface ResolvedView {
	view: ViewDef;
	recordType: ResolvedRecordType;
	/** For list views: the columns the principal can see, in order. */
	columns?: (ResolvedField & { width?: number; pinned?: boolean })[];
}

/** Resolve a view: drops columns and form cells for fields the principal cannot see. */
export function resolveView(view: ViewDef, rt: ResolvedRecordType): ResolvedView {
	const byName = new Map(rt.fields.map((f) => [f.name, f]));
	if (view.kind === 'list') {
		const columns = view.columns
			.map((c) => {
				const f = byName.get(c.field);
				return f ? { ...f, width: c.width, pinned: c.pinned, renderer: c.renderer ?? f.renderer } : undefined;
			})
			.filter((c): c is NonNullable<typeof c> => c !== undefined);
		return { view, recordType: rt, columns };
	}
	const sections = view.sections.map((s) =>
		s.kind === 'fields'
			? {
					...s,
					layout: {
						...s.layout,
						rows: s.layout.rows
							.map((r) => ({ cells: r.cells.filter((c) => !c.field || byName.has(c.field)) }))
							.filter((r) => r.cells.length > 0),
					},
				}
			: s,
	);
	return { view: { ...view, sections } as ViewDef, recordType: rt };
}
