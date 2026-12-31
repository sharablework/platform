/**
 * Public TypeScript types for `@sharablework/client`.
 * Browser-safe, zero runtime dependencies.
 */

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ProblemFieldError {
	path: string;
	code: string;
	message: string;
}

export interface SharableProblem {
	type: string;
	title: string;
	status: number;
	detail?: string;
	errors?: ProblemFieldError[];
}

export class SharableError extends Error {
	readonly status: number;
	readonly problem: SharableProblem;
	readonly fieldErrors: ProblemFieldError[];

	constructor(problem: SharableProblem) {
		super(problem.detail ?? problem.title ?? `HTTP ${problem.status}`);
		this.name = 'SharableError';
		this.status = problem.status;
		this.problem = problem;
		this.fieldErrors = problem.errors ?? [];
	}
}

export type FilterCondition = {
	field: string;
	op: string;
	value?: unknown;
};

export type SharableFilter =
	| FilterCondition
	| { and: SharableFilter[] }
	| { or: SharableFilter[] }
	| { not: SharableFilter };

export interface SystemFields {
	id: string;
	version: number;
	created_at: string;
	updated_at: string;
	created_by?: string;
	updated_by?: string;
	archived_at?: string | null;
}

export type AnyRecord = SystemFields & Record<string, unknown>;

export interface RecordSchemaEntry<TRecord = AnyRecord, TCreate = Record<string, unknown>, TUpdate = Partial<TCreate>> {
	record: TRecord;
	create: TCreate;
	update: TUpdate;
}

export interface QuerySchemaEntry<TParams = Record<string, unknown>, TRow = Record<string, unknown>> {
	params: TParams;
	row: TRow;
}

export interface ActionSchemaEntry<TInput = Record<string, unknown>, TOutput = unknown> {
	input: TInput;
	output: TOutput;
}

export interface FunctionSchemaEntry<TBody = unknown, TResponse = unknown> {
	body: TBody;
	response: TResponse;
}

export interface SharableSchemaMap {
	records?: Record<string, RecordSchemaEntry>;
	queries?: Record<string, QuerySchemaEntry>;
	actions?: Record<string, ActionSchemaEntry>;
	functions?: Record<string, FunctionSchemaEntry>;
}

export interface ListRecordsOptions {
	filter?: SharableFilter;
	sort?: string | string[];
	q?: string;
	limit?: number;
	cursor?: string;
	params?: Record<string, unknown>;
	archived?: boolean;
	count?: boolean;
	totals?: string | string[];
}

export interface ListRecordsResult<TRecord> {
	items: TRecord[];
	nextCursor: string | null;
	total?: number;
	totals?: Record<string, number | null>;
}

export interface QueryResult<TRow = Record<string, unknown>> {
	rows: TRow[];
}

export interface ActionRunOptions<TInput = Record<string, unknown>> {
	recordId?: string;
	recordIds?: string[];
	input?: TInput;
	steps?: Record<string, unknown>;
}

export interface ActionRunResult<TOutput = unknown> {
	status: 'succeeded' | 'failed';
	output?: TOutput;
	error?: string;
	run: string;
}

export interface ApprovalRecord {
	id: string;
	recordType: string;
	recordId: string;
	field?: string;
	fromState?: string | null;
	toState: string;
	status: 'pending' | 'approved' | 'rejected' | 'cancelled';
	requestedBy?: string;
	note?: string | null;
	decisionNote?: string | null;
	decidedBy?: string | null;
	createdAt: string;
	decidedAt?: string | null;
}

export interface RecordComment {
	id: string;
	recordId?: string;
	recordType?: string;
	authorId?: string;
	authorName?: string;
	body: string;
	mentions?: string[];
	createdAt: string;
}

export interface RecordFileRef {
	id: string;
	name: string;
	mime: string;
	size: number;
	url?: string;
}

export interface SharableRealtimeEvent {
	type: string;
	data: unknown;
	raw: string;
}

export interface SubscribeEventsOptions {
	signal?: AbortSignal;
	onOpen?: () => void;
	onError?: (error: unknown) => void;
	/** Initial reconnect delay in milliseconds (doubles on consecutive failures, max 30s). Set `0` to disable reconnect. */
	reconnectDelayMs?: number;
}

export interface EventSubscription {
	close(): void;
}

export interface TokenSet {
	accessToken: string;
	refreshToken?: string;
	idToken?: string;
	tokenType?: string;
	scope?: string;
	/** Epoch timestamp in milliseconds when `accessToken` expires. */
	expiresAt?: number;
}

export interface TokenStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export interface SharableAuthOptions {
	/** Sharable API base URL, e.g. `https://api.sharable.work`. */
	baseUrl: string;
	/** Public OAuth 2.1 PKCE client ID from Studio → Connect & API. */
	clientId: string;
	/** Default OAuth callback URI registered on the app. */
	redirectUri: string;
	/** RFC 8707 protected resource URI. Defaults to `${baseUrl}/api/w/${workspace}/apps/${app}/v1` when created via `createClient`, or `${baseUrl}/api/w`. */
	resource?: string;
	/** Space-separated OAuth scopes. Defaults to `openid profile email offline_access sharable`. */
	scope?: string;
	/** Key prefix for stored tokens & PKCE verifier. */
	storagePrefix?: string;
	/** Storage for OAuth tokens (defaults to `localStorage` in browsers, in-memory otherwise). */
	storage?: TokenStorage;
	/** Storage for transient PKCE verifier/state (defaults to `sessionStorage` in browsers, else `storage`). */
	pkceStorage?: TokenStorage;
	/** Custom `fetch` implementation. */
	fetch?: FetchLike;
}

export interface MeResponse {
	user: { id: string; name: string; email: string };
	workspaces: { id: string; slug: string; name: string; role: string }[];
}

export interface SharableClientOptions {
	/** Sharable API base URL, e.g. `https://api.sharable.work`. */
	baseUrl: string;
	/** Sharable web app base URL for canonical links & Slack unfurls (defaults to `https://app.sharable.work` or `baseUrl`). */
	webUrl?: string;
	/** Workspace slug or ID. */
	workspace: string;
	/** App slug. */
	app: string;
	/** Target preview draft instead of published production Data API. */
	preview?: boolean;
	/** Static bearer token or async token resolver (for server-side or custom auth). */
	token?: string | (() => string | null | undefined | Promise<string | null | undefined>);
	/** Server-side Data API key (never embed in public browser bundles). */
	apiKey?: string;
	/** OAuth 2.1 PKCE browser auth configuration or pre-built auth client. */
	auth?: (Omit<SharableAuthOptions, 'baseUrl'> & { baseUrl?: string }) | SharableAuthClient;
	/** Pin an app contract major version (`Sharable-Contract` header). */
	contract?: number;
	/** Custom `fetch` implementation. */
	fetch?: FetchLike;
}

export interface SharableAuthClient {
	/** Build the OAuth 2.1 PKCE authorization URL and persist the verifier/state. */
	buildLoginUrl(opts?: { redirectUri?: string; scope?: string; state?: string }): Promise<string>;
	/** Start the browser OAuth 2.1 PKCE login redirect (or return the URL when `redirect: false`). */
	login(opts?: { redirectUri?: string; scope?: string; state?: string; redirect?: boolean }): Promise<string>;
	/** Complete the OAuth 2.1 PKCE callback, exchanging `code` + `code_verifier` for tokens. */
	handleCallback(callbackUrl?: string): Promise<TokenSet>;
	/** Refresh the access token using the stored refresh token. */
	refresh(): Promise<TokenSet>;
	/** Return a valid access token, refreshing automatically when near expiry. */
	getAccessToken(): Promise<string | null>;
	/** Return the currently stored token set without triggering a network request. */
	getTokens(): TokenSet | null;
	/** Whether a non-expired access token or a refresh token is currently stored. */
	isAuthenticated(): boolean;
	/** Fetch `/api/me` for the signed-in user. */
	me(): Promise<MeResponse>;
	/** Clear stored tokens and PKCE state. */
	logout(): void;
}
