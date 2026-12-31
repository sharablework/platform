/**
 * End-to-end tests for opt-in operator signup notification emails (`SHARABLE_SIGNUP_NOTIFY_EMAILS`):
 * - Off by default (open-source / self-hosted installs send zero signup notification emails).
 * - When enabled, sends an email on password sign-up and magic-link sign-up with user details,
 *   workspace info, landing-page idea, selected plan, and referral/UTM attribution.
 */
import { SIGNUP_CONTEXT_HEADER } from '@sharablework/api';
import type { MailMessage } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestEnv, type TestEnv } from '../src/index.ts';

function encodeContext(payload: unknown): string {
	return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function outboxMessages(env: TestEnv): MailMessage[] {
	return ((env.server.core.host.mail as { messages?: MailMessage[] } | undefined)?.messages ?? []).filter(
		(m) => m.tag === 'signup-notify',
	);
}

describe('opt-in signup notification emails', () => {
	describe('when disabled (default for open-source installs)', () => {
		let env: TestEnv;
		beforeAll(async () => {
			env = await startTestEnv({ signupNotifyEmails: false });
		});
		afterAll(async () => {
			await env.stop();
		});

		it('sends no signup notification email on new account creation', async () => {
			const res = await env.server.app.request('/api/auth/sign-up/email', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ email: 'quiet@example.com', password: 'password-123', name: 'Quiet User' }),
			});
			expect(res.status).toBe(200);
			expect(outboxMessages(env)).toHaveLength(0);
		});
	});

	describe('when enabled with signupNotifyEmails', () => {
		let env: TestEnv;
		beforeAll(async () => {
			env = await startTestEnv({ signupNotifyEmails: ['steve@sharable.work'] });
		});
		afterAll(async () => {
			await env.stop();
		});

		it('emails operator with idea, plan, and referral attribution on password signup', async () => {
			const cookie = encodeURIComponent(
				JSON.stringify({
					first_channel: 'organic',
					first_detail: 'google',
					first_landing: 'https://sharable.work/crm',
					first_ref: 'https://google.com/',
					trail: ['/', '/crm'],
				}),
			);
			const header = encodeContext({
				method: 'password',
				idea: 'Track customer renewals and QBR notes',
				plan: 'Pro (annual)',
				attribution: {
					lastChannel: 'newsletter',
					lastDetail: 'launch',
					utmSource: 'newsletter',
					utmCampaign: 'dec-launch',
				},
			});
			const res = await env.server.app.request('/api/auth/sign-up/email', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					cookie: `sharable_attr=${cookie}`,
					[SIGNUP_CONTEXT_HEADER]: header,
				},
				body: JSON.stringify({ email: 'ada@example.com', password: 'password-123', name: 'Ada Lovelace' }),
			});
			expect(res.status).toBe(200);

			const notices = outboxMessages(env).filter((m) => m.replyTo === 'ada@example.com');
			expect(notices).toHaveLength(1);
			const mail = notices[0]!;
			expect(mail.to).toBe('steve@sharable.work');
			expect(mail.subject).toBe('New Sharable signup: Ada Lovelace (ada@example.com)');
			expect(mail.text).toContain('Track customer renewals and QBR notes');
			expect(mail.text).toContain('Pro (annual)');
			expect(mail.text).toContain('Email & password');
			expect(mail.text).toContain('organic (google)');
			expect(mail.text).toContain('newsletter (launch)');
			expect(mail.text).toContain('source=newsletter, campaign=dec-launch');
			expect(mail.text).toContain("Ada Lovelace's workspace");
		});

		it('preserves landing-page idea and attribution across magic-link send and verify', async () => {
			const header = encodeContext({
				method: 'magic_link',
				idea: 'Field inspection checklist with photo uploads',
				attribution: {
					firstChannel: 'developer_community',
					firstDetail: 'github.com',
					utmSource: 'github',
				},
			});
			const sendRes = await env.server.app.request('/api/auth/sign-in/magic-link', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					[SIGNUP_CONTEXT_HEADER]: header,
				},
				body: JSON.stringify({ email: 'magic@example.com', callbackURL: 'http://localhost:5173/' }),
			});
			expect(sendRes.status).toBe(200);

			const allMail = (env.server.core.host.mail as { messages?: MailMessage[] }).messages ?? [];
			const linkMail = allMail.find((m) => m.tag === 'sign-in-link' && m.to === 'magic@example.com');
			expect(linkMail).toBeDefined();
			const urlMatch = linkMail!.text.match(/https?:\/\/\S+/);
			expect(urlMatch).toBeTruthy();

			// Simulate clicking the email link in a separate browser/webview without cookies or custom headers.
			const verifyUrl = new URL(urlMatch![0]);
			const verifyRes = await env.server.app.request(`${verifyUrl.pathname}${verifyUrl.search}`);
			expect([200, 302]).toContain(verifyRes.status);

			const notices = outboxMessages(env).filter((m) => m.replyTo === 'magic@example.com');
			expect(notices).toHaveLength(1);
			expect(notices[0]?.text).toContain('Field inspection checklist with photo uploads');
			expect(notices[0]?.text).toContain('Email magic link');
			expect(notices[0]?.text).toContain('developer_community (github.com)');
			expect(notices[0]?.text).toContain('source=github');
		});
	});
});
