import type { FunctionDef } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import {
	flattenActionWorkflow,
	isReadOnlyMidFlowStep,
	packActionWorkflow,
	type UnifiedWorkflowItem,
} from './WorkflowStepEditor.tsx';

const BASE_CAPABILITIES = { data: { expense: ['create' as const] } };

describe('Unified workflow spine (screens + automated steps)', () => {
	it('flattens and packs an action with no screens cleanly', () => {
		const fn: FunctionDef = {
			id: 'fn_1',
			name: 'simple_add_expense',
			label: 'Simple Add Expense',
			trigger: { kind: 'action', label: 'Simple Add Expense', bulk: false },
			capabilities: BASE_CAPABILITIES,
			steps: [{ step: 'createRecord', recordType: 'expense', values: { amount: 5 } }],
		};

		const items = flattenActionWorkflow(fn);
		expect(items).toHaveLength(1);
		expect(items[0].kind).toBe('step');

		const packed = packActionWorkflow(items, fn);
		expect(packed.screens).toBeNull();
		expect(packed.inputs).toBeNull();
		expect(packed.steps).toHaveLength(1);
		expect(packed.placementErrors.size).toBe(0);
	});

	it('interleaves multi-screen flows with mid-flow AI steps and round-trips without dropping screen.steps', () => {
		const scanReceipt: FunctionDef = {
			id: 'fn_2',
			name: 'scan_receipt',
			label: 'Scan Receipt',
			trigger: { kind: 'action', label: 'Scan Receipt', bulk: false },
			capabilities: { data: { expense: ['create'] }, ai: true },
			screens: [
				{
					id: 'take_photo',
					title: 'Step 1: Take Photo',
					description: 'Take a photo of your receipt.',
					nextLabel: 'Scan with AI',
					inputs: [{ name: 'receipt_photo', label: 'Receipt Photo', type: 'file', required: true }],
					steps: [
						{
							step: 'ai',
							id: 'ai_extract',
							prompt: 'Extract receipt fields.',
							attachments: [{ ref: 'input.receipt_photo' }],
							output: {
								amount: { type: 'number', required: true },
								merchant: { type: 'text', required: true },
							},
						},
					],
				},
				{
					id: 'review_details',
					title: 'Step 2: Review Details',
					inputs: [
						{
							name: 'amount',
							label: 'Amount',
							type: 'currency',
							required: true,
							default: { ref: 'steps.ai_extract.amount' } as never,
						},
						{
							name: 'merchant',
							label: 'Merchant',
							type: 'text',
							required: true,
							default: { ref: 'steps.ai_extract.merchant' } as never,
						},
					],
				},
			],
			steps: [
				{
					step: 'createRecord',
					recordType: 'expense',
					values: { amount: { ref: 'input.amount' }, merchant: { ref: 'input.merchant' } },
				},
			],
		};

		const items = flattenActionWorkflow(scanReceipt);
		expect(items.map((x) => (x.kind === 'screen' ? `screen:${x.screen.id}` : `step:${x.step.step}`))).toEqual([
			'screen:take_photo',
			'step:ai',
			'screen:review_details',
			'step:createRecord',
		]);

		const packed = packActionWorkflow(items, scanReceipt);
		expect(packed.placementErrors.size).toBe(0);
		expect(packed.inputs).toBeNull();
		expect(packed.screens).toHaveLength(2);
		expect(packed.screens?.[0].steps).toHaveLength(1);
		expect(packed.screens?.[0].steps?.[0].step).toBe('ai');
		expect(packed.screens?.[1].steps).toBeUndefined();
		expect(packed.steps).toHaveLength(1);
		expect(packed.steps[0].step).toBe('createRecord');
		expect(packed.allSteps).toHaveLength(2);
	});

	it('flags placement errors for steps before the first screen or write steps between two screens', () => {
		const fn: FunctionDef = {
			id: 'fn_3',
			name: 'test_action',
			label: 'Test',
			trigger: { kind: 'action', label: 'Test', bulk: false },
			capabilities: BASE_CAPABILITIES,
			steps: [{ step: 'respond', message: 'Done' }],
		};

		const items: UnifiedWorkflowItem[] = [
			{ step: { step: 'findRecords', id: 'f1', recordType: 'expense' }, kind: 'step' },
			{ kind: 'screen', screen: { id: 's1', title: 'Screen 1', inputs: [] } },
			{ kind: 'step', step: { step: 'createRecord', recordType: 'expense', values: { amount: 1 } } },
			{ kind: 'screen', screen: { id: 's2', title: 'Screen 2', inputs: [] } },
			{ kind: 'step', step: { step: 'respond', message: 'Done' } },
		];

		const packed = packActionWorkflow(items, fn);
		expect(packed.placementErrors.has(0)).toBe(true);
		expect(packed.placementErrors.has(2)).toBe(true);
		expect(packed.placementErrors.has(4)).toBe(false);
		expect(isReadOnlyMidFlowStep({ step: 'ai', id: 'a1', prompt: 'hi' })).toBe(true);
		expect(isReadOnlyMidFlowStep({ step: 'createRecord', recordType: 'expense', values: {} })).toBe(false);
	});
});
