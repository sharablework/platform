// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Sharing beyond the workspace (§12.4): invited guests by email and by domain, "Anyone with the link", and public
 * forms. Without roles, guests and visitors only see (decided 2026-12-13); a public form is a write-only page that
 * adds a record and shows nothing back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const data = (p = '') => `/api/w/${ws}/apps/crm/v1${p}`;

async function ok<T = any>(r: Promise<{ status: number; body: any }>, status = [200, 201]): Promise<T> {
	const res = await r;
	if (!status.includes(res.status)) throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body)}`);
	return res.body;
}

/** A request with no sign-in at all. */
async function anonymous(method: string, path: string, body?: unknown) {
	const r = await env.server.app.request(path, {
		method,
		headers: body !== undefined ? { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' } : {},
		body: body !== undefined ? JSON.stringify(body) : undefined,
	});
	const text = await r.text();
	return { status: r.status, body: text ? JSON.parse(text) : null };
}

async function share(audience: Record<string, unknown>) {
	await ok(maker.request('PUT', admin('/apps/crm'), { audience }));
	await ok(maker.request('POST', admin('/apps/crm/publish')));
}

beforeAll(async () => {
	env = await startTestEnv();
	maker = await signUp(env, 'owner@example.com', 'Olu Owner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
});

afterAll(async () => {
	await env?.stop();
});

describe('sharing beyond the workspace', () => {
	it('lets invited guests in, by email or domain, to see but not change', async () => {
		const guest = await signUp(env, 'gail@outside.example', 'Gail Guest');
		const partner = await signUp(env, 'pat@partner.example', 'Pat Partner');
		const stranger = await signUp(env, 'sam@stranger.example', 'Sam Stranger');
		await share({
			kind: 'authenticated',
			external: true,
			guests: { domains: ['partner.example'] },
		});
		await ok(maker.request('POST', admin('/apps/crm/people'), { people: ['gail@outside.example'] }));
		expect((await guest.request('GET', data('/deal'))).status).toBe(200);
		expect((await partner.request('GET', data('/deal'))).status).toBe(200);
		expect((await stranger.request('GET', data('/deal'))).status).toBe(404);
		// Without roles, a guest only sees.
		const runtime = await ok(guest.request('GET', data('/_runtime')));
		expect(runtime.recordTypes.deal.operations).toMatchObject({ read: true, create: false, update: false });
		expect(runtime.members).toEqual([]);
		expect((await guest.request('POST', data('/deal'), { title: 'Mine now' })).status).toBe(403);
		// Personal data is partly hidden from people outside the workspace (default data rules).
		const contacts = (await ok(guest.request('GET', data('/contact')))).items;
		expect(contacts.find((c: any) => c.full_name === 'Ada Park').email).toMatch(/^•+mple$/);
		// The guest's own workspace list doesn't change: they are not a member.
		expect((await guest.request('GET', `/api/admin/v1/w/${ws}/apps`)).status).toBe(404);
	});

	it('opens to anyone with the link, read-only and without the member list', async () => {
		await share({ kind: 'public' });
		const list = await anonymous('GET', data('/deal'));
		expect(list.status).toBe(200);
		expect(list.body.items.length).toBeGreaterThan(0);
		const runtime = await anonymous('GET', data('/_runtime'));
		expect(runtime.body.members).toEqual([]);
		expect(runtime.body.canBuild).toBe(false);
		expect((await anonymous('POST', data('/deal'), { title: 'Spam' })).status).toBe(403);
		// The preview and the workspace's other routes still need a member.
		expect((await anonymous('GET', `/api/w/${ws}/apps/crm/preview/v1/deal`)).status).toBe(401);
		expect((await anonymous('GET', `/api/w/${ws}/apps`)).status).toBe(401);
	});

	it('keeps lists and numbers off a page shared on its own', async () => {
		const r = await maker.request('PUT', admin('/pages/leaky'), {
			label: 'Leaky',
			path: '/leaky',
			kind: 'site',
			audience: { kind: 'public' },
			layout: { columns: 12, rows: [{ cells: [{ span: 12, block: { kind: 'view', view: 'deal_list' } }] }] },
		});
		expect(r.status).toBe(422);
		expect(JSON.stringify(r.body)).toMatch(/can hold only forms, text and images/);
	});

	it('takes public form submissions and shows nothing back', async () => {
		await ok(
			maker.request('PUT', admin('/pages/contact_us'), {
				label: 'Contact us',
				path: '/contact-us',
				kind: 'site',
				audience: { kind: 'public' },
				layout: {
					columns: 12,
					rows: [
						{ cells: [{ span: 12, block: { kind: 'markdown', content: 'Tell us about you.' } }] },
						{ cells: [{ span: 12, block: { kind: 'form', formView: 'contact_form' } }] },
					],
				},
			}),
		);
		const app = (await ok(maker.request('GET', admin('/apps/crm')))).definition;
		await ok(maker.request('PUT', admin('/apps/crm'), { assets: [...app.assets, 'page:contact_us'] }));
		await share({ kind: 'workspace' });
		// A visitor sees only the form page, as the form may write it.
		const runtime = await anonymous('GET', data('/_runtime'));
		expect(runtime.status).toBe(200);
		expect(Object.keys(runtime.body.pages)).toEqual(['contact_us']);
		expect(runtime.body.recordTypes).toEqual({});
		expect(runtime.body.forms.contact_form.recordType.operations).toMatchObject({ create: true, update: false });
		expect(runtime.body.members).toEqual([]);
		// The rest of the app is not for them.
		expect((await anonymous('GET', data('/contact'))).status).toBe(401);
		const sent = await anonymous('POST', data('/_forms/contact_us/contact_form'), {
			values: { full_name: 'Vera Visitor', email: 'vera@visit.example', notes_from_hacker: 'ignored' },
		});
		expect(sent.status).toBe(201);
		expect(sent.body).toEqual({ message: 'Thank you. We have it.' });
		const contacts = (await ok(maker.request('GET', data('/contact')))).items;
		expect(contacts.find((c: any) => c.full_name === 'Vera Visitor')).toMatchObject({ email: 'vera@visit.example' });
		// Only forms on pages shared on their own take submissions.
		expect((await anonymous('POST', data('/_forms/contact_us/deal_form'), { values: { title: 'x' } })).status).toBe(
			404,
		);
		// A flood from one address is turned away.
		let last = 0;
		for (let i = 0; i < 10; i++)
			last = (await anonymous('POST', data('/_forms/contact_us/contact_form'), { values: { full_name: `Bot ${i}` } }))
				.status;
		expect(last).toBe(429);
	});

	it('explains the public form as its own audience', async () => {
		const report = await ok(maker.request('GET', admin('/apps/crm/explain')));
		expect(report.audiences).toContainEqual(
			expect.objectContaining({
				surface: 'page:contact_us',
				effective: 'anyone with the link',
				reasons: ['It only collects: its forms add records and show nothing back.'],
			}),
		);
	});
});

describe('images on pages', () => {
	// A 1×1 PNG.
	const png = Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
		'base64',
	);
	const upload = (bytes: Uint8Array, as: Client = maker) =>
		env.server.app.request(`${admin('/page-files')}?name=logo.png`, {
			method: 'POST',
			headers: { authorization: `Bearer ${as.token}`, 'content-type': 'image/png' },
			body: bytes as unknown as BodyInit,
		});

	it('takes PNG, JPEG, GIF or WebP by their bytes, and serves them to anyone', async () => {
		const r = await upload(png);
		expect(r.status).toBe(201);
		const { file, contentType } = (await r.json()) as { file: string; contentType: string };
		expect(contentType).toBe('image/png');
		const svg = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
		expect(svg.status).toBe(422);
		const got = await env.server.app.request(`/api/w/${ws}/page-files/${file}`);
		expect(got.status).toBe(200);
		expect(got.headers.get('content-type')).toBe('image/png');
		expect(got.headers.get('x-content-type-options')).toBe('nosniff');
		expect(Buffer.from(await got.arrayBuffer()).equals(png)).toBe(true);
		// Only registered page images: never another blob, and not from another workspace.
		expect((await env.server.app.request(`/api/w/${ws}/page-files/${'0'.repeat(64)}`)).status).toBe(404);
		expect((await env.server.app.request(`/api/w/someone-else/page-files/${file}`)).status).toBe(404);
	});

	it('lets an image sit on a page shared on its own, and only builders add images', async () => {
		const r = await upload(png);
		const { file } = (await r.json()) as { file: string };
		const page = await maker.request('PUT', admin('/pages/welcome'), {
			label: 'Welcome',
			path: '/welcome',
			kind: 'site',
			audience: { kind: 'public' },
			layout: { columns: 12, rows: [{ cells: [{ span: 12, block: { kind: 'image', file, alt: 'Our logo' } }] }] },
		});
		expect([200, 201]).toContain(page.status);
		const visitor = await signUp(env, 'vee@outside.example', 'Vee Visitor');
		expect((await upload(png, visitor)).status).toBe(404);
	});
});
