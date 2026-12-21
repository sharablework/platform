// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Record Comments & `@mentions` (Phase 11a) + `RealtimePort` Live Push / SSE (Phase 11b):
 * - Comments enforce the underlying record's read access (roles & row filters).
 * - `@email` and explicit `mentions` notify mentioned workspace members in the bell.
 * - Author or app builder can soft-delete comments; other members cannot.
 * - `RealtimePort` + SSE endpoints (`/_events`, `/api/notifications/:ws/stream`) stream live `record.changed`,
 *   `comment.created`, `comment.deleted`, and `notification` signals in real time without leaking raw record fields.
 */
import { appRealtimeTopic, userRealtimeTopic } from '@sharablework/core';
import type { RealtimeEvent } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let alice: Client;
let bob: Client;
let ws: string;
let workspaceId: string;
let aliceMemberId: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const live = (p = '') => `/api/w/${ws}/apps/tracker/v1${p}`;

beforeAll(async () => {
	env = await startTestEnv();
	owner = await signUp(env, 'owner@example.com', 'Olivia Owner');
	alice = await signUp(env, 'alice@example.com', 'Alice Engineer');
	bob = await signUp(env, 'bob@example.com', 'Bob Teammate');
	const me = (await owner.request('GET', '/api/me')).body;
	ws = me.workspaces[0].slug;
	workspaceId = me.workspaces[0].id;

	const addAlice = await owner.request('POST', admin('/members'), { email: 'alice@example.com', role: 'member' });
	expect(addAlice.status, JSON.stringify(addAlice.body)).toBe(201);
	aliceMemberId = addAlice.body.id;

	const addBob = await owner.request('POST', admin('/members'), { email: 'bob@example.com', role: 'member' });
	expect(addBob.status, JSON.stringify(addBob.body)).toBe(201);

	await owner.request('PUT', admin('/tables/issue'), {
		label: 'Issue',
		pluralLabel: 'Issues',
		storage: 'native',
		fields: [
			{ name: 'title', label: 'Title', type: 'text', required: true },
			{ name: 'owner', label: 'Owner', type: 'reference', reference: { targets: ['@member'], cardinality: 'one' } },
		],
	});

	// Add `{ kind: 'comments' }` to the detail view to verify metadata validation & persistence
	const detail = (await owner.request('GET', admin('/views/issue_detail'))).body.definition;
	const vRes = await owner.request('PUT', admin('/views/issue_detail'), {
		sections: [...detail.sections, { kind: 'comments', label: 'Discussion' }],
	});
	expect(vRes.status, JSON.stringify(vRes.body)).toBe(200);

	// Role with rowFilter so members only see issues they own (owner/admin sees all)
	await owner.request('PUT', admin('/apps/tracker'), {
		name: 'Tracker',
		assets: ['issue'],
		audience: { kind: 'workspace' },
		roles: [
			{
				name: 'assignee',
				label: 'Assignee',
				default: true,
				permissions: [
					{
						recordType: 'issue',
						operations: { create: true, read: true, update: true, delete: false },
						rowFilter: { field: 'owner', op: 'eq', value: { context: 'currentUser' } },
					},
				],
			},
		],
	});
	const pub = await owner.request('POST', admin('/apps/tracker/publish'), { note: 'v1' });
	expect(pub.status, JSON.stringify(pub.body)).toBe(201);
});

afterAll(async () => {
	await env?.stop();
});

describe('record comments, @mentions, and RealtimePort live push', () => {
	it('creates, lists, mentions, enforces record access, and deletes comments while pushing realtime events', async () => {
		const realtime = env.server.core.host.realtime!;
		const appEvents: RealtimeEvent[] = [];
		const aliceNotifEvents: RealtimeEvent[] = [];
		const unsubApp = realtime.subscribe(appRealtimeTopic(workspaceId, 'tracker'), (e) => appEvents.push(e));
		const unsubAlice = realtime.subscribe(userRealtimeTopic(workspaceId, alice.userId), (e) =>
			aliceNotifEvents.push(e),
		);

		try {
			// Owner creates an issue assigned to Alice
			const issue = (await owner.request('POST', live('/issue'), { title: 'Fix login timeout', owner: aliceMemberId }))
				.body;
			expect(
				appEvents.some((e) => e.type === 'record.changed' && e.data.recordType === 'issue' && e.data.id === issue.id),
			).toBe(true);
			// Ensure no sensitive/raw record fields leak in the realtime payload
			const recEv = appEvents.find((e) => e.type === 'record.changed' && e.data.id === issue.id)!;
			expect(Object.keys(recEv.data).sort()).toEqual(['id', 'operation', 'recordType']);

			// Bob cannot read Alice's issue (rowFilter), so Bob CANNOT list or post comments on it
			const bobList = await bob.request('GET', live(`/issue/${issue.id}/_comments`));
			expect(bobList.status).toBe(404);
			const bobPost = await bob.request('POST', live(`/issue/${issue.id}/_comments`), { body: 'Sneaking in' });
			expect(bobPost.status).toBe(404);

			// Owner comments and @mentions Alice by email
			const c1 = await owner.request('POST', live(`/issue/${issue.id}/_comments`), {
				body: 'Hey @alice@example.com can you take a look before Friday?',
			});
			expect(c1.status, JSON.stringify(c1.body)).toBe(201);
			expect(c1.body.mentions).toEqual([aliceMemberId]);
			expect(appEvents.some((e) => e.type === 'comment.created' && e.data.id === c1.body.id)).toBe(true);
			expect(aliceNotifEvents.some((e) => e.type === 'notification' && e.data.kind === 'mention')).toBe(true);

			// Alice sees the mention notification in her bell and reads the comment thread
			const aliceBell = (await alice.request('GET', `/api/notifications/${ws}`)).body;
			expect(aliceBell.items.some((n: any) => n.kind === 'mention' && n.title.includes('mentioned you'))).toBe(true);

			const thread = (await alice.request('GET', live(`/issue/${issue.id}/_comments`))).body.items;
			expect(thread).toHaveLength(1);
			expect(thread[0].body).toContain('@alice@example.com');

			// Alice cannot delete Owner's comment (not author and not builder)
			const aliceDel = await alice.request('DELETE', live(`/issue/${issue.id}/_comments/${c1.body.id}`));
			expect(aliceDel.status).toBe(403);

			// Alice posts her own reply, then deletes her own comment
			const c2 = (await alice.request('POST', live(`/issue/${issue.id}/_comments`), { body: 'On it!' })).body;
			const delOwn = await alice.request('DELETE', live(`/issue/${issue.id}/_comments/${c2.id}`));
			expect(delOwn.status).toBe(204);
			expect(appEvents.some((e) => e.type === 'comment.deleted' && e.data.id === c2.id)).toBe(true);

			const after = (await alice.request('GET', live(`/issue/${issue.id}/_comments`))).body.items;
			expect(after.map((c: any) => c.id)).toEqual([c1.body.id]);
		} finally {
			unsubApp();
			unsubAlice();
		}
	});

	it('streams live SSE frames over /_events when records change', async () => {
		const controller = new AbortController();
		const res = await env.server.app.request(live('/_events'), {
			method: 'GET',
			headers: { authorization: `Bearer ${owner.token}` },
			signal: controller.signal,
		});
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('text/event-stream');

		const reader = res.body!.getReader();
		const decoder = new TextDecoder();
		let buf = '';

		// Read initial `event: ready` frame
		const first = await reader.read();
		buf += decoder.decode(first.value, { stream: true });
		expect(buf).toContain('event: ready');

		// Trigger a real record write and verify SSE pushes `event: record.changed`
		const created = (await owner.request('POST', live('/issue'), { title: 'SSE live test' })).body;
		const second = await reader.read();
		buf += decoder.decode(second.value, { stream: true });
		expect(buf).toContain('event: record.changed');
		expect(buf).toContain(created.id);

		controller.abort();
		await reader.cancel().catch(() => {});
	});
});
