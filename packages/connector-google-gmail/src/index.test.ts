import { describe, expect, it } from 'vitest';
import { fakeGoogleGmail } from './fake.ts';
import { googleGmailConnector } from './index.ts';

describe('@sharablework/connector-google-gmail', () => {
	it('describes emails catalog with synced perUser defaults and strips quoted replies + BCC', async () => {
		const fake = fakeGoogleGmail();
		const connector = googleGmailConnector({ clientId: 'test', clientSecret: 'secret' });
		const ctx = {
			credential: { accessToken: 'fake-google-gmail', options: { lookbackDays: '90', excludeDrafts: true } },
			fetch: fake.fetch,
		};

		const cat = await connector.catalog(ctx, {});
		expect(cat.objects).toHaveLength(1);
		expect(cat.objects[0]).toMatchObject({
			name: 'emails',
			defaultStorage: 'synced',
			defaultUserConnection: 'perUser',
			defaultSync: { schedule: { everyMinutes: 5 }, deletionStrategy: 'none' },
		});

		const page = await connector.records.changes!(ctx, {
			object: 'emails',
			fields: [
				'message_id',
				'subject',
				'body',
				'direction',
				'from_email',
				'participant_emails',
				'participant_domains',
				'has_attachments',
				'attachment_names',
				'signals',
			],
			pageSize: 50,
		});

		expect(page.hasMore).toBe(false);
		expect(page.items).toHaveLength(3);
		const bridge = page.items.find((i) => i.values.subject === 'Bridge Renovation — Steel Delivery Schedule');
		expect(bridge).toBeDefined();
		// Quoted reply stripped
		expect((bridge!.values.body as { value: string }).value).not.toContain('Can you confirm the steel date?');
		expect((bridge!.values.body as { value: string }).value).toContain('Crane arrives Tuesday at 7am.');
		// BCC excluded from participant_emails
		expect(bridge!.values.participant_emails).toEqual([
			'ada@sharable.example',
			'jane@acme-builders.co.uk',
			'pm@acme-builders.co.uk',
		]);
		expect(bridge!.values.participant_domains).toEqual(['acme-builders.co.uk', 'sharable.example']);
		expect(bridge!.values.attachment_names).toEqual(['steel-schedule-v2.pdf']);
		expect(bridge!.values.direction).toBe('inbound');

		const news = page.items.find((i) => i.values.subject === 'Weekly Construction Digest');
		expect((news!.values.signals as { isAutomated: boolean }).isAutomated).toBe(true);
	});
});
