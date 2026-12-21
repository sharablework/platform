/**
 * Scaffolding (spec §6, §7.1): every table gets a default record type (not exposed to AI), and every record type
 * gets a default list, detail and form view, so an app works as soon as a record type exists.
 */
import type { DetailViewDef, FormViewDef, GridLayout, ListViewDef, RecordTypeDef, TableDef } from './definitions.ts';
import {
	type Classification,
	DEFAULT_CLASSIFICATION,
	defaultCapabilities,
	type FieldConstraints,
	type FieldDef,
	type FieldRole,
	type FieldType,
	type LookupSpec,
	type RollupSpec,
	type SelectOption,
} from './fields.ts';
import { newId } from './ids.ts';

/** Turn a label into an API name: "Close Date" → close_date. */
export function toApiName(label: string): string {
	const base = label
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, 63);
	if (!base) return 'field';
	return /^[a-z]/.test(base) ? base : `f_${base}`.slice(0, 63);
}

export function humanize(name: string): string {
	const s = name.replace(/_/g, ' ').trim();
	return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Colours for new choices (§7.9.5): the UI kit's palettes, so that neighbouring choices differ. */
const SELECT_COLORS = ['sky', 'teal', 'violet', 'amber', 'rose', 'indigo', 'lime', 'orange', 'pink', 'cyan'];

const GOOD = /^(done|complete|completed|won|closed won|resolved|finished|shipped|paid|approved|delivered|confirmed)$/i;
const BAD = /^(lost|closed lost|overdue|blocked|failed|rejected|cancell?ed|late|at risk|churned|declined)$/i;
const WAITING = /^(waiting|pending|on hold|in review|review|paused|awaiting .*)$/i;

/** A choice's colour: what its words mean when they say it (done is green, lost is red), else the next colour. */
export function choiceColor(label: string, i: number): string {
	if (GOOD.test(label.trim())) return 'green';
	if (BAD.test(label.trim())) return 'red';
	if (WAITING.test(label.trim())) return 'amber';
	return SELECT_COLORS[i % SELECT_COLORS.length];
}

export interface FieldInput {
	name?: string;
	label: string;
	type: FieldType;
	description?: string;
	required?: boolean;
	unique?: boolean;
	options?: (string | Partial<SelectOption>)[];
	reference?: FieldDef['reference'];
	constraints?: FieldConstraints;
	formula?: string;
	lookup?: LookupSpec;
	rollup?: RollupSpec;
	defaultValue?: FieldDef['defaultValue'];
	role?: FieldRole;
	classification?: FieldDef['classification'];
}

/** Build a complete FieldDef for a native table from a short description. */
export function makeField(input: FieldInput): FieldDef {
	const options = input.options?.map((o, i): SelectOption => {
		if (typeof o === 'string') return { value: o, label: o, color: choiceColor(o, i) };
		const value = o.value ?? o.label ?? `option_${i + 1}`;
		return {
			value,
			label: o.label ?? value,
			color: o.color ?? choiceColor(o.label ?? value, i),
			...(o.dependsOn ? { dependsOn: o.dependsOn } : {}),
		};
	});
	const computed = Boolean(input.formula || input.lookup || input.rollup);
	return {
		id: newId('fld'),
		name: input.name ?? toApiName(input.label),
		label: input.label,
		...(input.description ? { description: input.description } : {}),
		type: input.type,
		...(input.constraints ? { constraints: input.constraints } : {}),
		...(options ? { options } : {}),
		...(input.reference ? { reference: input.reference } : {}),
		required: Boolean(input.required) && !computed,
		...(input.unique ? { unique: true } : {}),
		createable: !computed,
		updateable: !computed,
		...(input.formula ? { formula: input.formula, computed: true } : {}),
		...(input.lookup ? { lookup: input.lookup, computed: true } : {}),
		...(input.rollup ? { rollup: input.rollup, computed: true } : {}),
		...(input.defaultValue !== undefined ? { defaultValue: input.defaultValue } : {}),
		...(input.role ? { role: input.role } : {}),
		capabilities: defaultCapabilities(input.type),
		classification: input.classification ?? suggestClassification(input.name ?? toApiName(input.label), input.type),
	};
}

/**
 * Name and type patterns for sensitive data (§12.1 "automatic detection", second source). Suggestions apply at
 * once and count in audience evaluation until an admin confirms or dismisses them (D29).
 */
export function suggestClassification(name: string, type: FieldType): FieldDef['classification'] {
	const n = name
		.replace(/([a-z])([A-Z])/g, '$1_$2')
		.toLowerCase()
		.replace(/__c$/, '');
	const has = (words: string) => new RegExp(`(^|_)(${words})($|_)`).test(n);
	const suggested = (level: Classification['level'], labels: string[]): Classification => ({
		level,
		labels,
		source: 'suggested',
	});
	if (has('password|passcode|secret|token|api_key|private_key')) return suggested('restricted', ['credential']);
	if (has('card_number|credit_card|card|cvv|cvc')) return suggested('restricted', ['pci', 'financial']);
	if (has('ssn|social_security|passport|national_id|tax_id|nino')) return suggested('restricted', ['pii']);
	if (has('diagnosis|medical|health|medication|prescription|allergy|allergies|condition_notes'))
		return suggested('restricted', ['phi']);
	if (has('salary|wage|wages|iban|account_number|bank_account|sort_code|routing_number|income'))
		return suggested('confidential', ['financial']);
	if (
		type === 'email' ||
		type === 'phone' ||
		has(
			'email|phone|mobile|address|street|postcode|postal_code|zip|birth|birthdate|birthday|dob|ip_address|first_name|last_name|surname|home',
		)
	) {
		return suggested('confidential', ['pii']);
	}
	return { ...DEFAULT_CLASSIFICATION };
}

export interface TableInput {
	name?: string;
	label: string;
	pluralLabel?: string;
	description?: string;
	fields: FieldInput[];
}

/** A native table. The first text field becomes the `name` role when none is set. */
export function makeNativeTable(input: TableInput): TableDef {
	const fields = input.fields.map(makeField);
	if (!fields.some((f) => f.role === 'name' || f.role === 'title')) {
		const first = fields.find((f) => f.type === 'text');
		if (first) first.role = 'name';
	}
	return {
		id: newId('tbl'),
		name: input.name ?? toApiName(input.label),
		label: input.label,
		pluralLabel: input.pluralLabel ?? pluralize(input.label),
		...(input.description ? { description: input.description } : {}),
		storage: 'native',
		fields,
		capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
	};
}

export function pluralize(label: string): string {
	if (/[^aeiou]y$/i.test(label)) return `${label.slice(0, -1)}ies`;
	if (/(s|x|z|ch|sh)$/i.test(label)) return `${label}es`;
	return `${label}s`;
}

/** The title field of a table: role name/title, else the first text field, else the first field. */
export function titleField(table: TableDef): FieldDef | undefined {
	return (
		table.fields.find((f) => f.role === 'name' || f.role === 'title') ??
		table.fields.find((f) => f.type === 'text') ??
		table.fields[0]
	);
}

/** The default record type of a table (§6): every field visible, full CRUD, not exposed to AI. */
export function defaultRecordType(table: TableDef, overrides: Partial<RecordTypeDef> = {}): RecordTypeDef {
	const title = titleField(table);
	const cardFields = table.fields
		.filter(
			(f) => f.id !== title?.id && ['select', 'reference', 'date', 'currency', 'number', 'boolean'].includes(f.type),
		)
		.slice(0, 4)
		.map((f) => f.name);
	return {
		id: newId('rt'),
		name: table.name,
		label: table.label,
		pluralLabel: table.pluralLabel,
		...(table.description ? { description: table.description } : {}),
		table: table.name,
		operations: {
			create: table.capabilities.create,
			read: true,
			update: table.capabilities.update,
			delete: table.capabilities.delete,
		},
		fields: table.fields.map((f) => ({ field: f.name, visible: true })),
		display: { title: { field: title?.name ?? table.fields[0]?.name ?? 'id' }, cardFields },
		ai: { expose: false, guidance: {}, confirmWrites: { create: false, update: false, delete: true } },
		...overrides,
	};
}

function fieldsGrid(fieldNames: string[], columns = 2): GridLayout {
	const rows: GridLayout['rows'] = [];
	for (let i = 0; i < fieldNames.length; i += columns) {
		rows.push({ cells: fieldNames.slice(i, i + columns).map((field) => ({ field, span: 12 / columns })) });
	}
	return { columns: 12, rows };
}

const WIDE_TYPES: FieldType[] = ['longText', 'richText', 'json'];

/** Default list, detail and form views for a record type (§7.1 "Scaffolding"). */
export function scaffoldViews(
	rt: RecordTypeDef,
	table: TableDef,
): { list: ListViewDef; detail: DetailViewDef; form: FormViewDef } {
	const byName = new Map(table.fields.map((f) => [f.name, f]));
	const visible = rt.fields.filter((f) => f.visible).map((f) => f.field);
	const listable = visible.filter((n) => !WIDE_TYPES.includes(byName.get(n)?.type ?? 'text')).slice(0, 8);
	const statusField =
		visible.find(
			(n) => byName.get(n)?.type === 'select' && (byName.get(n)?.role === 'status' || /status|stage/.test(n)),
		) ?? visible.find((n) => byName.get(n)?.type === 'select');
	const dateField = visible.find((n) => ['date', 'datetime'].includes(byName.get(n)?.type ?? ''));
	const modes: ListViewDef['modes'] = ['table', 'cards'];
	if (statusField) modes.push('board');
	if (dateField) modes.push('calendar');
	const editable = visible.filter((n) => {
		const f = byName.get(n);
		return f && !f.computed && !f.formula && !f.lookup && !f.rollup && (f.createable || f.updateable);
	});
	const layoutFor = (names: string[]): GridLayout => {
		const narrow = names.filter((n) => !WIDE_TYPES.includes(byName.get(n)?.type ?? 'text'));
		const wide = names.filter((n) => WIDE_TYPES.includes(byName.get(n)?.type ?? 'text'));
		const grid = fieldsGrid(narrow);
		for (const w of wide) grid.rows.push({ cells: [{ field: w, span: 12 }] });
		return grid;
	};
	const list: ListViewDef = {
		kind: 'list',
		id: newId('vw'),
		name: `${rt.name}_list`,
		label: rt.pluralLabel,
		recordType: rt.name,
		modes,
		defaultMode: 'table',
		columns: listable.map((field) => ({ field })),
		quickSearch: visible.filter((n) => byName.get(n)?.capabilities.search).slice(0, 4),
		userFilters: visible
			.filter((n) => ['select', 'boolean', 'date', 'reference'].includes(byName.get(n)?.type ?? ''))
			.slice(0, 4),
		...(statusField ? { board: { groupField: statusField } } : {}),
		...(dateField ? { calendar: { startField: dateField } } : {}),
		pageSize: 50,
		rowActions: [{ builtin: 'open' }, { builtin: 'edit' }, { builtin: 'delete' }],
		bulkActions: [{ builtin: 'delete' }],
		open: { detailView: `${rt.name}_detail`, formView: `${rt.name}_form` },
	};
	const detail: DetailViewDef = {
		kind: 'detail',
		id: newId('vw'),
		name: `${rt.name}_detail`,
		label: rt.label,
		recordType: rt.name,
		header: { badges: statusField ? [statusField] : [], actions: [{ builtin: 'edit' }, { builtin: 'delete' }] },
		sections: [
			{ kind: 'fields', layout: layoutFor(visible) },
			{ kind: 'history', label: 'History' },
		],
	};
	const form: FormViewDef = {
		kind: 'form',
		id: newId('vw'),
		name: `${rt.name}_form`,
		label: rt.label,
		recordType: rt.name,
		mode: 'both',
		sections: [{ kind: 'fields', layout: layoutFor(editable) }],
	};
	return { list, detail, form };
}
