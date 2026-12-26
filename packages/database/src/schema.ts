/** Kysely table types. Hand-written; kept in step with the migrations in ./migrations. */
import type { ColumnType, Generated, JSONColumnType } from 'kysely';

/** A timestamp column with a database default (optional on insert). */
type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Json<T extends object | null = object> = JSONColumnType<T, T, T>;

export interface WorkspacesTable {
	id: string;
	slug: string;
	name: string;
	time_zone: Generated<string>;
	settings: Json<Record<string, unknown>>;
	created_at: Timestamp;
	created_by: string;
}

export interface MembersTable {
	id: string;
	workspace_id: string;
	user_id: string;
	role: string;
	display_name: string;
	email: string;
	created_at: Timestamp;
}

export interface EnvironmentsTable {
	workspace_id: string;
	name: string;
	kind: 'production' | 'sandbox';
	created_at: Timestamp;
}

export interface DefinitionsTable {
	workspace_id: string;
	id: string;
	kind: string;
	name: string;
	app_id: string | null;
	body: Json<Record<string, unknown>>;
	revision: number;
	created_at: Timestamp;
	updated_at: Timestamp;
	created_by: string;
	updated_by: string;
	archived_at: NullableTimestamp;
	scope: string | null;
	owner: string | null;
	editors: ColumnType<unknown[], string | undefined, string>;
	latest: string | null;
	deprecated: Json<Record<string, unknown>> | null;
	forked_from: Json<Record<string, unknown>> | null;
}

export interface AssetVersionsTable {
	workspace_id: string;
	definition_id: string;
	kind: string;
	name: string;
	version: string;
	body: Json<Record<string, unknown>>;
	snapshot_hash: string;
	dependencies: Json<{ asset: string; range: string }[]>;
	change: Json<Record<string, unknown>>;
	published_at: Timestamp;
	published_by: Json<Record<string, unknown>>;
}

export interface AppVersionsTable {
	workspace_id: string;
	id: string;
	app_id: string;
	number: number;
	created_at: Timestamp;
	created_by: string;
	note: string | null;
	app: Json<Record<string, unknown>>;
	local: Json<{ kind: string; name: string; id: string; body: Record<string, unknown> }[]>;
	lock: Json<Record<string, { kind: string; version: string; hash: string; id: string }>>;
	snapshot_hash: string;
	impact: Json<Record<string, unknown>>;
	audiences: Json<Record<string, unknown>>;
	/** What the version promises programs that call it (§14.3), and its semver. */
	contract: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
	contract_version: string | null;
}

export interface AppContractSunsetsTable {
	workspace_id: string;
	app_id: string;
	major: number;
	sunset_at: Timestamp;
	extended_by: string | null;
}

export interface AppLiveTable {
	workspace_id: string;
	app_id: string;
	version_id: string;
	activated_at: Timestamp;
	activated_by: string;
}

export interface UpgradeNoticesTable {
	workspace_id: string;
	id: string;
	kind: 'breaking' | 'update-available' | 'deprecated' | 'source_drift';
	consumer_app: string;
	asset: string;
	from_version: string;
	to_version: string;
	changes: Json<unknown[]>;
	impact: Json<Record<string, unknown>>;
	suggested_fixes: Json<string[]>;
	status: Generated<'open' | 'upgraded' | 'dismissed' | 'superseded'>;
	created_at: Timestamp;
	updated_at: Timestamp;
}

export interface LinkTokensTable {
	workspace_id: string;
	id: string;
	token_hash: string;
	user_id: string;
	member_id: string;
	app_slug: string;
	target_path: string;
	expires_at: Date;
	used_at: NullableTimestamp;
	created_at: Timestamp;
}

/** An app's access list (§11.6.2): one person, by member or (outside the workspace) by email, and their level. */
export interface AppAccessTable {
	workspace_id: string;
	id: string;
	app_id: string;
	member_id: string | null;
	email: string | null;
	/** `view`, `edit` or `role:<name>`. */
	level: string;
	added_by: string;
	source: ColumnType<Record<string, unknown>, string | undefined, string>;
	created_at: Timestamp;
}

/** One record shared with one person (§11.6.3). */
export interface RecordGrantsTable {
	workspace_id: string;
	id: string;
	app_id: string;
	member_id: string | null;
	email: string | null;
	record_type: string;
	record_id: string;
	/** `view` or `edit` (update only, never delete). */
	level: string;
	added_by: string;
	source: ColumnType<Record<string, unknown>, string | undefined, string>;
	created_at: Timestamp;
}

export interface NotificationsTable {
	workspace_id: string;
	id: string;
	/** The sign-in user it is for: a member, or a guest outside the workspace. */
	user_id: string;
	/** `access-request`, `shared`, `invite-accepted` or `request-approved`. */
	kind: string;
	title: string;
	body: string | null;
	/** Where it opens, inside the web app. */
	link: string;
	/** What it is about (an access request's id), to mark it read once answered. */
	ref: string | null;
	read_at: NullableTimestamp;
	created_at: Timestamp;
}

export interface InvitationsTable {
	workspace_id: string;
	id: string;
	app_id: string | null;
	email: string;
	/** For an invitation to the workspace itself (no app). */
	workspace_role: string | null;
	level: string | null;
	target_path: string;
	note: string | null;
	invited_by: string;
	token_hash: string;
	expires_at: Date;
	sent_at: NullableTimestamp;
	accepted_at: NullableTimestamp;
	accepted_by: string | null;
	revoked_at: NullableTimestamp;
	/** When a reminder went out for it, or when it was itself the reminder: either way, no more reminders. */
	reminded_at: NullableTimestamp;
	created_at: Timestamp;
}

export interface AccessRequestsTable {
	workspace_id: string;
	id: string;
	app_id: string;
	user_id: string;
	email: string;
	name: string;
	target_path: string;
	note: string | null;
	requested_level: string | null;
	status: Generated<string>;
	decided_by: string | null;
	decided_at: NullableTimestamp;
	created_at: Timestamp;
}

export interface AssistantConversationsTable {
	workspace_id: string;
	id: string;
	member_id: string;
	app_slug: string | null;
	title: string;
	messages: Json<unknown[]>;
	created_at: Timestamp;
	updated_at: Timestamp;
}

export interface ImportsTable {
	workspace_id: string;
	id: string;
	member_id: string;
	filename: string;
	blob_key: string;
	sheets: Json<unknown[]>;
	table_name: string | null;
	created_at: Timestamp;
}

export interface ChangeRequestsTable {
	workspace_id: string;
	id: string;
	definition_id: string;
	asset: string;
	base_version: string;
	author: string;
	patch: Json<unknown[]>;
	message: string;
	status: string;
	created_at: Timestamp;
	decided_at: NullableTimestamp;
	decided_by: string | null;
	decision_note: string | null;
}

export interface ProposalsTable {
	workspace_id: string;
	environment: string;
	id: string;
	app: string;
	member_id: string;
	operation: string;
	record_type: string;
	record_id: string | null;
	payload: Json<Record<string, unknown>>;
	diff: Json<unknown[]>;
	origin: Json<Record<string, unknown>>;
	token_hash: string;
	status: string;
	created_at: Timestamp;
	expires_at: Timestamp;
	decided_at: NullableTimestamp;
	result: Json<Record<string, unknown>> | null;
	error: string | null;
}

export interface McpTaintTable {
	workspace_id: string;
	environment: string;
	key: string;
	fields: Json<string[]>;
	expires_at: Timestamp;
}

export interface DefinitionChangesTable {
	workspace_id: string;
	id: string;
	at: Timestamp;
	principal: string;
	origin: string;
	host: string | null;
	model: string | null;
	definition_id: string;
	kind: string;
	name: string;
	summary: string;
	patch: Json<unknown[]>;
	revision: number;
	/** The definition as it was before this change (authored form); null when the change created it. */
	before: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
	/** The Studio assistant conversation that made the change. */
	conversation: ColumnType<string | null, string | null | undefined, string | null>;
	undone_at: NullableTimestamp;
}

export interface ConnectionsTable {
	workspace_id: string;
	environment: string;
	id: string;
	name: string;
	connector: string;
	label: string;
	member_id: string;
	mode: ColumnType<'perUser' | 'shared', 'perUser' | 'shared' | undefined, 'perUser' | 'shared'>;
	status: ColumnType<
		'active' | 'needs_reconnect' | 'retired',
		'active' | 'needs_reconnect' | 'retired' | undefined,
		'active' | 'needs_reconnect' | 'retired'
	>;
	account: string | null;
	credential: string;
	expires_at: NullableTimestamp;
	refresh_failures: ColumnType<number, number | undefined, number>;
	created_at: Timestamp;
	updated_at: Timestamp;
}

/** OAuth state between "connect" and the vendor's redirect back (minutes). Read by system code only. */
export interface ConnectionStatesTable {
	state: string;
	workspace_id: string;
	environment: string;
	member_id: string;
	connector: string;
	return_to: string;
	/** The address the person signs in at, for connectors that have one (Salesforce My Domain). */
	site: string | null;
	/** Validated structured connection options (SDK `manifest.connectOptions`) kept across the OAuth round-trip. */
	options: Record<string, string | boolean> | null;
	expires_at: Timestamp;
}

export interface FunctionDeploymentsTable {
	workspace_id: string;
	environment: string;
	name: string;
	hash: string;
	ref: string;
	created_at: Timestamp;
}

export interface FunctionRunsTable {
	workspace_id: string;
	environment: string;
	id: string;
	app_id: string;
	function_name: string;
	trigger: 'schedule' | 'manual' | 'test' | 'action' | 'hook' | 'http' | 'pipelineStep' | 'event';
	draft: Generated<boolean>;
	version_number: number | null;
	status: 'running' | 'succeeded' | 'failed';
	started_by: string;
	started_at: Timestamp;
	finished_at: NullableTimestamp;
	output: Json<{ value: unknown }> | null;
	error: string | null;
	logs: Json<unknown[]>;
	tests: Json<unknown[]> | null;
	/** A long run's task (§9.7), while it runs. */
	long_ref: string | null;
}

export interface GithubInstallationsTable {
	workspace_id: string;
	installation_id: string;
	account: string;
	created_by: string;
	created_at: Generated<Timestamp>;
}

export interface GithubStatesTable {
	state: string;
	workspace_id: string;
	member_id: string;
	return_to: string;
	expires_at: Timestamp;
}

export interface GithubLinksTable {
	workspace_id: string;
	app_id: string;
	installation_id: string;
	repo: string;
	branch: string;
	folder: string;
	mode: 'push' | 'pr';
	last_status: 'synced' | 'unchanged' | 'failed' | 'running' | null;
	last_at: NullableTimestamp;
	last_version: number | null;
	last_url: string | null;
	last_error: string | null;
	updated_at: Timestamp;
	/** The branch's commit when Sharable and GitHub last agreed (written by sync, or imported). */
	last_commit: string | null;
	/** The package files then, by path: sha256 of each. */
	synced_hashes: ColumnType<Record<string, string> | null, string | null | undefined, string | null>;
	import_status: 'imported' | 'unchanged' | 'conflict' | 'failed' | null;
	import_at: NullableTimestamp;
	import_commit: string | null;
	import_error: string | null;
	/** Changes from GitHub that clash with the draft, waiting for someone to choose. */
	pending: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
}

export interface PageFilesTable {
	workspace_id: string;
	hash: string;
	content_type: string;
	name: string;
	size: number;
	created_by: string;
	created_at: Generated<Timestamp>;
}

export interface RecordFilesTable {
	workspace_id: string;
	id: string;
	app_id: string;
	hash: string;
	name: string;
	size: number;
	mime: string;
	created_by: string;
	created_at: Generated<Timestamp>;
}

export interface SecretsTable {
	workspace_id: string;
	environment: string;
	name: string;
	ciphertext: string;
	updated_by: string;
	updated_at: Generated<Timestamp>;
}

export interface TableSharesTable {
	workspace_id: string;
	id: string;
	record_type: string;
	target_workspace_id: string;
	/** Member ids in the other workspace who may see it; null for everyone there. */
	members: Json<string[] | null>;
	can_change: Generated<boolean>;
	created_by: string;
	created_at: Timestamp;
	revoked_at: NullableTimestamp;
}

export interface ApiKeysTable {
	workspace_id: string;
	id: string;
	app_id: string;
	member_id: string;
	label: string;
	/** sha256 of the secret part, hex. */
	hash: string;
	read_only: Generated<boolean>;
	created_at: Timestamp;
	last_used_at: NullableTimestamp;
	revoked_at: NullableTimestamp;
}

export interface WebhooksTable {
	workspace_id: string;
	id: string;
	app_id: string;
	url: string;
	events: Json<string[]>;
	record_types: Json<string[] | null>;
	/** The signing secret, encrypted. */
	secret: string;
	created_by: string;
	status: ColumnType<'active' | 'disabled', 'active' | 'disabled' | undefined, 'active' | 'disabled'>;
	disabled_reason: string | null;
	failing_since: NullableTimestamp;
	created_at: Timestamp;
	deleted_at: NullableTimestamp;
}

export interface WebhookDeliveriesTable {
	workspace_id: string;
	id: string;
	webhook_id: string;
	event_type: string;
	payload: Json<Record<string, unknown>>;
	status: ColumnType<
		'pending' | 'delivered' | 'failed',
		'pending' | 'delivered' | 'failed' | undefined,
		'pending' | 'delivered' | 'failed'
	>;
	attempts: ColumnType<number, number | undefined, number>;
	last_status: number | null;
	last_error: string | null;
	next_attempt_at: NullableTimestamp;
	created_at: Timestamp;
	delivered_at: NullableTimestamp;
}

export interface PrivacyRequestsTable {
	workspace_id: string;
	id: string;
	kind: 'access' | 'anonymise' | 'delete';
	subject_hash: string;
	/** Enough to tell requests apart (a•••@example.com), never the whole. */
	subject_hint: string;
	counts: ColumnType<Record<string, number>, string | undefined, string>;
	result: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
	created_by: string;
	created_at: Timestamp;
}

export interface LegalHoldsTable {
	workspace_id: string;
	id: string;
	/** Normalised: trimmed and lower case. */
	subject: string;
	reason: string;
	created_by: string;
	created_at: Timestamp;
	released_at: NullableTimestamp;
	released_by: string | null;
}

export interface ConnectorProbesTable {
	workspace_id: string;
	environment: string;
	id: string;
	connection_id: string;
	at: Timestamp;
	ok: boolean;
	results: ColumnType<ProbeResult[], string, string>;
}

export interface ProbeResult {
	probe: string;
	ok: boolean;
	ms: number;
	error?: string;
}

export interface WorkspaceSsoTable {
	workspace_id: string;
	/** Better Auth's `ssoProvider.providerId`. */
	provider_id: string;
	kind: 'oidc' | 'saml';
	domain: string;
	default_role: Generated<string>;
	/** Put in DNS as TXT `_sharable-verify.<domain>` to prove the workspace owns the domain. */
	verification_token: string;
	verified_at: NullableTimestamp;
	created_by: string;
	created_at: Timestamp;
}

export interface ScimTokensTable {
	workspace_id: string;
	id: string;
	hash: string;
	label: string;
	created_by: string;
	created_at: Timestamp;
	last_used_at: NullableTimestamp;
	revoked_at: NullableTimestamp;
}

export interface ScimUsersTable {
	workspace_id: string;
	id: string;
	external_id: string | null;
	/** The email address, lower case. */
	user_name: string;
	display_name: string;
	active: Generated<boolean>;
	/** The member, once the person has an Sharable sign-in. */
	member_id: string | null;
	created_at: Timestamp;
	updated_at: Timestamp;
}

export interface OrganisationsTable {
	id: string;
	name: string;
	/** The user who made it. */
	created_by: string;
	created_at: Timestamp;
}

export interface OrganisationWorkspacesTable {
	organisation_id: string;
	workspace_id: string;
	added_by: string;
	added_at: Timestamp;
}

export interface OrgAssetsTable {
	organisation_id: string;
	/** The workspace that owns the asset. */
	workspace_id: string;
	definition_id: string;
	kind: string;
	name: string;
	published_by: string;
	published_at: Timestamp;
}

export interface OrgImportsTable {
	/** The workspace that imported it. */
	workspace_id: string;
	/** The same id as in the owning workspace. */
	definition_id: string;
	organisation_id: string;
	source_workspace_id: string;
	kind: string;
	name: string;
	version: string;
	imported_at: Timestamp;
}

export interface SiteDomainsTable {
	domain: string;
	workspace_id: string;
	app_id: string;
	/** The edge's reference for it (a CloudFront distribution tenant id). */
	ref: string;
	/** Where the customer points the domain's CNAME. */
	target: string;
	state: ColumnType<
		'pending' | 'active' | 'failed',
		'pending' | 'active' | 'failed' | undefined,
		'pending' | 'active' | 'failed'
	>;
	detail: string | null;
	created_by: string;
	created_at: Timestamp;
	checked_at: NullableTimestamp;
}

export interface AdminRequestsTable {
	workspace_id: string;
	id: string;
	environment: string;
	connector: string;
	requested_by: string;
	status: 'needed' | 'open' | 'done' | 'dismissed';
	note: string | null;
	created_at: Generated<Timestamp>;
	resolved_at: NullableTimestamp;
	resolved_by: string | null;
	seen_at: NullableTimestamp;
}

export interface StreamsTable {
	workspace_id: string;
	environment: string;
	table_id: string;
	connection: string;
	cursor: string | null;
	status: Generated<'healthy' | 'degraded' | 'failing' | 'auto_paused' | 'paused'>;
	/** Why an auto-paused stream stopped: its connection's sign-in ended, or it failed too many times in a row. */
	paused_for: 'connection' | 'failures' | null;
	consecutive_failures: Generated<number>;
	auto_pause_count: Generated<number>;
	last_success_at: NullableTimestamp;
	last_failure_at: NullableTimestamp;
	last_failure_reason: string | null;
	next_run_at: NullableTimestamp;
	created_at: Timestamp;
	updated_at: Timestamp;
}

export interface RunsTable {
	workspace_id: string;
	environment: string;
	id: string;
	kind: string;
	target: string;
	trigger: string;
	status: 'queued' | 'running' | 'completed' | 'partial' | 'failed';
	cursor_start: string | null;
	cursor_end: string | null;
	started_at: Timestamp;
	finished_at: NullableTimestamp;
	counts: Json<Record<string, number>>;
	failures: Json<{ externalId?: string; error: string }[]>;
	error: Json<{ code: string; message: string; retryable: boolean }> | null;
	started_by: string;
	/** What the run made, e.g. an export's file. */
	result: ColumnType<Record<string, unknown> | null, string | null | undefined, string | null>;
}

export interface RecordsTable {
	workspace_id: string;
	environment: string;
	id: string;
	table_id: string;
	external_id: string | null;
	values: Json<Record<string, unknown>>;
	version: Generated<number>;
	created_at: Timestamp;
	updated_at: Timestamp;
	created_by: string;
	updated_by: string;
	archived_at: NullableTimestamp;
	sample: Generated<boolean>;
	lineage: Json<Record<string, unknown>> | null;
}

/** Record trails (§12.9): one data plane call each. */
export interface RecordTrailsTable {
	workspace_id: string;
	environment: string;
	id: string;
	started_at: Timestamp;
	app: string;
	surface: string;
	channel: string;
	principal: string;
	principal_kind: string;
	record_type: string | null;
	record_id: string | null;
	record_title: string | null;
	operation: string;
	outcome: string;
	stopped_at: string | null;
	duration_ms: number;
	summary: string;
	record_count: number | null;
}

export interface RecordTrailStepsTable {
	workspace_id: string;
	trail_id: string;
	trail_started_at: Timestamp;
	seq: number;
	at: Timestamp;
	duration_ms: number | null;
	block: string;
	layer: string;
	kind: string;
	outcome: string;
	title: string;
	detail: Json<Record<string, unknown>> | null;
}

/** Trails of records under a legal hold, kept until it is released (§12.7). */
export interface RecordTrailsHeldTable {
	workspace_id: string;
	environment: string;
	id: string;
	record_id: string;
	started_at: Timestamp;
	trail: Json<Record<string, unknown>>;
}

export interface RecordTrailCountsTable {
	workspace_id: string;
	environment: string;
	app: string;
	hour: Timestamp;
	block: string;
	passed: number;
	stopped: number;
}

export interface RecordHistoryTable {
	workspace_id: string;
	environment: string;
	id: string;
	record_id: string;
	table_id: string;
	at: Timestamp;
	principal: string;
	channel: string;
	origin: string | null;
	operation: 'create' | 'update' | 'delete' | 'restore';
	before: Json<Record<string, unknown>> | null;
	after: Json<Record<string, unknown>> | null;
	changed: string[];
	trail_id: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface AuditLogTable {
	workspace_id: string;
	id: string;
	at: Timestamp;
	principal: string;
	actor: string;
	action: string;
	target_kind: string;
	target_id: string;
	environment: string | null;
	channel: string | null;
	detail: Json<Record<string, unknown>>;
}

export interface UsageEventsTable {
	workspace_id: string;
	id: string;
	at: Timestamp;
	kind: string;
	quantity: number;
	detail: Json<Record<string, unknown>>;
}

export interface MigrationsTable {
	id: number;
	name: string;
	applied_at: Timestamp;
}

/** Better Auth's user table, read for display names and emails. */
export interface UserTable {
	id: string;
	name: string;
	email: string;
}

export interface WorkspaceGroupsTable {
	workspace_id: string;
	id: string;
	name: string;
	display_name: string;
	external_id: string | null;
	created_at: Generated<Date>;
	updated_at: Generated<Date>;
}

export interface WorkspaceGroupMembersTable {
	workspace_id: string;
	group_id: string;
	member_id: string;
	added_at: Generated<Date>;
}

export interface RecordCommentsTable {
	workspace_id: string;
	environment: string;
	id: string;
	table_id: string;
	record_id: string;
	author_member_id: string;
	author_name: string;
	body: string;
	mentions: ColumnType<string[], string, string>;
	created_at: Generated<Date>;
	updated_at: Generated<Date>;
	deleted_at: Date | null;
}

export interface RecordApprovalsTable {
	workspace_id: string;
	environment: string;
	id: string;
	app_id: string;
	record_type: string;
	record_id: string;
	field_name: string;
	from_state: string;
	to_state: string;
	on_reject_state: string | null;
	status: 'pending' | 'approved' | 'rejected' | 'cancelled';
	requested_by: string;
	requested_at: Generated<Date>;
	note: string | null;
	approver_member_id: string | null;
	approver_roles: ColumnType<string[], string, string>;
	decided_by: string | null;
	decided_at: Date | null;
	decision_note: string | null;
}

export interface WorkspaceBillingTable {
	workspace_id: string;
	stripe_customer_id: string | null;
	stripe_subscription_id: string | null;
	plan: ColumnType<
		'free' | 'pro' | 'business' | 'enterprise',
		'free' | 'pro' | 'business' | 'enterprise' | undefined,
		'free' | 'pro' | 'business' | 'enterprise'
	>;
	billing_interval: 'monthly' | 'annual' | null;
	status: ColumnType<string, string | undefined, string>;
	trial_ends_at: NullableTimestamp;
	trial_used_at: NullableTimestamp;
	current_period_end: NullableTimestamp;
	cancel_at_period_end: ColumnType<boolean, boolean | undefined, boolean>;
	extra_builders: ColumnType<number, number | undefined, number>;
	addons: ColumnType<
		Record<string, unknown>,
		string | Record<string, unknown> | undefined,
		string | Record<string, unknown>
	>;
	created_at: Timestamp;
	updated_at: Timestamp;
}

export interface SessionFeedbackTable {
	workspace_id: string;
	id: string;
	member_id: string;
	app_slug: string | null;
	conversation_id: string | null;
	status: string;
	tags: string[];
	note: string;
	diagnostics: ColumnType<Record<string, unknown>, string | Record<string, unknown>, string | Record<string, unknown>>;
	transcript_snapshot: ColumnType<
		Record<string, unknown> | null,
		string | Record<string, unknown> | null | undefined,
		string | Record<string, unknown> | null
	>;
	app_snapshot: ColumnType<
		Record<string, unknown> | null,
		string | Record<string, unknown> | null | undefined,
		string | Record<string, unknown> | null
	>;
	design_review: ColumnType<
		Record<string, unknown> | null,
		string | Record<string, unknown> | null | undefined,
		string | Record<string, unknown> | null
	>;
	screenshot_hash: string | null;
	screenshot_mime: string | null;
	resolution_note: string | null;
	linked_pr: string | null;
	created_at: Timestamp;
	resolved_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
	expires_at: Timestamp;
}

export interface StripeWebhookEventsTable {
	event_id: string;
	type: string;
	received_at: Timestamp;
}

export interface Database {
	workspaces: WorkspacesTable;
	members: MembersTable;
	workspace_groups: WorkspaceGroupsTable;
	workspace_group_members: WorkspaceGroupMembersTable;
	environments: EnvironmentsTable;
	definitions: DefinitionsTable;
	definition_changes: DefinitionChangesTable;
	asset_versions: AssetVersionsTable;
	app_versions: AppVersionsTable;
	app_live: AppLiveTable;
	app_contract_sunsets: AppContractSunsetsTable;
	upgrade_notices: UpgradeNoticesTable;
	link_tokens: LinkTokensTable;
	app_access: AppAccessTable;
	record_grants: RecordGrantsTable;
	record_comments: RecordCommentsTable;
	record_approvals: RecordApprovalsTable;
	notifications: NotificationsTable;
	invitations: InvitationsTable;
	access_requests: AccessRequestsTable;
	assistant_conversations: AssistantConversationsTable;
	session_feedback: SessionFeedbackTable;
	imports: ImportsTable;
	change_requests: ChangeRequestsTable;
	proposals: ProposalsTable;
	mcp_taint: McpTaintTable;
	connections: ConnectionsTable;
	connection_states: ConnectionStatesTable;
	function_deployments: FunctionDeploymentsTable;
	function_runs: FunctionRunsTable;
	github_installations: GithubInstallationsTable;
	github_states: GithubStatesTable;
	github_links: GithubLinksTable;
	page_files: PageFilesTable;
	record_files: RecordFilesTable;
	streams: StreamsTable;
	admin_requests: AdminRequestsTable;
	secrets: SecretsTable;
	table_shares: TableSharesTable;
	api_keys: ApiKeysTable;
	webhooks: WebhooksTable;
	webhook_deliveries: WebhookDeliveriesTable;
	privacy_requests: PrivacyRequestsTable;
	legal_holds: LegalHoldsTable;
	connector_probes: ConnectorProbesTable;
	workspace_sso: WorkspaceSsoTable;
	scim_tokens: ScimTokensTable;
	scim_users: ScimUsersTable;
	organisations: OrganisationsTable;
	organisation_workspaces: OrganisationWorkspacesTable;
	org_assets: OrgAssetsTable;
	org_imports: OrgImportsTable;
	site_domains: SiteDomainsTable;
	runs: RunsTable;
	records: RecordsTable;
	record_history: RecordHistoryTable;
	record_trails: RecordTrailsTable;
	record_trail_steps: RecordTrailStepsTable;
	record_trail_counts: RecordTrailCountsTable;
	record_trails_held: RecordTrailsHeldTable;
	audit_log: AuditLogTable;
	usage_events: UsageEventsTable;
	workspace_billing: WorkspaceBillingTable;
	stripe_webhook_events: StripeWebhookEventsTable;
	sharable_migrations: MigrationsTable;
	user: UserTable;
}
