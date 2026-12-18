/**
 * Types for the pluggable Slack extension: Sharable HTTP API contracts, Slack Work Object payloads,
 * 2026 Block Kit blocks (data_visualization, data_table, layout, container, card, carousel, auth_provider),
 * and extension configuration.
 */
import type {
	AppTheme,
	AudienceKind,
	NavItem,
	PageDef,
	ResolvedRecordType,
	ResolvedView,
	WorkspaceBrand,
} from '@sharablework/metadata';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

// -------------------------------------------------------------------------------------------------
// Sharable HTTP API DTOs (matches packages/api & packages/renderer)
// -------------------------------------------------------------------------------------------------

export interface SharableUser {
	id: string;
	name: string;
	email: string;
}

export interface SharableWorkspaceSummary {
	id: string;
	slug: string;
	name: string;
	role?: string;
}

export interface SharableMeResponse {
	user: SharableUser;
	workspaces: SharableWorkspaceSummary[];
}

export interface SharableAppSummary {
	id: string;
	slug: string;
	name: string;
	description?: string;
	icon?: string;
	logo?: string;
	accent?: string;
	canBuild: boolean;
}

export interface SharableActionSummary {
	name: string;
	label: string;
	description?: string;
	recordType?: string;
	bulk: boolean;
	inputs: {
		name: string;
		label: string;
		type: string;
		required?: boolean;
		options?: string[];
		helpText?: string;
	}[];
}

export interface SharableAppRuntime {
	app: {
		id: string;
		slug: string;
		name: string;
		description?: string;
		icon?: string;
		theme?: AppTheme;
		home?: string;
		navigation: NavItem[];
	};
	audience?: AudienceKind;
	canBuild: boolean;
	roles: string[];
	recordTypes: Record<string, ResolvedRecordType>;
	views: Record<string, ResolvedView>;
	pages: Record<string, PageDef>;
	members: { id: string; displayName: string }[];
	brand?: WorkspaceBrand;
	timeZone: string;
	environment?: string;
	actions?: SharableActionSummary[];
	currentMember?: string;
	forms?: Record<string, { recordType: ResolvedRecordType; view: ResolvedView; page: string }>;
	visitor?: boolean;
	signedIn?: boolean;
}

export interface SharableRecord {
	id: string;
	version: number;
	created_at: string;
	updated_at: string;
	created_by: string;
	updated_by: string;
	archived_at: string | null;
	[field: string]: unknown;
}

export interface SharableListPage {
	items: SharableRecord[];
	nextCursor: string | null;
	total?: number;
	totals?: Record<string, number | null>;
}

export interface SharableQueryColumn {
	name: string;
	label: string;
	type: string;
	kind: 'group' | 'measure';
	field?: string;
	fn?: string;
	bucket?: string;
}

export interface SharableQueryResult {
	recordType: string;
	columns: SharableQueryColumn[];
	rows: Record<string, unknown>[];
	labels: Record<string, Record<string, string>>;
}

export interface SharableProposal {
	id: string;
	app: string;
	recordType: string;
	operation: 'create' | 'update' | 'delete';
	recordId?: string;
	values?: Record<string, unknown>;
	before?: Record<string, unknown> | null;
	status: 'pending' | 'confirmed' | 'dismissed' | 'expired';
	summary?: string;
}

export interface SharableAccessRequestContext {
	appName: string;
	workspaceName: string;
	canRequest: boolean;
	alreadyRequested?: boolean;
}

export interface SharableSiteResolution {
	workspace: string;
	app: string;
}

// -------------------------------------------------------------------------------------------------
// Slack Work Objects & 2026 Block Kit Types
// -------------------------------------------------------------------------------------------------

export type SlackEntityType =
	| 'slack#/entities/item'
	| 'slack#/entities/task'
	| 'slack#/entities/incident'
	| 'slack#/entities/content_item'
	| 'slack#/entities/file'
	| 'slack#/entities/calendar_event';

export type SlackTagColor = 'red' | 'yellow' | 'green' | 'gray' | 'blue';

export interface SlackExternalRef {
	id: string;
	type?: string;
}

export interface SlackWorkObjectAction {
	text: string;
	action_id: string;
	value?: string;
	style?: 'primary' | 'danger';
	url?: string;
	accessibility_label?: string;
	processing_state?: { enabled: boolean };
}

export interface SlackWorkObjectEditConfig {
	enabled: boolean;
	optional?: boolean;
	placeholder?: { type: 'plain_text'; text: string };
	hint?: { type: 'plain_text'; text: string; emoji?: boolean };
	text?: { min_length?: number; max_length?: number };
	number?: { min_value?: number; max_value?: number };
	boolean?: { input_type?: 'checkbox' | 'radio' | 'select' };
	select?: {
		current_value?: string;
		current_values?: string[];
		static_options?: {
			value: string;
			text: { type?: 'plain_text'; text: string };
			description?: { type?: 'plain_text'; text: string };
		}[];
		fetch_options_dynamically?: boolean;
	};
}

export interface SlackEntityField {
	value?: unknown;
	type?: string;
	label?: string;
	key?: string;
	format?: 'markdown';
	tag_color?: SlackTagColor;
	link?: string;
	long?: boolean;
	item_type?: string;
	image_url?: string;
	alt_text?: string;
	slack_file?: { id?: string; url?: string };
	user?: { user_id?: string; text?: string; email?: string; url?: string };
	boolean?: {
		type: 'checkbox' | 'text';
		text?: string;
		true_text?: string;
		false_text?: string;
	};
	entity_ref?: {
		entity_url: string;
		external_ref: SlackExternalRef;
		title?: string;
		display_type?: string;
	};
	edit?: SlackWorkObjectEditConfig;
}

export interface SlackEntityPayload {
	attributes: {
		title: { text: string; edit?: SlackWorkObjectEditConfig };
		display_id?: string;
		display_type?: string;
		product_name?: string;
		product_icon?: { alt_text: string; url?: string; slack_file?: { id?: string; url?: string } };
		metadata_last_modified?: number;
		full_size_preview?: {
			is_supported: boolean;
			mime_type?: string;
			preview_url?: string;
			error?: { code: 'file_not_supported' | 'file_size_exceeded' | 'custom'; message: string };
		};
	};
	fields?: Record<string, SlackEntityField>;
	custom_fields?: (SlackEntityField & { key: string; label: string; type: string })[];
	display_order?: string[];
	actions?: {
		primary_actions?: SlackWorkObjectAction[];
		overflow_actions?: SlackWorkObjectAction[];
	};
}

export interface SlackWorkObjectEntity {
	app_unfurl_url?: string;
	url: string;
	external_ref: SlackExternalRef;
	entity_type: SlackEntityType;
	entity_payload: SlackEntityPayload;
	is_refreshable?: boolean;
}

export type SlackBlock = Record<string, unknown>;

// -------------------------------------------------------------------------------------------------
// Extension Configuration & Store Models
// -------------------------------------------------------------------------------------------------

export interface SlackInstallation {
	teamId: string;
	enterpriseId?: string;
	isEnterpriseInstall?: boolean;
	teamName?: string;
	botToken: string;
	botUserId?: string;
	scopes: string[];
	installedBy?: string;
	installedAt: string;
}

export interface SlackUserLink {
	slackTeamId: string;
	slackEnterpriseId?: string;
	slackUserId: string;
	sharableUserId: string;
	sharableEmail: string;
	sharableName: string;
	/** Bearer token used to call Sharable HTTP APIs as this person. */
	sharableToken: string;
	connectedAt: string;
}

export interface SlackChannelPin {
	slackTeamId: string;
	channelId: string;
	url: string;
	workspace: string;
	app: string;
	title: string;
	canvasId?: string;
	bookmarkId?: string;
	pinnedBy: string;
	pinnedAt: string;
}

export type ChannelDisclosureMode = 'summary' | 'title_only' | 'teaser';

export interface SlackExtensionConfig {
	/** Slack App credentials from api.slack.com/apps. */
	clientId: string;
	clientSecret: string;
	signingSecret: string;
	/** Secret used to sign OAuth states, embed URLs, and snapshot URLs. Defaults to signingSecret. */
	stateSecret?: string;
	/** Base URL of Sharable's API (e.g. https://app.sharable.work or http://localhost:4000). */
	sharableApiUrl: string;
	/** Base URL of Sharable's Web App (e.g. https://app.sharable.work or http://localhost:5173). */
	sharableWebUrl: string;
	/** Public base URL where this Slack extension is mounted (e.g. https://app.sharable.work/api/slack). */
	extensionBaseUrl: string;
	/**
	 * Custom fetch for calling Sharable's HTTP APIs. When mounted inside `packages/api`, pass an in-process
	 * adapter to `app.fetch` so calls still go through real HTTP routes/auth/RLS with zero network hop.
	 * When run standalone, defaults to `globalThis.fetch`.
	 */
	sharableFetch?: FetchLike;
	/** Custom fetch for Slack Web API calls (for tests/proxies). Defaults to `globalThis.fetch`. */
	slackFetch?: FetchLike;
	/** Pluggable persistence for installations, user links, states, and pins. Defaults to in-memory store. */
	store?: import('./store.ts').SlackStore;
	/**
	 * Default channel unfurl disclosure level.
	 * Defaults to `'summary'` (assumes people want to share the data when they share a link, still enforcing
	 * the sharer's own access/hiddenFields/governance).
	 */
	defaultDisclosure?: ChannelDisclosureMode;
	/** Enable Work Objects iframe embeds (`application/vnd.slack-embed`) once admitted to Slack's partner pilot. */
	enableWorkObjectEmbeds?: boolean;
	/** Optional PNG rasterizer for SVG dashboard snapshots (zero-browser default emits crisp SVG). */
	svgToPng?: (svg: string) => Promise<Uint8Array>;
	/** Optional async dispatcher for heavy background work (e.g. pg-boss). Defaults to detached Promise. */
	runBackground?: (task: () => Promise<void>) => void;
}
