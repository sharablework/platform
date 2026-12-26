/**
 * Declarative atomic block conformance suite (ADR 0004 — Tier 1).
 *
 * Iterates over the canonical tuples (`FIELD_TYPES`, `PAGE_BLOCK_KINDS`, `CHART_KINDS`, `LIST_MODES`,
 * `VALUE_SOURCE_KINDS`) so adding any new variant automatically exercises parse, validation, negative
 * rejection, name↔ID round-trips, and display formatting.
 */
import { describe, expect, it } from 'vitest';
import {
	Block,
	blockLabel,
	CHART_KIND_CONFORMANCE,
	CHART_KINDS,
	conformanceContext,
	conformanceField,
	displayText,
	FIELD_TYPE_CONFORMANCE,
	FIELD_TYPES,
	formatValue,
	idToName,
	LIST_MODE_CONFORMANCE,
	LIST_MODES,
	mapViewFields,
	nameToId,
	PAGE_BLOCK_CONFORMANCE,
	PAGE_BLOCK_KINDS,
	type PageDef,
	resolveRecordType,
	schemaForResolved,
	VALUE_SOURCE_CONFORMANCE,
	VALUE_SOURCE_KINDS,
	ValueSource,
	type ValueSourceConformanceCase,
	validatePage,
	validateRecordType,
	validateTable,
	validateView,
} from './index.ts';

describe('atomic block conformance: FieldType (18)', () => {
	const app = conformanceContext();
	const resolved = resolveRecordType(app.table, app.recordType);

	it('validates the full 18-type conformance table with zero errors', () => {
		expect(validateTable(app.table, app.ctx)).toEqual([]);
		expect(validateRecordType(app.recordType, app.ctx)).toEqual([]);
	});

	it.each(FIELD_TYPES)('field type %s: accepts valid value, rejects invalid value, formats cleanly', (type) => {
		const spec = FIELD_TYPE_CONFORMANCE[type];
		const field = conformanceField(app, spec.fieldName);
		expect(field.type).toBe(type);

		const createSchema = schemaForResolved(resolved, 'create');
		const ok = createSchema.safeParse({ title: 'Base', [spec.fieldName]: spec.validValue });
		expect(ok.success, `valid value for ${type} should pass schemaForResolved`).toBe(true);

		if ('invalidValue' in spec && spec.invalidValue !== undefined) {
			const bad = createSchema.safeParse({ title: 'Base', [spec.fieldName]: spec.invalidValue });
			expect(bad.success, `invalid value for ${type} should fail schemaForResolved`).toBe(false);
		}

		// Formatting both valid and null values must never throw or emit "[object Object]".
		const resolvedField = resolved.fields.find((f) => f.name === spec.fieldName);
		expect(resolvedField).toBeDefined();
		if (resolvedField) {
			const text = displayText(formatValue(resolvedField, spec.validValue, { timeZone: 'UTC' }));
			expect(text).not.toContain('[object Object]');
			const emptyFormatted = formatValue(resolvedField, null, { timeZone: 'UTC' });
			expect(emptyFormatted).toBeDefined();
		}
	});
});

describe('atomic block conformance: PageBlockKind (15)', () => {
	const app = conformanceContext();

	const makePage = (block: PageDef['layout']['rows'][number]['cells'][number]['block']): PageDef => ({
		id: 'pg_conf',
		name: 'conformance_page',
		label: 'Conformance',
		path: '/conformance',
		kind: 'dashboard',
		layout: { columns: 12, rows: [{ cells: [{ span: 12, block }] }] },
	});

	it.each(PAGE_BLOCK_KINDS)('page block %s: valid fixture passes, negative fails, blockLabel returns text', (kind) => {
		const spec = PAGE_BLOCK_CONFORMANCE[kind];
		expect(spec.valid.kind).toBe(kind);

		const parsed = Block.safeParse(spec.valid);
		expect(parsed.success, `valid ${kind} block should parse`).toBe(true);
		expect(validatePage(makePage(spec.valid), app.ctx)).toEqual([]);
		expect(blockLabel(spec.valid).length).toBeGreaterThan(0);

		// Negative fixture must fail either Zod parse or cross-reference validation.
		const badParsed = Block.safeParse(spec.invalid);
		if (badParsed.success) {
			const errs = validatePage(makePage(badParsed.data), app.ctx);
			expect(errs.length, `negative ${kind} block should fail validatePage`).toBeGreaterThan(0);
		} else {
			expect(badParsed.success).toBe(false);
		}
	});
});

describe('atomic block conformance: ChartKind (10)', () => {
	const app = conformanceContext();

	it.each(CHART_KINDS)('chart kind %s: parses and validates cleanly on a page', (chart) => {
		const block = CHART_KIND_CONFORMANCE[chart];
		expect(block.chart).toBe(chart);
		expect(Block.safeParse(block).success).toBe(true);
		const page: PageDef = {
			id: 'pg_chart',
			name: `chart_${chart.toLowerCase()}`,
			label: `Chart ${chart}`,
			path: `/chart-${chart.toLowerCase()}`,
			kind: 'dashboard',
			layout: { columns: 12, rows: [{ cells: [{ span: 12, block }] }] },
		};
		expect(validatePage(page, app.ctx)).toEqual([]);
	});
});

describe('atomic block conformance: ListMode (6)', () => {
	const app = conformanceContext();

	it.each(LIST_MODES)('list mode %s: valid passes, negative fails, name↔ID round-trip is lossless', (mode) => {
		const spec = LIST_MODE_CONFORMANCE[mode];
		expect(validateView(spec.valid, app.ctx)).toEqual([]);
		expect(validateView(spec.invalid, app.ctx).length).toBeGreaterThan(0);

		const byId = mapViewFields(spec.valid, nameToId(app.table));
		const back = mapViewFields(byId, idToName(app.table));
		expect(back).toEqual(spec.valid);
	});
});

describe('atomic block conformance: ValueSourceKind (5)', () => {
	const app = conformanceContext();

	it.each(VALUE_SOURCE_KINDS)('value source %s: valid fixture passes and negative fails', (kind) => {
		const spec: ValueSourceConformanceCase = VALUE_SOURCE_CONFORMANCE[kind];
		expect(spec.valid.kind).toBe(kind);
		expect(ValueSource.safeParse(spec.valid).success).toBe(true);

		const validRt = {
			...app.recordType,
			fields: app.recordType.fields.map((f) => (f.field === spec.fieldName ? { ...f, default: spec.valid } : f)),
		};
		expect(validateRecordType(validRt, app.ctx)).toEqual([]);

		if ('raw' in spec.invalid) {
			expect(ValueSource.safeParse(spec.invalid.raw).success).toBe(false);
		} else {
			const invalidSpec = spec.invalid;
			const invalidRt = {
				...app.recordType,
				fields: app.recordType.fields.map((f) =>
					f.field === invalidSpec.fieldName ? { ...f, default: invalidSpec.valueSource } : f,
				),
			};
			expect(validateRecordType(invalidRt, app.ctx).length).toBeGreaterThan(0);
		}
	});
});

describe('validator gap regressions (Phase 1 audit fixes)', () => {
	const app = conformanceContext();

	it('validates display.subtitle field & template variables on RecordTypeDef', () => {
		const badField = { ...app.recordType, display: { ...app.recordType.display, subtitle: { field: 'ghost_field' } } };
		expect(validateRecordType(badField, app.ctx).some((e) => e.path === 'display.subtitle.field')).toBe(true);

		const badTpl = {
			...app.recordType,
			display: { ...app.recordType.display, subtitle: { template: '{{ title }} ({{ missing_var }})' } },
		};
		expect(validateRecordType(badTpl, app.ctx).some((e) => e.path === 'display.subtitle.template')).toBe(true);

		const goodTpl = {
			...app.recordType,
			display: { ...app.recordType.display, subtitle: { template: '{{ title }} · {{ stage }}' } },
		};
		expect(validateRecordType(goodTpl, app.ctx)).toEqual([]);
	});

	it('validates rt.actions against ctx.functions', () => {
		const bad = { ...app.recordType, actions: ['does_not_exist'] };
		expect(validateRecordType(bad, app.ctx).some((e) => e.path === 'actions.0' && e.code === 'unknown_action')).toBe(
			true,
		);

		const good = { ...app.recordType, actions: ['quick_create'] };
		expect(validateRecordType(good, app.ctx)).toEqual([]);
	});

	it('validates ListViewDef columns[].renderer against ctx.components and field type', () => {
		const unknownRenderer = {
			...app.listView,
			columns: [{ field: 'stage', renderer: 'no_such_renderer' }],
		};
		expect(
			validateView(unknownRenderer, app.ctx).some(
				(e) => e.path === 'columns.0.renderer' && e.code === 'unknown_component',
			),
		).toBe(true);

		const wrongFieldType = {
			...app.listView,
			columns: [{ field: 'amount', renderer: 'stage_badge' }],
		};
		expect(
			validateView(wrongFieldType, app.ctx).some((e) => e.path === 'columns.0.renderer' && e.code === 'wrong_type'),
		).toBe(true);

		const okRenderer = {
			...app.listView,
			columns: [{ field: 'stage', renderer: 'stage_badge' }],
		};
		expect(validateView(okRenderer, app.ctx)).toEqual([]);
	});

	it('validates target.kind === "page" in validatePage', () => {
		const page: PageDef = {
			id: 'pg_badtarget',
			name: 'bad_target',
			label: 'Bad target',
			path: '/bad-target',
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
									items: [{ label: 'Go', target: { kind: 'page', page: 'ghost_page' } }],
								},
							},
						],
					},
				],
			},
		};
		expect(validatePage(page, app.ctx).some((e) => e.code === 'unknown_page')).toBe(true);
	});
});
