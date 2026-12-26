/**
 * Unit & conformance tests for SQL filter compilation (`FILTER_OPS`) and `applyRecordDefaults` (`VALUE_SOURCE_KINDS`).
 * Runs in milliseconds with zero Postgres container.
 */
import {
	conformanceContext,
	conformanceField,
	FILTER_OPS,
	type Filter,
	type FilterOp,
	VALUE_SOURCE_KINDS,
} from '@sharablework/metadata';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { describe, expect, it } from 'vitest';
import { applyRecordDefaults, VALUE_SOURCE_CAPABILITIES } from './service.ts';
import { compileFilter } from './sql-filter.ts';

const db = new Kysely<unknown>({
	dialect: {
		createAdapter: () => new PostgresAdapter(),
		createDriver: () => new DummyDriver(),
		createIntrospector: (d) => new PostgresIntrospector(d),
		createQueryCompiler: () => new PostgresQueryCompiler(),
	},
});

const OP_FIXTURES: Record<FilterOp, Filter> = {
	eq: { field: 'stage', op: 'eq', value: 'Open' },
	neq: { field: 'stage', op: 'neq', value: 'Done' },
	contains: { field: 'title', op: 'contains', value: 'alpha' },
	startsWith: { field: 'title', op: 'startsWith', value: 'alp' },
	gt: { field: 'amount', op: 'gt', value: 100 },
	gte: { field: 'amount', op: 'gte', value: 100 },
	lt: { field: 'amount', op: 'lt', value: 500 },
	lte: { field: 'amount', op: 'lte', value: 500 },
	between: { field: 'amount', op: 'between', value: [10, 50] },
	in: { field: 'stage', op: 'in', value: ['Open', 'Done'] },
	notIn: { field: 'stage', op: 'notIn', value: ['Done'] },
	isEmpty: { field: 'notes', op: 'isEmpty' },
	isNotEmpty: { field: 'notes', op: 'isNotEmpty' },
	lastDays: { field: 'start_date', op: 'lastDays', value: 7 },
	nextDays: { field: 'start_date', op: 'nextDays', value: 14 },
};

describe('sql-filter conformance: all 15 FILTER_OPS', () => {
	const app = conformanceContext();
	const fieldsByName = new Map(app.table.fields.map((f) => [f.name, f]));
	const baseCtx = {
		field: (name: string) => fieldsByName.get(name),
		currentUser: 'mem_1',
		currentUserGroups: ['sales'],
		today: '2026-12-25',
		now: new Date('2026-12-25T12:00:00.000Z'),
	};

	it.each(FILTER_OPS)('compiles operator %s cleanly with and without a join tableAlias', (op) => {
		const filter = OP_FIXTURES[op];
		const plain = compileFilter(filter, baseCtx).compile(db);
		expect(plain.sql.length).toBeGreaterThan(0);

		const aliased = compileFilter(filter, { ...baseCtx, tableAlias: 'r0' }).compile(db);
		expect(aliased.sql).toContain('"r0".values');
		expect(aliased.sql).not.toMatch(/(?<!\.)\bvalues\s*->>/);
	});

	it('qualifies date lastDays and nextDays with tableAlias on joined queries', () => {
		const dateField = conformanceField(app, 'start_date');
		const lastSql = compileFilter(
			{ field: dateField.name, op: 'lastDays', value: 30 },
			{
				...baseCtx,
				tableAlias: 'joined_t',
			},
		).compile(db);
		expect(lastSql.sql).toContain('"joined_t".values ->>');

		const nextSql = compileFilter(
			{ field: dateField.name, op: 'nextDays', value: 7 },
			{
				...baseCtx,
				tableAlias: 'joined_t',
			},
		).compile(db);
		expect(nextSql.sql).toContain('"joined_t".values ->>');
	});
});

describe('applyRecordDefaults conformance: all 5 VALUE_SOURCE_KINDS', () => {
	const app = conformanceContext();
	const filterCtx = {
		currentUser: 'mem_alice',
		today: '2026-12-25',
		now: new Date('2026-12-25T12:00:00.000Z'),
		timeZone: 'UTC',
	};

	it('declares capability for every ValueSourceKind', () => {
		expect(Object.keys(VALUE_SOURCE_CAPABILITIES).sort()).toEqual([...VALUE_SOURCE_KINDS].sort());
	});

	it('applies literal, context, expression, and template defaults in dependency order and does not clobber sent values', () => {
		const rtFields = [
			{ field: 'stage', default: { kind: 'literal' as const, value: 'Open' } },
			{ field: 'owner', default: { kind: 'context' as const, ref: 'currentUser' as const } },
			{ field: 'start_date', default: { kind: 'context' as const, ref: 'today' as const } },
			{ field: 'qty', default: { kind: 'expression' as const, cel: '2 + 3' } },
			{ field: 'notes', default: { kind: 'template' as const, template: '{{ stage }}: {{ title }} ({{ qty }})' } },
			{ field: 'body', default: { kind: 'generated' as const, prompt: 'Generate summary' } },
		];
		const sent = { title: 'Widget' };
		const byName: Record<string, unknown> = { ...sent };

		applyRecordDefaults(app.table.fields, rtFields, filterCtx, 'UTC', byName, sent);

		expect(byName.stage).toBe('Open');
		expect(byName.owner).toEqual({ id: 'mem_alice' });
		expect(byName.start_date).toBe('2026-12-25');
		expect(byName.qty).toBe(5);
		expect(byName.notes).toBe('Open: Widget (5)');
		expect(byName.body).toBeUndefined();
	});
});
