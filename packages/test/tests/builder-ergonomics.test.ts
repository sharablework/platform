// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool and HTTP bodies freely
/**
 * Builder ergonomics polish:
 * - Select lookup fields automatically inherit `options` from the referenced parent field when omitted.
 * - `add_sample_rows` (`sample: true`) can seed rows across any valid lifecycle stage while normal `create` still
 *   strictly enforces `lifecycle.initial`.
 * - Liquid templates support the `percent` filter (`{{ discount | percent }}`).
 * - Builder MCP `get_workspace` exposes real workspace `members`, and `browse_records('@member')` returns them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const live = (p = '') => `/api/w/${ws}/apps/desk/v1${p}`;

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'maker@example.com', 'Maya Maker');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
});

afterAll(async () => {
	await env?.stop();
});

describe('Builder ergonomics polish', () => {
	it('auto-inherits options on select lookups, renders percent filter in templates, and lets sample rows seed across lifecycle stages', async () => {
		const acctRes = await maker.request('PUT', admin('/tables/account'), {
			label: 'Account',
			pluralLabel: 'Accounts',
			storage: 'native',
			fields: [
				{ name: 'name', label: 'Name', type: 'text', required: true },
				{ name: 'tier', label: 'Tier', type: 'select', options: ['Enterprise', 'Mid-Market', 'SMB'] },
			],
		});
		expect(acctRes.status, JSON.stringify(acctRes.body)).toBe(201);

		// Omit `options` on the `select` lookup field — should auto-inherit from `account.tier`!
		const dealRes = await maker.request('PUT', admin('/tables/deal'), {
			label: 'Deal',
			pluralLabel: 'Deals',
			storage: 'native',
			fields: [
				{ name: 'title', label: 'Title', type: 'text', required: true },
				{
					name: 'account',
					label: 'Account',
					type: 'reference',
					reference: { targets: ['account'], cardinality: 'one' },
				},
				{
					name: 'account_tier',
					label: 'Account Tier',
					type: 'select',
					lookup: { reference: 'account', field: 'tier' },
				},
				{ name: 'discount', label: 'Discount', type: 'percent' },
				{ name: 'stage', label: 'Stage', type: 'select', options: ['draft', 'in_review', 'approved', 'closed_won'] },
			],
		});
		expect(dealRes.status, JSON.stringify(dealRes.body)).toBe(201);
		const savedDeal = (await maker.request('GET', admin('/tables/deal'))).body.definition;
		const tierLookup = savedDeal.fields.find((f: any) => f.name === 'account_tier');
		expect(tierLookup.options.map((o: any) => o.value)).toEqual(['Enterprise', 'Mid-Market', 'SMB']);

		// Add strict lifecycle starting in `draft`
		const rtDeal = (await maker.request('GET', admin('/record-types/deal'))).body.definition;
		await maker.request('PUT', admin('/record-types/deal'), {
			...rtDeal,
			lifecycle: {
				field: 'stage',
				initial: 'draft',
				transitions: [
					{ from: 'draft', to: 'in_review' },
					{ from: 'in_review', to: 'approved' },
					{ from: 'approved', to: 'closed_won' },
				],
			},
		});

		await maker.request('PUT', admin('/apps/desk'), {
			name: 'Deal Desk',
			assets: ['account', 'deal'],
			templates: [
				{
					name: 'discount_memo',
					label: 'Discount Memo',
					kind: 'document',
					recordType: 'deal',
					subject: '{{ title }} ({{ discount | percent }})',
					body: 'Requested discount: {{ discount | percent: 1 }}',
				},
			],
		});
		await maker.request('POST', admin('/apps/desk/publish'), { note: 'v1' });

		// Normal user create MUST still enforce lifecycle.initial ('draft')
		const blocked = await maker.request('POST', live('/deal'), { title: 'Skip', stage: 'approved' });
		expect(blocked.status).toBe(422);

		// Sample seeding via RecordsService (`sample: true`) MAY start in any valid stage
		const p = await env.server.core.workspaces.principalFor(maker.userId, ws);
		const seeded = await env.server.core.records.create(
			p,
			'deal',
			{ title: 'Sample Approved Deal', discount: 15, stage: 'approved' },
			{ channel: 'mcp', sample: true },
		);
		expect((seeded as Record<string, unknown>).stage).toBe('approved');

		// Liquid `percent` filter renders cleanly through governed messageTemplates!
		const rendered = await maker.request('POST', live('/_templates/discount_memo/render'), { recordId: seeded.id });
		expect(rendered.status, JSON.stringify(rendered.body)).toBe(200);
		expect(rendered.body.subject).toBe('Sample Approved Deal (15%)');
		expect(rendered.body.text).toContain('Requested discount: 15.0%');
	});

	it('exposes real workspace members, groups CRUD, and sandbox promotion via core & MCP services', async () => {
		const p = await env.server.core.workspaces.principalFor(maker.userId, ws);
		const members = await env.server.core.workspaces.members(p);
		expect(members).toHaveLength(1);
		expect(members[0].email).toBe('maker@example.com');

		// Verify Groups service (used by list_groups / upsert_group / delete_group MCP tools)
		const created = await env.server.core.groups.create(p, {
			displayName: 'Deal Desk Team',
			memberIds: [members[0].id],
		});
		expect(created.name).toBe('deal_desk_team');
		expect(created.members).toHaveLength(1);
		const listed = await env.server.core.groups.list(p);
		expect(listed.some((g) => g.id === created.id)).toBe(true);
		await env.server.core.groups.remove(p, created.id);
		expect((await env.server.core.groups.list(p)).some((g) => g.id === created.id)).toBe(false);

		// Verify Environment Promotion diff & promote (used by promotion_diff / promote_app MCP tools)
		await env.server.core.environments.create(p, 'staging');
		const diff = await env.server.core.environments.promotionDiff(p, 'desk', { from: 'staging' });
		expect(diff.fromEnvironment).toBe('staging');
		expect(diff.ready).toBe(true);
		const promoted = await env.server.core.environments.promote(p, 'desk', {
			from: 'staging',
			note: 'Promoted via MCP test',
		});
		expect(promoted.published.version.number).toBeGreaterThanOrEqual(2);
	});
});
