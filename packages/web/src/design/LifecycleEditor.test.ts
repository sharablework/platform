import {
	DEFAULT_CLASSIFICATION,
	describeLifecycle,
	type LifecycleDef,
	MEMBER_TARGET,
	type ResolvedField,
	type SelectOption,
} from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import {
	buildLinearPipeline,
	pickNextTransition,
	toLifecycleDef,
	toLifecycleDraft,
	validateLifecycleDraft,
} from './LifecycleEditor.tsx';

const statusOptions: SelectOption[] = [
	{ value: 'Draft', label: 'Draft', color: 'gray' },
	{ value: 'Review', label: 'In Review', color: 'blue' },
	{ value: 'Approved', label: 'Approved', color: 'teal' },
	{ value: 'Rejected', label: 'Rejected', color: 'red' },
];

const baseField = {
	constraints: {},
	allowCustom: false,
	required: false,
	createable: true,
	updateable: true,
	readOnly: false,
	computed: false,
	volatile: false,
	capabilities: { filter: [], sort: true, search: false, aggregate: false },
	classification: DEFAULT_CLASSIFICATION,
};

const fields: ResolvedField[] = [
	{
		...baseField,
		id: 'fld_status1',
		name: 'status',
		label: 'Status',
		type: 'select',
		options: statusOptions,
	},
	{
		...baseField,
		id: 'fld_amount1',
		name: 'amount',
		label: 'Amount',
		type: 'currency',
	},
	{
		...baseField,
		id: 'fld_approver1',
		name: 'approver',
		label: 'Approver',
		type: 'reference',
		reference: { targets: [MEMBER_TARGET], cardinality: 'one' },
	},
];

describe('LifecycleEditor helpers', () => {
	it('builds a valid linear pipeline preset in one click', () => {
		const draft = buildLinearPipeline('status', statusOptions);
		expect(draft.field).toBe('status');
		expect(draft.initial).toBe('Draft');
		expect(draft.terminal).toEqual(['Rejected']);
		expect(draft.transitions.map((t) => [t.from, t.to])).toEqual([
			[['Draft'], 'Review'],
			[['Review'], 'Approved'],
			[['Approved'], 'Rejected'],
		]);
		expect(validateLifecycleDraft(draft, fields)).toEqual([]);
		expect(describeLifecycle(toLifecycleDef(draft))).toEqual([
			'Draft → Review',
			'Review → Approved',
			'Approved → Rejected',
		]);
	});

	it('round-trips multi-source transitions, approvals, and existing CEL conditions cleanly', () => {
		const input: LifecycleDef = {
			field: 'status',
			initial: 'Draft',
			terminal: ['Approved'],
			transitions: [
				{
					from: ['Draft', 'Rejected'],
					to: 'Review',
					label: 'Submit for review',
					roles: ['member'],
					requireFields: ['amount'],
					when: 'amount > 0',
					message: 'Amount must be positive.',
				},
				{
					from: 'Review',
					to: 'Approved',
					label: 'Approve',
					approval: {
						roles: ['manager'],
						approverField: 'approver',
						onReject: 'Rejected',
						instructions: 'Verify budget before approving.',
					},
				},
			],
		};
		const draft = toLifecycleDraft(input);
		expect(validateLifecycleDraft(draft, fields)).toEqual([]);
		const serialized = toLifecycleDef(draft);
		expect(serialized).toEqual(input);
		expect(describeLifecycle(serialized)).toEqual([
			'Draft / Rejected → Review',
			'Review → Approved (requires approval)',
		]);
	});

	it('picks the next unused transition pair and validates self-loops and duplicates', () => {
		const draft = buildLinearPipeline('status', statusOptions.slice(0, 3));
		const extra = pickNextTransition(statusOptions.slice(0, 3), draft.transitions);
		expect(extra.from.length).toBe(1);
		expect(extra.to).toBeTruthy();
		expect(extra.from[0]).not.toBe(extra.to);
		expect(validateLifecycleDraft({ ...draft, transitions: [...draft.transitions, extra] }, fields)).toEqual([]);

		// Duplicate transition triggers validation error
		const dup = { ...draft, transitions: [...draft.transitions, { ...draft.transitions[0], id: 'dup' }] };
		expect(validateLifecycleDraft(dup, fields).some((m) => m.includes('defined twice'))).toBe(true);

		// Self-loop transition triggers validation error
		const selfLoop = {
			...draft,
			transitions: [{ ...draft.transitions[0], from: ['Draft'], to: 'Draft' }],
		};
		expect(validateLifecycleDraft(selfLoop, fields).some((m) => m.includes('cannot point to itself'))).toBe(true);
	});
});
