/**
 * Pure validators, one per definition kind (spec §18 "Shared pure validators"). They run in the Studio, the API,
 * the build and before push-down, and return every error with a location. Definitions are in authored form.
 */
import { type CelType, check, checkTemplate } from '@sharablework/expressions';
import { celSchemaFor, celTypeFor } from './cel-values.ts';
import {
	type AppDef,
	type ComponentDef,
	DefinitionSchemas,
	type FunctionDef,
	type PageDef,
	type QueryDef,
	type RecordTypeDef,
	type TableDef,
	type ValueSource,
	type ViewDef,
} from './definitions.ts';
import { type FieldDef, isNumeric, MEMBER_TARGET } from './fields.ts';
import { Filter, validateFilter } from './filter.ts';
import { validateLifecycle } from './lifecycle.ts';
import { validateMessageTemplates } from './message-templates.ts';
import { isValidAllowedOrigin, isValidRedirectUri } from './origins.ts';
import type { PathError } from './problem.ts';

/** Read access to the other definitions a definition refers to (authored form). */
export interface DefinitionContext {
	table(name: string): TableDef | undefined;
	recordType(name: string): RecordTypeDef | undefined;
	view(name: string): ViewDef | undefined;
	query?(name: string): QueryDef | undefined;
	page?(name: string): { name: string } | undefined;
	/** Every table name, for reference targets. */
	tableNames(): string[];
	/** Render functions and other components, by name (§9.4). */
	components?: Map<string, ComponentDef>;
	/** Functions, by name: what a data type's `hooks` bind (§9.3). */
	functions?: Map<string, FunctionDef>;
}

const SLOT_WORDS: Record<string, string> = {
	block: 'a block on a page',
	page: 'a whole page',
	section: 'a section on a record',
	field: 'a field editor',
	mcpWidget: 'a widget in chat apps',
};

/** Why a UI component can't go in a place, if it can't: it must exist and declare one of the slots. */
function slotProblem(
	components: Map<string, ComponentDef>,
	name: string,
	slots: string[],
	place: string,
): { code: string; message: string } | undefined {
	const c = components.get(name);
	if (c?.kind !== 'ui') return { code: 'unknown_component', message: `There is no UI component '${name}'.` };
	if (!c.slots.some((s) => slots.includes(s)))
		return {
			code: 'wrong_slot',
			message: `'${c.label}' can't be ${place}: it is made for ${c.slots.map((s) => SLOT_WORDS[s] ?? s).join(' or ')}. Add the place to its slots.`,
		};
	return undefined;
}

/** Names the API reserves at the top level of a record. */
export const RESERVED_FIELD_NAMES = [
	'id',
	'version',
	'created_at',
	'updated_at',
	'created_by',
	'updated_by',
	'archived_at',
	'sample',
];

function shape(kind: keyof typeof DefinitionSchemas, def: unknown): PathError[] {
	const r = DefinitionSchemas[kind].safeParse(def);
	if (r.success) return [];
	return r.error.issues.map((i) => ({ path: i.path.join('.') || '(root)', code: 'invalid_shape', message: i.message }));
}

function celError(
	path: string,
	expr: string,
	schema: ReturnType<typeof celSchemaFor>,
	expected: CelType,
	what: string,
): PathError[] {
	const r = check(expr, schema, expected);
	if (r.valid) return [];
	return [{ path, code: 'invalid_expression', message: `${what}: ${r.error?.message ?? 'invalid formula'}` }];
}

// ---------------------------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------------------------

export function validateTable(
	table: TableDef,
	ctx?: Pick<DefinitionContext, 'tableNames'> & { table?(name: string): TableDef | undefined },
): PathError[] {
	const errors = shape('table', table);
	if (errors.length) return errors;
	const names = new Set<string>();
	const ids = new Set<string>();
	const byName = new Map(table.fields.map((f) => [f.name, f]));
	const schema = celSchemaFor(table.fields);
	const tableNames = ctx ? new Set([...ctx.tableNames(), table.name]) : undefined;
	const getTable = (name: string) => (name === table.name ? table : ctx?.table?.(name));
	table.fields.forEach((f, i) => {
		const at = `fields.${i}`;
		if (names.has(f.name))
			errors.push({ path: `${at}.name`, code: 'duplicate', message: `Two fields are named '${f.name}'.` });
		if (ids.has(f.id))
			errors.push({ path: `${at}.id`, code: 'duplicate', message: `Two fields have the id '${f.id}'.` });
		names.add(f.name);
		ids.add(f.id);
		if (RESERVED_FIELD_NAMES.includes(f.name)) {
			errors.push({ path: `${at}.name`, code: 'reserved', message: `'${f.name}' is reserved. Choose another name.` });
		}
		if ((f.type === 'select' || f.type === 'multiSelect') && !f.options?.length && !f.constraints?.allowCustom) {
			errors.push({ path: `${at}.options`, code: 'missing', message: `'${f.label}' needs at least one option.` });
		}
		if (f.options) {
			const seen = new Set<string>();
			for (const o of f.options) {
				if (seen.has(o.value))
					errors.push({ path: `${at}.options`, code: 'duplicate', message: `Option '${o.value}' appears twice.` });
				seen.add(o.value);
			}
		}
		if (f.type === 'reference') {
			if (!f.reference)
				errors.push({ path: `${at}.reference`, code: 'missing', message: `'${f.label}' needs reference targets.` });
			else if (tableNames) {
				for (const t of f.reference.targets) {
					if (t !== MEMBER_TARGET && !tableNames.has(t)) {
						errors.push({ path: `${at}.reference.targets`, code: 'unknown_table', message: `Unknown table '${t}'.` });
					}
				}
			}
		}
		const derivedCount = [Boolean(f.formula), Boolean(f.lookup), Boolean(f.rollup)].filter(Boolean).length;
		if (derivedCount > 1) {
			errors.push({
				path: at,
				code: 'invalid',
				message: `'${f.label}' can be only one of a formula, a lookup, or a rollup.`,
			});
		}
		if (f.formula) {
			if (f.required)
				errors.push({ path: `${at}.required`, code: 'invalid', message: 'A formula field cannot be required.' });
			errors.push(...celError(`${at}.formula`, f.formula, schema, celTypeFor(f), `Formula of '${f.label}'`));
			const r = check(f.formula, schema);
			if (r.identifiers.includes(f.name))
				errors.push({ path: `${at}.formula`, code: 'cycle', message: 'A formula cannot refer to itself.' });
		}
		if (f.lookup) {
			if (f.required)
				errors.push({ path: `${at}.required`, code: 'invalid', message: 'A lookup field cannot be required.' });
			const refField = byName.get(f.lookup.reference);
			if (!refField) {
				errors.push({
					path: `${at}.lookup.reference`,
					code: 'unknown_field',
					message: `Lookup '${f.label}' uses unknown field '${f.lookup.reference}'.`,
				});
			} else if (refField.type !== 'reference' || !refField.reference) {
				errors.push({
					path: `${at}.lookup.reference`,
					code: 'invalid',
					message: `Lookup '${f.label}' must use a link field; '${refField.label}' is not one.`,
				});
			} else if (refField.reference.cardinality !== 'one') {
				errors.push({
					path: `${at}.lookup.reference`,
					code: 'invalid',
					message: `Lookup '${f.label}' needs a single link; '${refField.label}' links to many records.`,
				});
			} else if (refField.reference.targets.length !== 1 || refField.reference.targets[0] === MEMBER_TARGET) {
				errors.push({
					path: `${at}.lookup.reference`,
					code: 'invalid',
					message: `Lookup '${f.label}' needs a link to one table.`,
				});
			} else {
				const targetName = refField.reference.targets[0];
				const targetTable = getTable(targetName);
				if (ctx?.table && !targetTable) {
					errors.push({
						path: `${at}.lookup.reference`,
						code: 'unknown_table',
						message: `Lookup '${f.label}' points to unknown table '${targetName}'.`,
					});
				} else if (targetTable) {
					if (targetTable.storage === 'live') {
						errors.push({
							path: `${at}.lookup.reference`,
							code: 'live_source',
							message: `'${targetTable.label}' is read live from its system, so lookups can't read from it yet. Switch it to copied (synced) first.`,
						});
					}
					const targetField = targetTable.fields.find((x) => x.name === f.lookup?.field);
					if (!targetField) {
						errors.push({
							path: `${at}.lookup.field`,
							code: 'unknown_field',
							message: `'${targetTable.label}' has no field '${f.lookup.field}'.`,
						});
					} else if (targetField.lookup || targetField.rollup) {
						errors.push({
							path: `${at}.lookup.field`,
							code: 'invalid',
							message: `Lookup '${f.label}' can't chain onto another lookup or rollup ('${targetField.label}').`,
						});
					} else if (targetField.type !== f.type) {
						errors.push({
							path: `${at}.type`,
							code: 'type_mismatch',
							message: `Lookup '${f.label}' is ${f.type}, but '${targetTable.label}.${targetField.label}' is ${targetField.type}.`,
						});
					}
				}
			}
		}
		if (f.rollup) {
			if (f.required)
				errors.push({ path: `${at}.required`, code: 'invalid', message: 'A rollup field cannot be required.' });
			const targetTable = getTable(f.rollup.table);
			if (tableNames && !tableNames.has(f.rollup.table)) {
				errors.push({
					path: `${at}.rollup.table`,
					code: 'unknown_table',
					message: `Rollup '${f.label}' uses unknown table '${f.rollup.table}'.`,
				});
			} else if (targetTable) {
				if (targetTable.storage === 'live') {
					errors.push({
						path: `${at}.rollup.table`,
						code: 'live_source',
						message: `'${targetTable.label}' is read live from its system, so rollups can't summarise it yet. Switch it to copied (synced) first.`,
					});
				}
				const via = targetTable.fields.find((x) => x.name === f.rollup?.via);
				if (!via) {
					errors.push({
						path: `${at}.rollup.via`,
						code: 'unknown_field',
						message: `'${targetTable.label}' has no field '${f.rollup.via}'.`,
					});
				} else if (via.type !== 'reference' || !via.reference?.targets.includes(table.name)) {
					errors.push({
						path: `${at}.rollup.via`,
						code: 'invalid',
						message: `'${targetTable.label}.${via.label}' must link to '${table.label}'.`,
					});
				}
				if (f.rollup.fn === 'count') {
					if (!isNumeric(f.type)) {
						errors.push({
							path: `${at}.type`,
							code: 'type_mismatch',
							message: `A count rollup must be a number field.`,
						});
					}
					if (f.rollup.field) {
						const tf = targetTable.fields.find((x) => x.name === f.rollup?.field);
						if (!tf)
							errors.push({
								path: `${at}.rollup.field`,
								code: 'unknown_field',
								message: `'${targetTable.label}' has no field '${f.rollup.field}'.`,
							});
					}
				} else {
					if (!f.rollup.field) {
						errors.push({
							path: `${at}.rollup.field`,
							code: 'missing',
							message: `'${f.rollup.fn}' needs a field on '${targetTable.label}'.`,
						});
					} else {
						const tf = targetTable.fields.find((x) => x.name === f.rollup?.field);
						if (!tf) {
							errors.push({
								path: `${at}.rollup.field`,
								code: 'unknown_field',
								message: `'${targetTable.label}' has no field '${f.rollup.field}'.`,
							});
						} else if (tf.lookup || tf.rollup || volatileFields(targetTable).has(tf.name)) {
							errors.push({
								path: `${at}.rollup.field`,
								code: 'invalid',
								message: `Rollup '${f.label}' can't summarise '${tf.label}' because it is computed on read.`,
							});
						} else if (f.rollup.fn === 'sum' || f.rollup.fn === 'avg') {
							if (!isNumeric(tf.type)) {
								errors.push({
									path: `${at}.rollup.field`,
									code: 'invalid',
									message: `'${f.rollup.fn}' needs a number field; '${tf.label}' is ${tf.type}.`,
								});
							}
							if (!isNumeric(f.type)) {
								errors.push({
									path: `${at}.type`,
									code: 'type_mismatch',
									message: `'${f.rollup.fn}' rollup '${f.label}' must be a number, currency, or percent field.`,
								});
							}
						} else {
							const ordered = isNumeric(tf.type) || ['date', 'datetime', 'time'].includes(tf.type);
							if (!ordered) {
								errors.push({
									path: `${at}.rollup.field`,
									code: 'invalid',
									message: `'${f.rollup.fn}' needs a number or date field; '${tf.label}' is ${tf.type}.`,
								});
							} else if (isNumeric(tf.type) ? !isNumeric(f.type) : tf.type !== f.type) {
								errors.push({
									path: `${at}.type`,
									code: 'type_mismatch',
									message: `'${f.rollup.fn}' rollup '${f.label}' (${f.type}) must match '${tf.label}' (${tf.type}).`,
								});
							}
						}
					}
				}
				if (f.rollup.filter) {
					const parsed = Filter.safeParse(f.rollup.filter);
					if (!parsed.success) {
						errors.push({
							path: `${at}.rollup.filter`,
							code: 'invalid_shape',
							message: parsed.error.issues[0]?.message ?? 'Invalid rollup filter.',
						});
					} else {
						errors.push(...validateFilter(parsed.data, targetTable.fields, { path: `${at}.rollup.filter` }));
						errors.push(...volatileInFilter(parsed.data, targetTable, `${at}.rollup.filter`));
					}
				}
			}
		}
		if (f.role === 'key' && f.type !== 'text')
			errors.push({ path: `${at}.role`, code: 'invalid', message: 'A key field must be text.' });
	});
	errors.push(...formulaCycles(table));
	return errors;
}

function formulaCycles(table: TableDef): PathError[] {
	const schema = celSchemaFor(table.fields);
	const deps = new Map<string, string[]>();
	for (const f of table.fields)
		if (f.formula)
			deps.set(
				f.name,
				check(f.formula, schema).identifiers.filter((n) => n !== f.name),
			);
	const errors: PathError[] = [];
	const state = new Map<string, 'visiting' | 'done'>();
	const visit = (n: string, stack: string[]): void => {
		if (state.get(n) === 'done') return;
		if (state.get(n) === 'visiting') {
			errors.push({
				path: 'fields',
				code: 'cycle',
				message: `Formulas refer to each other in a loop: ${[...stack, n].join(' → ')}.`,
			});
			return;
		}
		state.set(n, 'visiting');
		for (const d of deps.get(n) ?? []) if (deps.has(d)) visit(d, [...stack, n]);
		state.set(n, 'done');
	};
	for (const n of deps.keys()) visit(n, []);
	return errors.slice(0, 1);
}

// ---------------------------------------------------------------------------------------------
// Record types
// ---------------------------------------------------------------------------------------------

export function validateRecordType(rt: RecordTypeDef, ctx: DefinitionContext): PathError[] {
	const errors = shape('recordType', rt);
	if (errors.length) return errors;
	const table = ctx.table(rt.table);
	if (!table) return [{ path: 'table', code: 'unknown_table', message: `Unknown table '${rt.table}'.` }];
	const byName = new Map(table.fields.map((f) => [f.name, f]));
	const schema = celSchemaFor(table.fields);
	const live = table.storage === 'live';
	const seen = new Set<string>();
	for (const [i, h] of (rt.hooks ?? []).entries()) {
		const fn = ctx.functions?.get(h.function);
		if (ctx.functions && !fn)
			errors.push({
				path: `hooks.${i}.function`,
				code: 'unknown_function',
				message: `There is no function '${h.function}'.`,
			});
		else if (fn && fn.trigger.kind !== 'hook')
			errors.push({
				path: `hooks.${i}.function`,
				code: 'not_a_hook',
				message: `'${fn.label}' isn't written as a hook (its trigger must be a hook).`,
			});
	}
	rt.fields.forEach((rf, i) => {
		const at = `fields.${i}`;
		const f = byName.get(rf.field);
		if (!f) {
			errors.push({
				path: `${at}.field`,
				code: 'unknown_field',
				message: `Unknown field '${rf.field}' on table '${table.name}'.`,
			});
			return;
		}
		if (seen.has(rf.field))
			errors.push({ path: `${at}.field`, code: 'duplicate', message: `'${rf.field}' is listed twice.` });
		seen.add(rf.field);
		const editor = rf.component?.edit;
		if (editor && ctx.components) {
			const bad = slotProblem(ctx.components, editor, ['field'], 'a field editor');
			if (bad) errors.push({ path: `${at}.component.edit`, ...bad });
		}
		const shown = rf.component?.display;
		if (shown && ctx.components) {
			const c = ctx.components.get(shown);
			if (c?.kind !== 'renderer')
				errors.push({
					path: `${at}.component.display`,
					code: 'unknown_component',
					message: `There is no render function '${shown}'.`,
				});
			else if (!c.appliesTo.includes(f.type))
				errors.push({
					path: `${at}.component.display`,
					code: 'wrong_type',
					message: `'${c.label}' shows ${c.appliesTo.join(' or ')} fields, and '${f.label}' is ${f.type}.`,
				});
		}
		if (rf.options) {
			const allowed = new Set((f.options ?? []).map((o) => o.value));
			for (const o of rf.options) {
				if (!allowed.has(o))
					errors.push({
						path: `${at}.options`,
						code: 'unknown_option',
						message: `'${o}' is not an option of '${f.label}'.`,
					});
			}
		}
		if (rf.required && (f.computed || f.formula || f.lookup || f.rollup)) {
			errors.push({
				path: `${at}.required`,
				code: 'invalid',
				message: `'${f.label}' is calculated, so it cannot be required.`,
			});
		}
		if (rf.visibleWhen) errors.push(...celError(`${at}.visibleWhen`, rf.visibleWhen, schema, 'bool', 'Show-when rule'));
		if (rf.requiredWhen)
			errors.push(...celError(`${at}.requiredWhen`, rf.requiredWhen, schema, 'bool', 'Required-when rule'));
		if (rf.default) errors.push(...validateValueSource(`${at}.default`, rf.default, f, schema));
	});
	if (rt.scope) {
		errors.push(...validateFilter(rt.scope, table.fields, { path: 'scope', live }));
		errors.push(...volatileInFilter(rt.scope, table, 'scope'));
	}
	rt.validations?.forEach((v, i) => {
		errors.push(...celError(`validations.${i}.rule`, v.rule, schema, 'bool', 'Rule'));
		for (const f of v.fields ?? []) {
			if (!byName.has(f))
				errors.push({ path: `validations.${i}.fields`, code: 'unknown_field', message: `Unknown field '${f}'.` });
		}
	});
	if (rt.lifecycle) errors.push(...validateLifecycle(rt.lifecycle, table.fields));
	const checkTitleSource = (path: string, src: { field: string } | { template: string }) => {
		if ('field' in src && !byName.has(src.field)) {
			errors.push({ path: `${path}.field`, code: 'unknown_field', message: `Unknown field '${src.field}'.` });
		}
		if ('template' in src) {
			const t = checkTemplate(src.template);
			if (!t.valid)
				errors.push({ path: `${path}.template`, code: 'invalid_template', message: t.error ?? 'Invalid template' });
			for (const v of t.variables) {
				if (!byName.has(v))
					errors.push({
						path: `${path}.template`,
						code: 'unknown_field',
						message: `Unknown field '${v}' in ${path}.`,
					});
			}
		}
	};
	checkTitleSource('display.title', rt.display.title);
	if (rt.display.subtitle) checkTitleSource('display.subtitle', rt.display.subtitle);
	rt.display.cardFields.forEach((c, i) => {
		if (!byName.has(c))
			errors.push({ path: `display.cardFields.${i}`, code: 'unknown_field', message: `Unknown field '${c}'.` });
	});
	rt.actions?.forEach((name, i) => {
		if (!ctx.functions) return;
		const fn = ctx.functions.get(name);
		if (fn?.trigger.kind !== 'action') {
			errors.push({
				path: `actions.${i}`,
				code: 'unknown_action',
				message: `Unknown action '${name}'. Create it with upsert_action first.`,
			});
		}
	});
	if (rt.operations.create && !table.capabilities.create) {
		errors.push({
			path: 'operations.create',
			code: 'not_supported',
			message: `Table '${table.name}' does not allow creating records.`,
		});
	}
	if (rt.operations.update && !table.capabilities.update) {
		errors.push({
			path: 'operations.update',
			code: 'not_supported',
			message: `Table '${table.name}' does not allow updates.`,
		});
	}
	if (rt.operations.delete && !table.capabilities.delete) {
		errors.push({
			path: 'operations.delete',
			code: 'not_supported',
			message: `Table '${table.name}' does not allow deleting records.`,
		});
	}
	return errors;
}

function validateValueSource(
	path: string,
	vs: ValueSource,
	f: FieldDef,
	schema: ReturnType<typeof celSchemaFor>,
): PathError[] {
	switch (vs.kind) {
		case 'expression':
			return celError(`${path}.cel`, vs.cel, schema, celTypeFor(f), 'Default');
		case 'template': {
			const t = checkTemplate(vs.template);
			return t.valid
				? []
				: [{ path: `${path}.template`, code: 'invalid_template', message: t.error ?? 'Invalid template' }];
		}
		case 'context':
			if (vs.ref === 'currentUser' && !(f.type === 'reference' && f.reference?.targets.includes(MEMBER_TARGET))) {
				return [{ path, code: 'invalid', message: `'currentUser' can only fill a member reference field.` }];
			}
			if ((vs.ref === 'today' || vs.ref === 'now') && !['date', 'datetime'].includes(f.type)) {
				return [{ path, code: 'invalid', message: `'${vs.ref}' can only fill a date field.` }];
			}
			return [];
		default:
			return [];
	}
}

function volatileFields(table: TableDef): Set<string> {
	const schema = celSchemaFor(table.fields);
	return new Set(
		table.fields
			.filter((f) => Boolean(f.lookup || f.rollup || (f.formula && check(f.formula, schema).volatile)))
			.map((f) => f.name),
	);
}

function volatileInFilter(filter: unknown, table: TableDef, path: string): PathError[] {
	const vol = volatileFields(table);
	const byName = new Map(table.fields.map((f) => [f.name, f]));
	const errors: PathError[] = [];
	const visit = (f: unknown) => {
		if (!f || typeof f !== 'object') return;
		const o = f as Record<string, unknown>;
		if (Array.isArray(o.and)) o.and.forEach(visit);
		if (Array.isArray(o.or)) o.or.forEach(visit);
		if (o.not) visit(o.not);
		if (typeof o.field === 'string' && vol.has(o.field)) {
			const def = byName.get(o.field);
			errors.push({
				path,
				code: 'volatile_formula',
				message:
					def?.lookup || def?.rollup
						? `'${def.label}' comes from a linked table, so it can't be filtered or sorted yet.`
						: `'${o.field}' changes every day, so it can't be filtered or sorted. Filter on the underlying date with 'lastDays' or 'nextDays' instead.`,
			});
		}
	};
	visit(filter);
	return errors;
}

// ---------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------

export function validateView(view: ViewDef, ctx: DefinitionContext): PathError[] {
	const errors = shape('view', view);
	if (errors.length) return errors;
	const rt = ctx.recordType(view.recordType);
	if (!rt)
		return [{ path: 'recordType', code: 'unknown_record_type', message: `Unknown record type '${view.recordType}'.` }];
	const table = ctx.table(rt.table);
	if (!table)
		return [
			{
				path: 'recordType',
				code: 'unknown_table',
				message: `Record type '${rt.name}' uses unknown table '${rt.table}'.`,
			},
		];
	const visible = new Set(rt.fields.filter((f) => f.visible).map((f) => f.field));
	const byName = new Map(table.fields.map((f) => [f.name, f]));
	const live = table.storage === 'live';
	const vol = volatileFields(table);
	const need = (path: string, name: string) => {
		if (!byName.has(name)) errors.push({ path, code: 'unknown_field', message: `Unknown field '${name}'.` });
		else if (!visible.has(name))
			errors.push({ path, code: 'hidden_field', message: `'${name}' is not shown by record type '${rt.name}'.` });
	};
	if (view.kind === 'list') {
		if (!view.modes.includes(view.defaultMode)) {
			errors.push({
				path: 'defaultMode',
				code: 'invalid',
				message: `The default mode '${view.defaultMode}' is not one of the view's modes.`,
			});
		}
		view.columns.forEach((c, i) => {
			need(`columns.${i}.field`, c.field);
			if (c.renderer && ctx.components) {
				const comp = ctx.components.get(c.renderer);
				const f = byName.get(c.field);
				if (comp?.kind !== 'renderer')
					errors.push({
						path: `columns.${i}.renderer`,
						code: 'unknown_component',
						message: `There is no render function '${c.renderer}'.`,
					});
				else if (f && !comp.appliesTo.includes(f.type))
					errors.push({
						path: `columns.${i}.renderer`,
						code: 'wrong_type',
						message: `'${comp.label}' shows ${comp.appliesTo.join(' or ')} fields, and '${f.label}' is ${f.type}.`,
					});
			}
		});
		if (view.filter) {
			errors.push(...validateFilter(view.filter, table.fields, { path: 'filter', live }));
			errors.push(...volatileInFilter(view.filter, table, 'filter'));
		}
		view.sort?.forEach((s, i) => {
			need(`sort.${i}.field`, s.field);
			const f = byName.get(s.field);
			if (f && (!f.capabilities.sort || vol.has(f.name))) {
				errors.push({ path: `sort.${i}.field`, code: 'not_sortable', message: `'${f.label}' can't be sorted.` });
			}
		});
		view.userFilters?.forEach((n, i) => {
			need(`userFilters.${i}`, n);
		});
		view.quickSearch?.forEach((n, i) => {
			need(`quickSearch.${i}`, n);
			const f = byName.get(n);
			if (f && !f.capabilities.search)
				errors.push({ path: `quickSearch.${i}`, code: 'not_searchable', message: `'${f.label}' can't be searched.` });
		});
		view.headerActions?.forEach((h, i) => {
			if (!ctx.functions) return;
			const fn = ctx.functions.get(h.action);
			if (fn?.trigger.kind !== 'action') {
				errors.push({
					path: `headerActions.${i}.action`,
					code: 'unknown_action',
					message: `Unknown action '${h.action}'. Create it with upsert_action first.`,
				});
			} else if (fn.trigger.recordType || fn.trigger.bulk) {
				errors.push({
					path: `headerActions.${i}.action`,
					code: 'invalid',
					message: `Header action '${h.action}' runs without selecting a record — omit 'recordType' (and 'bulk') on the action, or put it in rowActions / bulkActions.`,
				});
			}
		});
		if (view.groupBy) need('groupBy', view.groupBy);
		view.highlights?.forEach((h, i) => {
			errors.push(...validateFilter(h.when, table.fields, { path: `highlights.${i}.when` }));
		});
		view.totals?.forEach((t, i) => {
			need(`totals.${i}.field`, t.field);
			const f = byName.get(t.field);
			if (f && (!isNumeric(f.type) || vol.has(f.name)))
				errors.push({ path: `totals.${i}.field`, code: 'invalid', message: `'${f.label}' can't be totalled.` });
		});
		view.tabs?.forEach((t, i) => {
			if (t.filter) {
				errors.push(...validateFilter(t.filter, table.fields, { path: `tabs.${i}.filter`, live }));
				errors.push(...volatileInFilter(t.filter, table, `tabs.${i}.filter`));
			}
			t.sort?.forEach((s, j) => {
				need(`tabs.${i}.sort.${j}.field`, s.field);
			});
		});
		if (view.modes.includes('board')) {
			if (!view.board) errors.push({ path: 'board', code: 'missing', message: 'A board needs a column field.' });
			else {
				need('board.groupField', view.board.groupField);
				const f = byName.get(view.board.groupField);
				if (f && f.type !== 'select')
					errors.push({
						path: 'board.groupField',
						code: 'invalid',
						message: 'A board groups by a single-choice field.',
					});
				if (view.board.aggregate) {
					need('board.aggregate.field', view.board.aggregate.field);
					const af = byName.get(view.board.aggregate.field);
					if (af && !['number', 'currency', 'percent'].includes(af.type)) {
						errors.push({
							path: 'board.aggregate.field',
							code: 'invalid',
							message: `'${af.label}' must be a number, money or percent field to total on a board.`,
						});
					}
				}
			}
		}
		if (view.modes.includes('calendar')) {
			if (!view.calendar) errors.push({ path: 'calendar', code: 'missing', message: 'A calendar needs a date field.' });
			else {
				for (const key of ['startField', 'endField'] as const) {
					const n = view.calendar[key];
					if (!n) continue;
					need(`calendar.${key}`, n);
					const f = byName.get(n);
					if (f && !['date', 'datetime'].includes(f.type)) {
						errors.push({ path: `calendar.${key}`, code: 'invalid', message: `'${f.label}' is not a date.` });
					}
				}
			}
		}
		if (view.modes.includes('timeline')) {
			if (!view.timeline)
				errors.push({ path: 'timeline', code: 'missing', message: 'A timeline needs start and end date fields.' });
			else {
				for (const key of ['startField', 'endField'] as const) {
					const n = view.timeline[key];
					need(`timeline.${key}`, n);
					const f = byName.get(n);
					if (f && !['date', 'datetime'].includes(f.type)) {
						errors.push({ path: `timeline.${key}`, code: 'invalid', message: `'${f.label}' is not a date.` });
					}
				}
				if (view.timeline.groupField) need('timeline.groupField', view.timeline.groupField);
			}
		}
		if (view.modes.includes('tree')) {
			if (!view.tree) errors.push({ path: 'tree', code: 'missing', message: 'A tree view needs a parent link field.' });
			else {
				need('tree.parentField', view.tree.parentField);
				const f = byName.get(view.tree.parentField);
				if (
					f &&
					(f.type !== 'reference' || f.reference?.cardinality !== 'one' || !f.reference.targets.includes(rt.table))
				) {
					errors.push({
						path: 'tree.parentField',
						code: 'invalid',
						message: `'${f.label}' must be a single link back to '${table.pluralLabel}'.`,
					});
				}
			}
		}
		if (view.modes.includes('feed')) {
			if (!view.feed) errors.push({ path: 'feed', code: 'missing', message: 'A feed timeline needs a date field.' });
			else {
				need('feed.dateField', view.feed.dateField);
				const df = byName.get(view.feed.dateField);
				if (df && !['date', 'datetime'].includes(df.type)) {
					errors.push({ path: 'feed.dateField', code: 'invalid', message: `'${df.label}' is not a date.` });
				}
				if (view.feed.kindField) need('feed.kindField', view.feed.kindField);
				if (view.feed.bodyField) need('feed.bodyField', view.feed.bodyField);
				if (view.feed.actorField) need('feed.actorField', view.feed.actorField);
				view.feed.metaFields?.forEach((mf, mi) => {
					need(`feed.metaFields.${mi}`, mf);
				});
			}
		}
		for (const key of ['detailView', 'formView'] as const) {
			const n = view.open?.[key];
			if (n && !ctx.view(n))
				errors.push({ path: `open.${key}`, code: 'unknown_view', message: `Unknown view '${n}'.` });
		}
		return errors;
	}
	if (view.kind === 'detail')
		view.header?.badges?.forEach((b, i) => {
			need(`header.badges.${i}`, b);
		});
	view.sections.forEach((s, si) => {
		const at = `sections.${si}`;
		if (s.kind === 'fields') {
			s.layout.rows.forEach((r, ri) => {
				let total = 0;
				r.cells.forEach((c, ci) => {
					total += c.span;
					if (c.field) {
						need(`${at}.layout.rows.${ri}.cells.${ci}.field`, c.field);
						const f = byName.get(c.field);
						if (view.kind === 'form' && f && (f.formula || f.lookup || f.rollup || f.computed)) {
							// Allowed: shown read-only. Not an error.
						}
					}
				});
				if (total > s.layout.columns) {
					errors.push({
						path: `${at}.layout.rows.${ri}`,
						code: 'too_wide',
						message: `This row is ${total} columns wide; the grid has ${s.layout.columns}.`,
					});
				}
			});
		}
		if (s.kind === 'component' && ctx.components) {
			const bad = slotProblem(ctx.components, s.component, ['section'], 'a section on a record');
			if (bad) errors.push({ path: `${at}.component`, ...bad });
		}
		if (s.kind === 'related') {
			const other = ctx.recordType(s.recordType);
			if (!other) {
				errors.push({
					path: `${at}.recordType`,
					code: 'unknown_record_type',
					message: `Unknown record type '${s.recordType}'.`,
				});
				return;
			}
			const otherTable = ctx.table(other.table);
			const via = otherTable?.fields.find((f) => f.name === s.via);
			if (!via)
				errors.push({
					path: `${at}.via`,
					code: 'unknown_field',
					message: `Unknown field '${s.via}' on '${other.name}'.`,
				});
			else if (via.type !== 'reference' || !via.reference?.targets.includes(table.name)) {
				errors.push({
					path: `${at}.via`,
					code: 'invalid',
					message: `'${via.label}' does not refer to ${table.pluralLabel}.`,
				});
			}
			if (s.listView && !ctx.view(s.listView))
				errors.push({ path: `${at}.listView`, code: 'unknown_view', message: `Unknown view '${s.listView}'.` });
		}
	});
	return errors;
}

// ---------------------------------------------------------------------------------------------
// Queries (§7.3)
// ---------------------------------------------------------------------------------------------

export function validateQuery(q: QueryDef, ctx: DefinitionContext): PathError[] {
	const errors = shape('query', q);
	if (errors.length) return errors;
	const rt = ctx.recordType(q.recordType);
	if (!rt)
		return [{ path: 'recordType', code: 'unknown_record_type', message: `Unknown record type '${q.recordType}'.` }];
	const table = ctx.table(rt.table);
	if (!table) return [{ path: 'recordType', code: 'unknown_table', message: `Unknown table '${rt.table}'.` }];
	const byName = new Map(table.fields.map((f) => [f.name, f]));
	const vol = volatileFields(table);
	const live = table.storage === 'live';

	// Validate optional cross-table joins (Phase 12b) and index joined tables by alias.
	const joinedTables = new Map<string, { table: TableDef; vol: Set<string>; byName: Map<string, FieldDef> }>();
	for (const [i, j] of (q.joins ?? []).entries()) {
		const alias = j.as ?? j.via;
		if (joinedTables.has(alias)) {
			errors.push({ path: `joins.${i}`, code: 'duplicate', message: `Join alias '${alias}' is used twice.` });
			continue;
		}
		const refField = byName.get(j.via);
		if (!refField) {
			errors.push({ path: `joins.${i}.via`, code: 'unknown_field', message: `Unknown field '${j.via}'.` });
			continue;
		}
		if (
			refField.type !== 'reference' ||
			refField.reference?.cardinality !== 'one' ||
			refField.reference.targets.length !== 1
		) {
			errors.push({
				path: `joins.${i}.via`,
				code: 'invalid',
				message: `Join '${j.via}' must be a single link to one table.`,
			});
			continue;
		}
		const targetName = refField.reference.targets[0];
		if (targetName === MEMBER_TARGET) {
			errors.push({ path: `joins.${i}.via`, code: 'invalid', message: `Cannot join on a people (@member) field.` });
			continue;
		}
		const target = ctx.table(targetName);
		if (!target) {
			errors.push({ path: `joins.${i}.via`, code: 'unknown_table', message: `Unknown table '${targetName}'.` });
			continue;
		}
		if (target.storage === 'live') {
			errors.push({
				path: `joins.${i}.via`,
				code: 'live_source',
				message: `'${target.label}' is read live, so it can't be joined yet. Switch it to copied (synced) first.`,
			});
			continue;
		}
		joinedTables.set(alias, {
			table: target,
			vol: volatileFields(target),
			byName: new Map(target.fields.map((f) => [f.name, f])),
		});
	}
	if (live && q.joins?.length) {
		errors.push({
			path: 'joins',
			code: 'not_pushable',
			message: `Live tables can't join across tables. Switch '${table.label}' to copied (synced) first.`,
		});
	}

	const resolveQueryField = (ref: string): { field: FieldDef; volatile: boolean } | undefined => {
		const dot = ref.indexOf('.');
		if (dot > 0) {
			const alias = ref.slice(0, dot);
			const fname = ref.slice(dot + 1);
			const j = joinedTables.get(alias);
			const f = j?.byName.get(fname);
			return f && j ? { field: f, volatile: j.vol.has(f.name) } : undefined;
		}
		const f = byName.get(ref);
		return f ? { field: f, volatile: vol.has(f.name) } : undefined;
	};

	if (q.filter) {
		errors.push(
			...validateFilter(q.filter, table.fields, { path: 'filter', live, params: q.parameters?.map((p) => p.name) }),
		);
		errors.push(...volatileInFilter(q.filter, table, 'filter'));
	}
	q.groupBy?.forEach((g, i) => {
		const found = resolveQueryField(g.field);
		if (!found)
			errors.push({ path: `groupBy.${i}.field`, code: 'unknown_field', message: `Unknown field '${g.field}'.` });
		else if (found.volatile)
			errors.push({
				path: `groupBy.${i}.field`,
				code: 'volatile_formula',
				message: `'${found.field.label}' changes every day, so it can't be grouped.`,
			});
		else if (g.bucket && !['date', 'datetime'].includes(found.field.type)) {
			errors.push({
				path: `groupBy.${i}.bucket`,
				code: 'invalid',
				message: `Only dates can be grouped by ${g.bucket}.`,
			});
		}
	});
	q.measures.forEach((m, i) => {
		if (m.fn === 'count' && !m.field) return;
		if (!m.field) {
			errors.push({ path: `measures.${i}.field`, code: 'missing', message: `'${m.fn}' needs a field.` });
			return;
		}
		const found = resolveQueryField(m.field);
		if (!found)
			errors.push({ path: `measures.${i}.field`, code: 'unknown_field', message: `Unknown field '${m.field}'.` });
		else if (found.volatile)
			errors.push({
				path: `measures.${i}.field`,
				code: 'volatile_formula',
				message: `'${found.field.label}' changes every day, so it can't be summarised.`,
			});
		else if (['sum', 'avg'].includes(m.fn) && !isNumeric(found.field.type)) {
			errors.push({
				path: `measures.${i}.field`,
				code: 'invalid',
				message: `'${m.fn}' needs a number field; '${found.field.label}' is not one.`,
			});
		}
	});
	if (live && !table.capabilities.aggregate) {
		errors.push({
			path: 'recordType',
			code: 'not_pushable',
			message: `This live table can't compute summaries. Switch the table to synced.`,
		});
	}
	return errors;
}

// ---------------------------------------------------------------------------------------------
// Apps (§8.1)
// ---------------------------------------------------------------------------------------------

export function validateApp(app: AppDef, ctx: DefinitionContext): PathError[] {
	const errors = shape('app', app);
	if (errors.length) return errors;
	const visitNav = (items: AppDef['navigation'], path: string) => {
		items.forEach((n, i) => {
			const at = `${path}.${i}`;
			if (n.kind === 'view' && !ctx.view(n.view))
				errors.push({ path: `${at}.view`, code: 'unknown_view', message: `Unknown view '${n.view}'.` });
			if (n.kind === 'page' && ctx.page && !ctx.page(n.page))
				errors.push({ path: `${at}.page`, code: 'unknown_page', message: `Unknown page '${n.page}'.` });
			if (n.kind === 'group') visitNav(n.items, `${at}.items`);
		});
	};
	visitNav(app.navigation, 'navigation');
	const roleNames = new Set<string>();
	app.roles.forEach((role, ri) => {
		if (roleNames.has(role.name))
			errors.push({ path: `roles.${ri}.name`, code: 'duplicate', message: `Two roles are named '${role.name}'.` });
		roleNames.add(role.name);
		role.permissions.forEach((p, pi) => {
			const at = `roles.${ri}.permissions.${pi}`;
			const rt = ctx.recordType(p.recordType);
			if (!rt) {
				errors.push({
					path: `${at}.recordType`,
					code: 'unknown_record_type',
					message: `Unknown record type '${p.recordType}'.`,
				});
				return;
			}
			const table = ctx.table(rt.table);
			if (!table) return;
			if (p.rowFilter)
				errors.push(
					...validateFilter(p.rowFilter, table.fields, { path: `${at}.rowFilter`, live: table.storage === 'live' }),
				);
			const names = new Set(table.fields.map((f) => f.name));
			for (const [k, list] of [
				['hiddenFields', p.hiddenFields],
				['readOnlyFields', p.readOnlyFields],
			] as const) {
				for (const n of list ?? []) {
					if (!names.has(n))
						errors.push({ path: `${at}.${k}`, code: 'unknown_field', message: `Unknown field '${n}'.` });
				}
			}
		});
	});
	if (app.templates?.length) errors.push(...validateMessageTemplates(app.templates, ctx));
	for (let i = 0; i < (app.api.allowedOrigins?.length ?? 0); i++) {
		const origin = app.api.allowedOrigins?.[i] ?? '';
		if (!isValidAllowedOrigin(origin)) {
			errors.push({
				path: `api.allowedOrigins.${i}`,
				code: 'invalid_origin',
				message: `'${origin}' is not a valid allowed origin. Use an exact https:// origin, http://localhost, or https://*.domain.tld.`,
			});
		}
	}
	for (let i = 0; i < (app.api.redirectUris?.length ?? 0); i++) {
		const uri = app.api.redirectUris?.[i] ?? '';
		if (!isValidRedirectUri(uri)) {
			errors.push({
				path: `api.redirectUris.${i}`,
				code: 'invalid_redirect_uri',
				message: `'${uri}' is not a valid OAuth redirect URI (must be https:// or loopback http://, with no fragment).`,
			});
		}
	}
	return errors;
}

/** A page (§7.3): every block points at a query, list or form that exists, and uses that query's columns. */
export function validatePage(page: PageDef, ctx: DefinitionContext): PathError[] {
	const errors = shape('page', page);
	if (errors.length) return errors;
	// A page with its own audience is a write-only surface (§12.4): it collects and shows nothing back, so nothing it
	// holds can leak to the wider audience. Anything that reads data stays behind the app's own audience.
	if (page.audience)
		page.layout.rows.forEach((row, ri) => {
			row.cells.forEach((cell, ci) => {
				if (
					cell.block &&
					cell.block.kind !== 'form' &&
					cell.block.kind !== 'markdown' &&
					cell.block.kind !== 'image' &&
					cell.block.kind !== 'callout'
				)
					errors.push({
						path: `layout.rows.${ri}.cells.${ci}.block`,
						code: 'reads_on_shared_page',
						message:
							'A page shared on its own can hold only forms, text and images: it collects, and shows no data back. Put lists and numbers on another page.',
					});
			});
		});
	const columnsOf = (q: QueryDef) =>
		new Set([...(q.groupBy ?? []).map((g) => g.field), ...q.measures.map((m) => m.name)]);
	const measuresOf = (q: QueryDef) => new Set(q.measures.map((m) => m.name));
	const checkTarget = (
		target:
			| { kind: 'view'; view: string }
			| { kind: 'page'; page: string }
			| { kind: 'create'; recordType: string }
			| { kind: 'action'; action: string }
			| { kind: 'url'; url: string },
		at: string,
	) => {
		if (target.kind === 'view' && !ctx.view(target.view))
			errors.push({ path: `${at}.view`, code: 'unknown_view', message: `Unknown view '${target.view}'.` });
		if (target.kind === 'page' && ctx.page && !ctx.page(target.page))
			errors.push({ path: `${at}.page`, code: 'unknown_page', message: `Unknown page '${target.page}'.` });
		if (target.kind === 'create' && !ctx.recordType(target.recordType))
			errors.push({
				path: `${at}.recordType`,
				code: 'unknown_record_type',
				message: `Unknown record type '${target.recordType}'.`,
			});
		if (target.kind === 'action' && ctx.functions) {
			const fn = ctx.functions.get(target.action);
			if (fn?.trigger.kind !== 'action') {
				errors.push({
					path: `${at}.action`,
					code: 'unknown_action',
					message: `Unknown action '${target.action}'. Create it with upsert_action first.`,
				});
			} else if (fn.trigger.recordType || fn.trigger.bulk) {
				errors.push({
					path: `${at}.action`,
					code: 'invalid',
					message: `Page action '${target.action}' runs without selecting a record — omit 'recordType' (and 'bulk') on standalone/create actions.`,
				});
			}
		}
	};
	const checkBlock = (b: PageDef['layout']['rows'][number]['cells'][number]['block'], at: string) => {
		if (!b) return;
		const query = (name: string, path: string) => {
			const q = ctx.query?.(name);
			if (!q) errors.push({ path, code: 'unknown_query', message: `Unknown query '${name}'.` });
			return q;
		};
		if (b.kind === 'metric') {
			const q = query(b.query, `${at}.query`);
			if (q && !measuresOf(q).has(b.measure))
				errors.push({
					path: `${at}.measure`,
					code: 'unknown_measure',
					message: `The query has no measure '${b.measure}'.`,
				});
			if (b.compare) {
				const c = query(b.compare.query, `${at}.compare.query`);
				if (c && !measuresOf(c).has(b.compare.measure))
					errors.push({
						path: `${at}.compare.measure`,
						code: 'unknown_measure',
						message: `The query has no measure '${b.compare.measure}'.`,
					});
			}
		}
		if (b.kind === 'chart') {
			const q = query(b.query, `${at}.query`);
			if (q) {
				const cols = columnsOf(q);
				if (!cols.has(b.x))
					errors.push({ path: `${at}.x`, code: 'unknown_column', message: `The query has no column '${b.x}'.` });
				b.series.forEach((s, si) => {
					if (!measuresOf(q).has(s))
						errors.push({
							path: `${at}.series.${si}`,
							code: 'unknown_measure',
							message: `The query has no measure '${s}'.`,
						});
				});
			}
		}
		if (b.kind === 'table') query(b.query, `${at}.query`);
		if (b.kind === 'pivot') {
			const q = query(b.query, `${at}.query`);
			if (q) {
				const cols = columnsOf(q);
				if (!cols.has(b.rows))
					errors.push({ path: `${at}.rows`, code: 'unknown_column', message: `The query has no column '${b.rows}'.` });
				if (!cols.has(b.columns))
					errors.push({
						path: `${at}.columns`,
						code: 'unknown_column',
						message: `The query has no column '${b.columns}'.`,
					});
				if (!measuresOf(q).has(b.measure))
					errors.push({
						path: `${at}.measure`,
						code: 'unknown_measure',
						message: `The query has no measure '${b.measure}'.`,
					});
			}
		}
		if (b.kind === 'component' && ctx.components) {
			const bad = slotProblem(ctx.components, b.component, ['block', 'page'], 'a block on a page');
			if (bad) errors.push({ path: `${at}.component`, ...bad });
		}
		if (b.kind === 'view') {
			const v = ctx.view(b.view);
			if (!v || v.kind !== 'list')
				errors.push({ path: `${at}.view`, code: 'unknown_view', message: `Unknown list '${b.view}'.` });
		}
		if (b.kind === 'form') {
			const v = ctx.view(b.formView);
			if (!v || v.kind !== 'form')
				errors.push({ path: `${at}.formView`, code: 'unknown_view', message: `Unknown form '${b.formView}'.` });
		}
		if (b.kind === 'detail') {
			if (!ctx.recordType(b.recordType))
				errors.push({
					path: `${at}.recordType`,
					code: 'unknown_record_type',
					message: `Unknown record type '${b.recordType}'.`,
				});
		}
		if (b.kind === 'callout' && b.action) checkTarget(b.action.target, `${at}.action.target`);
		if (b.kind === 'actions') {
			b.items.forEach((it, ii) => {
				checkTarget(it.target, `${at}.items.${ii}.target`);
			});
		}
		if (b.kind === 'tabs') {
			const seen = new Set<string>();
			b.tabs.forEach((t, ti) => {
				if (seen.has(t.id))
					errors.push({ path: `${at}.tabs.${ti}.id`, code: 'duplicate', message: `Duplicate tab id '${t.id}'.` });
				seen.add(t.id);
				t.blocks.forEach((cell, bi) => {
					checkBlock(cell.block, `${at}.tabs.${ti}.blocks.${bi}.block`);
				});
			});
		}
		if (b.kind === 'accordion') {
			const seen = new Set<string>();
			b.items.forEach((it, ii) => {
				if (seen.has(it.id))
					errors.push({ path: `${at}.items.${ii}.id`, code: 'duplicate', message: `Duplicate section id '${it.id}'.` });
				seen.add(it.id);
				it.blocks.forEach((cell, bi) => {
					checkBlock(cell.block, `${at}.items.${ii}.blocks.${bi}.block`);
				});
			});
		}
	};
	page.layout.rows.forEach((row, ri) => {
		row.cells.forEach((cell, ci) => {
			checkBlock(cell.block, `layout.rows.${ri}.cells.${ci}.block`);
		});
	});
	return errors;
}
