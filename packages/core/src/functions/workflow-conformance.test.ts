/**
 * Full in-memory conformance suite executing ALL 9 `WORKFLOW_STEP_KINDS` and all 5 `StepValue` forms
 * through `runDeclarativeWorkflow` in milliseconds with zero Postgres.
 */
import type { Db } from '@sharablework/database';
import {
	emptyApp,
	type FunctionDef,
	WORKFLOW_STEP_KINDS,
	type WorkflowStep,
	type WorkflowStepKind,
} from '@sharablework/metadata';
import type { ModelsPort } from '@sharablework/platform';
import { describe, expect, it } from 'vitest';
import type { RecordsService } from '../records/service.ts';
import { runDeclarativeWorkflow } from './workflow-runner.ts';

function makeHarness() {
	const store = new Map<string, Record<string, unknown>>([
		['rec_1', { id: 'rec_1', title: 'Alpha', stage: 'Open', amount: 200, team: 'sales' }],
		['rec_2', { id: 'rec_2', title: 'Beta', stage: 'Open', amount: 400, team: 'sales' }],
	]);
	let nextId = 3;
	const notifications: { title: string; body?: string }[] = [];

	const db = {
		systemRead: (label: string) => ({
			run: async () => {
				if (label === 'workflow-member') {
					return { id: 'mem_1', user_id: 'usr_1', role: 'owner', display_name: 'Alex', email: 'alex@acme.com' };
				}
				if (label === 'workflow-member-groups') {
					return [{ name: 'sales' }, { name: 'approvers' }];
				}
				return [];
			},
		}),
		systemWrite: () => ({
			run: async () => undefined,
		}),
		forWorkspace: () => ({
			run: async (fn: (tx: unknown) => Promise<unknown>) =>
				fn({
					selectFrom: (table: string) => ({
						select: () => ({
							where: () => ({
								where: () => ({
									executeTakeFirst: async () => (table === 'members' ? { user_id: 'usr_1' } : { slug: 'acme' }),
								}),
								executeTakeFirst: async () => ({ slug: 'acme' }),
							}),
						}),
					}),
					insertInto: () => ({
						values: (v: { title?: string; body?: string } | { title?: string; body?: string }[]) => {
							const rows = Array.isArray(v) ? v : [v];
							for (const row of rows) {
								if (row?.title) notifications.push({ title: row.title, body: row.body });
							}
							return { execute: async () => [] };
						},
					}),
				}),
		}),
	} as unknown as Db;

	const records = {
		create: async (_p: unknown, _rt: string, values: Record<string, unknown>) => {
			const id = `rec_${nextId++}`;
			const row = { id, ...values };
			store.set(id, row);
			return row;
		},
		update: async (_p: unknown, _rt: string, id: string, values: Record<string, unknown>) => {
			const prev = store.get(id) ?? { id };
			const next = { ...prev, ...values };
			store.set(id, next);
			return next;
		},
		delete: async (_p: unknown, _rt: string, id: string) => {
			store.delete(id);
		},
		list: async () => ({ items: [...store.values()] }),
		get: async (_p: unknown, _rt: string, id: string) => store.get(id),
	} as unknown as RecordsService;

	const models: ModelsPort = {
		async generate() {
			return {
				text: JSON.stringify({ summary: 'Triaged OK' }),
				usage: { inputTokens: 10, outputTokens: 5 },
				stopReason: 'end_turn',
			};
		},
	} as unknown as ModelsPort;

	const app = emptyApp({ slug: 'demo', name: 'Demo', owner: 'mem_1' });

	const run = (steps: WorkflowStep[], opts: { readOnly?: boolean; record?: Record<string, unknown> } = {}) => {
		const fn: FunctionDef = {
			id: 'fn_conf',
			name: 'conf_flow',
			label: 'Conformance flow',
			trigger: { kind: 'action', label: 'Run', recordType: 'item' },
			runAs: 'invoker',
			capabilities: { ai: true },
			steps,
		};
		return runDeclarativeWorkflow(db, records, {
			p: { workspaceId: 'ws_1', environment: 'prod', timeZone: 'UTC', memberId: 'mem_1' },
			app,
			fn,
			trigger: 'action',
			draft: false,
			now: new Date('2026-12-25T10:00:00.000Z'),
			actAs: 'mem_1',
			models,
			readOnly: opts.readOnly,
			action: { input: { note: 'priority' }, record: opts.record ?? store.get('rec_1') },
		});
	};

	return { store, notifications, run };
}

describe('WorkflowRunner in-memory conformance: all 9 WORKFLOW_STEP_KINDS', () => {
	it('exercises every canonical WorkflowStepKind in a single end-to-end declarative run', async () => {
		const h = makeHarness();
		const covered = new Set<WorkflowStepKind>();

		const steps: WorkflowStep[] = [
			{
				step: 'findRecords',
				id: 'existing',
				recordType: 'item',
				filter: { field: 'stage', op: 'eq', value: 'Open' },
			},
			{
				step: 'createRecord',
				id: 'created',
				recordType: 'item',
				values: {
					title: { template: 'Child of {{ record.title }} ({{ input.note }})' },
					stage: 'Open',
					owner: { context: 'currentUser' },
					groups: { context: 'currentUserGroups' },
					amount: { cel: 'record.amount * 2' },
				},
			},
			{
				step: 'updateRecord',
				id: 'updated',
				recordType: 'item',
				recordId: { ref: 'steps.created.id' },
				values: { stage: 'In Progress' },
			},
			{
				step: 'ai',
				id: 'triage',
				prompt: { template: 'Summarise {{ record.title }}' },
				output: { summary: { type: 'text' } },
			},
			{
				step: 'forEach',
				over: { ref: 'steps.existing.items' },
				steps: [
					{
						step: 'if',
						when: { field: 'team', op: 'in', value: { context: 'currentUserGroups' } },
						cel: 'item.amount >= 400',
						do: [
							{
								step: 'sendNotification',
								to: { context: 'currentUser' },
								title: { template: 'High value: {{ item.title }}' },
							},
						],
					},
				],
			},
			{
				step: 'deleteRecord',
				recordType: 'item',
				recordId: 'rec_2',
			},
			{
				step: 'respond',
				message: { template: 'Done: {{ steps.triage.summary }}' },
				data: { createdId: { ref: 'steps.created.id' }, groups: { context: 'currentUserGroups' } },
			},
		];

		const collectKinds = (list: WorkflowStep[]) => {
			for (const s of list) {
				covered.add(s.step);
				if (s.step === 'forEach') collectKinds(s.steps);
				if (s.step === 'if') {
					collectKinds(s.do);
					if (s.otherwise) collectKinds(s.otherwise);
				}
			}
		};
		collectKinds(steps);
		expect([...covered].sort()).toEqual([...WORKFLOW_STEP_KINDS].sort());

		const res = await h.run(steps);
		expect(res.ok, res.error).toBe(true);
		expect(res.output).toMatchObject({
			message: 'Done: Triaged OK',
			createdId: 'rec_3',
			groups: ['sales', 'approvers'],
		});
		expect(h.store.get('rec_3')).toMatchObject({
			title: 'Child of Alpha (priority)',
			stage: 'In Progress',
			owner: 'mem_1',
			groups: ['sales', 'approvers'],
			amount: 400,
		});
		expect(h.store.has('rec_2')).toBe(false);
		expect(h.notifications).toHaveLength(1);
		expect(h.notifications[0]?.title).toBe('High value: Beta');
	});

	it('rejects side-effecting steps when readOnly=true (Screen Flow mid-flow guard)', async () => {
		const h = makeHarness();
		await expect(
			h.run([{ step: 'createRecord', recordType: 'item', values: { title: 'Blocked' } }], { readOnly: true }),
		).rejects.toThrow(/Mid-flow screen steps cannot run 'createRecord'/);
	});
});
