// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Working on shared assets you don't own (§8.7): only the owner and editors change one; other builders fork it or
 * send a change request; the owner accepts or declines; deleting a shared asset deprecates it.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let builder: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (app: string, p = '') => `/api/w/${ws}/apps/${app}/v1${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

/** The deal data type with new help text on its title field: the change these tests suggest. */
async function withHelpText(who: Client, text: string, field = 'title') {
	const rt = (await ok(who.request('GET', admin('/record-types/deal')))).definition;
	return { fields: rt.fields.map((f: any) => (f.field === field ? { ...f, helpText: text } : f)) };
}

beforeAll(async () => {
	env = await startTestEnv();
	owner = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(owner.userId, ws));
	await ok(owner.request('POST', admin('/apps/crm/publish'), { note: 'First release' }));
	await ok(owner.request('POST', admin('/assets/recordType:deal/share')));
	builder = await signUp(env, 'builder@example.com', 'Bea Builder');
	await ok(owner.request('POST', admin('/members'), { email: 'builder@example.com', role: 'builder' }));
});

afterAll(async () => {
	await env?.stop();
});

describe('someone else’s shared asset', () => {
	it('can only be changed by its owner, and the refusal says what to do instead', async () => {
		const r = await builder.request('PUT', admin('/record-types/deal'), await withHelpText(builder, 'Mine'));
		expect(r.status).toBe(403);
		expect(r.body.detail).toMatch(/belongs to someone else.*own copy.*suggest a change/);
		expect(r.body.nextTool).toBe('fork_asset or request_change');
		// Its owner still can.
		await ok(owner.request('PUT', admin('/record-types/deal'), await withHelpText(owner, 'In dollars', 'amount')));
	});

	it('can be forked: a copy the builder owns, in the Library next to the original', async () => {
		const fork = await ok(builder.request('POST', admin('/assets/recordType:deal/fork')));
		expect(fork).toMatchObject({
			asset: 'recordType:deal_copy',
			version: '1.0.0',
			forkedFrom: { asset: 'recordType:deal', version: '1.0.0' },
		});
		const library = (await ok(builder.request('GET', admin('/assets')))).items;
		expect(library.find((a: any) => a.asset === 'recordType:deal_copy')).toMatchObject({
			label: expect.stringContaining('(copy)'),
			forkedFrom: { asset: 'recordType:deal' },
		});
		const original = await ok(builder.request('GET', admin('/assets/recordType:deal')));
		expect(original.forks).toEqual(['recordType:deal_copy']);
		// The copy is the builder's to change.
		const copy = (await ok(builder.request('GET', admin('/record-types/deal_copy')))).definition;
		await ok(builder.request('PUT', admin('/record-types/deal_copy'), { ...copy, label: 'My deal' }));
		// A second fork gets a name of its own.
		const again = await ok(builder.request('POST', admin('/assets/recordType:deal/fork')));
		expect(again.asset).toBe('recordType:deal_copy_2');
	});
});

describe('change requests', () => {
	let requestId: string;

	it('sends the owner a suggested change, which shows on the asset', async () => {
		const sent = await ok(
			builder.request('POST', admin('/assets/recordType:deal/change-requests'), {
				message: 'Say what a deal title should look like',
				definition: await withHelpText(builder, 'Company and product, e.g. "Acme – renewal"'),
			}),
		);
		expect(sent).toMatchObject({ asset: 'recordType:deal', status: 'open', baseVersion: '1.0.0' });
		requestId = sent.id;
		const asset = await ok(owner.request('GET', admin('/assets/recordType:deal')));
		expect(asset.changeRequests).toEqual([
			expect.objectContaining({ id: requestId, message: 'Say what a deal title should look like' }),
		]);
		const library = (await ok(owner.request('GET', admin('/assets')))).items;
		expect(library.find((a: any) => a.asset === 'recordType:deal').openChangeRequests).toBe(1);
	});

	it('refuses a suggestion that changes nothing', async () => {
		const base = (await ok(builder.request('GET', admin('/assets/recordType:deal')))).versions[0];
		expect(base.version).toBe('1.0.0');
		const r = await builder.request('POST', admin('/assets/recordType:deal/change-requests'), {
			message: 'No change',
			definition: {},
		});
		expect(r.status).toBe(422);
	});

	it('can only be accepted by the owner, and merges into the draft with a change log entry', async () => {
		const denied = await builder.request('POST', admin(`/change-requests/${requestId}/accept`));
		expect(denied.status).toBe(403);
		const accepted = await ok(owner.request('POST', admin(`/change-requests/${requestId}/accept`)));
		expect(accepted).toMatchObject({ id: requestId, status: 'accepted' });
		const rt = (await ok(owner.request('GET', admin('/record-types/deal')))).definition;
		expect(rt.fields.find((f: any) => f.field === 'title').helpText).toBe('Company and product, e.g. "Acme – renewal"');
		const history = (await ok(owner.request('GET', admin('/record-types/deal/history')))).items;
		expect(history[0].summary).toBe('Accepted a suggested change: Say what a deal title should look like');
		expect((await ok(owner.request('GET', admin('/assets/recordType:deal')))).draftChanged).toBe(true);
		const again = await owner.request('POST', admin(`/change-requests/${requestId}/accept`));
		expect(again.status).toBe(409);
	});

	it('is refused rather than merged into the wrong place when the draft moved on, and can be declined', async () => {
		const sent = await ok(
			builder.request('POST', admin('/assets/recordType:deal/change-requests'), {
				message: 'Shorter help',
				definition: await withHelpText(builder, 'Short'),
			}),
		);
		// The suggestion was made against the published version; the owner's draft has changed that same text.
		const r = await owner.request('POST', admin(`/change-requests/${sent.id}/accept`));
		expect(r.status).toBe(409);
		expect(r.body.detail).toMatch(/has changed where this suggestion applies/);
		const declined = await ok(
			owner.request('POST', admin(`/change-requests/${sent.id}/decline`), { note: 'Already changed' }),
		);
		expect(declined.status).toBe('declined');
		const all = (await ok(owner.request('GET', admin('/change-requests?status=all')))).items;
		expect(all.map((c: any) => c.status).sort()).toEqual(['accepted', 'declined']);
	});
});

describe('a copy keeping up with its original', () => {
	it('brings in what the original published since, keeping the copy’s own name', async () => {
		await ok(owner.request('POST', admin('/assets/recordType:deal/publish')));
		const copy = await ok(builder.request('GET', admin('/assets/recordType:deal_copy')));
		expect(copy.originChanged).toBe(true);
		const r = await ok(builder.request('POST', admin('/assets/recordType:deal_copy/rebase')));
		expect(r).toMatchObject({ upToDate: false, from: '1.0.0' });
		const rt = (await ok(builder.request('GET', admin('/record-types/deal_copy')))).definition;
		expect(rt.label).toBe('My deal');
		expect(rt.fields.find((f: any) => f.field === 'amount').helpText).toBe('In dollars');
		expect((await ok(builder.request('GET', admin('/assets/recordType:deal_copy')))).originChanged).toBe(false);
		const again = await ok(builder.request('POST', admin('/assets/recordType:deal_copy/rebase')));
		expect(again.upToDate).toBe(true);
	});

	it('brings in nothing, and says where, when both changed the same thing', async () => {
		const mine = (await ok(builder.request('GET', admin('/record-types/deal_copy')))).definition;
		await ok(
			builder.request('PUT', admin('/record-types/deal_copy'), {
				fields: mine.fields.map((f: any) => (f.field === 'amount' ? { ...f, helpText: 'In US dollars' } : f)),
			}),
		);
		await ok(owner.request('PUT', admin('/record-types/deal'), await withHelpText(owner, 'In euros', 'amount')));
		await ok(owner.request('POST', admin('/assets/recordType:deal/publish')));
		const r = await builder.request('POST', admin('/assets/recordType:deal_copy/rebase'));
		expect(r.status).toBe(422);
		expect(r.body.errors[0].message).toMatch(/Your copy and deal both changed fields › \d+ › helpText/);
		const rt = (await ok(builder.request('GET', admin('/record-types/deal_copy')))).definition;
		expect(rt.fields.find((f: any) => f.field === 'amount').helpText).toBe('In US dollars');
	});

	it('is only for copies', async () => {
		const r = await owner.request('POST', admin('/assets/recordType:deal/rebase'));
		expect(r.status).toBe(422);
	});
});

describe('deprecation', () => {
	it('refuses anyone but the owner', async () => {
		const r = await builder.request('POST', admin('/assets/recordType:deal/deprecate'));
		expect(r.status).toBe(403);
	});

	it('is what deleting a shared asset does: it leaves the Library, and its apps keep working with a notice', async () => {
		const r = await ok(owner.request('DELETE', admin('/record-types/deal')));
		expect(r).toMatchObject({ asset: 'recordType:deal', notified: ['crm'] });

		expect((await ok(owner.request('GET', admin('/assets')))).items.map((a: any) => a.asset)).not.toContain(
			'recordType:deal',
		);
		const all = (await ok(owner.request('GET', admin('/assets?includeDeprecated=true')))).items;
		expect(all.find((a: any) => a.asset === 'recordType:deal').deprecated).toMatchObject({ by: expect.any(String) });

		// The CRM keeps working on its pin, with a notice that has nothing to upgrade.
		expect((await ok(owner.request('GET', data('crm', '/deal')))).items.length).toBeGreaterThan(0);
		const notices = (await ok(owner.request('GET', admin('/upgrades?app=crm')))).items;
		const notice = notices.find((n: any) => n.kind === 'deprecated');
		expect(notice).toMatchObject({ asset: 'recordType:deal', status: 'open' });
		const plan = await owner.request('GET', admin(`/upgrades/${notice.id}/plan`));
		expect(plan.status).toBe(422);
		expect(plan.body.detail).toMatch(/being retired/);

		// Publishing the CRM again doesn't clear it while the CRM still uses the data type.
		await ok(owner.request('POST', admin('/apps/crm/publish'), { note: 'Again' }));
		const after = (await ok(owner.request('GET', admin('/upgrades?app=crm')))).items;
		expect(after.some((n: any) => n.id === notice.id)).toBe(true);
	});

	it('keeps new apps from adding it, and names the replacement', async () => {
		await ok(
			owner.request('POST', admin('/assets/recordType:deal/deprecate'), { replacement: 'recordType:deal_copy' }),
		);
		await ok(builder.request('PUT', admin('/apps/pipeline'), { name: 'Pipeline' }));
		const r = await builder.request('POST', admin('/apps/pipeline/uses'), { asset: 'recordType:deal' });
		expect(r.status).toBe(422);
		expect(r.body.detail).toBe("deal is being retired, so new apps can't add it. Use deal_copy instead.");
		const notice = (await ok(owner.request('GET', admin('/upgrades?app=crm')))).items.find(
			(n: any) => n.kind === 'deprecated',
		);
		expect(notice.impactOnConsumer.replacement).toBe('recordType:deal_copy');
		expect(notice.suggestedFixes[0]).toMatch(/Switch to deal_copy/);
	});

	it('refuses a replacement that is not a shared asset of the same kind', async () => {
		const r = await owner.request('POST', admin('/assets/recordType:deal/deprecate'), { replacement: 'table:deal' });
		expect(r.status).toBe(422);
	});
});

describe('who looks after a shared asset', () => {
	const memberId = async (email: string) =>
		(await ok(owner.request('GET', admin('/members')))).items.find((m: any) => m.email === email).id;

	it('lets the owner add an editor, who can then change it', async () => {
		const bea = await memberId('builder@example.com');
		const r = await ok(owner.request('PUT', admin('/assets/recordType:deal/people'), { editors: [bea] }));
		expect(r.editors).toEqual([{ member: bea }]);
		expect((await ok(builder.request('GET', admin('/assets/recordType:deal')))).canEdit).toBe(true);
		await ok(builder.request('PUT', admin('/record-types/deal'), await withHelpText(builder, 'Edited by Bea')));
	});

	it('refuses editors who can’t build, and anyone but the owner choosing', async () => {
		await signUp(env, 'viewer@example.com', 'Vic Viewer');
		await ok(owner.request('POST', admin('/members'), { email: 'viewer@example.com', role: 'member' }));
		const vic = await memberId('viewer@example.com');
		const r = await owner.request('PUT', admin('/assets/recordType:deal/people'), { editors: [vic] });
		expect(r.status).toBe(422);
		expect(r.body.errors[0].message).toBe("Vic Viewer can't build apps. Make them a builder first.");
		const byEditor = await builder.request('PUT', admin('/assets/recordType:deal/people'), { editors: [] });
		expect(byEditor.status).toBe(403);
	});

	it('hands it to a new owner', async () => {
		const bea = await memberId('builder@example.com');
		await ok(owner.request('PUT', admin('/assets/recordType:deal/people'), { owner: bea }));
		const a = await ok(builder.request('GET', admin('/assets/recordType:deal')));
		expect(a).toMatchObject({ owner: bea, editors: [] });
	});
});
