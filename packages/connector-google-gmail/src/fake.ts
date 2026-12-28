/**
 * Fake Gmail backend for local dev (`SHARABLE_FAKE_GOOGLE_GMAIL=1`) and automated tests.
 * Seeds realistic contractor/client, internal-only, and automated/newsletter threads.
 */

export interface FakeGmailThread {
	id: string;
	messages: {
		id: string;
		threadId: string;
		labelIds?: string[];
		snippet: string;
		internalDate: string;
		headers: Record<string, string>;
		plainBody?: string;
		htmlBody?: string;
		attachments?: string[];
	}[];
}

const b64u = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

export function fakeGoogleGmail(opts: { account?: string; threads?: FakeGmailThread[] } = {}) {
	const account = opts.account ?? 'ada@sharable.example';
	const now = Date.now();
	const threads: FakeGmailThread[] = opts.threads ?? [
		{
			id: 'thr_bridge_01',
			messages: [
				{
					id: 'msg_bridge_1',
					threadId: 'thr_bridge_01',
					labelIds: ['INBOX'],
					snippet: 'Attached the revised steel delivery schedule for Bridge Renovation.',
					internalDate: String(now - 2 * 3600_000),
					headers: {
						'Message-ID': '<bridge-1@acme-builders.co.uk>',
						From: 'Jane Contractor <jane@acme-builders.co.uk>',
						To: account,
						Cc: 'pm@acme-builders.co.uk',
						Bcc: 'secret-hidden@acme-builders.co.uk',
						Subject: 'Bridge Renovation — Steel Delivery Schedule',
					},
					plainBody:
						'Hi Ada,\n\nAttached is the revised steel delivery schedule for the Bridge Renovation project. Crane arrives Tuesday at 7am.\n\nBest,\nJane\n\nOn Mon, Dec 21, 2026 at 9:00 AM Ada <ada@sharable.example> wrote:\n> Can you confirm the steel date?',
					attachments: ['steel-schedule-v2.pdf'],
				},
			],
		},
		{
			id: 'thr_internal_01',
			messages: [
				{
					id: 'msg_internal_1',
					threadId: 'thr_internal_01',
					labelIds: ['INBOX'],
					snippet: 'Quick internal lunch plan',
					internalDate: String(now - 3 * 3600_000),
					headers: {
						'Message-ID': '<internal-1@sharable.example>',
						From: 'Ben Teammate <ben@sharable.example>',
						To: account,
						Subject: 'Team lunch tomorrow?',
					},
					plainBody: 'Are we grabbing tacos tomorrow at 12?',
				},
			],
		},
		{
			id: 'thr_newsletter_01',
			messages: [
				{
					id: 'msg_news_1',
					threadId: 'thr_newsletter_01',
					labelIds: ['INBOX'],
					snippet: 'Weekly industry digest',
					internalDate: String(now - 4 * 3600_000),
					headers: {
						'Message-ID': '<news-1@digest.example.com>',
						From: 'No Reply <no-reply@digest.example.com>',
						To: account,
						Subject: 'Weekly Construction Digest',
						'List-Unsubscribe': '<https://digest.example.com/unsub>',
					},
					plainBody: 'Top 5 articles this week.',
				},
			],
		},
	];

	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

	const toGmailThread = (t: FakeGmailThread) => ({
		id: t.id,
		messages: t.messages.map((m) => ({
			id: m.id,
			threadId: m.threadId,
			labelIds: m.labelIds ?? ['INBOX'],
			snippet: m.snippet,
			internalDate: m.internalDate,
			payload: {
				mimeType: 'multipart/mixed',
				headers: Object.entries(m.headers).map(([name, value]) => ({ name, value })),
				parts: [
					...(m.plainBody ? [{ mimeType: 'text/plain', body: { data: b64u(m.plainBody) } }] : []),
					...(m.htmlBody ? [{ mimeType: 'text/html', body: { data: b64u(m.htmlBody) } }] : []),
					...(m.attachments ?? []).map((filename) => ({
						mimeType: 'application/pdf',
						filename,
						body: { attachmentId: `att_${filename}` },
					})),
				],
			},
		})),
	});

	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
		if (url.pathname.endsWith('/token')) {
			const form = new URLSearchParams(String(init?.body ?? ''));
			if (form.get('grant_type') === 'authorization_code' && form.get('code') !== 'good-code') {
				return json({ error: 'invalid_grant', error_description: 'Bad code' }, 400);
			}
			return json({
				access_token: 'fake-google-gmail',
				expires_in: 3599,
				...(form.get('grant_type') === 'authorization_code' ? { refresh_token: 'fake-gmail-refresh' } : {}),
				token_type: 'Bearer',
			});
		}
		if (new Headers(init?.headers).get('authorization') !== 'Bearer fake-google-gmail') {
			return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);
		}
		if (url.pathname.endsWith('/users/me/profile')) {
			return json({ emailAddress: account });
		}
		if (url.pathname.endsWith('/users/me/threads')) {
			const q = url.searchParams.get('q') ?? '';
			const afterMatch = /after:(\d+)/.exec(q);
			const beforeMatch = /before:(\d+)/.exec(q);
			const afterMs = afterMatch ? Number(afterMatch[1]) * 1000 : 0;
			const beforeMs = beforeMatch ? Number(beforeMatch[1]) * 1000 : Number.POSITIVE_INFINITY;
			const matching = threads.filter((t) =>
				t.messages.some((m) => {
					const ms = Number(m.internalDate);
					return ms >= afterMs && ms < beforeMs;
				}),
			);
			return json({ threads: matching.map((t) => ({ id: t.id })) });
		}
		const tm = /\/users\/me\/threads\/([^/]+)$/.exec(url.pathname);
		if (tm) {
			const found = threads.find((t) => t.id === decodeURIComponent(tm[1]));
			return found ? json(toGmailThread(found)) : json({ error: { message: 'Not found' } }, 404);
		}
		return json({ error: { message: `Unhandled fake Gmail route ${url.pathname}` } }, 404);
	}) as typeof fetch;

	return { fetch: fetchImpl, threads, account };
}
