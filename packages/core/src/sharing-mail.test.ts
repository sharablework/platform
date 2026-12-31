import { describe, expect, it } from 'vitest';
import { buttonColour, inviteMail, newUserSignupMail } from './sharing-mail.ts';

const base = {
	to: 'kim@new.example',
	from: { name: 'Olu <b>Owner</b>' },
	what: 'CRM',
	workspace: 'Acme',
	url: 'https://app.example/invite#t=abc',
	days: 7,
};

describe('sharing emails', () => {
	it('wear the workspace brand: its accent on the button, its name in the footer', () => {
		const m = inviteMail({ ...base, brand: { accent: 'teal', workspace: 'Acme' } });
		expect(m.html).toContain('background:#038370');
		expect(m.html).toContain('Sent by Sharable for Acme.');
		expect(inviteMail({ ...base, brand: { accent: '#123abc' } }).html).toContain('background:#123abc');
		expect(inviteMail(base).html).toContain('background:#a8329b');
	});

	it('only ever take a colour they know', () => {
		expect(buttonColour('nonsense')).toBe('#a8329b');
		expect(buttonColour('#12345g')).toBe('#a8329b');
		expect(buttonColour('red;background:url(x)')).toBe('#a8329b');
	});

	it('escape what people typed', () => {
		const m = inviteMail({ ...base, note: '<script>x</script>', brand: { workspace: '<i>Acme</i>' } });
		expect(m.html).not.toContain('<script>');
		expect(m.html).not.toContain('<b>Owner</b>');
		expect(m.html).toContain('&lt;i&gt;Acme&lt;/i&gt;');
	});

	it('formats new-user signup notifications with idea, referral info, and HTML escaping', () => {
		const m = newUserSignupMail({
			to: 'steve@sharable.work',
			user: { id: 'usr_123', email: 'ada@example.com', name: 'Ada <Lovelace>' },
			workspace: { name: "Ada's workspace", slug: 'ada' },
			method: 'magic_link',
			idea: 'Build a <script>alert(1)</script> client onboarding tracker',
			plan: 'Pro (annual)',
			attribution: {
				firstChannel: 'organic',
				firstDetail: 'google',
				firstLanding: 'https://sharable.work/crm',
				firstRef: 'https://google.com',
				lastChannel: 'newsletter',
				lastDetail: 'launch',
				utmSource: 'newsletter',
				utmMedium: 'email',
				utmCampaign: 'spring',
				trail: ['/', '/crm', '/sign-up'],
			},
			signedUpAt: new Date('2026-12-30T15:00:00.000Z'),
			appUrl: 'https://app.sharable.work',
		});
		expect(m.to).toBe('steve@sharable.work');
		expect(m.replyTo).toBe('ada@example.com');
		expect(m.tag).toBe('signup-notify');
		expect(m.subject).toBe('New Sharable signup: Ada <Lovelace> (ada@example.com)');
		expect(m.html).not.toContain('<script>');
		expect(m.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
		expect(m.html).toContain('Landing-page idea');
		expect(m.html).toContain('Email magic link');
		expect(m.html).toContain('Pro (annual)');
		expect(m.html).toContain('organic (google)');
		expect(m.html).toContain('newsletter (launch)');
		expect(m.html).toContain('source=newsletter, medium=email, campaign=spring');
		expect(m.text).toContain('Landing-page idea:');
		expect(m.text).toContain('Journey: / > /crm > /sign-up');
	});

	it('handles minimal signups without name, idea, or attribution', () => {
		const m = newUserSignupMail({
			to: 'steve@sharable.work',
			user: { id: 'usr_456', email: 'minimal@example.com', name: '' },
			signedUpAt: new Date('2026-12-30T15:00:00.000Z'),
		});
		expect(m.subject).toBe('New Sharable signup: minimal@example.com');
		expect(m.text).toContain('Name: (not provided)');
		expect(m.html).not.toContain('Landing-page idea');
		expect(m.html).not.toContain('Referral &amp; attribution');
	});
});
