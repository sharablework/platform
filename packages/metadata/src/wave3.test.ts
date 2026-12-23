import { describe, expect, it } from 'vitest';
import {
	Block,
	isAllowedEmbedUrl,
	type ListViewDef,
	type PageDef,
	type QueryDef,
	type RecordTypeDef,
	type TableDef,
} from './definitions.ts';
import { DEFAULT_CLASSIFICATION } from './fields.ts';
import { mapViewFields } from './names.ts';
import { blockLabel } from './page-layout.ts';
import { type DefinitionContext, validatePage, validateView } from './validate.ts';

const taskTable: TableDef = {
	id: 'tbl_task',
	name: 'task',
	label: 'Task',
	pluralLabel: 'Tasks',
	storage: 'native',
	capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
	fields: [
		{
			id: 'fld_title',
			name: 'title',
			label: 'Title',
			type: 'text',
			required: true,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['eq'], sort: true, search: true, aggregate: false },
		},
		{
			id: 'fld_start',
			name: 'start_date',
			label: 'Start',
			type: 'date',
			required: false,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['between'], sort: true, search: false, aggregate: false },
		},
		{
			id: 'fld_end',
			name: 'end_date',
			label: 'End',
			type: 'date',
			required: false,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['between'], sort: true, search: false, aggregate: false },
		},
		{
			id: 'fld_parent',
			name: 'parent_task',
			label: 'Parent Task',
			type: 'reference',
			reference: { targets: ['task'], cardinality: 'one' },
			required: false,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['eq'], sort: false, search: false, aggregate: false },
		},
		{
			id: 'fld_status',
			name: 'status',
			label: 'Status',
			type: 'select',
			options: [
				{ value: 'Todo', label: 'Todo' },
				{ value: 'Done', label: 'Done' },
			],
			required: false,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['eq'], sort: true, search: false, aggregate: false },
		},
		{
			id: 'fld_team',
			name: 'team',
			label: 'Team',
			type: 'select',
			options: [
				{ value: 'Eng', label: 'Eng' },
				{ value: 'Ops', label: 'Ops' },
			],
			required: false,
			createable: true,
			updateable: true,
			classification: DEFAULT_CLASSIFICATION,
			capabilities: { filter: ['eq'], sort: true, search: false, aggregate: false },
		},
	],
};

const taskRt: RecordTypeDef = {
	id: 'rt_task',
	name: 'task',
	label: 'Task',
	pluralLabel: 'Tasks',
	table: 'task',
	operations: { create: true, read: true, update: true, delete: true },
	fields: taskTable.fields.map((f) => ({ field: f.name, visible: true })),
	display: { title: { field: 'title' }, cardFields: ['status'] },
	ai: { expose: true, guidance: {}, confirmWrites: { create: false, update: false, delete: true } },
};

const pivotQuery: QueryDef = {
	id: 'qry_matrix',
	name: 'tasks_matrix',
	recordType: 'task',
	groupBy: [{ field: 'team' }, { field: 'status' }],
	measures: [{ name: 'total', fn: 'count' }],
};

const ctx: DefinitionContext = {
	table: (n) => (n === 'task' ? taskTable : undefined),
	tableNames: () => ['task'],
	recordType: (n) => (n === 'task' ? taskRt : undefined),
	view: () => undefined,
	query: (n) => (n === 'tasks_matrix' ? pivotQuery : undefined),
};

describe('Wave 3 metadata schemas & validation', () => {
	it('validates timeline and tree list views and maps their fields cleanly', () => {
		const view: ListViewDef = {
			kind: 'list',
			id: 'vw_tasks',
			name: 'task_list',
			label: 'Tasks',
			recordType: 'task',
			modes: ['table', 'timeline', 'tree'],
			defaultMode: 'timeline',
			columns: [{ field: 'title' }, { field: 'status' }],
			timeline: { startField: 'start_date', endField: 'end_date', groupField: 'team' },
			tree: { parentField: 'parent_task' },
		};
		expect(validateView(view, ctx)).toEqual([]);

		const mapped = mapViewFields(view, (f) => `id_${f}`) as ListViewDef;
		expect(mapped.timeline).toEqual({
			startField: 'id_start_date',
			endField: 'id_end_date',
			groupField: 'id_team',
		});
		expect(mapped.tree).toEqual({ parentField: 'id_parent_task' });
	});

	it('rejects non-date timeline fields and non-self-referencing tree fields', () => {
		const bad: ListViewDef = {
			kind: 'list',
			id: 'vw_bad',
			name: 'bad_list',
			label: 'Bad',
			recordType: 'task',
			modes: ['timeline', 'tree'],
			defaultMode: 'timeline',
			columns: [{ field: 'title' }],
			timeline: { startField: 'title', endField: 'end_date' },
			tree: { parentField: 'title' },
		};
		const errs = validateView(bad, ctx);
		expect(errs.some((e) => e.path === 'timeline.startField')).toBe(true);
		expect(errs.some((e) => e.path === 'tree.parentField')).toBe(true);
	});

	it('validates pivot and allowlisted embed blocks and rejects untrusted embed hosts', () => {
		expect(isAllowedEmbedUrl('https://www.figma.com/embed?url=https://figma.com/file/abc')).toBe(true);
		expect(isAllowedEmbedUrl('https://www.loom.com/embed/123')).toBe(true);
		expect(isAllowedEmbedUrl('http://www.loom.com/embed/123')).toBe(false);
		expect(isAllowedEmbedUrl('https://evil.example.com/phish')).toBe(false);
		expect(Block.safeParse({ kind: 'embed', url: 'https://evil.example.com/phish' }).success).toBe(false);

		const page: PageDef = {
			id: 'pg_ops',
			name: 'ops_hub',
			label: 'Ops Hub',
			path: '/ops',
			kind: 'dashboard',
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 6,
								block: {
									kind: 'pivot',
									query: 'tasks_matrix',
									rows: 'team',
									columns: 'status',
									measure: 'total',
									title: 'Tasks by Team × Status',
								},
							},
							{
								span: 6,
								block: {
									kind: 'embed',
									url: 'https://www.loom.com/embed/abc123',
									height: 360,
									title: 'Walkthrough',
								},
							},
						],
					},
				],
			},
		};
		expect(validatePage(page, ctx)).toEqual([]);
		expect(
			blockLabel({ kind: 'pivot', query: 'tasks_matrix', rows: 'team', columns: 'status', measure: 'total' }),
		).toBe('A pivot table');
		expect(blockLabel({ kind: 'embed', url: 'https://www.loom.com/embed/abc123' })).toBe('An embed');
	});
});
