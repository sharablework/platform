// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Declarative Workflows & Actions (Phase 10b):
 * - Declarative Action button (inputs, updateRecord, createRecord, sendNotification, respond) runs through the data
 *   plane WITHOUT `host.functions` (zero Lambda / child-process dependency!).
 * - Declarative Bulk Action loops with `forEach` over selected records.
 * - Declarative Event Workflow fires on `record.updated` with `changedFields` + `when`, runs steps, skips unrelated
 *   field edits, and never loops on its own update.
 * - Declarative Manual / Scheduled sweep (`findRecords` + `forEach` + `if` + `updateRecord`).
 * - Declarative `beforeCreate` hook stamps fields atomically before save.
 * - 3D Machine exposes declarative steps on Floor 2 (Engine Room).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const draft = (p = '') => `/api/w/${ws}/apps/crm/preview/v1${p}`;
const live = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

beforeAll(async () => {
	// Intentionally disable `host.functions` — proving declarative workflows & actions need zero code sandbox!
	env = await startTestEnv({ host: { functions: undefined } });
	maker = await signUp(env, 'maker@example.com', 'Mo Maker');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;

	await maker.request('PUT', admin('/tables/deal'), {
		label: 'Deal',
		pluralLabel: 'Deals',
		storage: 'native',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{ name: 'stage', label: 'Stage', type: 'select', options: ['Open', 'Won', 'Lost'], defaultValue: 'Open' },
			{ name: 'amount', label: 'Amount', type: 'currency', constraints: { currencyCode: 'USD', scale: 2 } },
			{ name: 'priority', label: 'Priority', type: 'select', options: ['Normal', 'High'], defaultValue: 'Normal' },
			{ name: 'closed_at', label: 'Closed at', type: 'date' },
			{ name: 'notes', label: 'Notes', type: 'text' },
			{ name: 'owner', label: 'Owner', type: 'reference', reference: { targets: ['@member'], cardinality: 'one' } },
		],
	});

	await maker.request('PUT', admin('/tables/task'), {
		label: 'Task',
		pluralLabel: 'Tasks',
		storage: 'native',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{ name: 'deal', label: 'Deal', type: 'reference', reference: { targets: ['deal'], cardinality: 'one' } },
			{ name: 'status', label: 'Status', type: 'select', options: ['Todo', 'Done'], defaultValue: 'Todo' },
		],
	});

	await maker.request('PUT', admin('/apps/crm'), {
		name: 'CRM',
		assets: ['deal', 'task'],
	});
});

afterAll(async () => {
	await env?.stop();
});

describe('declarative actions and workflows', () => {
	it('runs a declarative action with inputs, record mutations, notification, and confirmation message', async () => {
		const res = await maker.request('PUT', admin('/functions/escalate_deal'), {
			label: 'Escalate deal',
			trigger: { kind: 'action', label: 'Escalate', recordType: 'deal' },
			capabilities: { data: { deal: ['read', 'update'], task: ['create'] } },
			runAs: 'invoker',
			inputs: [{ name: 'reason', label: 'Reason', type: 'text', required: true }],
			steps: [
				{
					step: 'updateRecord',
					recordType: 'deal',
					values: { priority: 'High', notes: { template: 'Escalated: {{ input.reason }}' } },
				},
				{
					step: 'createRecord',
					id: 'followup',
					recordType: 'task',
					values: {
						title: { template: 'Follow up on {{ record.title }} ({{ input.reason }})' },
						deal: { ref: 'record.id' },
					},
				},
				{
					step: 'sendNotification',
					to: { context: 'currentUser' },
					title: { template: 'Escalated {{ record.title }}' },
					body: { ref: 'input.reason' },
				},
				{
					step: 'respond',
					message: { template: 'Escalated {{ record.title }} and created task {{ steps.followup.title }}.' },
				},
			],
		});
		expect(res.status, JSON.stringify(res.body)).toBe(201);

		// Add to app assets
		const appDef = (await maker.request('GET', admin('/apps/crm'))).body.definition;
		await maker.request('PUT', admin('/apps/crm'), {
			assets: [...appDef.assets, 'function:escalate_deal'],
		});

		const deal = (await maker.request('POST', draft('/deal'), { title: 'Acme Q4', amount: 50000 })).body;
		const run = await maker.request('POST', draft('/_actions/escalate_deal'), {
			recordIds: [deal.id],
			input: { reason: 'Exec sponsor asked for review' },
		});
		expect(run.status, JSON.stringify(run.body)).toBe(200);
		expect(run.body.status).toBe('succeeded');
		expect(run.body.output).toBe(
			'Escalated Acme Q4 and created task Follow up on Acme Q4 (Exec sponsor asked for review).',
		);

		// Verify record was updated and linked task was created through the data plane
		const updatedDeal = (await maker.request('GET', draft(`/deal/${deal.id}`))).body;
		expect(updatedDeal.priority).toBe('High');
		expect(updatedDeal.notes).toBe('Escalated: Exec sponsor asked for review');

		const tasks = (await maker.request('GET', draft('/task'))).body.items;
		expect(tasks).toHaveLength(1);
		expect(tasks[0].title).toBe('Follow up on Acme Q4 (Exec sponsor asked for review)');
		expect(tasks[0].deal.id).toBe(deal.id);

		// Verify notification landed in the workspace bell
		const bell = (await maker.request('GET', `/api/notifications/${ws}`)).body;
		expect(bell.items.some((n: any) => n.kind === 'automation' && n.title === 'Escalated Acme Q4')).toBe(true);
	});

	it('runs a declarative bulk action using forEach over ticked records', async () => {
		await maker.request('PUT', admin('/functions/mark_high_priority'), {
			label: 'Mark high priority',
			trigger: { kind: 'action', label: 'High priority', recordType: 'deal', bulk: true },
			capabilities: { data: { deal: ['read', 'update'] } },
			runAs: 'invoker',
			steps: [
				{
					step: 'forEach',
					over: { ref: 'records' },
					steps: [{ step: 'updateRecord', recordType: 'deal', values: { priority: 'High' } }],
				},
				{ step: 'respond', message: 'Updated selected deals to High priority.' },
			],
		});
		const appDef = (await maker.request('GET', admin('/apps/crm'))).body.definition;
		await maker.request('PUT', admin('/apps/crm'), {
			assets: [...appDef.assets, 'function:mark_high_priority'],
		});

		const a = (await maker.request('POST', draft('/deal'), { title: 'Bulk A', amount: 100 })).body;
		const b = (await maker.request('POST', draft('/deal'), { title: 'Bulk B', amount: 200 })).body;
		const run = await maker.request('POST', draft('/_actions/mark_high_priority'), {
			recordIds: [a.id, b.id],
		});
		expect(run.status, JSON.stringify(run.body)).toBe(200);
		expect(run.body.status).toBe('succeeded');
		expect((await maker.request('GET', draft(`/deal/${a.id}`))).body.priority).toBe('High');
		expect((await maker.request('GET', draft(`/deal/${b.id}`))).body.priority).toBe('High');
	});

	it('runs a declarative beforeCreate hook and a manual findRecords+if sweep', async () => {
		// 1. Declarative beforeCreate hook: stamp High priority on deals >= 100,000 before save
		await maker.request('PUT', admin('/functions/stamp_enterprise_priority'), {
			label: 'Stamp enterprise priority',
			trigger: { kind: 'hook' },
			capabilities: { data: { deal: ['read', 'update'] } },
			runAs: 'invoker',
			when: { field: 'amount', op: 'gte', value: 100000 },
			steps: [{ step: 'updateRecord', recordType: 'deal', values: { priority: 'High' } }],
		});
		const dealRt = (await maker.request('GET', admin('/record-types/deal'))).body.definition;
		await maker.request('PUT', admin('/record-types/deal'), {
			hooks: [...(dealRt.hooks ?? []), { event: 'beforeCreate', function: 'stamp_enterprise_priority' }],
		});

		// 2. Declarative manual/scheduled sweep: find open deals over $25k and mark notes
		await maker.request('PUT', admin('/functions/flag_large_deals'), {
			label: 'Flag large deals',
			trigger: { kind: 'manual' },
			capabilities: { data: { deal: ['read', 'update'] } },
			runAs: 'app',
			steps: [
				{
					step: 'findRecords',
					id: 'big',
					recordType: 'deal',
					filter: {
						and: [
							{ field: 'stage', op: 'eq', value: 'Open' },
							{ field: 'amount', op: 'gte', value: 25000 },
						],
					},
				},
				{
					step: 'forEach',
					over: { ref: 'steps.big.items' },
					steps: [
						{
							step: 'if',
							when: { field: 'notes', op: 'isEmpty' },
							do: [{ step: 'updateRecord', recordType: 'deal', values: { notes: 'Reviewed by sweep' } }],
						},
					],
				},
				{ step: 'respond', message: { template: 'Checked {{ steps.big.count }} big deals.' } },
			],
		});

		const appDef = (await maker.request('GET', admin('/apps/crm'))).body.definition;
		await maker.request('PUT', admin('/apps/crm'), {
			assets: [...appDef.assets, 'function:stamp_enterprise_priority', 'function:flag_large_deals'],
		});

		// Hook stamps High priority automatically on >= 100k deal, leaves small deal Normal
		const mega = (await maker.request('POST', draft('/deal'), { title: 'Mega Corp', amount: 150000 })).body;
		const small = (await maker.request('POST', draft('/deal'), { title: 'Tiny Shop', amount: 500 })).body;
		expect(mega.priority).toBe('High');
		expect(small.priority).toBe('Normal');

		// Manual sweep runs cleanly and updates only matching empty-notes big deals
		const sweep = await maker.request('POST', admin('/apps/crm/functions/flag_large_deals/run'), {});
		expect(sweep.status, JSON.stringify(sweep.body)).toBe(200);
		expect(sweep.body.status).toBe('succeeded');
		expect((await maker.request('GET', draft(`/deal/${mega.id}`))).body.notes).toBe('Reviewed by sweep');
		expect((await maker.request('GET', draft(`/deal/${small.id}`))).body.notes).toBeNull();
	});

	it('fires a declarative event workflow on changedFields + when, skips unrelated edits, and avoids loops', async () => {
		await maker.request('PUT', admin('/functions/onboard_won_deal'), {
			label: 'Onboard won deal',
			trigger: { kind: 'event', events: ['record.updated'], recordTypes: ['deal'], changedFields: ['stage'] },
			capabilities: { data: { deal: ['read', 'update'], task: ['create'] } },
			runAs: 'app',
			when: { field: 'stage', op: 'eq', value: 'Won' },
			steps: [
				{ step: 'updateRecord', recordType: 'deal', values: { closed_at: { context: 'today' } } },
				{
					step: 'createRecord',
					id: 'onboarding',
					recordType: 'task',
					values: { title: { template: 'Onboard {{ record.title }}' }, deal: { ref: 'record.id' } },
				},
			],
		});
		const appDef = (await maker.request('GET', admin('/apps/crm'))).body.definition;
		await maker.request('PUT', admin('/apps/crm'), {
			assets: [...appDef.assets, 'function:onboard_won_deal'],
		});
		const pub = await maker.request('POST', admin('/apps/crm/publish'), { note: 'Add workflows' });
		expect(pub.status, JSON.stringify(pub.body)).toBe(201);

		const deal = (await maker.request('POST', live('/deal'), { title: 'Globex Deal', amount: 40000 })).body;
		// Editing `notes` while still Open should NOT trigger the workflow
		await maker.request('PATCH', live(`/deal/${deal.id}`), { notes: 'Demo went great' });
		await env.runJobs();
		let tasks = (await maker.request('GET', live('/task'))).body.items.filter((t: any) => t.deal?.id === deal.id);
		expect(tasks).toHaveLength(0);

		// Moving `stage` to `Won` triggers the workflow once: stamps closed_at & creates 1 onboarding task
		await maker.request('PATCH', live(`/deal/${deal.id}`), { stage: 'Won' });
		await env.runJobs();
		const wonDeal = (await maker.request('GET', live(`/deal/${deal.id}`))).body;
		expect(wonDeal.closed_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		tasks = (await maker.request('GET', live('/task'))).body.items.filter((t: any) => t.deal?.id === deal.id);
		expect(tasks).toHaveLength(1);
		expect(tasks[0].title).toBe('Onboard Globex Deal');

		// Editing `notes` again after Won must NOT re-fire because `changedFields: ['stage']` did not change
		await maker.request('PATCH', live(`/deal/${deal.id}`), { notes: 'Kickoff scheduled' });
		await env.runJobs();
		tasks = (await maker.request('GET', live('/task'))).body.items.filter((t: any) => t.deal?.id === deal.id);
		expect(tasks).toHaveLength(1);

		// 3D Machine shows declarative step summaries on Floor 2
		const machine = (await maker.request('GET', admin('/apps/crm/machine'))).body;
		const logic = machine.layers.find((l: any) => l.id === 'logic');
		const block = logic.blocks.find((b: any) => b.ref === 'function:onboard_won_deal');
		expect(block.sub).toContain('2 steps');
		expect(block.summary.some((s: any) => s.label === 'Step 1' && s.value.includes('Update'))).toBe(true);
	});
});
