/**
 * The connector contract (§4.1–§4.3), in the connector's own vocabulary: objects and fields by their native names,
 * values in the uniform model (§5.1: links as `{id}`, dates as ISO strings, numbers as numbers).
 */
import type { FieldDef, FieldType, Filter, SortSpec, TableDef } from '@sharablework/metadata';

export const CONTRACT_VERSION = '1';

/** Conditional UI override on a connection option field driven by another option's value (e.g. a Sandbox toggle). */
export interface ConnectOptionWhen {
	field: string;
	equals: string | boolean;
	prefix?: string;
	suffix?: string;
	placeholder?: string;
	hidden?: boolean;
}

/**
 * Declarative, JSON-serializable schema for a connector's connection-time options (sandbox toggles, My Domain
 * subdomains, regional endpoints, warehouses, …). Rendered generically by Sharable's UI without connector-specific code.
 */
export type ConnectOptionField =
	| {
			name: string;
			kind: 'boolean';
			label: string;
			default?: boolean;
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'domain';
			label: string;
			required?: boolean;
			prefix?: string;
			suffix?: string;
			placeholder?: string;
			/** Alternate host suffixes stripped automatically when a person pastes a full URL into the subdomain input. */
			stripSuffixes?: string[];
			/** Conditional overrides driven by another option's value (e.g. switching suffix when sandbox is on). */
			when?: ConnectOptionWhen[];
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'select';
			label: string;
			required?: boolean;
			options: { value: string; label: string }[];
			default?: string;
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'text' | 'url';
			label: string;
			required?: boolean;
			placeholder?: string;
			placement?: 'inline' | 'advanced';
	  };

/** Optional branding hints for a connector's connect button and connection cards. */
export interface ConnectorBrand {
	/** Brand icon URL (`https://` or `data:image/svg+xml`) rendered inside the connect button and cards. */
	iconUrl?: string;
	/** `'branded-light'` renders a crisp white branded OAuth button; `'default'` uses Sharable's standard button. */
	buttonStyle?: 'branded-light' | 'default';
}

/** Validated and normalized result returned by a connector's `resolveOptions` handler. */
export interface ResolvedConnectOptions {
	/** Normalized sign-in / API host URL (passed as `site` to OAuth handlers or stored in the credential). */
	site?: string;
	/** Additional validated options kept across the OAuth round-trip and/or stored in the credential. */
	values?: Record<string, string | boolean>;
}

export interface ConnectorManifest {
	name: string;
	label: string;
	iconUrl?: string;
	brand?: ConnectorBrand;
	connectOptions?: ConnectOptionField[];
	contractVersion: typeof CONTRACT_VERSION;
	auth: { kind: 'oauth2' | 'apiKey' | 'basic' | 'none'; scopes?: string[] };
	capabilities: {
		catalog: true;
		query: boolean;
		aggregate: boolean;
		changes: 'cursor' | 'ids' | 'none';
		create: boolean;
		update: boolean;
		delete: boolean;
		webhooks: boolean;
		actions: boolean;
	};
	classificationHints?: boolean;
	limits?: { maxPageSize: number; maxBatchWrite: number };
	adminSetup?: { blockedErrors: string[]; instructions: string };
}

/** A connection's credential, decrypted just before a call. Connectors keep what they need here. */
export interface Credential {
	accessToken?: string;
	refreshToken?: string;
	/** ISO time the access token expires, when known. */
	expiresAt?: string;
	/** Vendor details the connector needs on every call (e.g. Salesforce's instance URL). */
	[key: string]: unknown;
}

/** What every handler gets: the credential, and `fetch` (replaceable in tests). */
export interface CallContext {
	credential: Credential;
	fetch: typeof fetch;
}

/** A field as the connector describes it: the uniform model, named for Sharable, with its native name in `source`. */
export type CatalogField = Omit<FieldDef, 'id' | 'classification'> & {
	classification?: FieldDef['classification'];
	source: { connector: string; nativeName: string; nativeType: string };
};

export interface CatalogObject {
	name: string;
	label: string;
	pluralLabel?: string;
	description?: string;
	capabilities: TableDef['capabilities'];
	fields?: CatalogField[];
	/** Native fields the connector can't map yet, by name and type. */
	unsupportedFields?: { name: string; type: string }[];
	recordCount?: number;
}

export interface VendorRecord {
	/** The vendor's id. */
	id: string;
	/** Values by native field name, in the uniform model. */
	values: Record<string, unknown>;
}

export interface Page<T> {
	items: T[];
	pagination: { hasMore: boolean; cursor?: string; pageSize: number };
	metadata?: { warnings?: string[] };
}

export interface QueryRequest {
	object: string;
	/** Native field names. */
	filter?: Filter;
	sort?: SortSpec[];
	fields: string[];
	pageSize: number;
	cursor?: string;
	/** Text to search for, when the object supports search. */
	search?: string;
}

export type Bucket = 'day' | 'week' | 'month' | 'quarter' | 'year';
export type MeasureFn = 'count' | 'countDistinct' | 'sum' | 'avg' | 'min' | 'max';

export interface AggregateRequest {
	object: string;
	filter?: Filter;
	groupBy: { field: string; bucket?: Bucket }[];
	measures: { name: string; fn: MeasureFn; field?: string }[];
	sort?: SortSpec[];
	limit?: number;
}

/** One row: group values by native field name, measures by measure name. */
export type AggregateRow = Record<string, unknown>;

/**
 * A sync read (§13.1): what changed since the cursor. Without a cursor, every record (the first full read). Keep
 * calling with the returned cursor while `hasMore`; the last cursor is where the next sync starts.
 */
export interface ChangesRequest {
	object: string;
	/** Native field names. */
	fields: string[];
	pageSize: number;
	cursor?: string;
}

export interface ChangesPage {
	/** Records created or changed since the cursor, oldest change first. */
	items: VendorRecord[];
	/** Ids of records deleted since the cursor, when the vendor reports them. */
	deletedIds: string[];
	/** Where to carry on from. Opaque to the platform. */
	cursor: string;
	hasMore: boolean;
	/** The cursor is too old for the vendor to say what changed: read everything again, from no cursor. */
	expired?: boolean;
}

export interface WriteResult {
	/** The request's `clientId` (creates) or record id. */
	ref: string;
	ok: boolean;
	/** The vendor id of the created or changed record. */
	id?: string;
	error?: { message: string; fields?: string[] };
	warnings?: string[];
}

export interface AuthHandlers {
	/**
	 * For vendors where each customer signs in at their own address (Salesforce My Domain): what to ask the person,
	 * and how to read their answer into the address the sign-in goes to. `normalize` throws an Error, in plain words,
	 * for anything that isn't the vendor's: the platform sends its client secret there.
	 *
	 * New connectors should prefer `manifest.connectOptions` + `resolveOptions` for structured multi-field options.
	 */
	site?: { label: string; placeholder: string; help: string; normalize(input: string): string };
	/**
	 * Validate and normalize structured `manifest.connectOptions` values before starting OAuth. Throw an Error in plain
	 * words if any value is invalid or points outside the vendor's own hosts.
	 */
	resolveOptions?(options: Record<string, unknown>): ResolvedConnectOptions;
	/** The vendor's consent page. `site` is the normalised address, when the connector has one. */
	authorizeUrl(p: {
		redirectUri: string;
		state: string;
		site?: string;
		options?: Record<string, string | boolean>;
	}): string;
	/**
	 * Exchange the code from the vendor's redirect for a credential (which keeps the site for refreshes). `state` is
	 * the one `authorizeUrl` got, for vendors that need a PKCE verifier derived from it.
	 */
	exchange(
		p: {
			code: string;
			redirectUri: string;
			site?: string;
			options?: Record<string, string | boolean>;
			state?: string;
		},
		fetchImpl: typeof fetch,
	): Promise<Credential>;
	refresh(credential: Credential, fetchImpl: typeof fetch): Promise<Credential>;
	/** Who the credential belongs to, in words, and whether it still works. */
	check(ctx: CallContext): Promise<{ status: 'ok'; account?: string } | { status: 'scope_required'; message: string }>;
}

export interface RecordHandlers {
	query?(ctx: CallContext, req: QueryRequest): Promise<Page<VendorRecord>>;
	aggregate?(ctx: CallContext, req: AggregateRequest): Promise<AggregateRow[]>;
	get?(ctx: CallContext, req: { object: string; ids: string[]; fields: string[] }): Promise<VendorRecord[]>;
	/** Changes since a cursor, for synced tables (manifest `changes: 'cursor'`). */
	changes?(ctx: CallContext, req: ChangesRequest): Promise<ChangesPage>;
	create?(
		ctx: CallContext,
		req: { object: string; records: { clientId: string; values: Record<string, unknown> }[] },
	): Promise<WriteResult[]>;
	update?(
		ctx: CallContext,
		req: { object: string; records: { id: string; values: Record<string, unknown> }[] },
	): Promise<WriteResult[]>;
	delete?(ctx: CallContext, req: { object: string; ids: string[] }): Promise<WriteResult[]>;
}

/** A connector, in process. The HTTP routes (§4.2) are built from the same object. */
export interface Connector {
	manifest: ConnectorManifest;
	auth?: AuthHandlers;
	/**
	 * Connectors that sign in with a key (`auth.kind: 'apiKey'`) at the customer's own address (a Snowflake account):
	 * what to ask, and how to read the answer. `normalize` throws, in plain words, for anything that isn't the
	 * vendor's: the key is sent there. The address is kept in the credential as `site`.
	 */
	keySite?: { label: string; placeholder: string; help: string; normalize(input: string): string };
	/**
	 * Validate and normalize structured `manifest.connectOptions` values for API-key connectors. Throw an Error in plain
	 * words if any value is invalid or points outside the vendor's own hosts.
	 */
	resolveKeyOptions?(options: Record<string, unknown>): ResolvedConnectOptions;
	/** For key connectors: the key, in the person's words (where to make one). */
	keyHelp?: string;
	catalog(ctx: CallContext, req: { object?: string }): Promise<{ objects: CatalogObject[] }>;
	records: RecordHandlers;
}

/** Problems a connector reports, as problem types (§4.2). */
export type ConnectorProblem =
	| 'credentials_expired'
	| 'scope_required'
	| 'bad_request'
	| 'not_found'
	| 'rate_limited'
	| 'vendor_error';

export class ConnectorError extends Error {
	constructor(
		readonly problem: ConnectorProblem,
		message: string,
		readonly detail?: { fields?: string[]; retryAfterSeconds?: number },
	) {
		super(message);
		this.name = 'ConnectorError';
	}
}

/**
 * Type guard that matches `ConnectorError` even across separate `@sharablework/connector-sdk` copies
 * (for example, standalone npm connector packages loaded alongside the platform's workspace SDK).
 */
export function isConnectorError(e: unknown): e is ConnectorError {
	return (
		e instanceof ConnectorError ||
		(e instanceof Error && e.name === 'ConnectorError' && typeof (e as { problem?: unknown }).problem === 'string')
	);
}

export type { FieldType, Filter, SortSpec };
