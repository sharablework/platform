/**
 * A small CRM used by tests across packages and by `pnpm seed`: the Phase 1 exit app (three native tables with
 * references, validations and formulas).
 */
import type { AppDef, RecordTypeDef, TableDef } from './definitions.ts';
import { MEMBER_TARGET } from './fields.ts';
import { newId } from './ids.ts';
import { defaultRecordType, makeNativeTable } from './scaffold.ts';

export interface CrmFixture {
	company: TableDef;
	contact: TableDef;
	deal: TableDef;
	recordTypes: { company: RecordTypeDef; contact: RecordTypeDef; deal: RecordTypeDef; openDeal: RecordTypeDef };
}

export function crmFixture(): CrmFixture {
	const company = makeNativeTable({
		label: 'Company',
		pluralLabel: 'Companies',
		fields: [
			{ label: 'Name', type: 'text', required: true, constraints: { maxLength: 120 } },
			{ label: 'Industry', type: 'select', options: ['Software', 'Retail', 'Manufacturing', 'Healthcare'] },
			{ label: 'Website', type: 'url' },
			{ label: 'Employees', type: 'number', constraints: { min: 0, scale: 0 } },
		],
	});
	const contact = makeNativeTable({
		label: 'Contact',
		fields: [
			{ label: 'Full name', name: 'full_name', type: 'text', required: true },
			{ label: 'Email', type: 'email' },
			{ label: 'Phone', type: 'phone' },
			{ label: 'Company', type: 'reference', reference: { targets: ['company'], cardinality: 'one' } },
		],
	});
	const deal = makeNativeTable({
		label: 'Deal',
		fields: [
			{ label: 'Title', type: 'text', required: true },
			{ label: 'Company', type: 'reference', required: true, reference: { targets: ['company'], cardinality: 'one' } },
			{ label: 'Contacts', type: 'reference', reference: { targets: ['contact'], cardinality: 'many' } },
			{
				label: 'Stage',
				type: 'select',
				options: ['Lead', 'Qualified', 'Proposal', 'Won', 'Lost'],
				role: 'status',
				defaultValue: 'Lead',
			},
			{ label: 'Amount', type: 'currency', constraints: { currencyCode: 'USD', scale: 2, min: 0 } },
			{ label: 'Discount', type: 'percent', constraints: { min: 0, max: 100 } },
			{
				label: 'Net amount',
				name: 'net_amount',
				type: 'currency',
				formula: 'amount * (1.0 - (discount == null ? 0.0 : discount) / 100.0)',
				constraints: { currencyCode: 'USD' },
			},
			{ label: 'Close date', name: 'close_date', type: 'date' },
			{ label: 'Days to close', name: 'days_to_close', type: 'number', formula: 'daysBetween(today(), close_date)' },
			{ label: 'Loss reason', name: 'loss_reason', type: 'longText' },
			{ label: 'Owner', type: 'reference', reference: { targets: [MEMBER_TARGET], cardinality: 'one' }, role: 'owner' },
		],
	});
	const dealRt = defaultRecordType(deal, {
		validations: [
			{
				rule: '!((stage == "Lost") && (isEmpty(loss_reason)))',
				message: 'Say why the deal was lost.',
				fields: ['loss_reason'],
			},
		],
		ai: {
			expose: true,
			guidance: { read: 'When the user asks about deals, the pipeline or revenue.' },
			confirmWrites: { create: false, update: false, delete: true },
		},
	});
	dealRt.fields = dealRt.fields.map((f) => {
		if (f.field === 'loss_reason') return { ...f, visibleWhen: "stage == 'Lost'" };
		if (f.field === 'owner') return { ...f, default: { kind: 'context', ref: 'currentUser' } };
		return f;
	});
	const openDeal: RecordTypeDef = {
		...defaultRecordType(deal),
		id: newId('rt'),
		name: 'open_deal',
		label: 'Open deal',
		pluralLabel: 'Open deals',
		scope: { field: 'stage', op: 'in', value: ['Lead', 'Qualified', 'Proposal'] },
		operations: { create: false, read: true, update: true, delete: false },
	};
	return {
		company,
		contact,
		deal,
		recordTypes: { company: defaultRecordType(company), contact: defaultRecordType(contact), deal: dealRt, openDeal },
	};
}

export function emptyApp(overrides: Partial<AppDef> & Pick<AppDef, 'slug' | 'name' | 'owner'>): AppDef {
	return {
		id: newId('app'),
		editors: [],
		assets: [],
		uses: [],
		updates: 'compatible',
		navigation: [],
		roles: [],
		audience: { kind: 'workspace' },
		mcp: { enabled: true, toolStyle: 'generic' },
		api: { enabled: true },
		...overrides,
	};
}
