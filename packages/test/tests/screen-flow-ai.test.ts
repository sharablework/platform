// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Wave 2 end-to-end tests:
 * - Standalone actions (no `recordType`) mounted in BOTH `ListViewDef.headerActions` and Page `actions` blocks.
 * - Multi-step Screen Flows with mid-flow read-only / AI `screen.steps` executed via `POST /_actions/:name/_screen`:
 *   1. Upload a receipt photo via `/_files`.
 *   2. Advance Screen 1 (`take_photo`) → runs multimodal `step: "ai"` with `{ ref: "input.receipt_photo" }` attachment
 *      and returns structured `{ steps: { ai_scan: { amount, merchant, category, description } } }` with ZERO writes.
 *   3. Submit final Screen 2 (`review_details`) with user-reviewed/edited values → creates the Expense record with the
 *      reviewed values and receipt photo attached.
 */
import type { ModelRequest, ModelsPort } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

// Minimal valid PNG bytes (passes image inspection + vision MIME allowlist).
const RECEIPT_PNG = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('list headerActions and mid-flow AI Screen Flows (Wave 2)', () => {
	let env: TestEnv;
	let maker: Client;
	let wsSlug: string;
	const seenModelRequests: ModelRequest[] = [];

	beforeAll(async () => {
		const fakeModels: ModelsPort = {
			defaultModel: 'test-vision',
			converse: async () => ({
				content: [],
				stopReason: 'end_turn',
				model: 'test-vision',
				usage: { inputTokens: 0, outputTokens: 0 },
			}),
			generate: async (req) => {
				seenModelRequests.push(req);
				const extracted = {
					amount: 14.25,
					merchant: 'Campus Cafe',
					description: 'Iced latte and bagel',
					category: 'Food & Dining',
				};
				return {
					text: JSON.stringify(extracted),
					object: extracted,
					model: 'test-vision',
					usage: { inputTokens: 320, outputTokens: 64 },
				};
			},
		};

		env = await startTestEnv({ host: { models: fakeModels } });
		maker = await signUp(env, 'student-budget@example.com', 'Sam Student');
		wsSlug = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	});

	afterAll(async () => {
		await env?.stop();
	});

	it('scans a receipt photo mid-flow via /_screen, pre-fills review, and creates the record on final submit', async () => {
		// 1. Create Expense table + Student Budgeting app.
		const tbl = await maker.request('PUT', `/api/admin/v1/w/${wsSlug}/tables/expense`, {
			label: 'Expense',
			pluralLabel: 'Expenses',
			fields: [
				{ name: 'description', label: 'Description', type: 'text', required: true },
				{ name: 'merchant', label: 'Merchant', type: 'text' },
				{ name: 'amount', label: 'Amount', type: 'currency', required: true },
				{
					name: 'category',
					label: 'Category',
					type: 'select',
					options: ['Food & Dining', 'Books & Supplies', 'Other'],
					required: true,
				},
				{
					name: 'receipt_photo',
					label: 'Receipt Photo',
					type: 'file',
					constraints: { accept: ['image/*'], capture: 'environment' },
				},
			],
		});
		expect(tbl.status).toBe(201);

		const appRes = await maker.request('PUT', `/api/admin/v1/w/${wsSlug}/apps/budget-app`, {
			name: 'Student Budgeting',
			assets: ['table:expense', 'recordType:expense', 'view:expense_list', 'view:expense_detail', 'view:expense_form'],
			navigation: [{ kind: 'view', view: 'expense_list', label: 'Expenses', icon: 'receipt' }],
		});
		expect(appRes.status).toBe(201);

		// 2. Create a standalone photo-first Screen Flow action (no recordType) with mid-flow AI extraction on Screen 1.
		const actionRes = await maker.request('PUT', `/api/admin/v1/w/${wsSlug}/functions/scan_receipt`, {
			label: 'Scan Receipt',
			trigger: { kind: 'action', label: 'Scan Receipt' },
			capabilities: { data: { expense: ['create'] }, ai: true },
			runAs: 'invoker',
			screens: [
				{
					id: 'take_photo',
					title: 'Take Photo',
					inputs: [
						{
							name: 'receipt_photo',
							label: 'Receipt Photo',
							type: 'file',
							required: true,
							constraints: { accept: ['image/*'], capture: 'environment' },
						},
					],
					nextLabel: 'Scan with AI',
					steps: [
						{
							step: 'ai',
							id: 'ai_scan',
							prompt: 'Extract merchant, description, amount, and category from this receipt.',
							attachments: [{ ref: 'input.receipt_photo' }],
							output: {
								amount: { type: 'number', required: true },
								merchant: { type: 'text', required: true },
								description: { type: 'text', required: true },
								category: { type: 'select', options: ['Food & Dining', 'Books & Supplies', 'Other'], required: true },
							},
						},
					],
					next: 'review_details',
				},
				{
					id: 'review_details',
					title: 'Review Details',
					banner: 'Extracted from {{ steps.ai_scan.merchant }}',
					inputs: [
						{
							name: 'amount',
							label: 'Amount',
							type: 'currency',
							default: { ref: 'steps.ai_scan.amount' },
							required: true,
						},
						{ name: 'merchant', label: 'Merchant', type: 'text', default: { ref: 'steps.ai_scan.merchant' } },
						{
							name: 'description',
							label: 'Description',
							type: 'text',
							default: { ref: 'steps.ai_scan.description' },
							required: true,
						},
						{
							name: 'category',
							label: 'Category',
							type: 'select',
							options: ['Food & Dining', 'Books & Supplies', 'Other'],
							default: { ref: 'steps.ai_scan.category' },
							required: true,
						},
					],
					nextLabel: 'Save Expense',
					next: 'submit',
				},
			],
			steps: [
				{
					step: 'createRecord',
					recordType: 'expense',
					values: {
						receipt_photo: { ref: 'input.receipt_photo' },
						amount: { ref: 'input.amount' },
						merchant: { ref: 'input.merchant' },
						description: { ref: 'input.description' },
						category: { ref: 'input.category' },
					},
				},
				{ step: 'respond', message: { template: 'Saved {{ input.merchant }} ({{ input.amount | currency }})' } },
			],
		});
		expect(actionRes.status).toBe(201);

		// Attach scan_receipt to BOTH the list toolbar (`headerActions`) and a dashboard page (`actions` block).
		const listRes = await maker.request('PUT', `/api/admin/v1/w/${wsSlug}/views/expense_list`, {
			headerActions: [{ action: 'scan_receipt', label: 'Scan Receipt', variant: 'primary' }],
		});
		expect(listRes.status).toBe(200);
		expect(listRes.body.definition.headerActions).toEqual([
			{ action: 'scan_receipt', label: 'Scan Receipt', variant: 'primary' },
		]);

		const pageRes = await maker.request('PUT', `/api/admin/v1/w/${wsSlug}/pages/budget_home`, {
			label: 'Budget Home',
			path: '/budget-home',
			kind: 'dashboard',
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'actions',
									items: [
										{
											label: 'Scan Receipt',
											variant: 'primary',
											target: { kind: 'action', action: 'scan_receipt' },
										},
									],
								},
							},
						],
					},
				],
			},
		});
		expect(pageRes.status).toBe(201);

		const updateApp = await maker.request('PUT', `/api/admin/v1/w/${wsSlug}/apps/budget-app`, {
			assets: [
				'table:expense',
				'recordType:expense',
				'view:expense_list',
				'view:expense_detail',
				'view:expense_form',
				'function:scan_receipt',
				'page:budget_home',
			],
			home: 'budget_home',
			navigation: [
				{ kind: 'page', page: 'budget_home', label: 'Home', icon: 'dashboard' },
				{ kind: 'view', view: 'expense_list', label: 'Expenses', icon: 'receipt' },
			],
		});
		expect(updateApp.status).toBe(200);

		// 3. Upload a receipt photo to the draft preview app's governed file endpoint.
		const form = new FormData();
		form.append('file', new Blob([RECEIPT_PNG], { type: 'image/png' }), 'receipt.png');
		const uploadRes = await env.server.app.request(`/api/w/${wsSlug}/apps/budget-app/preview/v1/_files`, {
			method: 'POST',
			headers: { authorization: `Bearer ${maker.token}` },
			body: form,
		});
		expect(uploadRes.status).toBe(201);
		const uploadedFile = (await uploadRes.json()) as { id: string; name: string; size: number; mime: string };
		expect(uploadedFile.id).toMatch(/^fil_/);

		// 4. Advance Screen 1 (`take_photo`): runs mid-flow AI vision extraction with ZERO records written.
		const screenRes = await maker.request(
			'POST',
			`/api/w/${wsSlug}/apps/budget-app/preview/v1/_actions/scan_receipt/_screen`,
			{
				screenId: 'take_photo',
				input: { receipt_photo: uploadedFile },
			},
		);
		expect(screenRes.status).toBe(200);
		expect(screenRes.body.steps.ai_scan).toMatchObject({
			amount: 14.25,
			merchant: 'Campus Cafe',
			description: 'Iced latte and bagel',
			category: 'Food & Dining',
		});
		// Verify multimodal PNG bytes were actually passed to the model!
		expect(seenModelRequests).toHaveLength(1);
		expect(Array.isArray(seenModelRequests[0]?.messages[0]?.content)).toBe(true);
		const parts = seenModelRequests[0]?.messages[0]?.content as Array<{ type: string; mime?: string }>;
		expect(parts[0]).toMatchObject({ type: 'image', mime: 'image/png' });

		// Verify NO expense record was created during the mid-flow preview step.
		const beforeSubmit = await maker.request('GET', `/api/w/${wsSlug}/apps/budget-app/preview/v1/expense`);
		expect(beforeSubmit.body.items).toHaveLength(0);

		// 5. Final submit after the user tweaks the extracted amount from $14.25 to $15.00.
		const submitRes = await maker.request('POST', `/api/w/${wsSlug}/apps/budget-app/preview/v1/_actions/scan_receipt`, {
			input: {
				receipt_photo: uploadedFile,
				amount: 15,
				merchant: 'Campus Cafe',
				description: 'Iced latte and bagel (+ tip)',
				category: 'Food & Dining',
			},
			steps: screenRes.body.steps,
		});
		expect(submitRes.status).toBe(200);
		expect(submitRes.body.status).toBe('succeeded');

		// Verify the created record holds the user-reviewed values AND the receipt photo!
		const afterSubmit = await maker.request('GET', `/api/w/${wsSlug}/apps/budget-app/preview/v1/expense`);
		expect(afterSubmit.body.items).toHaveLength(1);
		expect(afterSubmit.body.items[0]).toMatchObject({
			amount: 15,
			merchant: 'Campus Cafe',
			description: 'Iced latte and bagel (+ tip)',
			category: 'Food & Dining',
			receipt_photo: expect.objectContaining({ id: uploadedFile.id }),
		});

		// 6. Floor 2 Machine Inspect wires the dashboard action button to `scan_receipt` and exposes the mid-flow AI step.
		const machine = (await maker.request('GET', `/api/admin/v1/w/${wsSlug}/apps/budget-app/machine`)).body;
		expect(machine.wires).toContainEqual({ from: 'page:budget_home', to: 'function:scan_receipt' });
		const scanBlock = machine.layers
			.flatMap((l: { blocks: any[] }) => l.blocks)
			.find((b: { ref: string }) => b.ref === 'function:scan_receipt');
		expect(scanBlock.sub).toContain('1 mid-flow, 2 on submit');
		expect(scanBlock.summary.some((s: { label: string }) => s.label === 'After Screen 1')).toBe(true);

		// 7. Deleting an action still referenced by a page is rejected; deleting an unreferenced orphan succeeds and cleans app.assets.
		const blockedDelete = await maker.request(
			'DELETE',
			`/api/admin/v1/w/${wsSlug}/apps/budget-app/functions/scan_receipt`,
		);
		expect(blockedDelete.status).toBe(422);
		expect(JSON.stringify(blockedDelete.body)).toContain('budget_home');

		const createOrphan = await maker.request('PUT', `/api/admin/v1/w/${wsSlug}/functions/stale_after_save`, {
			name: 'stale_after_save',
			label: 'Stale after-save workflow',
			trigger: { kind: 'event', events: ['record.created'], recordTypes: ['expense'] },
			capabilities: { data: { expense: ['read'] } },
			steps: [{ step: 'respond', message: 'stale' }],
		});
		expect(createOrphan.status).toBe(201);
		const attachOrphan = await maker.request('PUT', `/api/admin/v1/w/${wsSlug}/apps/budget-app`, {
			assets: [...updateApp.body.definition.assets, 'function:stale_after_save'],
		});
		expect(attachOrphan.status).toBe(200);

		const delOrphan = await maker.request(
			'DELETE',
			`/api/admin/v1/w/${wsSlug}/apps/budget-app/functions/stale_after_save`,
		);
		expect(delOrphan.status).toBe(200);
		expect(delOrphan.body).toEqual({ function: 'stale_after_save', archived: true });

		const afterDeleteApp = (await maker.request('GET', `/api/admin/v1/w/${wsSlug}/apps/budget-app`)).body.definition;
		expect(afterDeleteApp.assets).not.toContain('function:stale_after_save');
		const afterDeleteMachine = (await maker.request('GET', `/api/admin/v1/w/${wsSlug}/apps/budget-app/machine`)).body;
		expect(
			afterDeleteMachine.layers
				.flatMap((l: { blocks: any[] }) => l.blocks)
				.some((b: { ref: string }) => b.ref === 'function:stale_after_save'),
		).toBe(false);
	});
});
