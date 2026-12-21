/**
 * Record Lifecycles & Human-in-the-Loop Approvals (Phase 10c):
 *
 * A `LifecycleDef` turns a data type's `select` status field into a governed state machine:
 * - Enforces allowed `from → to` transitions inside the data plane (UI, Data API, MCP, and code alike).
 * - Enforces per-transition `roles`, `requireFields`, and CEL `when` conditions.
 * - Supports human-in-the-loop `approval` gates (strictly for customer record data, never for app publishing per §1.3 #3)
 *   so nobody can bypass an approval by patching the record directly.
 */
import { check } from '@sharablework/expressions';
import { z } from 'zod';
import { celSchemaFor } from './cel-values.ts';
import { type FieldDef, MEMBER_TARGET } from './fields.ts';
import type { PathError } from './problem.ts';

export const LifecycleApproval = z
	.object({
		/** App role name(s) eligible to approve/reject (e.g. ['manager', 'finance']). */
		roles: z.array(z.string().min(1)).optional(),
		/** Name of a single-cardinality `@member` reference field on this table holding the approver. */
		approverField: z.string().min(1).optional(),
		/** Optional state to move the record to if rejected (e.g. 'Rejected' or 'Changes Requested'). */
		onReject: z.string().min(1).optional(),
		/** Plain-language guidance shown to approvers. */
		instructions: z.string().max(400).optional(),
	})
	.strict();
export type LifecycleApproval = z.infer<typeof LifecycleApproval>;

export const LifecycleTransition = z
	.object({
		/** Allowed source state(s) (`'Draft'` or `['Draft', 'Rejected']`). */
		from: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
		/** Target state option value. */
		to: z.string().min(1),
		/** Plain-language label (e.g. "Submit for approval", "Approve"). */
		label: z.string().min(1).optional(),
		/** App role name(s) allowed to perform this transition directly (empty = anyone who can update). */
		roles: z.array(z.string().min(1)).optional(),
		/** Fields on this table that must be non-empty before entering `to`. */
		requireFields: z.array(z.string().min(1)).optional(),
		/** Optional CEL condition over the record that must evaluate to true. */
		when: z.string().min(1).optional(),
		/** Plain-language message shown when `when` fails. */
		message: z.string().min(1).optional(),
		/** When set, entering `to` requires an approved record approval request rather than a direct write. */
		approval: LifecycleApproval.optional(),
	})
	.strict();
export type LifecycleTransition = z.infer<typeof LifecycleTransition>;

export const LifecycleDef = z
	.object({
		/** Name of the `select` field holding the state (e.g. `status` or `stage`). */
		field: z.string().min(1),
		/** Required starting state for newly created records. */
		initial: z.string().min(1).optional(),
		/** Terminal states from which no further transitions are allowed. */
		terminal: z.array(z.string().min(1)).optional(),
		/** Allowed transitions between states. */
		transitions: z.array(LifecycleTransition).min(1),
	})
	.strict();
export type LifecycleDef = z.infer<typeof LifecycleDef>;

export function fromStates(t: Pick<LifecycleTransition, 'from'>): string[] {
	return Array.isArray(t.from) ? t.from : [t.from];
}

/** Find the transition matching `from → to`, if allowed by the lifecycle. */
export function findTransition(lifecycle: LifecycleDef, from: string, to: string): LifecycleTransition | undefined {
	if (lifecycle.terminal?.includes(from)) return undefined;
	return lifecycle.transitions.find((t) => t.to === to && fromStates(t).includes(from));
}

/** All transitions allowed out of `from`. */
export function allowedTransitionsFrom(lifecycle: LifecycleDef, from: string): LifecycleTransition[] {
	if (lifecycle.terminal?.includes(from)) return [];
	return lifecycle.transitions.filter((t) => fromStates(t).includes(from));
}

/** Pure validation for a RecordType's `lifecycle` against its underlying table fields. */
export function validateLifecycle(lifecycle: LifecycleDef, fields: FieldDef[]): PathError[] {
	const errors: PathError[] = [];
	const byName = new Map(fields.map((f) => [f.name, f]));
	const stateField = byName.get(lifecycle.field);
	if (!stateField) {
		return [
			{
				path: 'lifecycle.field',
				code: 'unknown_field',
				message: `Lifecycle field '${lifecycle.field}' does not exist on this table.`,
			},
		];
	}
	if (stateField.type !== 'select') {
		return [
			{
				path: 'lifecycle.field',
				code: 'invalid',
				message: `Lifecycle field '${stateField.label}' must be a Choice (select) field.`,
			},
		];
	}
	const optionSet = new Set((stateField.options ?? []).map((o) => o.value));
	const checkState = (val: string, path: string) => {
		if (optionSet.size > 0 && !optionSet.has(val)) {
			errors.push({
				path,
				code: 'unknown_option',
				message: `'${val}' is not one of the choices on '${stateField.label}'.`,
			});
		}
	};
	if (lifecycle.initial) checkState(lifecycle.initial, 'lifecycle.initial');
	lifecycle.terminal?.forEach((s, i) => {
		checkState(s, `lifecycle.terminal.${i}`);
	});

	const schema = celSchemaFor(fields);
	const seenPairs = new Set<string>();
	lifecycle.transitions.forEach((t, i) => {
		const at = `lifecycle.transitions.${i}`;
		checkState(t.to, `${at}.to`);
		for (const f of fromStates(t)) {
			checkState(f, `${at}.from`);
			if (f === t.to) {
				errors.push({ path: at, code: 'invalid', message: `Transition '${f} → ${t.to}' cannot point to itself.` });
			}
			const key = `${f}\0${t.to}`;
			if (seenPairs.has(key)) {
				errors.push({ path: at, code: 'duplicate', message: `Transition '${f} → ${t.to}' is defined twice.` });
			}
			seenPairs.add(key);
		}
		t.requireFields?.forEach((rf, j) => {
			if (!byName.has(rf)) {
				errors.push({
					path: `${at}.requireFields.${j}`,
					code: 'unknown_field',
					message: `Unknown required field '${rf}'.`,
				});
			}
		});
		if (t.when) {
			const r = check(t.when, schema, 'bool');
			if (!r.valid) {
				errors.push({
					path: `${at}.when`,
					code: 'invalid_expression',
					message: r.error?.message ?? 'Invalid transition condition.',
				});
			}
		}
		if (t.approval) {
			if (t.approval.onReject) checkState(t.approval.onReject, `${at}.approval.onReject`);
			if (t.approval.approverField) {
				const af = byName.get(t.approval.approverField);
				if (!af) {
					errors.push({
						path: `${at}.approval.approverField`,
						code: 'unknown_field',
						message: `Unknown approver field '${t.approval.approverField}'.`,
					});
				} else if (
					af.type !== 'reference' ||
					af.reference?.cardinality !== 'one' ||
					!af.reference.targets.includes(MEMBER_TARGET)
				) {
					errors.push({
						path: `${at}.approval.approverField`,
						code: 'invalid',
						message: `'${af.label}' must be a single person (@member) link field to name an approver.`,
					});
				}
			}
		}
	});
	return errors;
}

/** Plain-language summary of lifecycle transitions for Makers, Explain, and 3D Inspect. */
export function describeLifecycle(lifecycle: LifecycleDef): string[] {
	return lifecycle.transitions.map((t) => {
		const from = fromStates(t).join(' / ');
		const approval = t.approval ? ' (requires approval)' : '';
		return `${from} → ${t.to}${approval}`;
	});
}
