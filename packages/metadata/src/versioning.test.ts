import { describe, expect, it } from 'vitest';
import { classifyChange } from './classify.ts';
import { crmFixture, emptyApp } from './fixtures.ts';
import { fromPackage, toPackage } from './package.ts';
import { bump, compareVersions, maxSatisfying, resolveLock, satisfies } from './semver.ts';

describe('semver subset', () => {
	it.each([
		['1.2.3', '^1', true],
		['2.0.0', '^1', false],
		['1.4.0', '^1.3', true],
		['1.2.9', '~1.2', true],
		['1.3.0', '~1.2', false],
		['0.2.5', '^0.2', true],
		['0.3.0', '^0.2', false],
		['3.0.0', '>=2.1', true],
		['2.0.1', '2.0.1', true],
		['2.0.2', '2.0.1', false],
	])('%s satisfies %s → %s', (v, r, ok) => expect(satisfies(v, r)).toBe(ok));

	it('bumps and compares', () => {
		expect(bump(undefined, 'minor')).toBe('1.0.0');
		expect(bump('1.2.3', 'patch')).toBe('1.2.4');
		expect(bump('1.2.3', 'minor')).toBe('1.3.0');
		expect(bump('1.2.3', 'major')).toBe('2.0.0');
		expect(['1.10.0', '1.2.0', '1.9.1'].sort(compareVersions)).toEqual(['1.2.0', '1.9.1', '1.10.0']);
		expect(maxSatisfying(['1.0.0', '1.4.0', '2.0.0'], ['^1'])).toBe('1.4.0');
	});
});

describe('resolver', () => {
	const versions = {
		deal_rt: [
			{ version: '1.0.0', dependencies: [{ asset: 'deal', range: '^1' }] },
			{ version: '1.1.0', dependencies: [{ asset: 'deal', range: '^1' }] },
			{ version: '2.0.0', dependencies: [{ asset: 'deal', range: '^2' }] },
		],
		deal: [
			{ version: '1.0.0', dependencies: [] },
			{ version: '1.2.0', dependencies: [] },
			{ version: '2.0.0', dependencies: [] },
		],
	};

	it('chooses the newest version satisfying every range, transitively', () => {
		const r = resolveLock({ uses: [{ asset: 'deal_rt', range: '^1' }], versions });
		expect(r.lock).toEqual({ deal_rt: '1.1.0', deal: '1.2.0' });
		expect(r.conflicts).toEqual([]);
	});

	it('keeps the previous version on a conflict and reports it', () => {
		const r = resolveLock({
			uses: [
				{ asset: 'deal_rt', range: '^2' },
				{ asset: 'deal', range: '^1' },
			],
			versions,
			previous: { deal: '1.2.0', deal_rt: '1.1.0' },
		});
		expect(r.conflicts.map((c) => c.asset)).toEqual(['deal']);
		expect(r.lock.deal).toBe('1.2.0');
	});

	it('reports a conflict with no previous version as unresolved', () => {
		const r = resolveLock({ uses: [{ asset: 'deal', range: '^9' }], versions });
		expect(r.conflicts).toEqual([{ asset: 'deal', ranges: [{ from: 'app', range: '^9' }] }]);
		expect(r.lock).toEqual({});
	});
});

describe('classifyChange', () => {
	const { deal, recordTypes } = crmFixture();

	it('finds no change in identical snapshots', () => {
		expect(classifyChange('table', deal, structuredClone(deal)).level).toBe('none');
	});

	it('treats labels as a patch', () => {
		const to = structuredClone(deal);
		to.label = 'Opportunity';
		to.fields[0].label = 'Name';
		expect(classifyChange('table', deal, to)).toMatchObject({ level: 'patch' });
	});

	it('treats an optional field or an option added as minor', () => {
		const to = structuredClone(deal);
		to.fields.push({ ...to.fields[0], id: 'fld_new', name: 'notes', label: 'Notes', required: false });
		to.fields[3].options?.push({ value: 'Paused', label: 'Paused' });
		const c = classifyChange('table', deal, to);
		expect(c.level).toBe('minor');
		expect(c.items.map((i) => i.reason).sort()).toEqual(["Field 'notes' added", "Option 'Paused' added"]);
	});

	it('treats removing or renaming a field, removing an option or tightening a constraint as major', () => {
		const removed = structuredClone(deal);
		removed.fields = removed.fields.filter((f) => f.name !== 'discount');
		const c = classifyChange('table', deal, removed);
		expect(c.level).toBe('major');
		expect(c.items).toEqual([
			expect.objectContaining({ kind: 'removed', breaking: true, reason: "Field 'discount' removed" }),
		]);

		const renamed = structuredClone(deal);
		renamed.fields[0].name = 'name';
		expect(classifyChange('table', deal, renamed).items[0]).toMatchObject({ kind: 'renamed', level: 'major' });

		const tighter = structuredClone(deal);
		const amount = tighter.fields.find((f) => f.name === 'amount');
		if (amount?.constraints) amount.constraints.min = 10;
		expect(classifyChange('table', deal, tighter).level).toBe('major');
	});

	it('treats a formula change as major (not listed)', () => {
		const to = structuredClone(deal);
		const net = to.fields.find((f) => f.name === 'net_amount');
		if (net) net.formula = 'amount';
		expect(classifyChange('table', deal, to).level).toBe('major');
	});

	it('classifies record type changes', () => {
		const rt = recordTypes.deal;
		const hidden = structuredClone(rt);
		hidden.fields = hidden.fields.filter((f) => f.field !== 'discount');
		expect(classifyChange('recordType', rt, hidden)).toMatchObject({ level: 'major' });
		const exposed = structuredClone(recordTypes.company);
		exposed.ai.expose = true;
		exposed.ai.guidance.read = 'When people ask about customers.';
		expect(classifyChange('recordType', recordTypes.company, exposed).level).toBe('minor');
		const help = structuredClone(rt);
		help.fields[0].helpText = 'What the deal is about';
		expect(classifyChange('recordType', rt, help).level).toBe('patch');
	});
});

describe('package format', () => {
	it('round-trips an app and its local assets', () => {
		const crm = crmFixture();
		const app = emptyApp({ slug: 'crm', name: 'CRM', owner: 'mem_1', assets: ['company', 'deal'] });
		const files = toPackage({
			app,
			local: [
				{ kind: 'table', name: 'company', definition: crm.company as never },
				{ kind: 'recordType', name: 'deal', definition: crm.recordTypes.deal as never },
			],
			shared: [{ kind: 'table', name: 'deal', version: '1.0.0', definition: crm.deal as never }],
			lock: { deal: { kind: 'table', version: '1.0.0', hash: 'abc' } },
		});
		expect(Object.keys(files)).toEqual([
			'README.md',
			'record-types/deal.yaml',
			'sharable.lock.yaml',
			'sharable.yaml',
			'shared/tables/deal@1.0.0.yaml',
			'tables/company.yaml',
		]);
		expect(files['tables/company.yaml']).toContain('$schema: https://schemas.sharable.work/v1/table.json');
		const back = fromPackage(files);
		expect(back.errors).toEqual([]);
		expect(back.app).toEqual(app);
		expect(back.local).toEqual([
			{ kind: 'recordType', name: 'deal', definition: crm.recordTypes.deal },
			{ kind: 'table', name: 'company', definition: crm.company },
		]);
	});

	it('reports broken YAML and unknown files with their paths', () => {
		const r = fromPackage({ 'sharable.yaml': 'slug: x', 'tables/a.yaml': 'name: [', 'stuff/b.yaml': 'a: 1' });
		expect(r.errors.map((e) => e.path)).toEqual(['stuff/b.yaml', 'tables/a.yaml']);
	});
});
