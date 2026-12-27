/**
 * Declarative Screen Flows & Universal Action Inputs (Phase 13):
 *
 * - Upgrades `ActionInput` to support all 18 Sharable `FIELD_TYPES` (including `reference` / `@member` pickers,
 *   `multiSelect`, `currency`, `percent`, `datetime`, `time`, `phone`, `richText`, `file`, and `json`), plus
 *   per-field `visibleWhen` / `requiredWhen` CEL expressions.
 * - Adds `FlowScreen` & `ScreenBranch` so any action button can guide a user through a multi-step wizard
 *   (form → form → form with conditional branching based on answers and/or the current record) before executing
 *   its governed declarative `steps` (or TypeScript source) through the One Data Plane.
 *
 * Pure, browser-safe routing (`resolveNextScreen`, `resolveScreenPath`) runs identically in the browser runtime
 * (`packages/runtime`) and server validation (`packages/core`).
 */
import { check, checkTemplate, evaluate, renderTemplate } from '@sharablework/expressions';
import { z } from 'zod';
import { ApiName, FieldConstraints, FieldType, MEMBER_TARGET, ReferenceSpec, Value } from './fields.ts';
import { Filter, matchesFilter } from './filter.ts';
import type { PathError } from './problem.ts';
import type { DefinitionContext } from './validate.ts';
import { collectWorkflowStepIds, validateWorkflowSteps, WorkflowStep } from './workflows.ts';

/** An input field asked by an action modal or Screen Flow step — supports all 18 Sharable field types. */
export const ActionInput = z.object({
	name: ApiName,
	label: z.string().min(1),
	type: FieldType,
	required: z.boolean().optional(),
	options: z.array(z.string()).optional(),
	/** Required when `type === 'reference'`: target table(s) (e.g. `['company']` or `['@member']`) and cardinality. */
	reference: ReferenceSpec.optional(),
	/** Optional constraints (currencyCode, scale, min, max, maxLength, accept, …). */
	constraints: FieldConstraints.optional(),
	/** Optional default value pre-filled when the screen opens. */
	default: Value.optional(),
	/** Optional CEL visibility condition evaluated over collected answers (`input.<name>`) and `record`. */
	visibleWhen: z.string().min(1).optional(),
	/** Optional CEL conditional-required expression evaluated over collected answers (`input.<name>`) and `record`. */
	requiredWhen: z.string().min(1).optional(),
	helpText: z.string().optional(),
});
export type ActionInput = z.infer<typeof ActionInput>;

/** Conditional transition from one Screen Flow screen to another (or `'submit'` to finish and run `steps`). */
export const ScreenBranch = z
	.object({
		/** Target screen `id`, or `'submit'` to complete the wizard and execute the action's steps. */
		to: z.string().min(1),
		/** Optional CEL expression evaluated over `{ ...values, input: values, record }`. */
		cel: z.string().min(1).optional(),
		/** Optional Filter AST evaluated over collected answers (`{ field: '<inputName>', op, value }`). */
		when: Filter.optional(),
	})
	.strict();
export type ScreenBranch = z.infer<typeof ScreenBranch>;

/** One screen in a multi-step Screen Flow wizard (form → form → form with conditional branching). */
export const FlowScreen = z
	.object({
		id: ApiName,
		title: z.string().min(1),
		description: z.string().optional(),
		/** Optional Liquid instruction banner shown at the top of this screen (e.g. `Approving {{ record.title }}`). */
		banner: z.string().optional(),
		/** Fields shown on this screen (all 18 Sharable field types supported). */
		inputs: z.array(ActionInput).default([]),
		/** Optional label for the primary Next / Submit button on this screen. */
		nextLabel: z.string().optional(),
		/**
		 * Optional read-only / AI server steps (`ai`, `findRecords`, `if`) executed when advancing past this screen,
		 * before showing the next screen. Outputs are available on subsequent screens via `{ ref: "steps.<id>.<field>" }`,
		 * `{{ steps.<id>.<field> }}` banners, and `steps.<id>.<field>` branch/visibility CEL conditions.
		 */
		steps: z.array(WorkflowStep).optional(),
		/** Conditional routing rules evaluated in order; first match wins. */
		branches: z.array(ScreenBranch).optional(),
		/** Default target screen `id` (or `'submit'`) when no branch matches. */
		next: z.string().min(1).optional(),
	})
	.strict();
export type FlowScreen = z.infer<typeof FlowScreen>;

/** Build the CEL evaluation variable bag for screen branching and field visibility conditions. */
function screenVars(
	values: Record<string, unknown>,
	record?: Record<string, unknown>,
	steps?: Record<string, unknown>,
): Record<string, unknown> {
	return {
		...values,
		input: values,
		record: record ?? {},
		steps: steps ?? {},
	};
}

/** Safely evaluate a CEL boolean condition on a Screen Flow (`visibleWhen`, `requiredWhen`, or `branch.cel`). */
export function evalScreenCondition(
	expr: string,
	values: Record<string, unknown>,
	record?: Record<string, unknown>,
	steps?: Record<string, unknown>,
): boolean {
	const r = evaluate(expr, screenVars(values, record, steps));
	return Boolean(r.ok && r.value);
}

/** Render a Screen Flow screen's optional Liquid `banner` over collected answers, record, and mid-flow step outputs. */
export function renderScreenBanner(
	template: string,
	values: Record<string, unknown>,
	record?: Record<string, unknown>,
	steps?: Record<string, unknown>,
): string {
	try {
		return renderTemplate(template, screenVars(values, record, steps));
	} catch {
		return template;
	}
}

/**
 * Determine the next screen `id` (or `'submit'`) from `currentId` given collected answers, optional record, and step outputs.
 * Pure & browser-safe — used identically by the runtime wizard UI and server-side input validation.
 */
export function resolveNextScreen(
	screens: FlowScreen[],
	currentId: string,
	values: Record<string, unknown>,
	record?: Record<string, unknown>,
	steps?: Record<string, unknown>,
): string {
	const idx = screens.findIndex((s) => s.id === currentId);
	if (idx < 0) return 'submit';
	const screen = screens[idx];
	for (const branch of screen.branches ?? []) {
		let matched = true;
		if (branch.when) matched = matched && matchesFilter(values, branch.when, {});
		if (matched && branch.cel) matched = evalScreenCondition(branch.cel, values, record, steps);
		if (matched) return branch.to;
	}
	if (screen.next) return screen.next;
	return idx + 1 < screens.length ? screens[idx + 1].id : 'submit';
}

/**
 * Walk the exact conditional path a user took through a Screen Flow from `screens[0]` to `'submit'` (cycle-guarded).
 * Returns the reached screens and all active inputs (respecting `visibleWhen`) so server-side validation checks
 * every submitted field without requiring inputs from untaken conditional branches.
 */
export function resolveScreenPath(
	screens: FlowScreen[],
	values: Record<string, unknown>,
	record?: Record<string, unknown>,
	steps?: Record<string, unknown>,
): { screens: FlowScreen[]; inputs: ActionInput[] } {
	if (!screens.length) return { screens: [], inputs: [] };
	const byId = new Map(screens.map((s) => [s.id, s]));
	const visited = new Set<string>();
	const reached: FlowScreen[] = [];
	const inputs: ActionInput[] = [];
	let currentId: string | undefined = screens[0].id;
	while (currentId && currentId !== 'submit' && !visited.has(currentId)) {
		const s = byId.get(currentId);
		if (!s) break;
		visited.add(currentId);
		reached.push(s);
		for (const inp of s.inputs) {
			if (inp.visibleWhen && !evalScreenCondition(inp.visibleWhen, values, record, steps)) continue;
			const effRequired = Boolean(
				inp.required || (inp.requiredWhen && evalScreenCondition(inp.requiredWhen, values, record, steps)),
			);
			inputs.push(effRequired !== Boolean(inp.required) ? { ...inp, required: effRequired } : inp);
		}
		currentId = resolveNextScreen(screens, currentId, values, record, steps);
	}
	return { screens: reached, inputs };
}

/** Validate a list of `ActionInput` definitions (all 18 field types, reference targets, choices, and CEL). */
export function validateActionInputs(
	inputs: ActionInput[],
	ctx: DefinitionContext,
	basePath: string,
	seenNames = new Set<string>(),
): PathError[] {
	const errors: PathError[] = [];
	const tables = new Set(ctx.tableNames());
	inputs.forEach((inp, i) => {
		const at = `${basePath}.${i}`;
		if (seenNames.has(inp.name)) {
			errors.push({ path: `${at}.name`, code: 'duplicate', message: `Two inputs are called '${inp.name}'.` });
		}
		seenNames.add(inp.name);
		if ((inp.type === 'select' || inp.type === 'multiSelect') && !inp.options?.length) {
			errors.push({ path: `${at}.options`, code: 'required', message: `'${inp.label}' needs its choices.` });
		}
		if (inp.type === 'reference') {
			if (!inp.reference?.targets.length) {
				errors.push({
					path: `${at}.reference`,
					code: 'required',
					message: `'${inp.label}' needs reference targets (a table name or '@member').`,
				});
			} else {
				for (const target of inp.reference.targets) {
					if (target !== MEMBER_TARGET && !tables.has(target) && !ctx.recordType(target)) {
						errors.push({
							path: `${at}.reference.targets`,
							code: 'unknown_table',
							message: `Unknown reference target '${target}' on input '${inp.label}'.`,
						});
					}
				}
			}
		}
		const celSchema = { input: 'dyn' as const, record: 'dyn' as const, steps: 'dyn' as const };
		if (inp.visibleWhen) {
			const c = check(inp.visibleWhen, celSchema, 'bool');
			if (!c.valid) {
				errors.push({
					path: `${at}.visibleWhen`,
					code: 'invalid_expression',
					message:
						(typeof c.error === 'string' ? c.error : c.error?.message) ??
						`Invalid visibleWhen expression on '${inp.label}'.`,
				});
			}
		}
		if (inp.requiredWhen) {
			const c = check(inp.requiredWhen, celSchema, 'bool');
			if (!c.valid) {
				errors.push({
					path: `${at}.requiredWhen`,
					code: 'invalid_expression',
					message:
						(typeof c.error === 'string' ? c.error : c.error?.message) ??
						`Invalid requiredWhen expression on '${inp.label}'.`,
				});
			}
		}
	});
	return errors;
}

/** Validate a multi-step Screen Flow (`FunctionDef.screens`). */
export function validateFlowScreens(
	screens: FlowScreen[],
	ctx: DefinitionContext,
	opts: {
		topLevelStepIds?: ReadonlySet<string>;
		primaryRecordType?: string;
		fileFieldNames?: ReadonlySet<string>;
	} = {},
): PathError[] {
	const errors: PathError[] = [];
	const screenIds = new Set<string>();
	const screenStepOwners = new Map<string, number>();
	const fileInputNames = new Set<string>();
	for (const [i, s] of screens.entries()) {
		if (screenIds.has(s.id)) {
			errors.push({ path: `screens.${i}.id`, code: 'duplicate', message: `Two screens are named '${s.id}'.` });
		}
		screenIds.add(s.id);
		for (const inp of s.inputs) {
			if (inp.type === 'file') fileInputNames.add(inp.name);
		}
		for (const stepId of collectWorkflowStepIds(s.steps)) {
			if (!screenStepOwners.has(stepId)) screenStepOwners.set(stepId, i);
		}
	}
	const inputNames = new Set<string>();
	screens.forEach((s, i) => {
		const at = `screens.${i}`;
		errors.push(...validateActionInputs(s.inputs, ctx, `${at}.inputs`, inputNames));
		s.inputs.forEach((inp, ii) => {
			if (
				inp.default &&
				typeof inp.default === 'object' &&
				!Array.isArray(inp.default) &&
				typeof (inp.default as { ref?: unknown }).ref === 'string' &&
				(inp.default as { ref: string }).ref.startsWith('steps.')
			) {
				const ref = (inp.default as { ref: string }).ref;
				const stepId = ref.slice('steps.'.length).split('.')[0];
				const owner = screenStepOwners.get(stepId);
				if (owner === undefined) {
					if (opts.topLevelStepIds?.has(stepId)) {
						errors.push({
							path: `${at}.inputs.${ii}.default`,
							code: 'invalid',
							message: `Screen '${s.title}' pre-fills '${inp.label}' from 'steps.${stepId}', but '${stepId}' is in the action's top-level 'steps' (which only run after final Submit). Move '${stepId}' into an earlier screen's 'steps' array so it runs when clicking Next.`,
						});
					} else {
						errors.push({
							path: `${at}.inputs.${ii}.default`,
							code: 'invalid',
							message: `Screen '${s.title}' references 'steps.${stepId}', which is not produced by any screen's mid-flow 'steps'.`,
						});
					}
				} else if (owner === i) {
					errors.push({
						path: `${at}.inputs.${ii}.default`,
						code: 'invalid',
						message: `Screen '${s.title}' pre-fills '${inp.label}' from 'steps.${stepId}', which runs when clicking Next on this same screen. Move '${stepId}' to the preceding screen's 'steps'.`,
					});
				}
			}
		});
		if (s.banner) {
			const tpl = checkTemplate(s.banner);
			if (!tpl.valid) {
				errors.push({
					path: `${at}.banner`,
					code: 'invalid_template',
					message: tpl.error ?? `Invalid banner template on screen '${s.title}'.`,
				});
			}
		}
		if (s.steps?.length) {
			errors.push(
				...validateWorkflowSteps(s.steps, ctx, {
					prefix: `${at}.steps`,
					readOnly: true,
					primaryRecordType: opts.primaryRecordType,
					fileInputNames,
					fileFieldNames: opts.fileFieldNames,
				}),
			);
		}
		const checkTarget = (target: string, path: string) => {
			if (target === 'submit') return;
			if (target === s.id) {
				errors.push({ path, code: 'cycle', message: `Screen '${s.title}' cannot branch to itself.` });
				return;
			}
			if (!screenIds.has(target)) {
				errors.push({ path, code: 'unknown_screen', message: `Unknown screen '${target}'.` });
			}
		};
		if (s.next) checkTarget(s.next, `${at}.next`);
		(s.branches ?? []).forEach((b, bi) => {
			const bat = `${at}.branches.${bi}`;
			checkTarget(b.to, `${bat}.to`);
			if (!b.when && !b.cel) {
				errors.push({
					path: bat,
					code: 'missing',
					message: `Branch to '${b.to}' needs a 'when' filter or 'cel' condition.`,
				});
			}
			if (b.cel) {
				const c = check(b.cel, { input: 'dyn', record: 'dyn', steps: 'dyn' }, 'bool');
				if (!c.valid) {
					errors.push({
						path: `${bat}.cel`,
						code: 'invalid_expression',
						message:
							(typeof c.error === 'string' ? c.error : c.error?.message) ??
							`Invalid branch condition on screen '${s.title}'.`,
					});
				}
			}
		});
	});
	return errors;
}
