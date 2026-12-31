import type { MailMessage, MailPort } from '@sharablework/platform';
import { describe, expect, it, vi } from 'vitest';
import {
	extractSignupContextFromRequest,
	notifyUserSignup,
	parseSignupNotifyEmails,
	SIGNUP_CONTEXT_HEADER,
	SignupContextTracker,
} from './signup-notify.ts';

function encodeHeader(payload: unknown): string {
	return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

describe('parseSignupNotifyEmails', () => {
	it('is off by default and honours explicit off switches', () => {
		expect(parseSignupNotifyEmails(undefined)).toEqual([]);
		expect(parseSignupNotifyEmails('')).toEqual([]);
		expect(parseSignupNotifyEmails('   ')).toEqual([]);
		expect(parseSignupNotifyEmails('off')).toEqual([]);
		expect(parseSignupNotifyEmails('OFF')).toEqual([]);
		expect(parseSignupNotifyEmails('false')).toEqual([]);
		expect(parseSignupNotifyEmails('0')).toEqual([]);
		expect(parseSignupNotifyEmails('none')).toEqual([]);
	});

	it('parses, trims, deduplicates, and filters comma-separated recipients', () => {
		expect(parseSignupNotifyEmails(' steve@sharable.work, ops@sharable.work , STEVE@sharable.work, invalid ')).toEqual([
			'steve@sharable.work',
			'ops@sharable.work',
		]);
	});
});

describe('extractSignupContextFromRequest', () => {
	it('merges base64url header (with Unicode idea) over the sharable_attr cookie', () => {
		const cookieVal = encodeURIComponent(
			JSON.stringify({
				first_channel: 'organic',
				first_detail: 'google',
				first_landing: 'https://sharable.work/',
				first_ref: 'https://google.com/',
				first_utm: { utm_source: 'google', utm_medium: 'organic' },
				trail: ['/', '/pricing'],
			}),
		);
		const headerVal = encodeHeader({
			method: 'password',
			idea: 'Inventory tracker for café ☕️',
			plan: 'Pro (annual)',
			attribution: {
				lastChannel: 'newsletter',
				lastDetail: 'launch',
				utmSource: 'newsletter',
				utmCampaign: 'launch-week',
			},
		});
		const req = new Request('https://app.sharable.work/api/auth/sign-up/email', {
			method: 'POST',
			headers: {
				cookie: `other=1; sharable_attr=${cookieVal}`,
				[SIGNUP_CONTEXT_HEADER]: headerVal,
				referer: 'https://app.sharable.work/',
			},
		});

		const ctx = extractSignupContextFromRequest(req);
		expect(ctx.method).toBe('password');
		expect(ctx.idea).toBe('Inventory tracker for café ☕️');
		expect(ctx.plan).toBe('Pro (annual)');
		expect(ctx.attribution).toMatchObject({
			firstChannel: 'organic',
			firstDetail: 'google',
			firstLanding: 'https://sharable.work/',
			firstRef: 'https://google.com/',
			lastChannel: 'newsletter',
			lastDetail: 'launch',
			utmSource: 'newsletter',
			utmMedium: 'organic',
			utmCampaign: 'launch-week',
			trail: ['/', '/pricing'],
		});
		expect(ctx.referer).toBe('https://app.sharable.work/');
	});

	it('ignores malformed or oversized headers safely and infers method from path', () => {
		const req = new Request('https://app.sharable.work/api/auth/magic-link/verify', {
			headers: { [SIGNUP_CONTEXT_HEADER]: 'not-valid-json!!!' },
		});
		const ctx = extractSignupContextFromRequest(req);
		expect(ctx.method).toBe('magic_link');
		expect(ctx.idea).toBeUndefined();
	});
});

describe('SignupContextTracker', () => {
	it('carries stashed magic-link context across verify requests and consumes it once', async () => {
		const tracker = new SignupContextTracker();
		tracker.rememberForEmail('Ada@Example.com', {
			method: 'magic_link',
			idea: 'Client intake portal',
			attribution: { firstChannel: 'github', utmSource: 'github' },
		});

		const consumed = await tracker.run({ method: 'magic_link', referer: 'https://mail.example/' }, async () =>
			tracker.consumeForEmail('ada@example.com'),
		);
		expect(consumed).toEqual({
			method: 'magic_link',
			idea: 'Client intake portal',
			attribution: { firstChannel: 'github', utmSource: 'github' },
			referer: 'https://mail.example/',
		});
		expect(tracker.consumeForEmail('ada@example.com')).toEqual({});
	});

	it('preserves invite method and invite details when verified through magic-link', async () => {
		const tracker = new SignupContextTracker();
		tracker.rememberForEmail('guest@example.com', {
			method: 'invite',
			invitedTo: { workspace: 'Acme', app: 'CRM', from: 'Steve' },
		});

		const consumed = await tracker.run({ method: 'magic_link' }, async () =>
			tracker.consumeForEmail('guest@example.com'),
		);
		expect(consumed.method).toBe('invite');
		expect(consumed.invitedTo).toEqual({ workspace: 'Acme', app: 'CRM', from: 'Steve' });
	});
});

describe('notifyUserSignup', () => {
	it('does nothing when recipients are empty (open-source default off)', async () => {
		const send = vi.fn<MailPort['send']>();
		await notifyUserSignup({
			recipients: [],
			mail: { send },
			user: { id: 'u1', email: 'a@b.com', name: 'Alice' },
		});
		expect(send).not.toHaveBeenCalled();
	});

	it('sends to all recipients and never throws if mail delivery fails', async () => {
		const sent: MailMessage[] = [];
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const mail: MailPort = {
			send: async (msg) => {
				if (msg.to === 'broken@sharable.work') throw new Error('SES unavailable');
				sent.push(msg);
				return { id: `msg_${sent.length}` };
			},
		};
		await expect(
			notifyUserSignup({
				recipients: ['broken@sharable.work', 'steve@sharable.work'],
				mail,
				user: { id: 'u1', email: 'new@customer.com', name: 'New User' },
				workspace: { name: "New User's workspace", slug: 'new-user' },
				context: { method: 'password', idea: 'Sales CRM', attribution: { firstChannel: 'direct' } },
				signedUpAt: new Date('2026-12-30T15:00:00.000Z'),
				appUrl: 'https://app.sharable.work',
			}),
		).resolves.toBeUndefined();
		expect(sent).toHaveLength(1);
		expect(sent[0]?.to).toBe('steve@sharable.work');
		expect(sent[0]?.text).toContain('Sales CRM');
		expect(errSpy).toHaveBeenCalled();
		errSpy.mockRestore();
	});
});
