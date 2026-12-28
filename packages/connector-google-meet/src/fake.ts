/**
 * Fake Google Meet + Calendar + Docs backend for local dev (`SHARABLE_FAKE_GOOGLE_MEET=1`) and tests.
 * Seeds realistic Calendar-attached Gemini Notes docs (multi-tab with Notes + Transcript tabs).
 */
import type { GoogleDoc } from './gemini-notes.ts';

export interface FakeMeetEvent {
	id: string;
	summary: string;
	startIso: string;
	endIso: string;
	organizer: string;
	attendees: string[];
	hangoutLink?: string;
	docId: string;
	doc: GoogleDoc;
}

export function fakeGoogleMeet(opts: { account?: string; events?: FakeMeetEvent[] } = {}) {
	const account = opts.account ?? 'ada@sharable.example';
	const now = Date.now();
	const twoHoursAgo = new Date(now - 2 * 3600_000).toISOString();
	const ninetyMinAgo = new Date(now - 90 * 60_000).toISOString();
	const fiveHoursAgo = new Date(now - 5 * 3600_000).toISOString();
	const fourHalfHoursAgo = new Date(now - 4.5 * 3600_000).toISOString();

	const events: FakeMeetEvent[] = opts.events ?? [
		{
			id: 'evt_bridge_kickoff',
			summary: 'Bridge Renovation — Contractor Kickoff',
			startIso: twoHoursAgo,
			endIso: ninetyMinAgo,
			organizer: account,
			attendees: [account, 'jane@acme-builders.co.uk', 'ops@acme-builders.co.uk'],
			hangoutLink: 'https://meet.google.com/abc-defg-hij',
			docId: 'doc_bridge_notes',
			doc: {
				documentId: 'doc_bridge_notes',
				title: 'Bridge Renovation — Contractor Kickoff - Notes by Gemini',
				tabs: [
					{
						tabProperties: { title: 'Notes', index: 0 },
						documentTab: {
							lists: {
								lst_tasks: { listProperties: { nestingLevels: [{ glyphSymbol: '☐' }] } },
								lst_bullets: { listProperties: { nestingLevels: [{ glyphType: 'DECIMAL' }] } },
							},
							body: {
								content: [
									{
										paragraph: {
											paragraphStyle: { namedStyleType: 'HEADING_3' },
											elements: [{ textRun: { content: 'Summary\n' } }],
										},
									},
									{
										paragraph: {
											elements: [
												{
													textRun: {
														content:
															'Reviewed crane mobilization, site safety barriers, and steel beam delivery with Acme Builders.\n',
													},
												},
											],
										},
									},
									{
										paragraph: {
											paragraphStyle: { namedStyleType: 'HEADING_3' },
											elements: [{ textRun: { content: 'Next steps\n' } }],
										},
									},
									{
										paragraph: {
											bullet: { listId: 'lst_tasks', nestingLevel: 0 },
											elements: [{ textRun: { content: '[Jane Contractor] Share updated crane permit by Friday\n' } }],
										},
									},
									{
										paragraph: {
											bullet: { listId: 'lst_tasks', nestingLevel: 0 },
											elements: [{ textRun: { content: '[Ada] Confirm city lane closure notice\n' } }],
										},
									},
								],
							},
						},
					},
					{
						tabProperties: { title: 'Transcript', index: 1 },
						documentTab: {
							body: {
								content: [
									{ paragraph: { elements: [{ textRun: { content: 'Ada\n' } }] } },
									{ paragraph: { elements: [{ textRun: { content: '0:00:12\n' } }] } },
									{ paragraph: { elements: [{ textRun: { content: 'Thanks everyone for joining the kickoff.\n' } }] } },
									{ paragraph: { elements: [{ textRun: { content: 'Jane Contractor\n' } }] } },
									{ paragraph: { elements: [{ textRun: { content: '0:00:28\n' } }] } },
									{
										paragraph: {
											elements: [{ textRun: { content: 'We are ready to mobilize the crane Tuesday morning.\n' } }],
										},
									},
									{ paragraph: { elements: [{ textRun: { content: 'Ada\n' } }] } },
									{ paragraph: { elements: [{ textRun: { content: '0:01:05\n' } }] } },
									{ paragraph: { elements: [{ textRun: { content: 'Great, please send over the permit.\n' } }] } },
								],
							},
						},
					},
				],
			},
		},
		{
			id: 'evt_internal_standup',
			summary: 'Daily Standup',
			startIso: fiveHoursAgo,
			endIso: fourHalfHoursAgo,
			organizer: account,
			attendees: [account, 'ben@sharable.example'],
			hangoutLink: 'https://meet.google.com/xyz-uvwx-rst',
			docId: 'doc_standup_notes',
			doc: {
				documentId: 'doc_standup_notes',
				title: 'Daily Standup - Notes by Gemini',
				body: {
					content: [
						{
							paragraph: {
								paragraphStyle: { namedStyleType: 'HEADING_3' },
								elements: [{ textRun: { content: 'Summary\n' } }],
							},
						},
						{ paragraph: { elements: [{ textRun: { content: 'Quick team sync on sprint progress.\n' } }] } },
					],
				},
			},
		},
	];

	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
		if (url.pathname.endsWith('/token')) {
			const form = new URLSearchParams(String(init?.body ?? ''));
			if (form.get('grant_type') === 'authorization_code' && form.get('code') !== 'good-code') {
				return json({ error: 'invalid_grant', error_description: 'Bad code' }, 400);
			}
			return json({
				access_token: 'fake-google-meet',
				expires_in: 3599,
				...(form.get('grant_type') === 'authorization_code' ? { refresh_token: 'fake-meet-refresh' } : {}),
				token_type: 'Bearer',
			});
		}
		if (new Headers(init?.headers).get('authorization') !== 'Bearer fake-google-meet') {
			return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);
		}
		if (url.pathname.endsWith('/userinfo')) {
			return json({ email: account });
		}
		if (url.pathname.endsWith('/calendars/primary/events')) {
			return json({
				items: events.map((e) => ({
					id: e.id,
					summary: e.summary,
					start: { dateTime: e.startIso },
					end: { dateTime: e.endIso },
					hangoutLink: e.hangoutLink,
					organizer: { email: e.organizer },
					attendees: e.attendees.map((email) => ({ email, responseStatus: 'accepted' })),
					attachments: [
						{
							fileId: e.docId,
							fileUrl: `https://docs.google.com/document/d/${e.docId}`,
							title: e.doc.title,
							mimeType: 'application/vnd.google-apps.document',
						},
					],
				})),
			});
		}
		const dm = /\/v1\/documents\/([^/]+)$/.exec(url.pathname);
		if (dm) {
			const found = events.find((e) => e.docId === decodeURIComponent(dm[1]));
			return found ? json(found.doc) : json({ error: { message: 'Not found' } }, 404);
		}
		return json({ error: { message: `Unhandled fake Meet route ${url.pathname}` } }, 404);
	}) as typeof fetch;

	return { fetch: fetchImpl, events, account };
}
