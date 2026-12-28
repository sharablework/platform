import { afterEach, describe, expect, it } from 'vitest';
import { isPlatformOperatorEmail } from './feedback-routes.ts';

describe('isPlatformOperatorEmail', () => {
	const originalEnv = process.env.SHARABLE_OPERATOR_EMAILS;

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.SHARABLE_OPERATOR_EMAILS;
		else process.env.SHARABLE_OPERATOR_EMAILS = originalEnv;
	});

	it('matches emails case-insensitively against explicit operatorEmails config', () => {
		const config = { operatorEmails: ['Ops@Sharable.Work', '  sre@sharable.work '] };
		expect(isPlatformOperatorEmail('ops@sharable.work', config)).toBe(true);
		expect(isPlatformOperatorEmail('SRE@SHARABLE.WORK', config)).toBe(true);
		expect(isPlatformOperatorEmail('admin@customer.example', config)).toBe(false);
		expect(isPlatformOperatorEmail(undefined, config)).toBe(false);
		expect(isPlatformOperatorEmail(null, config)).toBe(false);
	});

	it('falls back to SHARABLE_OPERATOR_EMAILS env var when config omits operatorEmails', () => {
		process.env.SHARABLE_OPERATOR_EMAILS = 'alice@sharable.work, Bob@Sharable.Work ';
		expect(isPlatformOperatorEmail('alice@sharable.work')).toBe(true);
		expect(isPlatformOperatorEmail('bob@sharable.work')).toBe(true);
		expect(isPlatformOperatorEmail('charlie@sharable.work')).toBe(false);
	});

	it('returns false when neither config nor SHARABLE_OPERATOR_EMAILS is set', () => {
		delete process.env.SHARABLE_OPERATOR_EMAILS;
		expect(isPlatformOperatorEmail('alice@sharable.work')).toBe(false);
	});

	it('respects an explicit empty operatorEmails array over SHARABLE_OPERATOR_EMAILS', () => {
		process.env.SHARABLE_OPERATOR_EMAILS = 'alice@sharable.work';
		expect(isPlatformOperatorEmail('alice@sharable.work', { operatorEmails: [] })).toBe(false);
	});
});
