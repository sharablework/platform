import { describe, expect, it } from 'vitest';
import { fakeGoogleMeet } from './fake.ts';
import { googleMeetConnector } from './index.ts';

describe('@sharablework/connector-google-meet', () => {
	it('ingests Gemini Notes summary & action items by default and skips raw transcript unless opted in', async () => {
		const fake = fakeGoogleMeet();
		const connector = googleMeetConnector({ clientId: 'test', clientSecret: 'secret' });

		const defaultCtx = {
			credential: { accessToken: 'fake-google-meet', options: { lookbackDays: '90' } },
			fetch: fake.fetch,
		};

		const cat = await connector.catalog(defaultCtx, {});
		expect(cat.objects[0]).toMatchObject({
			name: 'meeting_notes',
			defaultStorage: 'synced',
			defaultUserConnection: 'perUser',
			defaultSync: { schedule: { everyMinutes: 5 }, deletionStrategy: 'none' },
		});

		const fields = [
			'calendar_event_id',
			'title',
			'summary',
			'snippet',
			'action_items',
			'transcript',
			'participant_emails',
			'participant_domains',
			'processing_stage',
			'signals',
		];

		const defaultPage = await connector.records.changes!(defaultCtx, {
			object: 'meeting_notes',
			fields,
			pageSize: 20,
		});
		const kickoff = defaultPage.items.find((i) => i.values.title === 'Bridge Renovation — Contractor Kickoff');
		expect(kickoff).toBeDefined();
		expect((kickoff!.values.summary as { value: string }).value).toContain('Reviewed crane mobilization');
		expect(kickoff!.values.action_items).toHaveLength(2);
		expect((kickoff!.values.action_items as { assignees: string[] }[])[0].assignees).toEqual(['Jane Contractor']);
		// Raw transcript is null by default
		expect(kickoff!.values.transcript).toBeNull();
		expect(kickoff!.values.participant_domains).toEqual(['acme-builders.co.uk', 'sharable.example']);
		expect(kickoff!.values.processing_stage).toBe('processed');

		// Opt-in raw transcript
		const optInCtx = {
			credential: { accessToken: 'fake-google-meet', options: { lookbackDays: '90', includeRawTranscript: true } },
			fetch: fake.fetch,
		};
		const optInPage = await connector.records.changes!(optInCtx, {
			object: 'meeting_notes',
			fields,
			pageSize: 20,
		});
		const kickoffWithTr = optInPage.items.find((i) => i.values.title === 'Bridge Renovation — Contractor Kickoff');
		expect((kickoffWithTr!.values.transcript as { value: string }).value).toContain(
			'We are ready to mobilize the crane Tuesday morning.',
		);
	});
});
