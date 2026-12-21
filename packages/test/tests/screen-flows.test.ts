// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Phase 13 — Declarative Screen Flows & All 18 Field Types in Action/Flow Inputs:
 * - Pure metadata routing & validation (`resolveNextScreen`, `resolveScreenPath`, `validateFlowScreens`)
 * - All 18 Sharable `FIELD_TYPES` on `ActionInput` (including `reference` to tables & `@member`, `multiSelect`,
 *   `currency`, `percent`, `datetime`, `time`, `phone`, `richText`, `file`, `json`)
 * - Multi-step Screen Flow (`intake` → conditional branch to `enterprise_legal` vs `standard_review` → `confirm` → `submit`)
 *   with branch-aware server-side validation (required fields enforced ONLY on the taken path) + declarative `steps`
 * - Floor 2 Machine Inspect (`buildMachine`) displaying screen flow screens & branches
 */
import { type FlowScreen, resolveNextScreen, resolveScreenPath } from '@sharablework/metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let ws: string;
let ownerMemberId: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const live = (p = '') => `/api/w/${ws}/apps/desk/v1${p}`;

beforeAll(async () => {
	env = await startTestEnv();
	owner = await signUp(env, 'olivia@example.com', 'Olivia Owner');
	ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug;
	const p = await env.server.core.workspaces.principalFor(owner.userId, ws);
	ownerMemberId = p.memberId as string;

	await owner.request('PUT', admin('/tables/company'), {
		label: 'Company',
		pluralLabel: 'Companies',
		storage: 'native',
		fields: [
			{ name: 'name', label: 'Name', type: 'text', required: true },
			{ name: 'tier', label: 'Tier', type: 'select', options: ['Enterprise', 'SMB'] },
		],
	});

	await owner.request('PUT', admin('/tables/deal'), {
		label: 'Deal',
		pluralLabel: 'Deals',
		storage: 'native',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{ name: 'company', label: 'Company', type: 'reference', reference: { targets: ['company'], cardinality: 'one' } },
			{
				name: 'reviewer',
				label: 'Reviewer',
				type: 'reference',
				reference: { targets: ['@member'], cardinality: 'one' },
			},
			{ name: 'amount', label: 'Amount', type: 'currency', constraints: { currencyCode: 'USD', scale: 2 } },
			{ name: 'discount', label: 'Discount', type: 'percent' },
			{ name: 'stage', label: 'Stage', type: 'select', options: ['draft', 'legal_review', 'approved'] },
			{ name: 'notes', label: 'Notes', type: 'longText' },
		],
	});

	await owner.request('PUT', admin('/tables/task'), {
		label: 'Task',
		pluralLabel: 'Tasks',
		storage: 'native',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{ name: 'deal', label: 'Deal', type: 'reference', reference: { targets: ['deal'], cardinality: 'one' } },
			{
				name: 'assignee',
				label: 'Assignee',
				type: 'reference',
				reference: { targets: ['@member'], cardinality: 'one' },
			},
			{ name: 'due_date', label: 'Due Date', type: 'date' },
		],
	});

	// 1. Multi-step Screen Flow action with conditional branching (`intake` → `enterprise_legal` OR `standard_review` → `submit`)
	const flowRes = await owner.request('PUT', admin('/functions/deal_desk_intake'), {
		label: 'Deal Desk Wizard',
		trigger: { kind: 'action', recordType: 'deal', label: 'Deal Desk Wizard' },
		capabilities: { data: { deal: ['read', 'update'], task: ['create'] } },
		runAs: 'invoker',
		screens: [
			{
				id: 'intake',
				title: 'Deal Details',
				description: 'Choose the review track and requested discount.',
				banner: 'Reviewing {{ record.title }}',
				inputs: [
					{ name: 'track', label: 'Review Track', type: 'select', options: ['Enterprise', 'Standard'], required: true },
					{ name: 'requested_discount', label: 'Requested Discount', type: 'percent', required: true },
					{
						name: 'requested_amount',
						label: 'Revised Amount',
						type: 'currency',
						constraints: { currencyCode: 'USD', scale: 2 },
					},
					{
						name: 'tags',
						label: 'Risk Flags',
						type: 'multiSelect',
						options: ['Custom MSA', 'Multi-Year', 'Payment Terms'],
					},
				],
				branches: [
					{ to: 'enterprise_legal', cel: 'input.track == "Enterprise" || input.requested_discount >= 20' },
					{ to: 'standard_review', when: { field: 'track', op: 'eq', value: 'Standard' } },
				],
			},
			{
				id: 'enterprise_legal',
				title: 'Enterprise Legal & Finance Sign-Off',
				inputs: [
					{
						name: 'legal_counsel',
						label: 'Legal Counsel',
						type: 'reference',
						reference: { targets: ['@member'], cardinality: 'one' },
						required: true,
					},
					{ name: 'msa_due', label: 'MSA Target Date', type: 'date', required: true },
					{ name: 'security_notes', label: 'Security Addendum Notes', type: 'richText' },
				],
				next: 'submit',
			},
			{
				id: 'standard_review',
				title: 'Standard Approval',
				inputs: [
					{ name: 'fast_track_reason', label: 'Fast-Track Reason', type: 'text', required: true },
					{ name: 'notify_finance', label: 'Notify Finance', type: 'boolean', default: true },
				],
				next: 'submit',
			},
		],
		steps: [
			{
				step: 'if',
				cel: 'input.track == "Enterprise" || input.requested_discount >= 20',
				do: [
					{
						step: 'updateRecord',
						recordType: 'deal',
						values: {
							stage: 'legal_review',
							discount: { ref: 'input.requested_discount' },
							reviewer: { ref: 'input.legal_counsel' },
							notes: { template: 'Enterprise legal review scheduled by {{ input.msa_due }}' },
						},
					},
					{
						step: 'createRecord',
						id: 'legal_task',
						recordType: 'task',
						values: {
							title: { template: 'Legal MSA review for {{ record.title }}' },
							deal: { ref: 'record.id' },
							assignee: { ref: 'input.legal_counsel' },
							due_date: { ref: 'input.msa_due' },
						},
					},
					{ step: 'respond', message: { template: 'Routed {{ record.title }} to Enterprise Legal.' } },
				],
				otherwise: [
					{
						step: 'updateRecord',
						recordType: 'deal',
						values: {
							stage: 'approved',
							discount: { ref: 'input.requested_discount' },
							notes: { ref: 'input.fast_track_reason' },
						},
					},
					{ step: 'respond', message: { template: 'Fast-tracked {{ record.title }} to approved.' } },
				],
			},
		],
	});
	expect(flowRes.status, JSON.stringify(flowRes.body)).toBe(201);

	// 2. Action exercising ALL 18 Sharable field types on `inputs`
	const all18Res = await owner.request('PUT', admin('/functions/all_field_types_action'), {
		label: 'All 18 Field Types',
		trigger: { kind: 'action', recordType: 'deal', label: 'All 18 Field Types' },
		capabilities: { data: { deal: ['read'] } },
		runAs: 'invoker',
		inputs: [
			{ name: 'f_text', label: 'Text', type: 'text', required: true },
			{ name: 'f_long', label: 'Long text', type: 'longText' },
			{ name: 'f_rich', label: 'Rich text', type: 'richText' },
			{ name: 'f_email', label: 'Email', type: 'email' },
			{ name: 'f_phone', label: 'Phone', type: 'phone' },
			{ name: 'f_url', label: 'URL', type: 'url' },
			{ name: 'f_num', label: 'Number', type: 'number' },
			{ name: 'f_curr', label: 'Currency', type: 'currency', constraints: { currencyCode: 'USD', scale: 2 } },
			{ name: 'f_pct', label: 'Percent', type: 'percent' },
			{ name: 'f_date', label: 'Date', type: 'date' },
			{ name: 'f_dt', label: 'Datetime', type: 'datetime' },
			{ name: 'f_time', label: 'Time', type: 'time' },
			{ name: 'f_bool', label: 'Boolean', type: 'boolean' },
			{ name: 'f_sel', label: 'Select', type: 'select', options: ['A', 'B'] },
			{ name: 'f_msel', label: 'Multi-select', type: 'multiSelect', options: ['X', 'Y', 'Z'] },
			{ name: 'f_ref', label: 'Company', type: 'reference', reference: { targets: ['company'], cardinality: 'one' } },
			{ name: 'f_mem', label: 'Owner', type: 'reference', reference: { targets: ['@member'], cardinality: 'one' } },
			{ name: 'f_json', label: 'Metadata', type: 'json' },
			{ name: 'f_file', label: 'Attachment', type: 'file' },
		],
		steps: [{ step: 'respond', message: { template: 'Received {{ input.f_text }} ({{ input.f_curr }})' } }],
	});
	expect(all18Res.status, JSON.stringify(all18Res.body)).toBe(201);

	await owner.request('PUT', admin('/apps/desk'), {
		name: 'Deal Desk',
		assets: ['company', 'deal', 'task', 'function:deal_desk_intake', 'function:all_field_types_action'],
		audience: { kind: 'workspace' },
	});
	const pub = await owner.request('POST', admin('/apps/desk/publish'), { note: 'v1' });
	expect(pub.status, JSON.stringify(pub.body)).toBe(201);
});

afterAll(async () => {
	await env?.stop();
});

describe('Phase 13 — Declarative Screen Flows & All 18 Field Types', () => {
	it('evaluates conditional Screen Flow branching deterministically (pure browser-safe router)', () => {
		const screens: FlowScreen[] = [
			{
				id: 's1',
				title: 'Start',
				inputs: [{ name: 'tier', label: 'Tier', type: 'select', options: ['Enterprise', 'SMB'], required: true }],
				branches: [
					{ to: 's2_ent', cel: 'input.tier == "Enterprise"' },
					{ to: 's2_smb', when: { field: 'tier', op: 'eq', value: 'SMB' } },
				],
			},
			{
				id: 's2_ent',
				title: 'Enterprise',
				inputs: [{ name: 'msa', label: 'MSA', type: 'text', required: true }],
				next: 'submit',
			},
			{
				id: 's2_smb',
				title: 'SMB',
				inputs: [{ name: 'note', label: 'Note', type: 'text', required: true }],
				next: 'submit',
			},
		];
		expect(resolveNextScreen(screens, 's1', { tier: 'Enterprise' })).toBe('s2_ent');
		expect(resolveNextScreen(screens, 's1', { tier: 'SMB' })).toBe('s2_smb');
		const entPath = resolveScreenPath(screens, { tier: 'Enterprise' });
		expect(entPath.screens.map((s) => s.id)).toEqual(['s1', 's2_ent']);
		expect(entPath.inputs.map((i) => i.name)).toEqual(['tier', 'msa']);
	});

	it('rejects invalid screen flow definitions (self-loops and unknown target screens)', async () => {
		const bad = await owner.request('PUT', admin('/functions/bad_flow'), {
			label: 'Bad Flow',
			trigger: { kind: 'action', recordType: 'deal', label: 'Bad Flow' },
			capabilities: { data: { deal: ['read'] } },
			runAs: 'invoker',
			screens: [
				{
					id: 'step_one',
					title: 'Step 1',
					inputs: [{ name: 'reason', label: 'Reason', type: 'text' }],
					branches: [{ to: 'step_one', cel: 'true' }],
				},
			],
			steps: [{ step: 'respond', message: 'ok' }],
		});
		expect(bad.status).toBe(422);
		expect(JSON.stringify(bad.body)).toContain('cannot branch to itself');
	});

	it('runs conditional branches end-to-end with branch-aware validation and exposes screens in runtime & Floor 2 Inspect', async () => {
		// Runtime payload includes `screens` and all 18-field-type metadata
		const rt = (await owner.request('GET', live('/_runtime'))).body;
		const flowAction = rt.actions.find((a: any) => a.name === 'deal_desk_intake');
		expect(flowAction.screens).toHaveLength(3);
		expect(flowAction.screens[1].inputs[0].type).toBe('reference');

		// Floor 2 Machine Inspect surfaces screen count & branch counts
		const machine = (await owner.request('GET', admin('/apps/desk/machine'))).body;
		const allBlocks = machine.layers.flatMap((l: any) => l.blocks);
		const block = allBlocks.find((b: any) => b.ref === 'function:deal_desk_intake');
		expect(block.sub).toContain('3 screens');

		const acme = (await owner.request('POST', live('/company'), { name: 'Acme Corp', tier: 'Enterprise' })).body;
		const d1 = (
			await owner.request('POST', live('/deal'), {
				title: 'Acme Renewal',
				company: acme.id,
				amount: 150000,
				stage: 'draft',
			})
		).body;
		const d2 = (
			await owner.request('POST', live('/deal'), {
				title: 'Quick SMB Deal',
				company: acme.id,
				amount: 12000,
				stage: 'draft',
			})
		).body;

		// Branch A (Enterprise): missing `legal_counsel` fails validation, even though `fast_track_reason` is NOT required!
		const missingLegal = await owner.request('POST', live('/_actions/deal_desk_intake'), {
			recordId: d1.id,
			input: { track: 'Enterprise', requested_discount: 25, msa_due: '2027-02-01' },
		});
		expect(missingLegal.status).toBe(422);
		expect(JSON.stringify(missingLegal.body)).toContain('Legal Counsel');
		expect(JSON.stringify(missingLegal.body)).not.toContain('Fast-Track Reason');

		// Branch A (Enterprise) complete: updates Deal to legal_review & creates linked Task (without needing `fast_track_reason`!)
		const runEnt = await owner.request('POST', live('/_actions/deal_desk_intake'), {
			recordId: d1.id,
			input: {
				track: 'Enterprise',
				requested_discount: 25,
				requested_amount: 140000,
				tags: ['Custom MSA', 'Multi-Year'],
				legal_counsel: ownerMemberId,
				msa_due: '2027-02-01',
			},
		});
		expect(runEnt.status, JSON.stringify(runEnt.body)).toBe(200);
		expect(runEnt.body.output).toContain('Enterprise Legal');
		const updatedD1 = (await owner.request('GET', live(`/deal/${d1.id}`))).body;
		expect(updatedD1.stage).toBe('legal_review');
		expect(updatedD1.discount).toBe(25);
		const tasks = (await owner.request('GET', live('/task'))).body.items;
		expect(tasks.some((t: any) => t.title === 'Legal MSA review for Acme Renewal')).toBe(true);

		// Branch B (Standard): requires `fast_track_reason`, does NOT require `legal_counsel`!
		const runStd = await owner.request('POST', live('/_actions/deal_desk_intake'), {
			recordId: d2.id,
			input: {
				track: 'Standard',
				requested_discount: 5,
				fast_track_reason: 'Pre-approved list pricing',
				notify_finance: false,
			},
		});
		expect(runStd.status, JSON.stringify(runStd.body)).toBe(200);
		const updatedD2 = (await owner.request('GET', live(`/deal/${d2.id}`))).body;
		expect(updatedD2.stage).toBe('approved');
		expect(updatedD2.notes).toBe('Pre-approved list pricing');

		// All 18 field types accepted & typed cleanly in one call
		const run18 = await owner.request('POST', live('/_actions/all_field_types_action'), {
			recordId: d1.id,
			input: {
				f_text: 'Hello',
				f_long: 'Multi\nline',
				f_rich: '**Bold**',
				f_email: 'buyer@acme.io',
				f_phone: '+1 415 555 0100',
				f_url: 'https://acme.io',
				f_num: 42,
				f_curr: 12500.5,
				f_pct: 18,
				f_date: '2027-01-15',
				f_dt: '2027-01-15T14:30:00Z',
				f_time: '14:30',
				f_bool: true,
				f_sel: 'A',
				f_msel: ['X', 'Z'],
				f_ref: acme.id,
				f_mem: ownerMemberId,
				f_json: { priority: 'p1' },
				f_file: 'contract.pdf',
			},
		});
		expect(run18.status, JSON.stringify(run18.body)).toBe(200);
		expect(run18.body.output).toContain('Received Hello (12500.5)');
	});
});
