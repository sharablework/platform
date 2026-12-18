import { describe, expect, it } from 'vitest';
import {
	applyDomainInput,
	areRequiredOptionsFilled,
	type ConnectOptionField,
	defaultConnectOptions,
	hasCustomizedOptions,
	resolveFieldPresentation,
	seedOptionsFromLegacySite,
	splitConnectOptions,
	summarizeConnectOptions,
} from './connect-options.ts';

const SALESFORCE_FIELDS: ConnectOptionField[] = [
	{ name: 'sandbox', kind: 'boolean', label: 'Sandbox', placement: 'advanced' },
	{
		name: 'subdomain',
		kind: 'domain',
		label: 'Custom domain (optional)',
		prefix: 'https://',
		suffix: '.my.salesforce.com',
		placeholder: 'acme',
		stripSuffixes: ['.lightning.force.com', '.my.salesforce-setup.com'],
		when: [
			{
				field: 'sandbox',
				equals: true,
				suffix: '.sandbox.my.salesforce.com',
				placeholder: 'acme--dev',
			},
		],
		placement: 'advanced',
	},
];

const SNOWFLAKE_FIELDS: ConnectOptionField[] = [
	{
		name: 'account',
		kind: 'domain',
		label: 'Your Snowflake account',
		required: true,
		prefix: 'https://',
		suffix: '.snowflakecomputing.com',
		placeholder: 'orgname-account',
		placement: 'inline',
	},
	{ name: 'warehouse', kind: 'text', label: 'Warehouse (optional)', placement: 'advanced' },
];

describe('SDK connect-options helpers', () => {
	it('builds defaults and splits inline vs advanced fields', () => {
		expect(defaultConnectOptions(SALESFORCE_FIELDS)).toEqual({ sandbox: false, subdomain: '' });
		expect(splitConnectOptions(SALESFORCE_FIELDS)).toEqual({ inline: [], advanced: SALESFORCE_FIELDS });
		expect(splitConnectOptions(SNOWFLAKE_FIELDS)).toEqual({
			inline: [SNOWFLAKE_FIELDS[0]],
			advanced: [SNOWFLAKE_FIELDS[1]],
		});
	});

	it('resolves conditional when rules reactively', () => {
		const domain = SALESFORCE_FIELDS[1];
		expect(resolveFieldPresentation(domain, { sandbox: false, subdomain: '' })).toEqual({
			prefix: 'https://',
			suffix: '.my.salesforce.com',
			placeholder: 'acme',
			hidden: false,
		});
		expect(resolveFieldPresentation(domain, { sandbox: true, subdomain: '' })).toEqual({
			prefix: 'https://',
			suffix: '.sandbox.my.salesforce.com',
			placeholder: 'acme--dev',
			hidden: false,
		});
	});

	it('smartly strips pasted URLs and flips conditional boolean toggles', () => {
		const domain = SALESFORCE_FIELDS[1] as Extract<ConnectOptionField, { kind: 'domain' }>;
		expect(
			applyDomainInput(domain, 'https://acme--dev.sandbox.my.salesforce.com/lightning/page', {
				sandbox: false,
				subdomain: '',
			}),
		).toEqual({ sandbox: true, subdomain: 'acme--dev' });

		expect(
			applyDomainInput(domain, 'https://acme.lightning.force.com/setup', {
				sandbox: true,
				subdomain: '',
			}),
		).toEqual({ sandbox: false, subdomain: 'acme' });

		expect(applyDomainInput(domain, 'acme--qa', { sandbox: true, subdomain: '' })).toEqual({
			sandbox: true,
			subdomain: 'acme--qa',
		});
	});

	it('detects customization, required fields, summaries, and legacy site seeding', () => {
		expect(hasCustomizedOptions(SALESFORCE_FIELDS, { sandbox: false, subdomain: '' })).toBe(false);
		expect(hasCustomizedOptions(SALESFORCE_FIELDS, { sandbox: true, subdomain: '' })).toBe(true);
		expect(summarizeConnectOptions(SALESFORCE_FIELDS, { sandbox: false, subdomain: '' })).toBeUndefined();
		expect(summarizeConnectOptions(SALESFORCE_FIELDS, { sandbox: true, subdomain: '' })).toBe('Sandbox');
		expect(summarizeConnectOptions(SALESFORCE_FIELDS, { sandbox: true, subdomain: 'acme--dev' })).toBe(
			'https://acme--dev.sandbox.my.salesforce.com',
		);

		expect(areRequiredOptionsFilled(SNOWFLAKE_FIELDS, { account: '', warehouse: '' })).toBe(false);
		expect(areRequiredOptionsFilled(SNOWFLAKE_FIELDS, { account: 'acme-demo', warehouse: '' })).toBe(true);

		expect(seedOptionsFromLegacySite(SALESFORCE_FIELDS, 'sandbox')).toEqual({ sandbox: true });
		expect(seedOptionsFromLegacySite(SALESFORCE_FIELDS, 'https://acme--uat.sandbox.my.salesforce.com')).toEqual({
			sandbox: true,
			subdomain: 'acme--uat',
		});
	});
});
