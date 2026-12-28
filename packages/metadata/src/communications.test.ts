import { describe, expect, it } from 'vitest';
import {
	evaluateIngestPolicy,
	extractDomainFromUrl,
	extractDomains,
	extractEmails,
	isAutomatedSender,
	registrableDomain,
	titleLooksInternal,
} from './communications.ts';

describe('communications helpers', () => {
	it('normalises URLs, bare hostnames, and emails to registrable domains while rejecting free mail', () => {
		expect(extractDomainFromUrl('https://www.acme-builders.co.uk/projects/123?ref=1')).toBe('acme-builders.co.uk');
		expect(extractDomainFromUrl('portal.sub.contractor.com.au')).toBe('contractor.com.au');
		expect(extractDomainFromUrl('Jane Doe <jane@mail.northstar.io>')).toBe('northstar.io');
		expect(extractDomainFromUrl('someone@gmail.com')).toBeUndefined();
		expect(extractDomainFromUrl('https://outlook.com')).toBeUndefined();
		expect(extractDomainFromUrl('not a url')).toBeUndefined();
		expect(registrableDomain('co.uk')).toBeUndefined();
	});

	it('extracts deduplicated lowercase emails and external domains', () => {
		expect(extractEmails(['Alice <ALICE@Acme.com>', 'bob@contractor.co.uk, alice@acme.com'])).toEqual([
			'alice@acme.com',
			'bob@contractor.co.uk',
		]);
		expect(extractDomains(['alice@acme.com', 'jane@gmail.com', 'https://www.contractor.co.uk/about'])).toEqual([
			'acme.com',
			'contractor.co.uk',
		]);
	});

	it('detects automated senders without false positives on ordinary names', () => {
		expect(isAutomatedSender('no-reply@stripe.com')).toBe(true);
		expect(isAutomatedSender('notifications@github.com')).toBe(true);
		expect(isAutomatedSender('team@news.vendor.com')).toBe(true);
		expect(isAutomatedSender('jane@vendor.com', { hasListUnsubscribe: true })).toBe(true);
		expect(isAutomatedSender('ismail@contractor.com')).toBe(false);
		expect(isAutomatedSender('jane@acme-builders.co.uk')).toBe(false);
	});

	it('detects internal meeting titles', () => {
		expect(titleLooksInternal('Engineering 1:1')).toBe(true);
		expect(titleLooksInternal('Daily Standup')).toBe(true);
		expect(titleLooksInternal('Q4 Sprint Retro')).toBe(true);
		expect(titleLooksInternal('Bridge Renovation — Contractor Kickoff')).toBe(false);
	});

	it('evaluates email and transcription ingestion policies', () => {
		expect(
			evaluateIngestPolicy({
				channel: 'email',
				from: 'noreply@saas.com',
				participants: ['noreply@saas.com', 'me@myco.com'],
				internalDomains: ['myco.com'],
			}).decision,
		).toBe('skip');

		expect(
			evaluateIngestPolicy({
				channel: 'email',
				from: 'alice@myco.com',
				participants: ['alice@myco.com', 'bob@myco.com'],
				internalDomains: ['myco.com'],
			}),
		).toMatchObject({ decision: 'skip', reason: 'internal_only' });

		expect(
			evaluateIngestPolicy({
				channel: 'email',
				from: 'jane@acme-builders.co.uk',
				participants: ['jane@acme-builders.co.uk', 'alice@myco.com'],
				internalDomains: ['myco.com'],
			}),
		).toMatchObject({ decision: 'ingest', domains: ['acme-builders.co.uk'] });

		expect(
			evaluateIngestPolicy({
				channel: 'transcription',
				subject: 'Weekly Standup',
				participants: ['alice@myco.com', 'jane@acme-builders.co.uk'],
				durationMinutes: 3,
				internalDomains: ['myco.com'],
				rules: { skipShortMinutes: 5, skipInternalTitles: true },
			}),
		).toMatchObject({ decision: 'skip', reason: 'short_meeting' });
	});
});
