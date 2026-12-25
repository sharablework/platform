import { describe, expect, it } from 'vitest';
import { crmFixture, emptyApp } from './fixtures.ts';
import {
	aiOutputToJsonSchema,
	type DefinitionContext,
	deriveWorkflowCapabilities,
	describeWorkflowSteps,
	type FunctionDef,
	fromPackage,
	toPackage,
	validateFunction,
	type WorkflowStep,
	workflowNeedsAi,
} from './index.ts';

const fx = crmFixture();
const ctx: DefinitionContext = {
	table: (n) => (n === 'deal' ? fx.deal : n === 'company' ? fx.company : undefined),
	recordType: (n) => (n === 'deal' ? fx.recordTypes.deal : n === 'company' ? fx.recordTypes.company : undefined),
	view: () => undefined,
	tableNames: () => ['company', 'contact', 'deal'],
};

describe('declarative workflows and actions', () => {
	const steps: WorkflowStep[] = [
		{
			step: 'updateRecord',
			recordType: 'deal',
			values: { stage: 'Won', close_date: { context: 'today' } },
		},
		{
			step: 'createRecord',
			id: 'co',
			recordType: 'company',
			values: { name: { template: 'Account for {{ record.title }}' } },
		},
		{
			step: 'sendNotification',
			to: { context: 'currentUser' },
			title: { template: 'Closed {{ record.title }}' },
		},
		{
			step: 'respond',
			message: { template: 'Marked {{ record.title }} as Won.' },
		},
	];

	it('derives data capabilities automatically from steps', () => {
		const caps = deriveWorkflowCapabilities(steps, ['deal']);
		expect(caps.deal?.sort()).toEqual(['read', 'update']);
		expect(caps.company?.sort()).toEqual(['create']);
	});

	it('validates clean declarative workflows and rejects invalid fields, formulas, or both source+steps', () => {
		const fn: FunctionDef = {
			id: 'fn_1',
			name: 'mark_won',
			label: 'Mark won',
			trigger: { kind: 'action', label: 'Mark won', recordType: 'deal' },
			capabilities: { data: deriveWorkflowCapabilities(steps, ['deal']) },
			when: { field: 'stage', op: 'neq', value: 'Won' },
			steps,
		};
		expect(validateFunction(fn, ctx)).toEqual([]);

		// Rejects unknown fields and calculated fields
		const badField = validateFunction(
			{
				...fn,
				steps: [{ step: 'updateRecord', recordType: 'deal', values: { nonexistent: 'x', net_amount: 10 } }],
			},
			ctx,
		);
		expect(badField.map((e) => e.code).sort()).toEqual(['read_only', 'unknown_field']);

		// Rejects specifying both source and steps
		const both = validateFunction({ ...fn, source: 'export default defineFunction({ run: async () => {} });' }, ctx);
		expect(both.some((e) => e.code === 'invalid')).toBe(true);

		// Rejects invalid Liquid template syntax
		const badTemplate = validateFunction(
			{
				...fn,
				steps: [{ step: 'respond', message: { template: '{{ unclosed' } }],
			},
			ctx,
		);
		expect(badTemplate.some((e) => e.code === 'invalid_template')).toBe(true);
	});

	it('describes steps in plain words and round-trips cleanly in app package YAML with no .ts file', () => {
		expect(describeWorkflowSteps(steps)).toEqual([
			'Update deal (stage, close_date)',
			'Create company',
			'Send a notification',
			'Show confirmation message',
		]);

		const fn: FunctionDef = {
			id: 'fn_1',
			name: 'mark_won',
			label: 'Mark won',
			trigger: { kind: 'action', label: 'Mark won', recordType: 'deal' },
			capabilities: { data: deriveWorkflowCapabilities(steps, ['deal']) },
			steps,
		};
		const files = toPackage({
			app: emptyApp({ slug: 'crm', name: 'CRM', owner: 'mem_1' }),
			local: [{ kind: 'function', name: 'mark_won', definition: fn as unknown as Record<string, unknown> }],
			shared: [],
			lock: {},
		});
		expect(files['functions/mark-won.yaml']).toBeDefined();
		expect(files['functions/mark-won.ts']).toBeUndefined();
		const parsed = fromPackage(files);
		expect(parsed.errors).toEqual([]);
		const roundTripped = parsed.local.find((d) => d.kind === 'function' && d.name === 'mark_won');
		expect((roundTripped?.definition as { steps?: unknown[] } | undefined)?.steps).toHaveLength(4);
	});

	it('validates, describes, and compiles schemas for declarative step: ai', () => {
		const aiSteps: WorkflowStep[] = [
			{
				step: 'ai',
				id: 'extract',
				prompt: 'Extract vendor, total, date and category from this receipt.',
				attachments: [{ ref: 'record.receipt' }],
				output: {
					vendor: { type: 'text', description: 'Merchant name' },
					total: { type: 'number', description: 'Total amount' },
					date: { type: 'date' },
					category: { type: 'select', options: ['Meals', 'Travel', 'Supplies'] },
					tags: { type: 'multiSelect', options: ['reimbursable', 'client'], required: false },
				},
			},
			{
				step: 'updateRecord',
				recordType: 'deal',
				values: { title: { ref: 'steps.extract.vendor' } },
			},
		];

		expect(workflowNeedsAi(steps)).toBe(false);
		expect(workflowNeedsAi(aiSteps)).toBe(true);
		expect(
			workflowNeedsAi([
				{
					step: 'if',
					cel: 'true',
					do: [{ step: 'ai', id: 'solve', prompt: 'Solve' }],
				},
			]),
		).toBe(true);

		const schema = aiOutputToJsonSchema(
			(aiSteps[0] as Extract<WorkflowStep, { step: 'ai' }>).output as NonNullable<
				Extract<WorkflowStep, { step: 'ai' }>['output']
			>,
		);
		expect(schema).toEqual({
			type: 'object',
			properties: {
				vendor: { type: 'string', description: 'Merchant name' },
				total: { type: 'number', description: 'Total amount' },
				date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
				category: { type: 'string', enum: ['Meals', 'Travel', 'Supplies'] },
				tags: { type: 'array', items: { type: 'string', enum: ['reimbursable', 'client'] } },
			},
			required: ['vendor', 'total', 'date', 'category'],
			additionalProperties: false,
		});

		expect(describeWorkflowSteps(aiSteps)).toEqual([
			'Ask AI to extract vendor, total, date, category, tags (1 attachment)',
			'Update deal (title)',
		]);

		const fn: FunctionDef = {
			id: 'fn_ai',
			name: 'extract_receipt',
			label: 'Extract receipt',
			trigger: { kind: 'action', label: 'Extract', recordType: 'deal' },
			capabilities: { data: deriveWorkflowCapabilities(aiSteps, ['deal']), ai: true },
			steps: aiSteps,
		};
		expect(validateFunction(fn, ctx)).toEqual([]);

		const missingChoices = validateFunction(
			{
				...fn,
				steps: [
					{
						step: 'ai',
						id: 'bad',
						prompt: 'Classify',
						output: { bucket: { type: 'select' } },
					},
				],
			},
			ctx,
		);
		expect(missingChoices.some((e) => e.path.endsWith('output.bucket.options') && e.code === 'required')).toBe(true);
	});

	it('validates mobile camera capture constraint on file fields', async () => {
		const { FieldConstraints } = await import('./fields.ts');
		expect(FieldConstraints.parse({ accept: ['image/*'], capture: 'environment', maxSize: 5_000_000 })).toEqual({
			accept: ['image/*'],
			capture: 'environment',
			maxSize: 5_000_000,
		});
		expect(FieldConstraints.parse({ capture: 'user' })).toEqual({ capture: 'user' });
		expect(() => FieldConstraints.parse({ capture: 'rear' })).toThrow();
	});

	it('validates mid-flow Screen Flow read-only steps and rejects writes inside screen.steps', () => {
		const validFlow: FunctionDef = {
			id: 'fn_scan',
			name: 'scan_receipt',
			label: 'Scan Receipt',
			trigger: { kind: 'action', label: 'Scan Receipt' },
			capabilities: { data: { deal: ['create'] }, ai: true },
			screens: [
				{
					id: 'take_photo',
					title: 'Take Photo',
					inputs: [{ name: 'photo', label: 'Photo', type: 'file', required: true }],
					steps: [
						{
							step: 'ai',
							id: 'ai_scan',
							prompt: 'Extract receipt details',
							attachments: [{ ref: 'input.photo' }],
							output: { amount: { type: 'number', required: true }, vendor: { type: 'text' } },
						},
					],
					next: 'review',
				},
				{
					id: 'review',
					title: 'Review Details',
					banner: 'Extracted from {{ steps.ai_scan.vendor }}',
					inputs: [
						{ name: 'title', label: 'Title', type: 'text', default: { ref: 'steps.ai_scan.vendor' }, required: true },
						{ name: 'amount', label: 'Amount', type: 'currency', default: { ref: 'steps.ai_scan.amount' } },
					],
					next: 'submit',
				},
			],
			steps: [
				{
					step: 'createRecord',
					recordType: 'deal',
					values: { title: { ref: 'input.title' }, amount: { ref: 'input.amount' } },
				},
			],
		};
		expect(validateFunction(validFlow, ctx)).toEqual([]);

		// Mid-flow screen steps must be read-only (no createRecord / updateRecord / deleteRecord / sendNotification).
		const writeInScreen: FunctionDef = {
			...validFlow,
			screens: [
				{
					id: 'take_photo',
					title: 'Take Photo',
					inputs: [{ name: 'photo', label: 'Photo', type: 'file' }],
					steps: [{ step: 'createRecord', recordType: 'deal', values: { title: 'Oops' } }],
					next: 'submit',
				},
			],
		};
		const writeErrors = validateFunction(writeInScreen, ctx);
		expect(writeErrors.some((e) => e.path === 'screens.0.steps.0.step' && /read-only/i.test(e.message))).toBe(true);
	});
});
