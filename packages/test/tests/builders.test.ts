// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * App builder collaboration, sensible email-domain default audience, and runtime audience exposure.
 */
import { defaultAudienceForEmail, emailDomainOf } from '@sharablework/metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

beforeAll(async () => {
	env = await startTestEnv();
	owner = await signUp(env, 'lead@acme.test', 'Lead Builder');
	ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug;
	await ok(
		owner.request('PUT', admin('/tables/task'), {
			label: 'Task',
			pluralLabel: 'Tasks',
			fields: [{ name: 'title', label: 'Title', type: 'text', required: true }],
		}),
	);
	await ok(
		owner.request('PUT', admin('/apps/tasks'), {
			name: 'Tasks',
			assets: ['task'],
			navigation: [{ kind: 'view', view: 'task_list' }],
		}),
	);
});

afterAll(async () => {
	await env?.stop();
});

describe('default audience for new apps', () => {
	it('picks the builder email domain for company addresses and falls back to workspace for free providers', () => {
		expect(emailDomainOf('Alex@Acme.test')).toBe('acme.test');
		expect(emailDomainOf('alex@gmail.com')).toBeUndefined();
		expect(defaultAudienceForEmail('alex@acme.test')).toEqual({
			kind: 'authenticated',
			external: true,
			guests: { domains: ['acme.test'] },
		});
		expect(defaultAudienceForEmail('alex@gmail.com')).toEqual({ kind: 'workspace' });
		expect(defaultAudienceForEmail(undefined)).toEqual({ kind: 'workspace' });
	});

	it('creates new apps with the builder email domain audience and exposes effective audience on runtime', async () => {
		const def = (await ok(owner.request('GET', admin('/apps/tasks')))).definition;
		expect(def.audience).toEqual({
			kind: 'authenticated',
			external: true,
			guests: { domains: ['acme.test'] },
		});
		await ok(owner.request('POST', admin('/apps/tasks/publish'), { note: 'v1' }));
		const rt = await ok(owner.request('GET', `/api/w/${ws}/apps/tasks/v1/_runtime`));
		expect(rt.audience).toBe('authenticated');

		await ok(owner.request('PUT', admin('/apps/tasks'), { audience: { kind: 'public' } }));
		await ok(owner.request('POST', admin('/apps/tasks/publish'), { note: 'v2 public' }));
		const pubRt = await ok(owner.request('GET', `/api/w/${ws}/apps/tasks/v1/_runtime`));
		expect(pubRt.audience).toBe('public');
	});
});

describe('app builder collaboration', () => {
	it('adds workspace builders, promotes members (for admins), invites new emails, and removes co-builders', async () => {
		const initial = await ok(owner.request('GET', admin('/apps/tasks/builders')));
		expect(initial.builders).toHaveLength(1);
		expect(initial.builders[0]).toMatchObject({ email: 'lead@acme.test', kind: 'owner' });
		expect(initial.canPromote).toBe(true);

		// Add an existing workspace member (role=member): admin promotes them to builder and adds to app.editors.
		const teammate = await signUp(env, 'dev@acme.test', 'Dev Teammate');
		await ok(owner.request('POST', admin('/members'), { email: 'dev@acme.test', role: 'member' }));

		const promoted = await ok(
			owner.request('POST', admin('/apps/tasks/builders'), {
				people: ['dev@acme.test'],
				note: 'Help me finish the booking flow',
			}),
		);
		expect(promoted.results[0]).toMatchObject({ email: 'dev@acme.test', outcome: 'promoted' });

		// Teammate is now a co-builder and can read the builders list, but cannot promote/invite new people as non-admin.
		const afterPromote = await ok(teammate.request('GET', admin('/apps/tasks/builders')));
		expect(afterPromote.canPromote).toBe(false);
		expect(afterPromote.builders.map((b: any) => `${b.email}:${b.kind}`)).toEqual([
			'lead@acme.test:owner',
			'dev@acme.test:editor',
		]);

		const blocked = await ok(teammate.request('POST', admin('/apps/tasks/builders'), { people: ['newbie@acme.test'] }));
		expect(blocked.results[0]).toMatchObject({ outcome: 'blocked' });

		// Owner invites a brand-new email as a builder; accepting the invite joins the workspace as builder AND adds to app.editors.
		const invited = await ok(owner.request('POST', admin('/apps/tasks/builders'), { people: ['brandnew@acme.test'] }));
		expect(invited.results[0]).toMatchObject({ email: 'brandnew@acme.test', outcome: 'invited' });
		const inviteUrl: string = invited.results[0].inviteUrl;
		const token = inviteUrl.split('#t=')[1] ?? '';
		expect(token.length).toBeGreaterThan(10);

		const withPending = await ok(owner.request('GET', admin('/apps/tasks/builders')));
		expect(withPending.pending).toHaveLength(1);
		expect(withPending.pending[0]).toMatchObject({ email: 'brandnew@acme.test', state: 'pending' });

		const newbie = await signUp(env, 'brandnew@acme.test', 'Brand New');
		const accepted = await ok(newbie.request('POST', '/api/invites/accept', { token }));
		expect(accepted.path).toBe(`/w/${ws}/build?app=tasks`);

		const afterAccept = await ok(owner.request('GET', admin('/apps/tasks/builders')));
		expect(afterAccept.pending).toHaveLength(0);
		expect(afterAccept.builders.map((b: any) => `${b.email}:${b.kind}`)).toContain('brandnew@acme.test:editor');

		// Remove co-builder.
		const devId = afterAccept.builders.find((b: any) => b.email === 'dev@acme.test').id;
		const del = await owner.request('DELETE', admin(`/apps/tasks/builders/${devId}`));
		expect(del.status).toBe(204);
		const afterRemove = await ok(owner.request('GET', admin('/apps/tasks/builders')));
		expect(afterRemove.builders.some((b: any) => b.email === 'dev@acme.test')).toBe(false);
	});
});
