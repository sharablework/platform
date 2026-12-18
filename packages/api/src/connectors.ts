/**
 * Which connectors this server offers (§4), from its settings:
 * - Salesforce when SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET are set (a Connected App in the org),
 *   with SALESFORCE_LOGIN_URL for sandboxes or My Domain;
 * - Google Sheets when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set (an OAuth client in Google Cloud);
 * - Airtable when AIRTABLE_CLIENT_ID and AIRTABLE_CLIENT_SECRET are set (an OAuth integration in Airtable);
 * - Snowflake always (each customer brings their own account address and token), unless SHARABLE_SNOWFLAKE=0;
 * - locally, SHARABLE_FAKE_SALESFORCE=1, SHARABLE_FAKE_GOOGLE_SHEETS=1, SHARABLE_FAKE_AIRTABLE=1 and
 *   SHARABLE_FAKE_SNOWFLAKE=1 offer fakes
 *   instead, signing in at once, for trying things out without accounts.
 * Connectors run in process; the contract (§4.2) lets them move to their own service unchanged.
 */
import { airtableConnector } from '@sharablework/connector-airtable';
import { fakeAirtable } from '@sharablework/connector-airtable/fake';
import { googleSheetsConnector } from '@sharablework/connector-google-sheets';
import { fakeGoogleSheets } from '@sharablework/connector-google-sheets/fake';
import { salesforceConnector } from '@sharablework/connector-salesforce';
import { fakeSalesforce } from '@sharablework/connector-salesforce/fake';
import type { ConnectOptionField, Connector, ConnectorBrand } from '@sharablework/connector-sdk';
import { snowflakeConnector } from '@sharablework/connector-snowflake';
import { supabaseConnector } from '@sharablework/connector-supabase';
import { fakeSupabase } from '@sharablework/connector-supabase/fake';
import type { ConnectorHandle, ConnectorsPort } from '@sharablework/platform';

export const FAKE_SALESFORCE_PATH = '/api/dev/fake-salesforce';
/** The fakes' sign-in pages (Google's and Airtable's authorize paths under these), which agree at once. */
export const FAKE_GOOGLE_PATH = '/api/dev/fake-google';
export const FAKE_AIRTABLE_PATH = '/api/dev/fake-airtable';

const SALESFORCE_ICON_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 45"><g fill="#00A1E0">' +
	'<circle cx="12.5" cy="23.5" r="11.5"/><circle cx="23.5" cy="14" r="13"/><circle cx="39" cy="15.5" r="11.5"/>' +
	'<circle cx="51.5" cy="22.5" r="11.5"/><circle cx="43" cy="29.5" r="9.5"/><circle cx="27.5" cy="31.5" r="12"/>' +
	'<circle cx="16" cy="28" r="9"/></g></svg>';

const SALESFORCE_BRAND: ConnectorBrand = {
	iconUrl: `data:image/svg+xml,${encodeURIComponent(SALESFORCE_ICON_SVG)}`,
	buttonStyle: 'branded-light',
};

const SALESFORCE_CONNECT_OPTIONS: ConnectOptionField[] = [
	{
		name: 'sandbox',
		kind: 'boolean',
		label: 'Sandbox',
		placement: 'advanced',
	},
	{
		name: 'subdomain',
		kind: 'domain',
		label: 'Custom domain (optional)',
		prefix: 'https://',
		suffix: '.my.salesforce.com',
		placeholder: 'acme',
		stripSuffixes: [
			'.my.salesforce-setup.com',
			'.lightning.force.com',
			'.sandbox.my.salesforce-setup.com',
			'.sandbox.lightning.force.com',
		],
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

const SNOWFLAKE_CONNECT_OPTIONS: ConnectOptionField[] = [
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
];

/**
 * Populate SDK `connectOptions`, `brand`, and `resolveOptions` on published connector packages that haven't yet
 * shipped them natively. When a connector package declares its own, those take precedence untouched.
 */
function withSalesforceOptions(connector: Connector): Connector {
	const hasOptions = Boolean(connector.manifest.connectOptions?.length);
	const hasBrand = Boolean(connector.manifest.brand);
	const hasResolver = Boolean(connector.auth?.resolveOptions);
	if (hasOptions && hasBrand && hasResolver) return connector;
	return {
		...connector,
		manifest: {
			...connector.manifest,
			...(!hasBrand ? { brand: SALESFORCE_BRAND } : {}),
			...(!hasOptions ? { connectOptions: SALESFORCE_CONNECT_OPTIONS } : {}),
		},
		...(connector.auth
			? {
					auth: {
						...connector.auth,
						...(!hasResolver
							? {
									resolveOptions(options: Record<string, unknown>) {
										const sandbox = Boolean(options.sandbox);
										const rawSub = typeof options.subdomain === 'string' ? options.subdomain.trim() : '';
										const normalize = connector.auth?.site?.normalize;
										const values: Record<string, string | boolean> = {
											sandbox,
											...(rawSub ? { subdomain: rawSub } : {}),
										};
										if (!rawSub) {
											if (!sandbox) return { values };
											const site = normalize ? normalize('sandbox') : 'https://test.salesforce.com';
											return { site, values };
										}
										const candidate = /^[a-z0-9-]+$/i.test(rawSub)
											? sandbox
												? `${rawSub}.sandbox.my.salesforce.com`
												: `${rawSub}.my.salesforce.com`
											: rawSub;
										const site = normalize ? normalize(candidate) : `https://${candidate}`;
										return { site, values };
									},
								}
							: {}),
					},
				}
			: {}),
	};
}

function withSnowflakeOptions(connector: Connector): Connector {
	const hasOptions = Boolean(connector.manifest.connectOptions?.length);
	const hasResolver = Boolean(connector.resolveKeyOptions);
	if (hasOptions && hasResolver) return connector;
	return {
		...connector,
		manifest: {
			...connector.manifest,
			...(!hasOptions ? { connectOptions: SNOWFLAKE_CONNECT_OPTIONS } : {}),
		},
		...(!hasResolver
			? {
					resolveKeyOptions(options: Record<string, unknown>) {
						const raw = typeof options.account === 'string' ? options.account.trim() : '';
						if (!raw) throw new Error('Give your Snowflake account.');
						const site = connector.keySite ? connector.keySite.normalize(raw) : raw;
						return { site, values: { account: raw } };
					},
				}
			: {}),
	};
}

export function connectorsFromEnv(env: Record<string, string | undefined>, apiUrl: string): ConnectorsPort | undefined {
	const handles = new Map<string, ConnectorHandle>();
	if (env.SALESFORCE_CLIENT_ID && env.SALESFORCE_CLIENT_SECRET) {
		handles.set('salesforce', {
			connector: withSalesforceOptions(
				salesforceConnector({
					clientId: env.SALESFORCE_CLIENT_ID,
					clientSecret: env.SALESFORCE_CLIENT_SECRET,
					loginUrl: env.SALESFORCE_LOGIN_URL,
				}),
			),
			fetch,
		});
	} else if (env.SHARABLE_FAKE_SALESFORCE === '1' && env.SHARABLE_HOST !== 'cloud') {
		handles.set('salesforce', fakeSalesforceHandle(`${apiUrl.replace(/\/$/, '')}${FAKE_SALESFORCE_PATH}`));
	}
	const local = env.SHARABLE_HOST !== 'cloud';
	const api = apiUrl.replace(/\/$/, '');
	if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
		handles.set('google-sheets', {
			connector: googleSheetsConnector({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }),
			fetch,
		});
	} else if (env.SHARABLE_FAKE_GOOGLE_SHEETS === '1' && local) {
		handles.set('google-sheets', fakeGoogleSheetsHandle(`${api}${FAKE_GOOGLE_PATH}`));
	}
	if (env.AIRTABLE_CLIENT_ID && env.AIRTABLE_CLIENT_SECRET) {
		handles.set('airtable', {
			connector: airtableConnector({ clientId: env.AIRTABLE_CLIENT_ID, clientSecret: env.AIRTABLE_CLIENT_SECRET }),
			fetch,
		});
	} else if (env.SHARABLE_FAKE_AIRTABLE === '1' && local) {
		handles.set('airtable', fakeAirtableHandle(`${api}${FAKE_AIRTABLE_PATH}`));
	}
	if (env.SHARABLE_FAKE_SNOWFLAKE === '1' && local) handles.set('snowflake', fakeSnowflakeHandle());
	else if (env.SHARABLE_SNOWFLAKE !== '0')
		handles.set('snowflake', { connector: withSnowflakeOptions(snowflakeConnector()), fetch });
	if (env.SHARABLE_FAKE_SUPABASE === '1' && local) handles.set('supabase', fakeSupabaseHandle());
	else if (env.SHARABLE_SUPABASE !== '0') handles.set('supabase', { connector: supabaseConnector(), fetch });
	return handles.size ? connectorsPort(handles) : undefined;
}

/** A fake Supabase project (`acme-demo.supabase.co`, key `fake-supabase-service-role`) behind the real connector. */
export function fakeSupabaseHandle(): ConnectorHandle {
	const fake = fakeSupabase();
	return { connector: supabaseConnector(), fetch: fake.fetch };
}

/**
 * A fake Snowflake account (`acme-demo`, token `fake-snowflake-pat`) behind the real connector: its SQL runs in an
 * embedded Postgres, loaded lazily so `@electric-sql/pglite` is never pulled into production builds.
 */
export function fakeSnowflakeHandle(): ConnectorHandle {
	let fake: Promise<{ fetch: typeof fetch }> | undefined;
	return {
		connector: withSnowflakeOptions(snowflakeConnector()),
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			fake ??= import('@sharablework/connector-snowflake/fake').then((m) => m.fakeSnowflake());
			return (await fake).fetch(input, init);
		}) as typeof fetch,
	};
}

/** A fake Google behind the Sheets connector, with a few spreadsheets. */
export function fakeGoogleSheetsHandle(accountsUrl: string): ConnectorHandle {
	const fake = fakeGoogleSheets();
	return {
		connector: googleSheetsConnector({ clientId: 'fake', clientSecret: 'fake', accountsUrl }),
		fetch: fake.fetch,
	};
}

/** A fake Airtable behind the Airtable connector, with a yoga studio's base. */
export function fakeAirtableHandle(authUrl: string): ConnectorHandle {
	const fake = fakeAirtable();
	return { connector: airtableConnector({ clientId: 'fake', clientSecret: 'fake', authUrl }), fetch: fake.fetch };
}

/** The fake org behind the Salesforce connector: its sign-in page is a route on this API that agrees at once. */
export function fakeSalesforceHandle(loginUrl: string): ConnectorHandle {
	const fake = fakeSalesforce();
	return {
		connector: withSalesforceOptions(salesforceConnector({ clientId: 'fake', clientSecret: 'fake', loginUrl })),
		fetch: fake.fetch,
	};
}

export function connectorsPort(handles: Map<string, ConnectorHandle>): ConnectorsPort {
	return { names: () => [...handles.keys()], get: (name) => handles.get(name) };
}

/** Combine multiple connector registries (later ports override earlier ones by connector name). */
export function mergeConnectorsPorts(...ports: (ConnectorsPort | undefined)[]): ConnectorsPort | undefined {
	const handles = new Map<string, ConnectorHandle>();
	for (const port of ports) {
		if (!port) continue;
		for (const name of port.names()) {
			const h = port.get(name);
			if (h) handles.set(name, h);
		}
	}
	return handles.size ? connectorsPort(handles) : undefined;
}
