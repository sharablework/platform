import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY_PACK } from './data-rules.ts';
import { type ExposedField, evaluateAudience, formulaInputs, sensitivityWords, shapeFields } from './governance.ts';
import { suggestClassification } from './scaffold.ts';

const field = (name: string, level: string, labels: string[] = [], source = 'confirmed'): ExposedField => ({
	name,
	label: name.charAt(0).toUpperCase() + name.slice(1),
	type: 'text',
	classification: { level: level as never, labels, source: source as never },
	recordType: 'contact',
	recordTypeLabel: 'Contacts',
});

describe('suggestClassification', () => {
	it('detects sensitive columns from names and types', () => {
		expect(suggestClassification('email', 'email')).toMatchObject({ level: 'confidential', labels: ['pii'] });
		expect(suggestClassification('MobilePhone', 'text')).toMatchObject({ labels: ['pii'] });
		expect(suggestClassification('passport_number', 'text')).toMatchObject({ level: 'restricted' });
		expect(suggestClassification('card_number', 'text')).toMatchObject({
			level: 'restricted',
			labels: ['pci', 'financial'],
		});
		expect(suggestClassification('Diagnosis__c', 'text')).toMatchObject({ level: 'restricted', labels: ['phi'] });
		expect(suggestClassification('api_key', 'text')).toMatchObject({ level: 'restricted', labels: ['credential'] });
		// Deal amounts and prices are business data, not sensitive data.
		expect(suggestClassification('amount', 'currency')).toMatchObject({ level: 'internal', labels: [] });
		expect(suggestClassification('stage', 'select')).toMatchObject({
			level: 'internal',
			labels: [],
			source: 'default',
		});
	});
});

describe('shapeFields', () => {
	const fields = [
		field('email', 'confidential', ['pii']),
		field('ssn', 'restricted', ['pii']),
		field('name', 'internal'),
	];

	it('excludes restricted data from AI and masks personal data for guests', () => {
		const ai = shapeFields(DEFAULT_POLICY_PACK, fields, {
			channel: 'mcp',
			principal: { workspaceRole: 'member' },
			operation: 'read',
		});
		expect(ai.excluded).toEqual(['ssn']);
		expect(ai.masks).toEqual({});
		const guest = shapeFields(DEFAULT_POLICY_PACK, fields, {
			channel: 'ui',
			principal: { workspaceRole: 'guest' },
			operation: 'read',
		});
		expect(guest.masks).toEqual({ email: 'partial', ssn: 'partial' });
		expect(guest.audited).toEqual(['ssn']);
	});

	it('fails closed when a rule cannot be evaluated', () => {
		const broken = { policies: [{ id: 'x', when: 'nonsense(', effect: 'exclude' as const }], audience: [] };
		const r = shapeFields(broken, fields, { channel: 'ui', principal: {}, operation: 'read' });
		expect(r.excluded).toEqual(['email', 'ssn', 'name']);
	});
});

describe('evaluateAudience', () => {
	it('keeps the requested audience when the data allows it', () => {
		const r = evaluateAudience(
			DEFAULT_POLICY_PACK,
			{ kind: 'workspace' },
			[field('email', 'confidential', ['pii'])],
			'ui',
		);
		expect(r).toMatchObject({ requested: 'workspace', effective: 'workspace', maxAllowed: 'workspace', reasons: [] });
	});

	it('narrows to named people for restricted data, with reasons and suggestions', () => {
		const r = evaluateAudience(
			DEFAULT_POLICY_PACK,
			{ kind: 'workspace' },
			[field('ssn', 'restricted', ['pii'], 'suggested'), field('name', 'internal')],
			'ui',
		);
		expect(r.effective).toBe('members');
		expect(r.reasons[0]).toContain('Ssn on Contacts is Restricted, Personal');
		expect(r.suggestions).toEqual([
			'Hide Ssn from Contacts in this app.',
			"If Ssn isn't sensitive, an admin can dismiss the suggestion.",
		]);
	});

	it('never goes below named people, and never raises a private app', () => {
		const strict = { policies: [], audience: [{ when: 'true', max: 'private' as const }] };
		expect(evaluateAudience(strict, { kind: 'public' }, [field('a', 'internal')], 'ui').effective).toBe('members');
		expect(evaluateAudience(DEFAULT_POLICY_PACK, { kind: 'private' }, [], 'ui').effective).toBe('private');
	});

	it('counts partly masked personal data as internal for a public audience (§12.4)', () => {
		const r = evaluateAudience(
			DEFAULT_POLICY_PACK,
			{ kind: 'public' },
			[field('email', 'confidential', ['pii'])],
			'ui',
		);
		// The anonymous visitor gets the email partly masked, so only "confidential" would cap — and that is masked too.
		expect(r.effective).toBe('public');
	});

	it('does not count fields excluded on the channel', () => {
		const r = evaluateAudience(DEFAULT_POLICY_PACK, { kind: 'workspace' }, [field('ssn', 'restricted')], 'mcp');
		expect(r.effective).toBe('workspace');
	});
});

describe('helpers', () => {
	it('names sensitivity in product words and finds formula inputs', () => {
		expect(sensitivityWords({ level: 'restricted', labels: ['phi'], source: 'confirmed' })).toBe('Restricted, Health');
		expect(sensitivityWords({ level: 'internal', labels: [], source: 'default' })).toBe('');
		expect(formulaInputs('amount * probability / 100', new Set(['amount', 'probability', 'stage']))).toEqual([
			'amount',
			'probability',
		]);
	});
});
