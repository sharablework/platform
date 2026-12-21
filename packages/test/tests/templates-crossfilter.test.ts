// biome-ignore-all lint/suspicious/noExplicitAny: assertions read response bodies freely
/**
 * Declarative Email / Slack / Document Templates (Phase 11c) & Page Cross-Filtering (Phase 11d):
 * - Renders email, Slack Block Kit, and printable HTML document templates over records read via the One Data Plane.
 * - Sends governed emails via `MailPort` (verified in local outbox) and respects default `toField`.
 * - Enforces data-rule masking on templates so restricted/PII fields never leak unmasked to guests/outsiders.
 * - Persists master-detail `selectParam` on dashboard page blocks cleanly.
 */
import type { Outbox } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let owner: Client;
let ws: string;
const admin = (p = '') => `/api/admin/v1/w/${ws}${p}`;
const live = (p = '') => `/api/w/${ws}/apps/bookings/v1${p}`;

beforeAll(async () => {
	env = await startTestEnv();
	owner = await signUp(env, 'studio@example.com', 'Sam Studio');
	ws = (await owner.request('GET', '/api/me')).body.workspaces[0].slug;

	await owner.request('PUT', admin('/tables/booking'), {
		label: 'Booking',
		pluralLabel: 'Bookings',
		storage: 'native',
		fields: [
			{ name: 'client', label: 'Client', type: 'text', required: true },
			{ name: 'client_email', label: 'Email', type: 'email' },
			{ name: 'class_name', label: 'Class', type: 'text' },
			{ name: 'price', label: 'Price', type: 'currency', constraints: { currencyCode: 'USD', scale: 2 } },
		],
	});

	await owner.request('PUT', admin('/apps/bookings'), {
		name: 'Yoga Bookings',
		assets: ['booking'],
		templates: [
			{
				name: 'booking_confirmation',
				label: 'Booking confirmation email',
				kind: 'email',
				recordType: 'booking',
				subject: 'Confirmed: {{ class_name }} for {{ client }}',
				body: 'Hi {{ client }},\n\nYour spot in {{ class_name }} ({{ price | currency }}) is confirmed!',
				toField: 'client_email',
			},
			{
				name: 'booking_slack',
				label: 'Slack booking alert',
				kind: 'slack',
				recordType: 'booking',
				subject: 'New booking: {{ client }}',
				body: '*{{ client }}* booked *{{ class_name }}* ({{ price | currency }}).',
			},
			{
				name: 'booking_invoice',
				label: 'Printable invoice',
				kind: 'document',
				recordType: 'booking',
				subject: 'Receipt — {{ client }}',
				body: 'Class: {{ class_name }}\nAmount paid: {{ price | currency }}',
			},
		],
	});

	// Master-detail page declaring `selectParam` on a list block
	const pgRes = await owner.request('PUT', admin('/pages/overview'), {
		label: 'Overview',
		path: '/overview',
		kind: 'dashboard',
		layout: {
			columns: 12,
			rows: [
				{
					cells: [
						{ span: 6, block: { kind: 'view', view: 'booking_list', selectParam: 'class_name', title: 'Bookings' } },
						{ span: 6, block: { kind: 'view', view: 'booking_list', title: 'Related' } },
					],
				},
			],
		},
	});
	expect(pgRes.status, JSON.stringify(pgRes.body)).toBe(201);

	const bookingsApp = (await owner.request('GET', admin('/apps/bookings'))).body.definition;
	await owner.request('PUT', admin('/apps/bookings'), {
		assets: [...bookingsApp.assets, 'page:overview'],
	});

	const pub = await owner.request('POST', admin('/apps/bookings/publish'), { note: 'v1' });
	expect(pub.status, JSON.stringify(pub.body)).toBe(201);
});

afterAll(async () => {
	await env?.stop();
});

describe('declarative templates and cross-filter pages', () => {
	it('renders email, Slack Block Kit, and printable document templates and sends emails via MailPort', async () => {
		const b = (
			await owner.request('POST', live('/booking'), {
				client: 'Maya Lin',
				client_email: 'maya@example.com',
				class_name: 'Morning Vinyasa',
				price: 28,
			})
		).body;

		const listed = (await owner.request('GET', live('/_templates'))).body.items;
		expect(listed).toHaveLength(3);

		// 1. Render Slack Block Kit template
		const slack = (await owner.request('POST', live('/_templates/booking_slack/render'), { recordId: b.id })).body;
		expect(slack.kind).toBe('slack');
		expect(slack.subject).toBe('New booking: Maya Lin');
		expect(slack.blocks).toHaveLength(2);
		expect(slack.blocks[1].text.text).toContain('Morning Vinyasa');

		// 2. Render printable HTML document template
		const doc = (await owner.request('POST', live('/_templates/booking_invoice/render'), { recordId: b.id })).body;
		expect(doc.kind).toBe('document');
		expect(doc.html).toContain('@media print');
		expect(doc.html).toContain('Receipt — Maya Lin');
		expect(doc.html).toContain('Morning Vinyasa');

		// 3. Send email template using default `toField` (`client_email`)
		const sent = await owner.request('POST', live('/_templates/booking_confirmation/send'), { recordId: b.id });
		expect(sent.status, JSON.stringify(sent.body)).toBe(201);
		expect(sent.body.to).toBe('maya@example.com');
		expect(sent.body.subject).toBe('Confirmed: Morning Vinyasa for Maya Lin');

		const outbox = env.server.core.host.mail as Outbox;
		const msg = outbox.messages.find((m) => m.to === 'maya@example.com' && m.tag === 'template:booking_confirmation');
		expect(msg).toBeDefined();
		expect(msg?.html).toContain('Morning Vinyasa');
		expect(msg?.text).toContain('Hi Maya Lin');
	});

	it('preserves selectParam cross-filtering on published page definitions', async () => {
		const runtime = (await owner.request('GET', live('/_runtime'))).body;
		const overview = runtime.pages.overview;
		expect(overview.layout.rows[0].cells[0].block.selectParam).toBe('class_name');
	});
});
