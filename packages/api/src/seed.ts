/**
 * The Phase 1 exit app: a small CRM with three native tables (companies, contacts, deals), references,
 * a validation rule and formulas, built through the same Admin API calls a maker's Studio session makes.
 */
import type { Core, RecordPrincipal } from '@sharablework/core';
import { crmFixture, emptyApp, type RecordTypeDef, type TableDef } from '@sharablework/metadata';

function tableInput(t: TableDef): Record<string, unknown> {
	const { id: _id, ...rest } = t;
	return rest;
}

function recordTypeInput(rt: RecordTypeDef): Record<string, unknown> {
	const { id: _id, ...rest } = rt;
	return rest;
}

export interface SeedResult {
	app: string;
	companies: string[];
	deals: string[];
}

export async function seedCrm(
	core: Core,
	p: RecordPrincipal,
	opts: { slug?: string; sampleData?: boolean } = {},
): Promise<SeedResult> {
	const crm = crmFixture();
	for (const t of [crm.company, crm.contact, crm.deal]) await core.definitions.put(p, 'table', t.name, tableInput(t));
	// The default record types exist now; give deals their rules, and add the scoped "open deal" type.
	const deal = crm.recordTypes.deal;
	await core.definitions.put(p, 'recordType', 'deal', {
		fields: deal.fields,
		validations: deal.validations,
		ai: deal.ai,
	});
	await core.definitions.put(p, 'recordType', 'open_deal', recordTypeInput(crm.recordTypes.openDeal));
	const slug = opts.slug ?? 'crm';
	const app = emptyApp({
		slug,
		name: 'CRM',
		description: 'Companies, contacts and the deals pipeline.',
		icon: 'briefcase',
		owner: p.memberId ?? '',
		assets: ['company', 'contact', 'deal', 'open_deal'],
		navigation: [
			{ kind: 'view', view: 'open_deal_list', label: 'Pipeline' },
			{ kind: 'view', view: 'deal_list', label: 'All deals' },
			{ kind: 'view', view: 'company_list', label: 'Companies' },
			{ kind: 'view', view: 'contact_list', label: 'Contacts' },
		],
	});
	const { id: _id, ...appInput } = app;
	await core.definitions.put(p, 'app', slug, appInput);

	const result: SeedResult = { app: slug, companies: [], deals: [] };
	if (opts.sampleData === false) return result;
	const companies = [
		{ name: 'Acme Robotics', industry: 'Manufacturing', website: 'https://acme.example', employees: 420 },
		{ name: 'Bluebird Health', industry: 'Healthcare', website: 'https://bluebird.example', employees: 85 },
		{ name: 'Cedar Software', industry: 'Software', website: 'https://cedar.example', employees: 37 },
	];
	for (const c of companies) result.companies.push((await core.records.create(p, 'company', c, { channel: 'ui' })).id);
	const contacts = [
		{ full_name: 'Ada Park', email: 'ada@acme.example', company: result.companies[0] },
		{ full_name: 'Ben Ortiz', email: 'ben@bluebird.example', company: result.companies[1] },
		{ full_name: 'Chen Li', email: 'chen@cedar.example', phone: '+1 555 0100', company: result.companies[2] },
	];
	const contactIds: string[] = [];
	for (const c of contacts) contactIds.push((await core.records.create(p, 'contact', c, { channel: 'ui' })).id);
	const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
	const deals = [
		{
			title: 'Warehouse automation',
			company: result.companies[0],
			contacts: [contactIds[0]],
			stage: 'Proposal',
			amount: 120000,
			discount: 10,
			close_date: inDays(21),
		},
		{
			title: 'Clinic scheduling',
			company: result.companies[1],
			contacts: [contactIds[1]],
			stage: 'Qualified',
			amount: 45000,
			discount: 0,
			close_date: inDays(45),
		},
		{
			title: 'Developer seats',
			company: result.companies[2],
			contacts: [contactIds[2]],
			stage: 'Won',
			amount: 18000,
			discount: 5,
			close_date: inDays(-7),
		},
		{
			title: 'Line sensors pilot',
			company: result.companies[0],
			stage: 'Lost',
			amount: 30000,
			loss_reason: 'Chose an in-house build.',
			close_date: inDays(-20),
		},
		{ title: 'Patient portal', company: result.companies[1], stage: 'Lead', amount: 60000, close_date: inDays(90) },
	];
	for (const d of deals) result.deals.push((await core.records.create(p, 'deal', d, { channel: 'ui' })).id);
	return result;
}
