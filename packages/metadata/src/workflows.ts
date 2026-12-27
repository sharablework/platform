/**
 * Declarative Workflows & Actions (Phase 10b): the middle rung of "Least Power First" (§1.3 #2).
 *
 * Lets makers and AI define reactive automations, scheduled sweeps, record hooks, and action buttons as readable,
 * validated, governable steps — executing directly through the data plane (`core/records`) with zero TypeScript,
 * zero build step, and zero Lambda cold start.
 */
import { check, checkTemplate } from '@sharablework/expressions';
import { z } from 'zod';
import { ApiName, Value } from './fields.ts';
import { ContextRef, Filter, validateFilter } from './filter.ts';
import type { PathError } from './problem.ts';
import type { DefinitionContext } from './validate.ts';

export const WORKFLOW_STEP_KINDS = [
	'updateRecord',
	'createRecord',
	'deleteRecord',
	'findRecords',
	'ai',
	'forEach',
	'if',
	'sendNotification',
	'respond',
] as const;
export type WorkflowStepKind = (typeof WORKFLOW_STEP_KINDS)[number];

/**
 * A value inside a declarative workflow step:
 * - literal JSON value (string, number, boolean, null, string[], …)
 * - `{ context: 'currentUser' | 'currentUserGroups' | 'today' | 'now' }`
 * - `{ ref: 'record.amount' | 'input.reason' | 'steps.task.id' | 'item.id' }`
 * - `{ template: 'Onboard {{ record.title }}' }` (Liquid)
 * - `{ cel: 'record.amount * 0.1' }` (CEL)
 */
export type StepValue =
	| Value
	| null
	| { context: 'currentUser' | 'currentUserGroups' | 'today' | 'now' }
	| { ref: string }
	| { template: string }
	| { cel: string };

export const StepValue: z.ZodType<StepValue> = z.union([
	ContextRef,
	z.object({ ref: z.string().min(1) }).strict(),
	z.object({ template: z.string() }).strict(),
	z.object({ cel: z.string().min(1) }).strict(),
	z.null(),
	Value,
]);

const SortSpec = z.object({ field: z.string().min(1), direction: z.enum(['asc', 'desc']) });

/** One structured output field requested from a declarative `step: 'ai'` call. */
export const AiOutputField = z
	.object({
		type: z.enum(['text', 'longText', 'richText', 'number', 'boolean', 'date', 'select', 'multiSelect']),
		description: z.string().max(400).optional(),
		/** Allowed values when `type` is `select` or `multiSelect`. */
		options: z.array(z.string().min(1)).optional(),
		required: z.boolean().optional(),
	})
	.strict();
export type AiOutputField = z.infer<typeof AiOutputField>;

export type WorkflowStep =
	| {
			step: 'updateRecord';
			id?: string;
			recordType: string;
			recordId?: StepValue;
			values: Record<string, StepValue>;
	  }
	| {
			step: 'createRecord';
			id?: string;
			recordType: string;
			values: Record<string, StepValue>;
	  }
	| {
			step: 'deleteRecord';
			id?: string;
			recordType: string;
			recordId?: StepValue;
	  }
	| {
			step: 'findRecords';
			id: string;
			recordType: string;
			filter?: Filter;
			sort?: { field: string; direction: 'asc' | 'desc' }[];
			limit?: number;
	  }
	| {
			step: 'ai';
			id: string;
			prompt: StepValue;
			system?: StepValue;
			/** Up to 4 file attachment refs (e.g. `{ ref: 'record.receipt' }`) for vision/PDF extraction. */
			attachments?: StepValue[];
			/** Structured output fields to extract as JSON (referenced downstream via `{ ref: 'steps.<id>.<field>' }`). */
			output?: Record<string, AiOutputField>;
			maxTokens?: number;
	  }
	| {
			step: 'forEach';
			over: StepValue;
			steps: WorkflowStep[];
	  }
	| {
			step: 'if';
			when?: Filter;
			cel?: string;
			do: WorkflowStep[];
			otherwise?: WorkflowStep[];
	  }
	| {
			step: 'sendNotification';
			to: StepValue;
			title: StepValue;
			body?: StepValue;
			path?: StepValue;
	  }
	| {
			step: 'respond';
			message: StepValue;
			data?: Record<string, StepValue>;
	  };

export const WorkflowStep: z.ZodType<WorkflowStep> = z.lazy(() =>
	z.discriminatedUnion('step', [
		z
			.object({
				step: z.literal('updateRecord'),
				id: ApiName.optional(),
				recordType: z.string().min(1),
				recordId: StepValue.optional(),
				values: z.record(z.string().min(1), StepValue).refine((v) => Object.keys(v).length > 0, {
					message: 'Specify at least one field to update.',
				}),
			})
			.strict(),
		z
			.object({
				step: z.literal('createRecord'),
				id: ApiName.optional(),
				recordType: z.string().min(1),
				values: z.record(z.string().min(1), StepValue).refine((v) => Object.keys(v).length > 0, {
					message: 'Specify at least one field for the new record.',
				}),
			})
			.strict(),
		z
			.object({
				step: z.literal('deleteRecord'),
				id: ApiName.optional(),
				recordType: z.string().min(1),
				recordId: StepValue.optional(),
			})
			.strict(),
		z
			.object({
				step: z.literal('findRecords'),
				id: ApiName,
				recordType: z.string().min(1),
				filter: Filter.optional(),
				sort: z.array(SortSpec).optional(),
				limit: z.number().int().min(1).max(200).optional(),
			})
			.strict(),
		z
			.object({
				step: z.literal('ai'),
				id: ApiName,
				prompt: StepValue,
				system: StepValue.optional(),
				attachments: z.array(StepValue).max(4).optional(),
				output: z
					.record(ApiName, AiOutputField)
					.refine((o) => Object.keys(o).length > 0, { message: 'Specify at least one output field.' })
					.optional(),
				maxTokens: z.number().int().min(64).max(4096).optional(),
			})
			.strict(),
		z
			.object({
				step: z.literal('forEach'),
				over: StepValue,
				steps: z.array(WorkflowStep).min(1),
			})
			.strict(),
		z
			.object({
				step: z.literal('if'),
				when: Filter.optional(),
				cel: z.string().min(1).optional(),
				do: z.array(WorkflowStep).min(1),
				otherwise: z.array(WorkflowStep).optional(),
			})
			.strict()
			.refine((s) => Boolean(s.when || s.cel), { message: "An 'if' step needs either 'when' or 'cel'." }),
		z
			.object({
				step: z.literal('sendNotification'),
				to: StepValue,
				title: StepValue,
				body: StepValue.optional(),
				path: StepValue.optional(),
			})
			.strict(),
		z
			.object({
				step: z.literal('respond'),
				message: StepValue,
				data: z.record(z.string().min(1), StepValue).optional(),
			})
			.strict(),
	]),
);

type DataOp = 'read' | 'create' | 'update' | 'delete';

/** Automatically derive the exact `capabilities.data` a declarative workflow needs from its steps. */
export function deriveWorkflowCapabilities(
	steps: WorkflowStep[],
	triggerRecordTypes: string[] = [],
): Record<string, DataOp[]> {
	const map = new Map<string, Set<DataOp>>();
	const grant = (rt: string, op: DataOp) => {
		const set = map.get(rt) ?? new Set<DataOp>();
		set.add(op);
		map.set(rt, set);
	};
	for (const rt of triggerRecordTypes) grant(rt, 'read');
	const walk = (list: WorkflowStep[]) => {
		for (const s of list) {
			switch (s.step) {
				case 'createRecord':
					grant(s.recordType, 'create');
					break;
				case 'updateRecord':
					grant(s.recordType, 'read');
					grant(s.recordType, 'update');
					break;
				case 'deleteRecord':
					grant(s.recordType, 'read');
					grant(s.recordType, 'delete');
					break;
				case 'findRecords':
					grant(s.recordType, 'read');
					break;
				case 'ai':
					break;
				case 'forEach':
					walk(s.steps);
					break;
				case 'if':
					walk(s.do);
					if (s.otherwise) walk(s.otherwise);
					break;
				case 'sendNotification':
				case 'respond':
					break;
			}
		}
	};
	walk(steps);
	return Object.fromEntries([...map.entries()].map(([k, v]) => [k, [...v]]));
}

/** True when any step in a declarative workflow uses `step: 'ai'`. */
export function workflowNeedsAi(steps: WorkflowStep[]): boolean {
	for (const s of steps) {
		if (s.step === 'ai') return true;
		if (s.step === 'forEach' && workflowNeedsAi(s.steps)) return true;
		if (s.step === 'if' && (workflowNeedsAi(s.do) || (s.otherwise && workflowNeedsAi(s.otherwise)))) return true;
	}
	return false;
}

/** Compile a declarative `step: 'ai'` `output` map into a standard JSON Schema object for structured model responses. */
export function aiOutputToJsonSchema(output: Record<string, AiOutputField>): Record<string, unknown> {
	const properties: Record<string, Record<string, unknown>> = {};
	const required: string[] = [];
	for (const [name, spec] of Object.entries(output)) {
		const prop: Record<string, unknown> = {};
		if (spec.description) prop.description = spec.description;
		switch (spec.type) {
			case 'number':
				prop.type = 'number';
				break;
			case 'boolean':
				prop.type = 'boolean';
				break;
			case 'date':
				prop.type = 'string';
				prop.description = spec.description ? `${spec.description} (YYYY-MM-DD)` : 'Date in YYYY-MM-DD format';
				break;
			case 'select':
				prop.type = 'string';
				if (spec.options?.length) prop.enum = spec.options;
				break;
			case 'multiSelect':
				prop.type = 'array';
				prop.items = spec.options?.length ? { type: 'string', enum: spec.options } : { type: 'string' };
				break;
			default:
				prop.type = 'string';
				break;
		}
		properties[name] = prop;
		if (spec.required !== false) required.push(name);
	}
	return {
		type: 'object',
		properties,
		...(required.length ? { required } : {}),
		additionalProperties: false,
	};
}

/** Validate a StepValue's Liquid template or CEL syntax. */
function validateStepValue(v: StepValue, path: string): PathError[] {
	if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
	if ('template' in v && typeof v.template === 'string') {
		const r = checkTemplate(v.template);
		if (!r.valid) return [{ path, code: 'invalid_template', message: r.error ?? 'Invalid template.' }];
	}
	if ('cel' in v && typeof v.cel === 'string') {
		const r = check(v.cel, { record: 'dyn', item: 'dyn', input: 'dyn', steps: 'dyn', event: 'dyn' });
		if (!r.valid) return [{ path, code: 'invalid_expression', message: r.error?.message ?? 'Invalid formula.' }];
	}
	return [];
}

const MAX_NESTING_DEPTH = 4;

/** Collect all declared step `id`s in a declarative step tree (including nested `forEach`/`if` blocks). */
export function collectWorkflowStepIds(steps: WorkflowStep[] | undefined): Set<string> {
	const ids = new Set<string>();
	const walk = (list: WorkflowStep[] | undefined) => {
		if (!list) return;
		for (const s of list) {
			if ('id' in s && s.id) ids.add(s.id);
			if (s.step === 'forEach') walk(s.steps);
			if (s.step === 'if') {
				walk(s.do);
				walk(s.otherwise);
			}
		}
	};
	walk(steps);
	return ids;
}

/** Pure validator for declarative workflow steps and optional trigger `when` filter. */
export function validateWorkflowSteps(
	steps: WorkflowStep[],
	ctx: DefinitionContext,
	opts: {
		when?: Filter;
		primaryRecordType?: string;
		prefix?: string;
		readOnly?: boolean;
		fileInputNames?: ReadonlySet<string>;
		fileFieldNames?: ReadonlySet<string>;
	} = {},
): PathError[] {
	const errors: PathError[] = [];
	if (opts.when && opts.primaryRecordType) {
		const rt = ctx.recordType(opts.primaryRecordType);
		const table = rt ? ctx.table(rt.table) : undefined;
		if (table) errors.push(...validateFilter(opts.when, table.fields, { path: 'when' }));
	}
	const seenIds = new Set<string>();

	const walk = (list: WorkflowStep[], prefix: string, depth: number) => {
		if (depth > MAX_NESTING_DEPTH) {
			errors.push({ path: prefix, code: 'invalid', message: 'Workflow steps are nested too deeply (max 4 levels).' });
			return;
		}
		list.forEach((s, i) => {
			const at = `${prefix}.${i}`;
			if (
				opts.readOnly &&
				(s.step === 'createRecord' ||
					s.step === 'updateRecord' ||
					s.step === 'deleteRecord' ||
					s.step === 'sendNotification' ||
					s.step === 'respond')
			) {
				errors.push({
					path: `${at}.step`,
					code: 'invalid',
					message: `Mid-flow screen steps are read-only ('ai', 'findRecords', 'if') so Back/Next never creates duplicate writes. Put '${s.step}' in the action's top-level 'steps' to run on final Submit.`,
				});
				return;
			}
			if ('id' in s && s.id) {
				if (seenIds.has(s.id))
					errors.push({ path: `${at}.id`, code: 'duplicate', message: `Two steps use the id '${s.id}'.` });
				seenIds.add(s.id);
			}
			switch (s.step) {
				case 'createRecord':
				case 'updateRecord': {
					const rt = ctx.recordType(s.recordType);
					if (!rt) {
						errors.push({
							path: `${at}.recordType`,
							code: 'unknown_record_type',
							message: `There is no data type '${s.recordType}'.`,
						});
						break;
					}
					const table = ctx.table(rt.table);
					if (table) {
						const byName = new Map(table.fields.map((f) => [f.name, f]));
						for (const [k, val] of Object.entries(s.values)) {
							const f = byName.get(k);
							if (!f)
								errors.push({
									path: `${at}.values.${k}`,
									code: 'unknown_field',
									message: `'${rt.pluralLabel}' has no field '${k}'.`,
								});
							else if (f.computed || f.formula)
								errors.push({
									path: `${at}.values.${k}`,
									code: 'read_only',
									message: `'${f.label}' is calculated automatically and cannot be written.`,
								});
							errors.push(...validateStepValue(val, `${at}.values.${k}`));
						}
					}
					if (s.step === 'updateRecord' && s.recordId !== undefined)
						errors.push(...validateStepValue(s.recordId, `${at}.recordId`));
					break;
				}
				case 'deleteRecord': {
					const rt = ctx.recordType(s.recordType);
					if (!rt)
						errors.push({
							path: `${at}.recordType`,
							code: 'unknown_record_type',
							message: `There is no data type '${s.recordType}'.`,
						});
					if (s.recordId !== undefined) errors.push(...validateStepValue(s.recordId, `${at}.recordId`));
					break;
				}
				case 'findRecords': {
					const rt = ctx.recordType(s.recordType);
					if (!rt) {
						errors.push({
							path: `${at}.recordType`,
							code: 'unknown_record_type',
							message: `There is no data type '${s.recordType}'.`,
						});
						break;
					}
					const table = ctx.table(rt.table);
					if (table && s.filter) errors.push(...validateFilter(s.filter, table.fields, { path: `${at}.filter` }));
					break;
				}
				case 'ai': {
					errors.push(...validateStepValue(s.prompt, `${at}.prompt`));
					if (typeof s.prompt === 'string' && !s.prompt.trim()) {
						errors.push({
							path: `${at}.prompt`,
							code: 'required',
							message: `AI step '${s.id}' needs a non-empty text prompt.`,
						});
					} else if (
						s.prompt &&
						typeof s.prompt === 'object' &&
						!Array.isArray(s.prompt) &&
						'ref' in s.prompt &&
						typeof s.prompt.ref === 'string'
					) {
						const ref = s.prompt.ref;
						const isFileInput = ref.startsWith('input.') && opts.fileInputNames?.has(ref.slice('input.'.length));
						const isFileField = ref.startsWith('record.') && opts.fileFieldNames?.has(ref.slice('record.'.length));
						if (isFileInput || isFileField) {
							errors.push({
								path: `${at}.prompt`,
								code: 'invalid',
								message: `AI 'prompt' must be a text instruction (e.g. "Extract the receipt details."), not a file reference ('${ref}'). Pass file references in 'attachments' instead.`,
							});
						}
					}
					if (s.system !== undefined) errors.push(...validateStepValue(s.system, `${at}.system`));
					(s.attachments ?? []).forEach((att, ai) => {
						errors.push(...validateStepValue(att, `${at}.attachments.${ai}`));
					});
					for (const [k, spec] of Object.entries(s.output ?? {})) {
						if ((spec.type === 'select' || spec.type === 'multiSelect') && !spec.options?.length) {
							errors.push({
								path: `${at}.output.${k}.options`,
								code: 'required',
								message: `AI output field '${k}' needs its choices.`,
							});
						}
					}
					break;
				}
				case 'forEach': {
					errors.push(...validateStepValue(s.over, `${at}.over`));
					walk(s.steps, `${at}.steps`, depth + 1);
					break;
				}
				case 'if': {
					if (s.cel) {
						const r = check(s.cel, { record: 'dyn', item: 'dyn', input: 'dyn', steps: 'dyn', event: 'dyn' }, 'bool');
						if (!r.valid)
							errors.push({
								path: `${at}.cel`,
								code: 'invalid_expression',
								message: r.error?.message ?? 'Invalid condition.',
							});
					}
					walk(s.do, `${at}.do`, depth + 1);
					if (s.otherwise) walk(s.otherwise, `${at}.otherwise`, depth + 1);
					break;
				}
				case 'sendNotification': {
					errors.push(...validateStepValue(s.to, `${at}.to`));
					errors.push(...validateStepValue(s.title, `${at}.title`));
					if (s.body !== undefined) errors.push(...validateStepValue(s.body, `${at}.body`));
					if (s.path !== undefined) errors.push(...validateStepValue(s.path, `${at}.path`));
					break;
				}
				case 'respond': {
					errors.push(...validateStepValue(s.message, `${at}.message`));
					for (const [k, val] of Object.entries(s.data ?? {}))
						errors.push(...validateStepValue(val, `${at}.data.${k}`));
					break;
				}
			}
		});
	};
	walk(steps, opts.prefix ?? 'steps', 0);
	return errors;
}

/** Plain-language summary of declarative workflow steps for Makers, Explain, and 3D Inspect. */
export function describeWorkflowSteps(steps: WorkflowStep[], labelOf: (rt: string) => string = (r) => r): string[] {
	const out: string[] = [];
	for (const s of steps) {
		switch (s.step) {
			case 'updateRecord':
				out.push(`Update ${labelOf(s.recordType)} (${Object.keys(s.values).join(', ')})`);
				break;
			case 'createRecord':
				out.push(`Create ${labelOf(s.recordType)}`);
				break;
			case 'deleteRecord':
				out.push(`Delete ${labelOf(s.recordType)}`);
				break;
			case 'findRecords':
				out.push(`Find ${labelOf(s.recordType)}`);
				break;
			case 'ai': {
				const attCount = s.attachments?.length ?? 0;
				const fields = Object.keys(s.output ?? {});
				const suffix = attCount > 0 ? ` (${attCount} attachment${attCount === 1 ? '' : 's'})` : '';
				out.push(fields.length ? `Ask AI to extract ${fields.join(', ')}${suffix}` : `Ask AI${suffix}`);
				break;
			}
			case 'forEach':
				out.push(`For each item: ${describeWorkflowSteps(s.steps, labelOf).join(', ')}`);
				break;
			case 'if':
				out.push(`If condition matches: ${describeWorkflowSteps(s.do, labelOf).join(', ')}`);
				break;
			case 'sendNotification':
				out.push('Send a notification');
				break;
			case 'respond':
				out.push('Show confirmation message');
				break;
		}
	}
	return out;
}
