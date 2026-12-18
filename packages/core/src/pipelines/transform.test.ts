import { describe, expect, it } from 'vitest';
import { maskWith, outputId, type PipelineRow, runSteps } from './transform.ts';

const row = (source: string, id: string, values: Record<string, unknown>): PipelineRow => ({
	key: `${source}:${id}`,
	source,
	values,
});
const sources = [
	{ table: 'crm', columns: [] },
	{ table: 'shop', columns: [] },
] as never;

describe('pipeline steps', () => {
	it('tidies text, email domains and phone numbers', () => {
		const out = runSteps(
			{
				sources,
				steps: [
					{ step: 'normalise', columns: ['name'], options: { trim: true, case: 'upper' } },
					{ step: 'normalise', columns: ['email'], options: { trim: true, emailDomain: true } },
					{ step: 'normalise', columns: ['phone'], options: { phoneE164: true } },
				],
			},
			[row('crm', '1', { name: '  ada   park ', email: ' Ada@ACME.Example ', phone: '(555) 010-0100' })],
			{},
		);
		expect(out[0].values).toEqual({ name: 'ADA PARK', email: 'Ada@acme.example', phone: '+15550100100' });
	});

	it('keeps matching rows, and one row per key', () => {
		const rows = [
			row('crm', '1', { email: 'a@x.io', name: 'Ada', phone: null }),
			row('crm', '2', { email: 'a@x.io', name: 'Ada P', phone: '+1 555' }),
			row('crm', '3', { email: 'b@x.io', name: 'Ben', phone: null }),
		];
		const most = runSteps({ sources, steps: [{ step: 'dedupe', keys: ['email'], keep: 'mostComplete' }] }, rows, {});
		expect(most.map((r) => r.values.name)).toEqual(['Ada P', 'Ben']);
		const first = runSteps({ sources, steps: [{ step: 'dedupe', keys: ['email'], keep: 'first' }] }, rows, {});
		expect(first.map((r) => r.values.name)).toEqual(['Ada', 'Ben']);
		const kept = runSteps(
			{ sources, steps: [{ step: 'filter', filter: { field: 'name', op: 'startsWith', value: 'Ada' } }] },
			rows,
			{},
		);
		expect(kept).toHaveLength(2);
	});

	it('merges rows from two sources on a key, the listed source winning each column', () => {
		const out = runSteps(
			{
				sources,
				steps: [
					{
						step: 'combine',
						matchKey: ['email'],
						columnOwners: [{ column: 'phone', sources: ['shop'] }],
					},
				],
			},
			[
				row('crm', '1', { email: 'a@x.io', name: 'Ada Park', phone: '+1 111' }),
				row('shop', '9', { email: 'a@x.io', name: 'ada', phone: '+1 999' }),
				row('shop', '8', { email: 'c@x.io', name: 'Cy', phone: null }),
			],
			{},
		);
		expect(out).toHaveLength(2);
		// Names from the first source listed; the phone from the shop, as its owner.
		expect(out[0].values).toEqual({ email: 'a@x.io', name: 'Ada Park', phone: '+1 999' });
		expect(out[1].values).toEqual({ email: 'c@x.io', name: 'Cy', phone: null });
	});

	it('groups and summarises', () => {
		const out = runSteps(
			{
				sources,
				steps: [
					{
						step: 'aggregate',
						groupBy: ['stage'],
						measures: [
							{ to: 'deals', fn: 'count' },
							{ to: 'total', fn: 'sum', column: 'amount' },
							{ to: 'average', fn: 'avg', column: 'amount' },
							{ to: 'biggest', fn: 'max', column: 'amount' },
						],
					},
				],
			},
			[
				row('crm', '1', { stage: 'Won', amount: 100 }),
				row('crm', '2', { stage: 'Won', amount: 300 }),
				row('crm', '3', { stage: 'Lost', amount: null }),
			],
			{},
		);
		expect(out.map((r) => r.values)).toEqual([
			{ stage: 'Won', deals: 2, total: 400, average: 200, biggest: 300 },
			{ stage: 'Lost', deals: 1, total: 0, average: null, biggest: null },
		]);
		// Keys are stable, so the same group is the same output record every run.
		expect(outputId('pl_1', out[0].key)).toBe(outputId('pl_1', 'a:["Won"]'));
		expect(outputId('pl_2', out[0].key)).not.toBe(outputId('pl_1', out[0].key));
	});

	it('hides values', () => {
		expect(maskWith('4111111111111111', 'partial')).toBe('••••••••••••1111');
		expect(maskWith('ada@x.io', 'full')).toBe('••••••');
		expect(maskWith(42, 'full')).toBeNull();
		expect(maskWith('ada@x.io', 'hash')).toBe(maskWith('ada@x.io', 'hash'));
		expect(maskWith('ada@x.io', 'hash')).toMatch(/^#[0-9a-f]{12}$/);
	});
});
