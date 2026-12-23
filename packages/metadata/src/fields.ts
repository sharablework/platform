/** Field types, values and field definitions (spec §5.1). */
import { z } from 'zod';

export const FIELD_TYPES = [
	'text',
	'longText',
	'richText',
	'email',
	'phone',
	'url',
	'number',
	'currency',
	'percent',
	'date',
	'datetime',
	'time',
	'boolean',
	'select',
	'multiSelect',
	'reference',
	'json',
	'file',
] as const;
export const FieldType = z.enum(FIELD_TYPES);
export type FieldType = z.infer<typeof FieldType>;

export const FILTER_OPS = [
	'eq',
	'neq',
	'contains',
	'startsWith',
	'gt',
	'gte',
	'lt',
	'lte',
	'between',
	'in',
	'notIn',
	'isEmpty',
	'isNotEmpty',
	'lastDays',
	'nextDays',
] as const;
export const FilterOp = z.enum(FILTER_OPS);
export type FilterOp = z.infer<typeof FilterOp>;

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export const JsonValue: z.ZodType<JsonValue> = z.lazy(() =>
	z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(JsonValue), z.record(z.string(), JsonValue)]),
);

export const RichTextValue = z.object({ format: z.literal('markdown'), value: z.string() });
export const ReferenceValue = z.object({ id: z.string().min(1), display: z.string().optional() });
export const FileValue = z.object({ id: z.string(), name: z.string(), size: z.number(), mime: z.string() });

/** The "Value JSON" column of §5.1. Which member applies follows the field's type. */
export type Value =
	| string
	| number
	| boolean
	| string[]
	| z.infer<typeof RichTextValue>
	| z.infer<typeof ReferenceValue>
	| z.infer<typeof ReferenceValue>[]
	| z.infer<typeof FileValue>
	| JsonValue;
export const Value: z.ZodType<Value> = z.union([
	z.string(),
	z.number(),
	z.boolean(),
	z.array(z.string()),
	RichTextValue,
	ReferenceValue,
	z.array(ReferenceValue),
	FileValue,
	JsonValue,
]);

export const FieldConstraints = z
	.object({
		maxLength: z.number().int().positive().optional(),
		pattern: z.string().optional(),
		scale: z.number().int().min(0).max(10).optional(),
		min: z.number().optional(),
		max: z.number().optional(),
		currencyCode: z.string().length(3).optional(),
		allowCustom: z.boolean().optional(),
		jsonSchema: z.record(z.string(), z.unknown()).optional(),
		maxSize: z.number().int().positive().optional(),
		accept: z.array(z.string()).optional(),
		/** Mobile camera hint for `file` fields: `"environment"` (rear camera) or `"user"` (front camera). */
		capture: z.enum(['environment', 'user']).optional(),
	})
	.strict();
export type FieldConstraints = z.infer<typeof FieldConstraints>;

export const CLASSIFICATION_LEVELS = ['public', 'internal', 'confidential', 'restricted'] as const;
export const ClassificationLevel = z.enum(CLASSIFICATION_LEVELS);
export type ClassificationLevel = z.infer<typeof ClassificationLevel>;
export const BUILTIN_LABELS = ['pii', 'phi', 'pci', 'credential', 'financial', 'untrusted'] as const;

export const Classification = z.object({
	level: ClassificationLevel,
	labels: z.array(z.string()),
	source: z.enum(['default', 'suggested', 'confirmed']),
});
export type Classification = z.infer<typeof Classification>;
export const DEFAULT_CLASSIFICATION: Classification = { level: 'internal', labels: [], source: 'default' };

export const FIELD_ROLES = [
	'name',
	'title',
	'key',
	'email',
	'url',
	'createdAt',
	'updatedAt',
	'owner',
	'status',
] as const;
export const FieldRole = z.enum(FIELD_ROLES);
export type FieldRole = z.infer<typeof FieldRole>;

/** API names: lower snake case, so they work unchanged in CEL, Liquid, SQL paths and TypeScript. */
export const ApiName = z
	.string()
	.min(1)
	.max(63)
	.regex(/^[a-z][a-z0-9_]*$/, 'Use lower-case letters, digits and underscores, starting with a letter');

export const SelectOption = z.object({
	value: z.string().min(1),
	label: z.string().min(1),
	color: z.string().optional(),
	dependsOn: z.object({ field: z.string(), values: z.array(z.string()) }).optional(),
});
export type SelectOption = z.infer<typeof SelectOption>;

/** A reference target that is not a table: the workspace's members (used by owner-style fields). */
export const MEMBER_TARGET = '@member';

export const FieldCapabilities = z.object({
	filter: z.array(FilterOp),
	sort: z.boolean(),
	search: z.boolean(),
	aggregate: z.boolean(),
});
export type FieldCapabilities = z.infer<typeof FieldCapabilities>;

/** Pull a field's value across a single-cardinality `reference` field on this table (computed on read). */
export const LookupSpec = z
	.object({
		/** Name of a single-cardinality `reference` field on this table. */
		reference: z.string().min(1),
		/** Name of the field on the target table to show. */
		field: z.string().min(1),
	})
	.strict();
export type LookupSpec = z.infer<typeof LookupSpec>;

export const ROLLUP_FNS = ['count', 'sum', 'avg', 'min', 'max'] as const;
export const RollupFn = z.enum(ROLLUP_FNS);
export type RollupFn = z.infer<typeof RollupFn>;

/** Aggregate rows in another native/synced table whose `reference` field (`via`) links to this table (computed on read). */
export const RollupSpec = z
	.object({
		/** Name of the related table to aggregate rows from. */
		table: z.string().min(1),
		/** Name of the `reference` field on `table` pointing back to this table. */
		via: z.string().min(1),
		/** Aggregate function over the matching related rows. */
		fn: RollupFn,
		/** Field on `table` to aggregate (required for sum, avg, min, max; optional for count). */
		field: z.string().min(1).optional(),
		/** Optional Filter AST over `table`'s fields (validated by `validateTable`). */
		filter: z.record(z.string(), z.unknown()).optional(),
	})
	.strict();
export type RollupSpec = z.infer<typeof RollupSpec>;

export const ReferenceSpec = z.object({
	targets: z.array(z.string().min(1)).min(1),
	cardinality: z.enum(['one', 'many']).default('one'),
	displayField: z.string().optional(),
});
export type ReferenceSpec = z.infer<typeof ReferenceSpec>;

export const FieldDef = z.object({
	id: z.string().regex(/^fld_[a-z0-9]+$/, "Field ids look like 'fld_…'"),
	name: ApiName,
	label: z.string().min(1),
	description: z.string().optional(),
	type: FieldType,
	constraints: FieldConstraints.optional(),
	options: z.array(SelectOption).optional(),
	reference: ReferenceSpec.optional(),
	required: z.boolean(),
	unique: z.boolean().optional(),
	createable: z.boolean(),
	updateable: z.boolean(),
	formula: z.string().optional(),
	/** How a calculated field was built in the designer (`FormulaTemplate`), so it can be edited without a formula. */
	formulaTemplate: z.record(z.string(), z.unknown()).optional(),
	/** Value pulled across a single-cardinality link on this table. */
	lookup: LookupSpec.optional(),
	/** Aggregate computed over rows in a related table linking to this record. */
	rollup: RollupSpec.optional(),
	computed: z.boolean().optional(),
	defaultValue: Value.optional(),
	role: FieldRole.optional(),
	capabilities: FieldCapabilities,
	classification: Classification,
	/**
	 * This field replaced another when its type changed (§8.12): values convert from the old field (`forward`, CEL
	 * over `value`; the obvious conversion without one), and writes to this field can flow back (`backward`).
	 */
	migration: z
		.object({
			from: z.string(),
			/** The old field's type, so `backward` writes values of the right kind. */
			fromType: FieldType.optional(),
			forward: z.string().optional(),
			backward: z.string().optional(),
		})
		.optional(),
	source: z
		.object({
			connector: z.string(),
			nativeName: z.string(),
			nativeType: z.string(),
			/**
			 * Gone from the vendor (deleted, or its type changed there, §8.12): reads return nothing for it and writes
			 * leave it out. Kept so the views and rules that use it keep working, and set again if it comes back.
			 */
			unavailable: z.object({ since: z.string(), reason: z.string() }).optional(),
		})
		.optional(),
});
export type FieldDef = z.infer<typeof FieldDef>;

/** Filter operators a field type supports on native storage. Connectors declare their own. */
export function defaultFilterOps(type: FieldType): FilterOp[] {
	const empty: FilterOp[] = ['isEmpty', 'isNotEmpty'];
	switch (type) {
		case 'text':
		case 'email':
		case 'phone':
		case 'url':
			return ['eq', 'neq', 'contains', 'startsWith', 'in', 'notIn', ...empty];
		case 'longText':
		case 'richText':
			return ['contains', ...empty];
		case 'number':
		case 'currency':
		case 'percent':
		case 'time':
			return ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'notIn', ...empty];
		case 'date':
		case 'datetime':
			return ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'lastDays', 'nextDays', ...empty];
		case 'boolean':
			return ['eq', 'neq', ...empty];
		case 'select':
			return ['eq', 'neq', 'in', 'notIn', ...empty];
		case 'multiSelect':
			return ['contains', 'in', 'notIn', ...empty];
		case 'reference':
			return ['eq', 'neq', 'in', 'notIn', ...empty];
		case 'json':
		case 'file':
			return empty;
	}
}

export function defaultCapabilities(type: FieldType): FieldCapabilities {
	const sortable = !['longText', 'richText', 'multiSelect', 'json', 'file', 'reference'].includes(type);
	return {
		filter: defaultFilterOps(type),
		sort: sortable,
		search: ['text', 'longText', 'richText', 'email', 'phone', 'url'].includes(type),
		aggregate: ['number', 'currency', 'percent'].includes(type),
	};
}

/** True when values of this type are numbers. */
export function isNumeric(type: FieldType): boolean {
	return type === 'number' || type === 'currency' || type === 'percent';
}

/** Fields that come from a connection and are still there (not `unavailable at source`, §8.12). */
export function sourcedFields(fields: FieldDef[]): FieldDef[] {
	return fields.filter((f) => f.source && !f.source.unavailable);
}
