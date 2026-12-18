import { describe, expect, it } from 'vitest';
import { runContractSuite } from './contract-suite.ts';
import { CONTRACT_VERSION, defineConnector } from './index.ts';

const sampleConnector = defineConnector({
	manifest: {
		name: 'acme-crm',
		label: 'Acme CRM',
		contractVersion: CONTRACT_VERSION,
		brand: {
			iconUrl: 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E',
			buttonStyle: 'branded-light',
		},
		connectOptions: [
			{ name: 'sandbox', kind: 'boolean', label: 'Sandbox', placement: 'advanced' },
			{
				name: 'subdomain',
				kind: 'domain',
				label: 'Custom domain (optional)',
				prefix: 'https://',
				suffix: '.acme.example',
				placeholder: 'team',
				when: [{ field: 'sandbox', equals: true, suffix: '.sandbox.acme.example', placeholder: 'team--dev' }],
				placement: 'advanced',
			},
			{
				name: 'region',
				kind: 'select',
				label: 'Region',
				default: 'us',
				options: [
					{ value: 'us', label: 'United States' },
					{ value: 'eu', label: 'Europe' },
				],
				placement: 'advanced',
			},
		],
		auth: { kind: 'oauth2', scopes: ['read'] },
		capabilities: {
			catalog: true,
			query: false,
			aggregate: false,
			changes: 'none',
			create: false,
			update: false,
			delete: false,
			webhooks: false,
			actions: false,
		},
	},
	auth: {
		resolveOptions(options) {
			const sandbox = Boolean(options.sandbox);
			const sub = typeof options.subdomain === 'string' ? options.subdomain.trim() : '';
			const region = typeof options.region === 'string' ? options.region : 'us';
			if (sub && !/^[a-z0-9-]+$/i.test(sub)) throw new Error('Invalid subdomain.');
			const host = sub ? `${sub}.${sandbox ? 'sandbox.' : ''}acme.example` : undefined;
			return {
				...(host ? { site: `https://${host}` } : {}),
				values: { sandbox, region, ...(sub ? { subdomain: sub } : {}) },
			};
		},
		authorizeUrl: ({ redirectUri, state, site }) =>
			`${site ?? 'https://login.acme.example'}/oauth?${new URLSearchParams({ redirect_uri: redirectUri, state })}`,
		exchange: async () => ({ accessToken: 'tok' }),
		refresh: async (c) => c,
		check: async () => ({ status: 'ok', account: 'Ada' }),
	},
	async catalog(_ctx, req) {
		const caps = { query: false, aggregate: false, create: false, update: false, delete: false };
		if (!req.object) {
			return {
				objects: [{ name: 'Deal', label: 'Deal', capabilities: caps }],
			};
		}
		return {
			objects: [
				{
					name: 'Deal',
					label: 'Deal',
					capabilities: caps,
					fields: [
						{
							name: 'name',
							label: 'Name',
							type: 'text' as const,
							required: true,
							createable: false,
							updateable: false,
							capabilities: { filter: ['eq'], sort: true, search: true, aggregate: false },
							source: { connector: 'acme-crm', nativeName: 'Name', nativeType: 'string' },
						},
					],
				},
			],
		};
	},
	records: {},
});

runContractSuite({
	connector: sampleConnector,
	context: () => ({ credential: { accessToken: 'tok' }, fetch }),
	object: 'Deal',
});

describe('connector SDK resolveOptions', () => {
	it('normalizes valid options and rejects invalid values', () => {
		expect(sampleConnector.auth?.resolveOptions?.({ sandbox: true, subdomain: 'my-co', region: 'eu' })).toEqual({
			site: 'https://my-co.sandbox.acme.example',
			values: { sandbox: true, region: 'eu', subdomain: 'my-co' },
		});
		expect(() => sampleConnector.auth?.resolveOptions?.({ subdomain: 'bad.host' })).toThrow(/Invalid subdomain/);
	});
});
