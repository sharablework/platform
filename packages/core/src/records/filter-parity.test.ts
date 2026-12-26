/**
 * Property-based SQL filter safety, alias qualification, and in-memory `matchesFilter` algebra tests (ADR 0004).
 */
import { type Condition, conformanceContext, type Filter, matchesFilter, validateFilter } from '@sharablework/metadata';
import * as fc from 'fast-check';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { describe, expect, it } from 'vitest';
import { compileFilter } from './sql-filter.ts';

const db = new Kysely<unknown>({
	dialect: {
		createAdapter: () => new PostgresAdapter(),
		createDriver: () => new DummyDriver(),
		createIntrospector: (d) => new PostgresIntrospector(d),
		createQueryCompiler: () => new PostgresQueryCompiler(),
	},
});

const app = conformanceContext();
const fieldsByName = new Map(app.table.fields.map((f) => [f.name, f]));
const baseCtx = {
	field: (n: string) => fieldsByName.get(n),
	currentUser: 'mem_1',
	currentUserGroups: ['enterprise', 'sales'],
	today: '2026-12-25',
	now: new Date('2026-12-25T12:00:00.000Z'),
};

const hostileStrings = fc.oneof(
	fc.string({ minLength: 1, maxLength: 40 }),
	fc.constantFrom("'; DROP TABLE records; --", '" OR 1=1 --', '100%_test\\slash', '$\\{sql.raw("boom")\\}'),
);

const leafArb: fc.Arbitrary<Condition> = fc.oneof(
	fc.record({
		field: fc.constant('title'),
		op: fc.constantFrom('eq' as const, 'neq' as const, 'contains' as const, 'startsWith' as const),
		value: hostileStrings,
	}),
	fc.record({
		field: fc.constant('amount'),
		op: fc.constantFrom('eq' as const, 'neq' as const, 'gt' as const, 'gte' as const, 'lt' as const, 'lte' as const),
		value: fc.integer({ min: 0, max: 100_000 }),
	}),
	fc.record({
		field: fc.constant('amount'),
		op: fc.constant('between' as const),
		value: fc.tuple(fc.integer({ min: 0, max: 500 }), fc.integer({ min: 501, max: 10_000 })),
	}),
	fc.record({
		field: fc.constant('stage'),
		op: fc.constantFrom('in' as const, 'notIn' as const),
		value: fc.uniqueArray(fc.constantFrom('Open', 'In Progress', 'Done'), { minLength: 1, maxLength: 3 }),
	}),
	fc.record({
		field: fc.constant('notes'),
		op: fc.constantFrom('isEmpty' as const, 'isNotEmpty' as const),
	}),
	fc.record({
		field: fc.constant('start_date'),
		op: fc.constantFrom('lastDays' as const, 'nextDays' as const),
		value: fc.integer({ min: 1, max: 90 }),
	}),
);

const filterAstArb: fc.Arbitrary<Filter> = fc.letrec((tie) => ({
	tree: fc.oneof(
		{ depthSize: 'small', withCrossShrink: true },
		leafArb,
		fc.record({ and: fc.array(tie('tree') as fc.Arbitrary<Filter>, { minLength: 1, maxLength: 3 }) }),
		fc.record({ or: fc.array(tie('tree') as fc.Arbitrary<Filter>, { minLength: 1, maxLength: 3 }) }),
		fc.record({ not: tie('tree') as fc.Arbitrary<Filter> }),
	),
})).tree;

describe('property-based SQL filter safety & alias qualification', () => {
	it('compiles every valid generated Filter AST with bound parameters (never interpolating hostile strings) and qualified tableAlias', () => {
		fc.assert(
			fc.property(filterAstArb, (filter) => {
				expect(validateFilter(filter, app.table.fields)).toEqual([]);

				const compiled = compileFilter(filter, { ...baseCtx, tableAlias: 't_join' }).compile(db);
				expect(compiled.sql.length).toBeGreaterThan(0);
				// Hostile SQL payloads must NEVER appear inline in SQL text.
				expect(compiled.sql).not.toContain('DROP TABLE');
				expect(compiled.sql).not.toContain('OR 1=1');
				// Every `values` reference must be qualified with the join alias.
				expect(compiled.sql).not.toMatch(/(?<!\.)\bvalues\s*->>/);
				expect(compiled.sql).not.toMatch(/(?<!\.)\bvalues\s*->/);
			}),
			{ numRuns: 100 },
		);
	});
});

describe('property-based matchesFilter boolean algebra invariants', () => {
	const rowArb = fc.record({
		title: fc.constantFrom('Alpha', 'Beta', 'Gamma', ''),
		amount: fc.integer({ min: 0, max: 2000 }),
		stage: fc.constantFrom('Open', 'In Progress', 'Done'),
		notes: fc.constantFrom(null, '', 'has note'),
		start_date: fc.constantFrom('2026-12-20', '2026-12-25', '2027-01-05'),
	});

	it('obeys double negation, De Morgan laws, and conjunction/disjunction semantics', () => {
		fc.assert(
			fc.property(rowArb, leafArb, leafArb, (row, a, b) => {
				const ma = matchesFilter(row, a, baseCtx);
				const mb = matchesFilter(row, b, baseCtx);
				expect(matchesFilter(row, { not: { not: a } }, baseCtx)).toBe(ma);
				expect(matchesFilter(row, { and: [a, b] }, baseCtx)).toBe(ma && mb);
				expect(matchesFilter(row, { or: [a, b] }, baseCtx)).toBe(ma || mb);
				expect(matchesFilter(row, { not: { and: [a, b] } }, baseCtx)).toBe(
					matchesFilter(row, { or: [{ not: a }, { not: b }] }, baseCtx),
				);
			}),
			{ numRuns: 150 },
		);
	});
});
