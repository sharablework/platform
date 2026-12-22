// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Complete app deletion: preflight dependency plan (`delete-plan`) and permanent deletion (`DELETE /apps/:app`),
 * covering shared Library tables, cross-app draft & live references, reverse references/pipelines, cross-workspace
 * table shares, `keepTables`, legal hold blockers, co-builder permissions, external domain detach, MCP tools, and CLI.
 */
import { Api, deleteApp as cliDeleteApp, planDeleteApp as cliPlanDeleteApp } from '@sharablework/cli';
import { createLocalDomains } from '@sharablework/platform-local';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let ws: string;
let wsId: string;
const edge = createLocalDomains();
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const appData = (slug: string, p = '') => `/api/w/${ws}/apps/${slug}/v1${p}`;

async function ok(p: Promise<{ status: number; body: any }>) {
	const r = await p;
	if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}

async function createSimpleTable(client: Client, name: string, extraFields: any[] = []) {
	return ok(
		client.request('PUT', admin(`/tables/${name}`), {
			label: name[0].toUpperCase() + name.slice(1),
			pluralLabel: `${name[0].toUpperCase() + name.slice(1)}s`,
			fields: [{ name: 'title', label: 'Title', type: 'text', required: true }, ...extraFields],
		}),
	);
}

async function createSimpleApp(
	client: Client,
	slug: string,
	name: string,
	assets: string[],
	extra: Record<string, unknown> = {},
) {
	return ok(
		client.request('PUT', admin(`/apps/${slug}`), {
			name,
			assets,
			navigation: assets
				.filter((a) => !a.includes(':') || a.startsWith('recordType:'))
				.map((a) => ({
					kind: 'view',
					view: `${a.replace(/^recordType:/, '')}_list`,
				})),
			...extra,
		}),
	);
}

beforeAll(async () => {
	env = await startTestEnv({ host: { domains: edge } });
	owner = await signUp(env, 'owner@example.com', 'Olivia Owner');
	const me = (await owner.request('GET', '/api/me')).body;
	ws = me.workspaces[0].slug;
	wsId = me.workspaces[0].id;
}, 120_000);

afterAll(async () => {
	await env?.stop();
});

describe('complete app deletion', () => {
	it('completely deletes an exclusive published app, its data across environments, integrations, chats, and custom domain', async () => {
		await createSimpleTable(owner, 'solo_task');
		await createSimpleApp(owner, 'solo-app', 'Solo App', ['solo_task'], { audience: { kind: 'public' } });
		await ok(owner.request('POST', admin('/apps/solo-app/publish'), { note: 'v1' }));

		// Add records in production and a sandbox environment.
		const rec = await ok(owner.request('POST', appData('solo-app', '/solo_task'), { title: 'Prod task' }));
		await ok(owner.request('POST', admin('/environments'), { name: 'staging' }));
		await ok(owner.request('POST', admin('/records/solo_task?env=staging'), { title: 'Sandbox task' }));

		// Add API key, webhook, custom domain, access grant, and a build chat.
		const key = await ok(owner.request('POST', admin('/apps/solo-app/api-keys'), { label: 'CI key' }));
		await ok(
			owner.request('POST', admin('/apps/solo-app/webhooks'), {
				url: 'https://hooks.example.test/solo',
				events: ['record.created'],
			}),
		);
		await ok(owner.request('POST', admin('/apps/solo-app/domains'), { domain: 'solo.example.org' }));
		expect(edge.attached.has('solo.example.org')).toBe(true);

		const guest = await signUp(env, 'guest-solo@example.com', 'Gus Guest');
		await ok(owner.request('POST', admin('/members'), { email: 'guest-solo@example.com', role: 'member' }));
		await ok(
			owner.request('POST', admin('/apps/solo-app/people'), {
				people: ['guest-solo@example.com'],
				level: 'view',
			}),
		);
		const ownerPrincipal = await env.server.core.workspaces.principalFor(owner.userId, ws);
		await env.server.core.db.systemWrite('seed-chat').run((tx) =>
			tx
				.insertInto('assistant_conversations')
				.values({
					workspace_id: wsId,
					id: 'cnv_solo_1',
					member_id: ownerPrincipal.memberId!,
					app_slug: 'solo-app',
					title: 'Build solo app',
					messages: JSON.stringify([]) as never,
				})
				.execute(),
		);

		// Check AppSummary exposes `canDelete`.
		const listBefore = await ok(owner.request('GET', `/api/w/${ws}/apps`));
		expect(listBefore.items.find((a: any) => a.slug === 'solo-app')).toMatchObject({
			canBuild: true,
			canDelete: true,
		});
		const guestList = await ok(guest.request('GET', `/api/w/${ws}/apps`));
		expect(guestList.items.find((a: any) => a.slug === 'solo-app')).toMatchObject({
			canBuild: false,
			canDelete: false,
		});

		// Preflight delete plan reports everything accurately.
		const plan = await ok(owner.request('GET', admin('/apps/solo-app/delete-plan')));
		expect(plan.canDelete).toBe(true);
		expect(plan.blockers).toEqual([]);
		expect(plan.willDelete.tables).toEqual([
			expect.objectContaining({
				name: 'solo_task',
				recordCount: 2,
				environmentCounts: { production: 1, staging: 1 },
			}),
		]);
		expect(plan.willDelete.versions).toBe(1);
		expect(plan.willDelete.apiKeys).toBe(1);
		expect(plan.willDelete.webhooks).toBe(1);
		expect(plan.willDelete.customDomains).toEqual(['solo.example.org']);
		expect(plan.willDelete.conversations).toBe(1);
		expect(plan.willDelete.peopleWithAccess).toBeGreaterThanOrEqual(1);
		expect(plan.willKeep).toEqual([]);

		// Wrong confirmation slug is refused.
		const wrong = await owner.request('DELETE', admin('/apps/solo-app'), { confirm: 'wrong-slug' });
		expect(wrong.status).toBe(422);

		// API key cannot delete an app.
		const byKey = await env.server.app.request(admin('/apps/solo-app'), {
			method: 'DELETE',
			headers: { authorization: `Bearer ${key.token}`, 'content-type': 'application/json' },
			body: JSON.stringify({ confirm: 'solo-app' }),
		});
		expect([401, 403]).toContain(byKey.status);

		// Perform complete deletion.
		const deleted = await ok(owner.request('DELETE', admin('/apps/solo-app'), { confirm: 'solo-app' }));
		expect(deleted.deleted).toBe(true);
		expect(deleted.detachedDomains).toEqual(['solo.example.org']);
		expect(edge.attached.has('solo.example.org')).toBe(false);

		// App, table, records, versions, keys, webhooks, domains, access, chats are all gone.
		expect((await owner.request('GET', admin('/apps/solo-app'))).status).toBe(404);
		expect((await owner.request('GET', admin('/tables/solo_task'))).status).toBe(404);
		const dbCounts = await env.server.core.db.systemRead('verify-solo-deleted').run(async (tx) => ({
			defs: await tx
				.selectFrom('definitions')
				.select('id')
				.where('workspace_id', '=', wsId)
				.where('name', 'in', ['solo-app', 'solo_task'])
				.execute(),
			records: await tx
				.selectFrom('records')
				.select('id')
				.where('workspace_id', '=', wsId)
				.where('id', '=', rec.id)
				.execute(),
			chats: await tx
				.selectFrom('assistant_conversations')
				.select('id')
				.where('workspace_id', '=', wsId)
				.where('app_slug', '=', 'solo-app')
				.execute(),
			live: await tx
				.selectFrom('app_live')
				.select('app_id')
				.where('workspace_id', '=', wsId)
				.where('app_id', '=', deleted.app.id)
				.execute(),
			keys: await tx
				.selectFrom('api_keys')
				.select('id')
				.where('workspace_id', '=', wsId)
				.where('app_id', '=', deleted.app.id)
				.execute(),
			webhooks: await tx
				.selectFrom('webhooks')
				.select('id')
				.where('workspace_id', '=', wsId)
				.where('app_id', '=', deleted.app.id)
				.execute(),
			audit: await tx
				.selectFrom('audit_log')
				.select(['action', 'target_id'])
				.where('workspace_id', '=', wsId)
				.where('action', '=', 'app.delete')
				.where('target_id', '=', deleted.app.id)
				.execute(),
		}));
		expect(dbCounts.defs).toEqual([]);
		expect(dbCounts.records).toEqual([]);
		expect(dbCounts.chats).toEqual([]);
		expect(dbCounts.live).toEqual([]);
		expect(dbCounts.keys).toEqual([]);
		expect(dbCounts.webhooks).toEqual([]);
		expect(dbCounts.audit).toHaveLength(1);

		// Slug can be reused cleanly after deletion.
		await createSimpleTable(owner, 'solo_reborn');
		await createSimpleApp(owner, 'solo-app', 'Solo App Reborn', ['solo_reborn']);
		expect((await owner.request('GET', admin('/apps/solo-app'))).status).toBe(200);
		await ok(owner.request('DELETE', admin('/apps/solo-app'), { confirm: 'solo-app' }));
	});

	it('protects shared Library tables and removes the deleted app from Library usedBy', async () => {
		await createSimpleTable(owner, 'shared_customer');
		await createSimpleTable(owner, 'local_note');
		await createSimpleApp(owner, 'lib-app', 'Library Consumer', ['shared_customer', 'local_note']);
		await ok(owner.request('POST', admin('/apps/lib-app/publish'), {}));
		await ok(owner.request('POST', admin('/records/shared_customer'), { title: 'Acme Corp' }));

		// Share `recordType:shared_customer` to the workspace Library (which also shares `table:shared_customer`).
		await ok(owner.request('POST', admin('/assets/recordType%3Ashared_customer/share'), {}));
		await ok(owner.request('POST', admin('/apps/lib-app/publish'), {}));

		const assetBefore = await ok(owner.request('GET', admin('/assets/table%3Ashared_customer')));
		expect(assetBefore.usedBy.some((u: any) => u.app === 'lib-app')).toBe(true);

		const plan = await ok(owner.request('GET', admin('/apps/lib-app/delete-plan')));
		expect(plan.willDelete.tables.map((t: any) => t.name)).toEqual(['local_note']);
		expect(plan.willKeep).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'table',
					name: 'shared_customer',
					reasons: expect.arrayContaining([expect.stringMatching(/Library/i)]),
				}),
			]),
		);

		await ok(owner.request('DELETE', admin('/apps/lib-app'), { confirm: 'lib-app' }));

		// Local table is gone; shared table and its record survive; Library usedBy is clean.
		expect((await owner.request('GET', admin('/tables/local_note'))).status).toBe(404);
		expect((await owner.request('GET', admin('/tables/shared_customer'))).status).toBe(200);
		const recs = await ok(owner.request('GET', admin('/records/shared_customer')));
		expect(recs.items).toHaveLength(1);
		const assetAfter = await ok(owner.request('GET', admin('/assets/table%3Ashared_customer')));
		expect(assetAfter.usedBy.some((u: any) => u.app === 'lib-app')).toBe(false);
	});

	it('protects unscoped tables referenced by another unpublished app draft', async () => {
		await createSimpleTable(owner, 'common_item');
		await createSimpleTable(owner, 'only_a');
		await createSimpleApp(owner, 'draft-a', 'Draft A', ['common_item', 'only_a']);
		await createSimpleApp(owner, 'draft-b', 'Draft B', ['common_item']);
		await ok(owner.request('POST', admin('/records/common_item'), { title: 'Kept item' }));

		const plan = await ok(owner.request('GET', admin('/apps/draft-a/delete-plan')));
		expect(plan.willDelete.tables.map((t: any) => t.name)).toEqual(['only_a']);
		expect(plan.willKeep).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'table',
					name: 'common_item',
					reasons: expect.arrayContaining(['Used by Draft B']),
				}),
			]),
		);

		await ok(owner.request('DELETE', admin('/apps/draft-a'), { confirm: 'draft-a' }));
		expect((await owner.request('GET', admin('/tables/only_a'))).status).toBe(404);
		expect((await owner.request('GET', admin('/tables/common_item'))).status).toBe(200);
		expect((await ok(owner.request('GET', appData('draft-b', '/common_item')))).items).toHaveLength(1);

		await ok(owner.request('DELETE', admin('/apps/draft-b'), { confirm: 'draft-b' }));
		expect((await owner.request('GET', admin('/tables/common_item'))).status).toBe(404);
	});

	it('protects tables pinned by another app’s live published version even when dropped from its draft', async () => {
		await createSimpleTable(owner, 'pinned_tbl');
		await createSimpleTable(owner, 'other_tbl');
		await createSimpleApp(owner, 'pin-owner', 'Pin Owner', ['pinned_tbl']);
		await createSimpleApp(owner, 'pin-reader', 'Pin Reader', ['pinned_tbl', 'other_tbl']);
		// Share pinned_tbl so Pin Reader locks it in its published version, then remove it from Pin Reader's draft.
		await ok(owner.request('POST', admin('/assets/recordType%3Apinned_tbl/share'), {}));
		await ok(owner.request('POST', admin('/apps/pin-reader/publish'), {}));
		await ok(
			owner.request('PUT', admin('/apps/pin-reader'), {
				assets: ['other_tbl'],
				uses: [],
				navigation: [{ kind: 'view', view: 'other_tbl_list' }],
			}),
		);

		const plan = await ok(owner.request('GET', admin('/apps/pin-owner/delete-plan')));
		expect(plan.willKeep).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'table',
					name: 'pinned_tbl',
					reasons: expect.arrayContaining([expect.stringMatching(/published app Pin Reader/i)]),
				}),
			]),
		);

		await ok(owner.request('DELETE', admin('/apps/pin-owner'), { confirm: 'pin-owner' }));
		expect((await owner.request('GET', admin('/tables/pinned_tbl'))).status).toBe(200);
		await ok(owner.request('DELETE', admin('/apps/pin-reader'), { confirm: 'pin-reader' }));
	});

	it('protects reverse-referenced tables and pipelines via fixed-point closure and clears dangling scope', async () => {
		await createSimpleTable(owner, 'parent_org');
		await createSimpleTable(owner, 'ephemeral_log');
		await createSimpleApp(owner, 'ref-app', 'Ref App', ['parent_org', 'ephemeral_log']);
		await ok(owner.request('POST', admin('/apps/ref-app/publish'), {}));

		// Another standalone table outside `ref-app` links to `parent_org`.
		await createSimpleTable(owner, 'external_invoice', [
			{
				name: 'org',
				label: 'Org',
				type: 'reference',
				reference: { targets: ['parent_org'], cardinality: 'one' },
			},
		]);

		const plan = await ok(owner.request('GET', admin('/apps/ref-app/delete-plan')));
		expect(plan.willDelete.tables.map((t: any) => t.name)).toEqual(['ephemeral_log']);
		expect(plan.willKeep).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'table',
					name: 'parent_org',
					reasons: expect.arrayContaining([expect.stringMatching(/external_invoice/)]),
				}),
			]),
		);

		await ok(owner.request('DELETE', admin('/apps/ref-app'), { confirm: 'ref-app' }));

		// `parent_org` survives AND its `scope` was cleared from the deleted app's ID to `null`.
		const scopeRow = await env.server.core.db
			.systemRead('check-scope')
			.run((tx) =>
				tx
					.selectFrom('definitions')
					.select('scope')
					.where('workspace_id', '=', wsId)
					.where('kind', '=', 'table')
					.where('name', '=', 'parent_org')
					.executeTakeFirst(),
			);
		expect(scopeRow?.scope).toBeNull();
	});

	it('protects tables read by a pipeline belonging to another output table, and stops scheduled functions after delete', async () => {
		await createSimpleTable(owner, 'pipe_src');
		await createSimpleApp(owner, 'pipe-app', 'Pipe App', ['pipe_src']);
		await ok(
			owner.request('PUT', admin('/pipelines/src_summary'), {
				label: 'Source Summary',
				output: 'pipe_out',
				sources: [{ table: 'pipe_src', columns: [{ from: 'title', to: 'title' }] }],
				steps: [],
			}),
		);
		// Put `pipe_out` in a second app so the pipeline is NOT exclusive to `pipe-app`.
		await createSimpleApp(owner, 'pipe-consumer', 'Pipe Consumer', ['pipe_out']);

		const plan = await ok(owner.request('GET', admin('/apps/pipe-app/delete-plan')));
		expect(plan.willKeep).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'table',
					name: 'pipe_src',
					reasons: expect.arrayContaining([expect.stringMatching(/src_summary/)]),
				}),
			]),
		);

		await ok(owner.request('DELETE', admin('/apps/pipe-app'), { confirm: 'pipe-app' }));
		expect((await owner.request('GET', admin('/tables/pipe_src'))).status).toBe(200);
		expect((await owner.request('GET', admin('/pipelines/src_summary'))).status).toBe(200);

		// Scheduled function on a deleted app is never queued by `functions.tick`.
		await createSimpleTable(owner, 'sched_item');
		await ok(
			owner.request('PUT', admin('/functions/nightly_sweep'), {
				label: 'Nightly Sweep',
				trigger: { kind: 'schedule', cron: '* * * * *' },
				capabilities: { data: { sched_item: ['read'] } },
				steps: [{ step: 'findRecords', id: 'rows', recordType: 'sched_item', limit: 1 }],
			}),
		);
		await createSimpleApp(owner, 'sched-app', 'Sched App', ['sched_item', 'function:nightly_sweep']);
		await ok(owner.request('POST', admin('/apps/sched-app/publish'), {}));
		expect(await env.server.core.functions.tick(new Date())).toBeGreaterThanOrEqual(1);
		await ok(owner.request('DELETE', admin('/apps/sched-app'), { confirm: 'sched-app' }));
		expect(await env.server.core.functions.tick(new Date())).toBe(0);

		await ok(owner.request('DELETE', admin('/apps/pipe-consumer'), { confirm: 'pipe-consumer' }));
	});

	it('protects tables actively shared with another workspace via table_shares', async () => {
		const partner = await signUp(env, 'partner@example.com', 'Pat Partner');
		const partnerWs = (await partner.request('GET', '/api/me')).body.workspaces[0].slug;

		await createSimpleTable(owner, 'partner_feed');
		await createSimpleApp(owner, 'share-app', 'Share App', ['partner_feed']);
		await ok(
			owner.request('POST', admin('/shares'), {
				recordType: 'partner_feed',
				workspace: partnerWs,
			}),
		);

		const plan = await ok(owner.request('GET', admin('/apps/share-app/delete-plan')));
		expect(plan.willDelete.tables).toEqual([]);
		expect(plan.willKeep).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'recordType',
					name: 'partner_feed',
					reasons: expect.arrayContaining([expect.stringMatching(/Shared with workspace/i)]),
				}),
				expect.objectContaining({
					kind: 'table',
					name: 'partner_feed',
				}),
			]),
		);

		await ok(owner.request('DELETE', admin('/apps/share-app'), { confirm: 'share-app' }));
		expect((await owner.request('GET', admin('/tables/partner_feed'))).status).toBe(200);
	});

	it('supports builder keepTables opt-out and blocks deletion when a table has records under legal hold', async () => {
		await createSimpleTable(owner, 'held_person', [
			{
				name: 'email',
				label: 'Email',
				type: 'email',
				classification: { level: 'confidential', labels: ['pii'], source: 'confirmed' },
			},
		]);
		await createSimpleTable(owner, 'scratch_pad');
		await createSimpleApp(owner, 'hold-app', 'Hold App', ['held_person', 'scratch_pad']);
		await ok(owner.request('POST', admin('/records/held_person'), { title: 'Ada', email: 'ada@held.example' }));
		await ok(owner.request('POST', admin('/records/scratch_pad'), { title: 'Temp' }));

		const hold = await ok(
			owner.request('POST', admin('/privacy/holds'), { subject: 'ada@held.example', reason: 'Litigation 99' }),
		);

		// Plan flags legal hold blocker and DELETE refuses with 409.
		const blockedPlan = await ok(owner.request('GET', admin('/apps/hold-app/delete-plan')));
		expect(blockedPlan.blockers).toEqual([expect.objectContaining({ code: 'legal_hold', tables: ['held_person'] })]);
		const refused = await owner.request('DELETE', admin('/apps/hold-app'), { confirm: 'hold-app' });
		expect(refused.status).toBe(409);

		// Choosing to keep `held_person` clears the blocker and allows deleting the app + `scratch_pad`.
		const keepPlan = await ok(owner.request('GET', admin('/apps/hold-app/delete-plan?keepTables=held_person')));
		expect(keepPlan.blockers).toEqual([]);
		expect(keepPlan.willDelete.tables.map((t: any) => t.name)).toEqual(['scratch_pad']);
		expect(keepPlan.willKeep).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: 'table',
					name: 'held_person',
					reasons: expect.arrayContaining(['Kept in workspace by your choice']),
				}),
			]),
		);

		await ok(owner.request('DELETE', admin('/apps/hold-app'), { confirm: 'hold-app', keepTables: ['held_person'] }));
		expect((await owner.request('GET', admin('/apps/hold-app'))).status).toBe(404);
		expect((await owner.request('GET', admin('/tables/scratch_pad'))).status).toBe(404);
		expect((await owner.request('GET', admin('/tables/held_person'))).status).toBe(200);
		expect((await ok(owner.request('GET', admin('/records/held_person')))).items).toHaveLength(1);

		await ok(owner.request('DELETE', admin(`/privacy/holds/${hold.id}`)));
	});

	it('allows co-builders to delete, while blocking members and non-app builders', async () => {
		const coBuilder = await signUp(env, 'cobuilder@example.com', 'Co Builder');
		const otherBuilder = await signUp(env, 'otherbuilder@example.com', 'Other Builder');
		const member = await signUp(env, 'plainmember@example.com', 'Plain Member');
		await ok(owner.request('POST', admin('/members'), { email: 'cobuilder@example.com', role: 'builder' }));
		await ok(owner.request('POST', admin('/members'), { email: 'otherbuilder@example.com', role: 'builder' }));
		await ok(owner.request('POST', admin('/members'), { email: 'plainmember@example.com', role: 'member' }));

		await createSimpleTable(owner, 'team_item');
		await createSimpleApp(owner, 'team-app', 'Team App', ['team_item']);
		await ok(owner.request('POST', admin('/apps/team-app/builders'), { people: ['cobuilder@example.com'] }));

		// Plain member and non-app builder are denied.
		expect((await member.request('GET', admin('/apps/team-app/delete-plan'))).status).toBe(403);
		expect((await member.request('DELETE', admin('/apps/team-app'), { confirm: 'team-app' })).status).toBe(403);
		expect((await otherBuilder.request('GET', admin('/apps/team-app/delete-plan'))).status).toBe(403);
		expect((await otherBuilder.request('DELETE', admin('/apps/team-app'), { confirm: 'team-app' })).status).toBe(403);

		// Co-builder sees `canDelete: true` and can delete the app.
		const coApps = await ok(coBuilder.request('GET', `/api/w/${ws}/apps`));
		expect(coApps.items.find((a: any) => a.slug === 'team-app')).toMatchObject({ canDelete: true });
		await ok(coBuilder.request('DELETE', admin('/apps/team-app'), { confirm: 'team-app' }));
		expect((await owner.request('GET', admin('/apps/team-app'))).status).toBe(404);
	});

	it('works through Builder MCP tools and CLI helpers', async () => {
		// 1. CLI helpers (`planDeleteApp` + `deleteApp`).
		await createSimpleTable(owner, 'cli_item');
		await createSimpleApp(owner, 'cli-app', 'CLI App', ['cli_item']);
		const api = new Api({ url: 'http://test.local', token: owner.token, workspace: ws }, (url, init) => {
			const u = new URL(url);
			return Promise.resolve(env.server.app.request(u.pathname + u.search, init));
		});
		const cliPlan = await cliPlanDeleteApp(api, 'cli-app');
		expect(cliPlan.willDelete.tables.map((t) => t.name)).toEqual(['cli_item']);
		const cliDeleted = await cliDeleteApp(api, 'cli-app', { confirm: 'cli-app' });
		expect(cliDeleted.deleted).toBe(true);
		expect((await owner.request('GET', admin('/apps/cli-app'))).status).toBe(404);

		// 2. Builder MCP tools (`plan_delete_app` + `delete_app`).
		await createSimpleTable(owner, 'mcp_item');
		await createSimpleApp(owner, 'mcp-app', 'MCP App', ['mcp_item']);
		const mcpCall = async (name: string, args: Record<string, unknown>) => {
			const res = await env.server.app.request('/mcp/builder', {
				method: 'POST',
				headers: {
					authorization: `Bearer ${owner.token}`,
					'content-type': 'application/json',
					accept: 'application/json, text/event-stream',
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 1,
					method: 'tools/call',
					params: { name, arguments: { workspace: ws, ...args } },
				}),
			});
			const text = await res.text();
			const payload = text.startsWith('event:')
				? JSON.parse(
						text
							.split('\n')
							.find((l) => l.startsWith('data:'))!
							.slice(5),
					)
				: JSON.parse(text);
			return JSON.parse(payload.result.content[0].text);
		};
		const mcpPlan = await mcpCall('plan_delete_app', { app: 'mcp-app' });
		expect(mcpPlan.willDelete.tables.map((t: any) => t.name)).toEqual(['mcp_item']);
		const mcpDeleted = await mcpCall('delete_app', { app: 'mcp-app', confirm: 'mcp-app' });
		expect(mcpDeleted.deleted).toBe(true);
		expect((await owner.request('GET', admin('/apps/mcp-app'))).status).toBe(404);
	});
});
