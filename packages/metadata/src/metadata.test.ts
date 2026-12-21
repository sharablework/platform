import { describe, expect, it } from 'vitest';
import { crmFixture } from './fixtures.ts';
import {
	coerceCell,
	type DefinitionContext,
	definitionJsonSchemas,
	formatValue,
	idToName,
	inferFieldType,
	jsonSchemaFor,
	makeField,
	mapRecordTypeFields,
	mapViewFields,
	matchesFilter,
	nameToId,
	resolveRecordType,
	resolveView,
	scaffoldViews,
	schemaFor,
	scopeStamp,
	toPathErrors,
	validateFilter,
	validateQuery,
	validateRecordType,
	validateTable,
	validateView,
} from './index.ts';

const fx = crmFixture();
const ctx: DefinitionContext = {
	table: (n) => ({ company: fx.company, contact: fx.contact, deal: fx.deal })[n],
	recordType: (n) => Object.values(fx.recordTypes).find((r) => r.name === n),
	view: () => undefined,
	tableNames: () => ['company', 'contact', 'deal'],
};

describe('tables', () => {
	it('the fixture is valid', () => {
		expect(validateTable(fx.deal, ctx)).toEqual([]);
		expect(validateTable(fx.company, ctx)).toEqual([]);
	});
	it('rejects a formula of the wrong type', () => {
		const t = structuredClone(fx.deal);
		t.fields.find((f) => f.name === 'net_amount')!.formula = "stage == 'Won'";
		expect(validateTable(t, ctx)[0]).toMatchObject({
			path: expect.stringContaining('formula'),
			code: 'invalid_expression',
		});
	});
	it('rejects unknown reference targets and reserved names', () => {
		const t = structuredClone(fx.contact);
		t.fields[3].reference!.targets = ['nope'];
		t.fields[0].name = 'id';
		const codes = validateTable(t, ctx).map((e) => e.code);
		expect(codes).toContain('unknown_table');
		expect(codes).toContain('reserved');
	});
	it('finds formula loops', () => {
		const t = structuredClone(fx.deal);
		t.fields.find((f) => f.name === 'net_amount')!.formula = 'days_to_close * 1.0';
		t.fields.find((f) => f.name === 'days_to_close')!.formula = 'net_amount * 1.0';
		expect(validateTable(t, ctx).some((e) => e.code === 'cycle')).toBe(true);
	});
});

describe('record types', () => {
	it('the fixture record types are valid', () => {
		for (const rt of Object.values(fx.recordTypes)) expect(validateRecordType(rt, ctx)).toEqual([]);
	});
	it('reports bad CEL, unknown fields and option subsets', () => {
		const rt = structuredClone(fx.recordTypes.deal);
		rt.validations = [{ rule: 'amount + stage', message: 'x' }];
		rt.fields.push({ field: 'nope', visible: true });
		rt.fields[3] = { ...rt.fields[3], options: ['Lead', 'Bogus'] };
		const codes = validateRecordType(rt, ctx).map((e) => e.code);
		expect(codes).toEqual(expect.arrayContaining(['invalid_expression', 'unknown_field', 'unknown_option']));
	});
	it('refuses filters on volatile formulas', () => {
		const rt = structuredClone(fx.recordTypes.deal);
		rt.scope = { field: 'days_to_close', op: 'lt', value: 30 };
		expect(validateRecordType(rt, ctx).some((e) => e.code === 'volatile_formula')).toBe(true);
	});
});

describe('resolve and schemaFor', () => {
	const resolved = resolveRecordType(fx.deal, fx.recordTypes.deal);
	it('marks formulas computed and volatile ones unfilterable', () => {
		const days = resolved.fields.find((f) => f.name === 'days_to_close')!;
		expect(days).toMatchObject({ computed: true, volatile: true, readOnly: true });
		expect(days.capabilities.filter).toEqual([]);
		expect(resolved.fields.find((f) => f.name === 'net_amount')!.volatile).toBe(false);
	});
	it('applies role access: hidden and read-only fields', () => {
		const r = resolveRecordType(fx.deal, fx.recordTypes.deal, {
			operations: { create: false, read: true, update: true, delete: false },
			hiddenFields: ['amount'],
			readOnlyFields: ['stage'],
		});
		expect(r.fields.find((f) => f.name === 'amount')).toBeUndefined();
		expect(r.fields.find((f) => f.name === 'stage')!.updateable).toBe(false);
		expect(r.operations).toEqual({ create: false, read: true, update: true, delete: false });
	});
	it('create requires required fields without defaults; accepts labels case-insensitively', () => {
		const s = schemaFor(fx.deal, fx.recordTypes.deal, 'create');
		const ok = s.safeParse({ title: 'Big one', company: 'rec_1', stage: 'qualified', amount: 10.005 });
		expect(ok.success).toBe(true);
		expect(ok.data).toMatchObject({ company: { id: 'rec_1' }, stage: 'Qualified', amount: 10.01 });
		const bad = s.safeParse({ stage: 'Nope', net_amount: 4, bogus: 1 });
		expect(bad.success).toBe(false);
		const paths = toPathErrors(bad.error!, resolved).map((e) => e.path);
		expect(toPathErrors(bad.error!, resolved).find((e) => e.path === 'net_amount')!.message).toBe(
			"'Net amount' can't be changed here.",
		);
		expect(paths).toEqual(expect.arrayContaining(['title', 'company', 'stage', 'net_amount', 'bogus']));
	});
	it('update is partial; null clears optional fields but not required ones', () => {
		const s = schemaFor(fx.deal, fx.recordTypes.deal, 'update');
		expect(s.safeParse({ amount: null }).success).toBe(true);
		expect(s.safeParse({ title: null }).success).toBe(false);
	});
	it('exports a JSON Schema with option enums and AI descriptions', () => {
		const js = jsonSchemaFor(resolved, 'create') as {
			properties: Record<string, { enum?: string[]; description?: string }>;
			required: string[];
		};
		expect(js.required).toEqual(expect.arrayContaining(['title', 'company']));
		expect(js.properties.stage.enum).toEqual(['Lead', 'Qualified', 'Proposal', 'Won', 'Lost', null]);
		expect(js.properties.stage.description).toContain('Lead (Lead)');
		expect(js.properties.net_amount).toBeUndefined();
	});
});

describe('filters', () => {
	it('validates fields, operators and values', () => {
		expect(validateFilter({ field: 'stage', op: 'in', value: ['Won'] }, fx.deal.fields)).toEqual([]);
		const errs = validateFilter(
			{
				and: [
					{ field: 'nope', op: 'eq', value: 1 },
					{ field: 'loss_reason', op: 'eq', value: 'x' },
					{ field: 'amount', op: 'gt', value: 'x' },
				],
			},
			fx.deal.fields,
		);
		expect(errs.map((e) => e.code)).toEqual(['unknown_field', 'unsupported_operator', 'invalid_value']);
	});
	it('evaluates in memory', () => {
		const v = { stage: 'Won', amount: 500, contacts: [{ id: 'a' }, { id: 'b' }], close_date: '2026-03-10' };
		expect(
			matchesFilter(v, {
				and: [
					{ field: 'stage', op: 'eq', value: 'Won' },
					{ field: 'amount', op: 'between', value: [100, 1000] },
				],
			}),
		).toBe(true);
		expect(matchesFilter(v, { field: 'contacts', op: 'eq', value: 'b' })).toBe(true);
		expect(
			matchesFilter(v, { field: 'close_date', op: 'lastDays', value: 7 }, { now: new Date('2026-03-15T00:00:00Z') }),
		).toBe(true);
		expect(matchesFilter(v, { not: { field: 'stage', op: 'in', value: ['Won', 'Lost'] } })).toBe(false);
	});
	it('stamps scope equality values', () => {
		expect(
			scopeStamp({
				and: [
					{ field: 'type', op: 'eq', value: 'Support' },
					{ field: 'x', op: 'gt', value: 1 },
				],
			}),
		).toEqual({ type: 'Support' });
	});
});

describe('names in definitions, ids in storage (§5.2)', () => {
	it('round-trips record types and views', () => {
		const rt = fx.recordTypes.deal;
		const stored = mapRecordTypeFields(rt, nameToId(fx.deal));
		expect(stored.fields[0].field).toMatch(/^fld_/);
		expect(mapRecordTypeFields(stored, idToName(fx.deal))).toEqual(rt);
		const { list, detail } = scaffoldViews(rt, fx.deal);
		for (const v of [list, detail]) {
			const s = mapViewFields(v, nameToId(fx.deal));
			expect(mapViewFields(s, idToName(fx.deal))).toEqual(v);
		}
	});
	it('a rename keeps the stored definition valid', () => {
		const stored = mapRecordTypeFields(fx.recordTypes.deal, nameToId(fx.deal));
		const renamed = structuredClone(fx.deal);
		renamed.fields.find((f) => f.name === 'stage')!.name = 'pipeline_stage';
		const authored = mapRecordTypeFields(stored, idToName(renamed));
		expect(authored.fields.map((f) => f.field)).toContain('pipeline_stage');
	});
});

describe('views and queries', () => {
	it('scaffolded views validate and include board and calendar modes', () => {
		const { list, detail, form } = scaffoldViews(fx.recordTypes.deal, fx.deal);
		const vctx = { ...ctx, view: (n: string) => [list, detail, form].find((v) => v.name === n) };
		expect(list.modes).toEqual(['table', 'cards', 'board', 'calendar']);
		for (const v of [list, detail, form]) expect(validateView(v, vctx)).toEqual([]);
		expect(
			form.sections[0].kind === 'fields' && form.sections[0].layout.rows.flatMap((r) => r.cells.map((c) => c.field)),
		).not.toContain('net_amount');
	});
	it('resolveView drops hidden columns', () => {
		const { list } = scaffoldViews(fx.recordTypes.deal, fx.deal);
		const r = resolveRecordType(fx.deal, fx.recordTypes.deal, {
			operations: { create: true, read: true, update: true, delete: true },
			hiddenFields: ['amount'],
		});
		expect(resolveView(list, r).columns!.map((c) => c.name)).not.toContain('amount');
	});
	it('validates queries', () => {
		const q = {
			id: 'qry_1',
			name: 'by_stage',
			recordType: 'deal',
			groupBy: [{ field: 'stage' }],
			measures: [
				{ name: 'total', fn: 'sum' as const, field: 'amount' },
				{ name: 'n', fn: 'count' as const },
			],
		};
		expect(validateQuery(q, ctx)).toEqual([]);
		expect(validateQuery({ ...q, measures: [{ name: 'x', fn: 'sum', field: 'stage' }] }, ctx)[0].code).toBe('invalid');
		expect(validateQuery({ ...q, groupBy: [{ field: 'days_to_close' }] }, ctx)[0].code).toBe('volatile_formula');
	});
});

describe('display', () => {
	const r = resolveRecordType(fx.deal, fx.recordTypes.deal);
	const f = (n: string) => r.fields.find((x) => x.name === n)!;
	it('formats by metadata', () => {
		expect(formatValue(f('amount'), 1234.5).segments[0].text).toBe('$1,234.50');
		expect(formatValue(f('stage'), 'Won').segments[0]).toMatchObject({ text: 'Won', presentation: 'badge' });
		expect(formatValue(f('close_date'), '2026-03-15').segments[0].text).toBe('Mar 15, 2026');
		expect(formatValue(f('title'), null).isEmpty).toBe(true);
	});
});

describe('spreadsheet inference', () => {
	it('infers types from values', () => {
		expect(inferFieldType(['a@b.co', 'x@y.org']).type).toBe('email');
		expect(inferFieldType(['$1,200', '$30']).type).toBe('currency');
		expect(inferFieldType(['2026-01-02', '2026-02-03']).type).toBe('date');
		expect(inferFieldType(['Yes', 'No', 'yes']).type).toBe('boolean');
		expect(inferFieldType(['Open', 'Closed', 'Open', 'Open', 'Closed'])).toEqual({
			type: 'select',
			options: ['Open', 'Closed'],
		});
		expect(coerceCell('3/4/26', 'date')).toBe('2026-03-04');
		expect(coerceCell('$1,200.50', 'currency')).toBe(1200.5);
	});
});

describe('JSON Schemas', () => {
	it('exports every definition kind', () => {
		const out = definitionJsonSchemas();
		expect(Object.keys(out)).toEqual(
			expect.arrayContaining(['table.json', 'record-type.json', 'view.json', 'app.json', 'policies.json']),
		);
	});
});

describe('lookup and rollup fields', () => {
	it('validates lookup and rollup specs and rejects type mismatches or live sources', () => {
		const company = {
			...fx.company,
			fields: [
				...fx.company.fields,
				makeField({
					name: 'deal_count',
					label: 'Deals',
					type: 'number',
					rollup: { table: 'deal', via: 'company', fn: 'count' },
				}),
				makeField({
					name: 'won_revenue',
					label: 'Won revenue',
					type: 'currency',
					rollup: {
						table: 'deal',
						via: 'company',
						fn: 'sum',
						field: 'amount',
						filter: { field: 'stage', op: 'eq', value: 'Won' },
					},
				}),
			],
		};
		const deal = {
			...fx.deal,
			fields: [
				...fx.deal.fields,
				makeField({
					name: 'company_name',
					label: 'Company name',
					type: 'text',
					lookup: { reference: 'company', field: 'name' },
				}),
			],
		};
		const localCtx = {
			table: (n: string) => (n === 'company' ? company : n === 'deal' ? deal : undefined),
			tableNames: () => ['company', 'contact', 'deal'],
		};
		expect(validateTable(company, localCtx)).toEqual([]);
		expect(validateTable(deal, localCtx)).toEqual([]);

		// Mismatched lookup type fails cleanly
		const badLookup = {
			...deal,
			fields: [
				...fx.deal.fields,
				makeField({
					name: 'company_name',
					label: 'Company name',
					type: 'number',
					lookup: { reference: 'company', field: 'name' },
				}),
			],
		};
		expect(validateTable(badLookup, localCtx)[0]?.code).toBe('type_mismatch');

		// Sum over a text field fails cleanly
		const badRollup = {
			...company,
			fields: [
				...fx.company.fields,
				makeField({
					name: 'bad_sum',
					label: 'Bad sum',
					type: 'number',
					rollup: { table: 'deal', via: 'company', fn: 'sum', field: 'title' },
				}),
			],
		};
		expect(validateTable(badRollup, localCtx)[0]?.code).toBe('invalid');

		// Live target table is rejected cleanly
		const liveDeal = { ...deal, storage: 'live' as const };
		expect(
			validateTable(company, {
				table: (n) => (n === 'company' ? company : n === 'deal' ? liveDeal : undefined),
				tableNames: () => ['company', 'deal'],
			})[0]?.code,
		).toBe('live_source');
	});

	it('resolves lookups and rollups as computed, read-only, and volatile', () => {
		const deal = {
			...fx.deal,
			fields: [
				...fx.deal.fields,
				makeField({
					name: 'company_name',
					label: 'Company name',
					type: 'text',
					lookup: { reference: 'company', field: 'name' },
				}),
			],
		};
		const rt = {
			...fx.recordTypes.deal,
			fields: [...fx.recordTypes.deal.fields, { field: 'company_name', visible: true }],
		};
		const resolved = resolveRecordType(deal, rt);
		const f = resolved.fields.find((x) => x.name === 'company_name')!;
		expect(f).toMatchObject({
			computed: true,
			volatile: true,
			readOnly: true,
			createable: false,
			updateable: false,
			lookup: { reference: 'company', field: 'name' },
		});
		expect(f.capabilities).toEqual({ filter: [], sort: false, search: false, aggregate: false });
	});
});
