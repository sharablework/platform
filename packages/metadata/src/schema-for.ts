/**
 * `schemaFor(table, recordType, operation, { access })` (spec §6.1): the one validation schema per operation.
 * It feeds data API validation, the form resolver, MCP `inputSchema`, the per-app OpenAPI document and the
 * generated TypeScript types. Values are keyed by field **name** (§5.2).
 *
 * Accepts option values or labels, case-insensitively; writes field AI descriptions into `description`, and lists
 * options as `value (label)`.
 */
import { z } from 'zod';
import type { RecordTypeDef, TableDef } from './definitions.ts';
import { FileValue, MEMBER_TARGET, ReferenceValue } from './fields.ts';
import type { PathError } from './problem.ts';
import {
	type EffectiveAccess,
	FULL_ACCESS,
	type ResolvedField,
	type ResolvedRecordType,
	resolveRecordType,
} from './resolve.ts';

export type Operation = 'create' | 'update' | 'read';

function describe(f: ResolvedField): string | undefined {
	const parts: string[] = [];
	const text = f.ai?.description ?? f.description;
	if (text) parts.push(text);
	if (f.ai?.prompt) parts.push(f.ai.prompt);
	if (f.helpText && f.helpText !== text) parts.push(f.helpText);
	if (f.options?.length) parts.push(`One of: ${f.options.map((o) => `${o.value} (${o.label})`).join(', ')}.`);
	if (f.type === 'date') parts.push('Date as YYYY-MM-DD.');
	if (f.type === 'datetime') parts.push('Date and time in ISO 8601.');
	if (f.type === 'time') parts.push('Time as HH:mm.');
	if (f.type === 'percent') parts.push('A percentage: 50 means 50%.');
	if (f.type === 'reference') {
		const targets = f.reference?.targets.map((t) => (t === MEMBER_TARGET ? 'a workspace member' : t)).join(' or ');
		parts.push(`The id of ${targets ?? 'a record'}${f.reference?.cardinality === 'many' ? ' (a list)' : ''}.`);
	}
	return parts.length ? `${f.label}. ${parts.join(' ')}` : f.label;
}

function optionMatcher(f: ResolvedField): (input: string) => string | undefined {
	const options = f.options ?? [];
	const byValue = new Map(options.map((o) => [o.value.toLowerCase(), o.value]));
	const byLabel = new Map(options.map((o) => [o.label.toLowerCase(), o.value]));
	return (input) => {
		const k = input.trim().toLowerCase();
		return byValue.get(k) ?? byLabel.get(k) ?? (f.allowCustom ? input : undefined);
	};
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const PHONE = /^[+()\d][\d\s().\-+]{2,30}$/;

function validDate(s: string): boolean {
	if (!ISO_DATE.test(s)) return false;
	const d = new Date(`${s}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** The schema of one non-null value of `f`. */
export function valueSchema(f: ResolvedField): z.ZodType {
	const c = f.constraints;
	switch (f.type) {
		case 'text':
		case 'longText': {
			let s = z.string();
			if (c.maxLength) s = s.max(c.maxLength, `Use at most ${c.maxLength} characters.`);
			if (c.pattern) s = s.regex(new RegExp(c.pattern), 'This does not match the expected format.');
			return s;
		}
		case 'richText':
			return z
				.union([z.string(), z.object({ format: z.literal('markdown'), value: z.string() })])
				.transform((v) => (typeof v === 'string' ? { format: 'markdown' as const, value: v } : v));
		case 'email':
			return z.string().trim().pipe(z.email('Enter a valid email address.'));
		case 'phone':
			return z.string().trim().regex(PHONE, 'Enter a valid phone number.');
		case 'url':
			return z
				.string()
				.trim()
				.pipe(z.url({ protocol: /^https?$/, message: 'Enter a valid http(s) web address.' }));
		case 'number':
		case 'currency':
		case 'percent': {
			let n = z.number('Enter a number.');
			if (c.min !== undefined) n = n.min(c.min, `Must be at least ${c.min}.`);
			if (c.max !== undefined) n = n.max(c.max, `Must be at most ${c.max}.`);
			const scale = c.scale;
			return scale === undefined ? n : n.transform((v) => Math.round(v * 10 ** scale) / 10 ** scale);
		}
		case 'date':
			return z.string().refine(validDate, 'Enter a date as YYYY-MM-DD.');
		case 'datetime':
			return z
				.string()
				.refine(
					(s) => !Number.isNaN(Date.parse(s)) && /\d{4}-\d{2}-\d{2}T/.test(s),
					'Enter a date and time in ISO 8601.',
				)
				.transform((s) => new Date(s).toISOString());
		case 'time':
			return z.string().regex(TIME, 'Enter a time as HH:mm.');
		case 'boolean':
			return z.boolean('Use true or false.');
		case 'select': {
			const match = optionMatcher(f);
			return z.string().transform((v, ctx) => {
				const m = match(v);
				if (m === undefined) {
					ctx.addIssue({ code: 'custom', message: `'${v}' is not an option. ${optionsHint(f)}` });
					return z.NEVER;
				}
				return m;
			});
		}
		case 'multiSelect': {
			const match = optionMatcher(f);
			return z.array(z.string()).transform((vs, ctx) => {
				const out: string[] = [];
				for (const v of vs) {
					const m = match(v);
					if (m === undefined) ctx.addIssue({ code: 'custom', message: `'${v}' is not an option. ${optionsHint(f)}` });
					else if (!out.includes(m)) out.push(m);
				}
				return out;
			});
		}
		case 'reference': {
			const one = z
				.union([z.string().min(1), ReferenceValue])
				.transform((v) =>
					typeof v === 'string' ? { id: v } : { id: v.id, ...(v.display ? { display: v.display } : {}) },
				);
			return f.reference?.cardinality === 'many' ? z.array(one) : one;
		}
		case 'json':
			return z.unknown();
		case 'file':
			return FileValue;
	}
}

function optionsHint(f: ResolvedField): string {
	const opts = f.options ?? [];
	return opts.length ? `Choose one of: ${opts.map((o) => o.label).join(', ')}.` : '';
}

/** Output schema of one value (read). */
function outputValueSchema(f: ResolvedField): z.ZodType {
	switch (f.type) {
		case 'richText':
			return z.object({ format: z.literal('markdown'), value: z.string() });
		case 'reference':
			return f.reference?.cardinality === 'many' ? z.array(ReferenceValue) : ReferenceValue;
		case 'select':
			return f.options?.length && !f.allowCustom
				? z.enum(f.options.map((o) => o.value) as [string, ...string[]])
				: z.string();
		case 'multiSelect':
			return z.array(z.string());
		case 'number':
		case 'currency':
		case 'percent':
			return z.number();
		case 'boolean':
			return z.boolean();
		case 'json':
			return z.unknown();
		case 'file':
			return FileValue;
		default:
			return z.string();
	}
}

export interface SchemaForOptions {
	access?: EffectiveAccess;
}

/** Fields a create or update may write. */
export function writableFields(rt: ResolvedRecordType, op: 'create' | 'update'): ResolvedField[] {
	return rt.fields.filter((f) => (op === 'create' ? f.createable : f.updateable));
}

/** True when a create must send a value for `f` (required, no default of any kind). */
export function mustProvide(f: ResolvedField): boolean {
	return f.required && f.default === undefined && f.tableDefault === undefined;
}

/** Build the schema from an already-resolved record type. */
export function schemaForResolved(rt: ResolvedRecordType, op: Operation): z.ZodObject {
	if (op === 'read') {
		const shape: Record<string, z.ZodType> = { id: z.string() };
		for (const f of rt.fields)
			shape[f.name] = outputValueSchema(f)
				.nullable()
				.describe(describe(f) ?? f.label);
		return z.object(shape);
	}
	const writable = writableFields(rt, op);
	const shape: Record<string, z.ZodType> = {};
	for (const f of writable) {
		const base = valueSchema(f);
		const desc = describe(f);
		if (op === 'create' && mustProvide(f)) {
			shape[f.name] = base.describe(desc ?? f.label);
		} else if (f.required) {
			shape[f.name] = base.optional().describe(desc ?? f.label);
		} else {
			shape[f.name] = base
				.nullable()
				.optional()
				.describe(desc ?? f.label);
		}
	}
	// Strict: unknown and read-only keys are reported together with every other error (see `toPathErrors`).
	const obj = z.strictObject(shape);
	if (op !== 'update') return obj;
	return obj.superRefine((value, ctx) => {
		for (const f of writable) {
			if (f.required && (value as Record<string, unknown>)[f.name] === null) {
				ctx.addIssue({ code: 'custom', path: [f.name], message: `'${f.label}' is required.` });
			}
		}
	}) as unknown as z.ZodObject;
}

const EXPECTED: Record<string, string> = {
	number: 'a number',
	string: 'text',
	boolean: 'yes or no (true or false)',
	array: 'a list',
	object: 'an object',
	date: 'a date',
};

/** Convert zod issues to the problem+json error list, in plain words (§14.3). */
export function toPathErrors(error: z.ZodError, rt?: ResolvedRecordType, input?: unknown): PathError[] {
	const sent = input && typeof input === 'object' ? (input as Record<string, unknown>) : undefined;
	const byName = new Map((rt?.fields ?? []).map((f) => [f.name, f]));
	const out: PathError[] = [];
	for (const issue of error.issues) {
		if (issue.code === 'unrecognized_keys') {
			for (const key of issue.keys) {
				const f = byName.get(key);
				out.push({
					path: [...issue.path, key].join('.'),
					code: f ? 'read_only' : 'unknown_field',
					message: f ? `'${f.label}' can't be changed here.` : `Unknown field '${key}'.`,
				});
			}
			continue;
		}
		const key = String(issue.path[0] ?? '');
		const f = byName.get(key);
		let message = issue.message;
		if (f && issue.path.length === 1 && sent && (sent[key] === undefined || sent[key] === null)) {
			message = `'${f.label}' is required.`;
		} else if (issue.code === 'invalid_type' && f && issue.path.length === 1) {
			// zod omits `input` from issues; its message names what was received.
			const missing = /received (undefined|null)\b/.test(issue.message);
			message = missing
				? `'${f.label}' is required.`
				: `'${f.label}' must be ${EXPECTED[issue.expected] ?? `a ${issue.expected}`}.`;
		}
		out.push({
			path: issue.path.join('.') || '(root)',
			code: issue.code === 'custom' ? 'invalid_value' : issue.code,
			message,
		});
	}
	return out;
}

/** `schemaFor` as specified: resolves, then builds. */
export function schemaFor(
	table: TableDef,
	recordType: RecordTypeDef,
	operation: Operation,
	options: SchemaForOptions = {},
): z.ZodObject {
	return schemaForResolved(resolveRecordType(table, recordType, options.access ?? FULL_ACCESS), operation);
}

/** JSON Schema of an operation's input (MCP `inputSchema`, OpenAPI, forms). */
export function jsonSchemaFor(rt: ResolvedRecordType, op: Operation): Record<string, unknown> {
	const schema = schemaForResolved(rt, op);
	const json = z.toJSONSchema(schema, { io: op === 'read' ? 'output' : 'input', unrepresentable: 'any' }) as Record<
		string,
		unknown
	>;
	delete json.$schema;
	// Select options: list values as an enum so strict MCP hosts can validate (labels are still accepted).
	const props = (json.properties ?? {}) as Record<string, Record<string, unknown>>;
	for (const f of rt.fields) {
		const p = props[f.name];
		if (!p || !f.options?.length || f.allowCustom) continue;
		const values = f.options.map((o) => o.value);
		if (f.type === 'select') addEnum(p, values);
		if (f.type === 'multiSelect') {
			const items = findItems(p);
			if (items) items.enum = values;
		}
	}
	if (op !== 'read') json.additionalProperties = false;
	return json;
}

function addEnum(p: Record<string, unknown>, values: string[]): void {
	if (p.type === 'string') p.enum = values;
	if (Array.isArray(p.type) && p.type.includes('string')) p.enum = p.type.includes('null') ? [...values, null] : values;
	for (const k of ['anyOf', 'oneOf'] as const) {
		const alts = p[k] as Record<string, unknown>[] | undefined;
		for (const a of alts ?? []) if (a.type === 'string') a.enum = values;
	}
}

function findItems(p: Record<string, unknown>): Record<string, unknown> | undefined {
	if (p.type === 'array') return p.items as Record<string, unknown>;
	for (const k of ['anyOf', 'oneOf'] as const) {
		for (const a of (p[k] as Record<string, unknown>[] | undefined) ?? [])
			if (a.type === 'array') return a.items as Record<string, unknown>;
	}
	return undefined;
}
