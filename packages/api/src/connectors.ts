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
import { googleGmailConnector } from '@sharablework/connector-google-gmail';
import { fakeGoogleGmail } from '@sharablework/connector-google-gmail/fake';
import { googleMeetConnector } from '@sharablework/connector-google-meet';
import { fakeGoogleMeet } from '@sharablework/connector-google-meet/fake';
import { googleSheetsConnector } from '@sharablework/connector-google-sheets';
import { fakeGoogleSheets } from '@sharablework/connector-google-sheets/fake';
import { salesforceConnector } from '@sharablework/connector-salesforce';
import { fakeSalesforce } from '@sharablework/connector-salesforce/fake';
import { snowflakeConnector } from '@sharablework/connector-snowflake';
import { supabaseConnector } from '@sharablework/connector-supabase';
import { fakeSupabase } from '@sharablework/connector-supabase/fake';
import type { ConnectorHandle, ConnectorsPort } from '@sharablework/platform';

export const FAKE_SALESFORCE_PATH = '/api/dev/fake-salesforce';
/** The fakes' sign-in pages (Google's and Airtable's authorize paths under these), which agree at once. */
export const FAKE_GOOGLE_PATH = '/api/dev/fake-google';
export const FAKE_AIRTABLE_PATH = '/api/dev/fake-airtable';

export function connectorsFromEnv(env: Record<string, string | undefined>, apiUrl: string): ConnectorsPort | undefined {
	const handles = new Map<string, ConnectorHandle>();
	if (env.SALESFORCE_CLIENT_ID && env.SALESFORCE_CLIENT_SECRET) {
		handles.set('salesforce', {
			connector: salesforceConnector({
				clientId: env.SALESFORCE_CLIENT_ID,
				clientSecret: env.SALESFORCE_CLIENT_SECRET,
				loginUrl: env.SALESFORCE_LOGIN_URL,
			}),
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
		handles.set('google-gmail', {
			connector: googleGmailConnector({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }),
			fetch,
		});
		handles.set('google-meet', {
			connector: googleMeetConnector({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }),
			fetch,
		});
	} else {
		if (env.SHARABLE_FAKE_GOOGLE_SHEETS === '1' && local) {
			handles.set('google-sheets', fakeGoogleSheetsHandle(`${api}${FAKE_GOOGLE_PATH}`));
		}
		if (env.SHARABLE_FAKE_GOOGLE_GMAIL === '1' && local) {
			handles.set('google-gmail', fakeGoogleGmailHandle(`${api}${FAKE_GOOGLE_PATH}`));
		}
		if (env.SHARABLE_FAKE_GOOGLE_MEET === '1' && local) {
			handles.set('google-meet', fakeGoogleMeetHandle(`${api}${FAKE_GOOGLE_PATH}`));
		}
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
	else if (env.SHARABLE_SNOWFLAKE !== '0') handles.set('snowflake', { connector: snowflakeConnector(), fetch });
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
		connector: snowflakeConnector(),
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

/** A fake Gmail behind the Gmail connector, with realistic contractor/internal/newsletter threads. */
export function fakeGoogleGmailHandle(accountsUrl: string): ConnectorHandle {
	const fake = fakeGoogleGmail();
	return {
		connector: googleGmailConnector({ clientId: 'fake', clientSecret: 'fake', accountsUrl }),
		fetch: fake.fetch,
	};
}

/** A fake Google Meet behind the Meet connector, with Gemini Notes summaries and optional transcripts. */
export function fakeGoogleMeetHandle(accountsUrl: string): ConnectorHandle {
	const fake = fakeGoogleMeet();
	return {
		connector: googleMeetConnector({ clientId: 'fake', clientSecret: 'fake', accountsUrl }),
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
		connector: salesforceConnector({ clientId: 'fake', clientSecret: 'fake', loginUrl }),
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
