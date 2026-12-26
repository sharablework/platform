/**
 * Property-based conformance tests using `fast-check` (ADR 0004 — Tier 1).
 *
 * Verifies universal invariants over generated inputs:
 * - Filter AST parse, validation, `name ↔ id` round-trip, `conditionToCel` ↔ `celToCondition` round-trip,
 *   and `describeCondition` safety (including all `CONTEXT_REFS`!)
 * - Field value schema validation + `formatValue`/`displayText` safety
 * - Theme resolution across all valid theme token combinations
 */
import { check } from '@sharablework/expressions';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	ACCENT_NAMES,
	AppTheme,
	CONTEXT_REFS,
	type Condition,
	celSchemaFor,
	celToCondition,
	conditionToCel,
	conformanceContext,
	describeCondition,
	displayText,
	Filter,
	formatValue,
	idToName,
	mapFilterFields,
	NAV_STYLES,
	NEUTRALS,
	nameToId,
	PERSONALITIES,
	resolveRecordType,
	resolveTheme,
	SURFACES,
	schemaForResolved,
	THEME_FONTS,
	validateFilter,
} from './index.ts';

const app = conformanceContext();
const resolved = resolveRecordType(app.table, app.recordType);
const celSchema = celSchemaFor(app.table.fields);
const toId = nameToId(app.table);
const toName = idToName(app.table);

const safeText = fc
	.string({ minLength: 1, maxLength: 30 })
	.filter((s) => !s.includes('\\') && !s.includes('\n') && !s.includes('\r') && !s.includes("'"));

const validCelConditionArb: fc.Arbitrary<Condition> = fc.oneof(
	fc.record({
		field: fc.constant('title'),
		op: fc.constantFrom('eq' as const, 'neq' as const, 'contains' as const, 'startsWith' as const),
		value: safeText,
	}),
	fc.record({
		field: fc.constant('qty'),
		op: fc.constantFrom('eq' as const, 'neq' as const, 'gt' as const, 'gte' as const, 'lt' as const, 'lte' as const),
		value: fc.integer({ min: 0, max: 10_000 }),
	}),
	fc.record({
		field: fc.constant('stage'),
		op: fc.constantFrom('eq' as const, 'neq' as const),
		value: fc.constantFrom('Open', 'In Progress', 'Done'),
	}),
	fc.record({
		field: fc.constant('stage'),
		op: fc.constantFrom('in' as const, 'notIn' as const),
		value: fc.uniqueArray(fc.constantFrom('Open', 'In Progress', 'Done'), { minLength: 1, maxLength: 3 }),
	}),
	fc.record({
		field: fc.constant('active'),
		op: fc.constant('eq' as const),
		value: fc.boolean(),
	}),
	fc.record({
		field: fc.constant('notes'),
		op: fc.constantFrom('isEmpty' as const, 'isNotEmpty' as const),
	}),
	fc.record({
		field: fc.constant('start_date'),
		op: fc.constantFrom('lastDays' as const, 'nextDays' as const),
		value: fc.integer({ min: 1, max: 365 }),
	}),
);

const validFilterArb: fc.Arbitrary<Filter> = fc.oneof(
	validCelConditionArb,
	fc.record({ and: fc.array(validCelConditionArb, { minLength: 1, maxLength: 4 }) }),
	fc.record({ or: fc.array(validCelConditionArb, { minLength: 1, maxLength: 4 }) }),
);

describe('property-based conformance: Filter AST & Condition CEL round-trip', () => {
	it('parses, validates, maps name↔id losslessly, and describes any generated Filter', () => {
		fc.assert(
			fc.property(validFilterArb, (filter) => {
				expect(Filter.safeParse(filter).success).toBe(true);
				expect(validateFilter(filter, app.table.fields)).toEqual([]);
				expect(mapFilterFields(mapFilterFields(filter, toId), toName)).toEqual(filter);

				const words = describeCondition(filter, app.table.fields);
				expect(words.length).toBeGreaterThan(0);
				expect(words).not.toContain('[object Object]');
				expect(words).not.toContain('undefined');
			}),
			{ numRuns: 100 },
		);
	});

	it('round-trips conditionToCel → celToCondition and produces type-valid CEL', () => {
		fc.assert(
			fc.property(validCelConditionArb, (cond) => {
				const cel = conditionToCel(cond, app.table.fields);
				expect(cel).toBeTruthy();
				if (!cel) return;

				const checked = check(cel, celSchema);
				expect(checked.valid, `invalid CEL generated for ${JSON.stringify(cond)}: ${cel}`).toBe(true);
				expect(checked.type).toBe('bool');

				const back = celToCondition(cel, app.table.fields);
				expect(back).toEqual(cond);
			}),
			{ numRuns: 100 },
		);
	});

	it('describes every ContextRef variant accurately (including currentUserGroups)', () => {
		for (const ref of CONTEXT_REFS) {
			const words = describeCondition({ field: 'owner', op: 'eq', value: { context: ref } }, app.table.fields);
			expect(words.length).toBeGreaterThan(0);
			if (ref === 'currentUserGroups') expect(words).toContain('my teams');
		}
	});
});

describe('property-based conformance: Field schema & display formatting', () => {
	const createSchema = schemaForResolved(resolved, 'create');

	it('accepts and safely formats arbitrary valid records across diverse field types', () => {
		const recordArb = fc.record({
			title: fc.string({ minLength: 1, maxLength: 80 }),
			qty: fc.integer({ min: 0, max: 1_000_000 }),
			amount: fc
				.double({ min: 0, max: 1_000_000, noNaN: true, noDefaultInfinity: true })
				.map((n) => Math.round(n * 100) / 100),
			margin: fc.integer({ min: 0, max: 100 }),
			active: fc.boolean(),
			stage: fc.constantFrom('Open', 'In Progress', 'Done'),
			tags: fc.uniqueArray(fc.constantFrom('Urgent', 'VIP', 'Review'), { maxLength: 3 }),
			start_date: fc
				.integer({ min: 2020, max: 2030 })
				.chain((y) => fc.tuple(fc.constant(y), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 })))
				.map(([y, m, d]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`),
		});

		fc.assert(
			fc.property(recordArb, (rec) => {
				const parsed = createSchema.safeParse(rec);
				expect(parsed.success, `failed on ${JSON.stringify(rec)}`).toBe(true);
				for (const [k, v] of Object.entries(rec)) {
					const rf = resolved.fields.find((f) => f.name === k);
					if (!rf) continue;
					const text = displayText(formatValue(rf, v, { timeZone: 'UTC' }));
					expect(text).not.toContain('[object Object]');
				}
			}),
			{ numRuns: 100 },
		);
	});
});

describe('property-based conformance: AppTheme parsing & resolution', () => {
	it('parses and resolves any combination of valid theme tokens', () => {
		const themeArb = fc.record({
			accent: fc.constantFrom(...ACCENT_NAMES),
			neutral: fc.constantFrom(...NEUTRALS),
			personality: fc.constantFrom(...PERSONALITIES),
			navStyle: fc.constantFrom(...NAV_STYLES),
			surface: fc.constantFrom(...SURFACES),
			font: fc.constantFrom(...THEME_FONTS),
		});

		fc.assert(
			fc.property(themeArb, (t) => {
				expect(AppTheme.safeParse(t).success).toBe(true);
				const res = resolveTheme(t);
				expect(res.accent).toBe(t.accent);
				expect(res.font).toBe(t.font);
			}),
			{ numRuns: 100 },
		);
	});
});
