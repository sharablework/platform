import { describe, expect, it } from 'vitest';
import { buttonColour, inviteMail } from './sharing-mail.ts';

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
});
