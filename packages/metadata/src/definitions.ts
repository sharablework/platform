/**
 * Definition schemas (spec §5.3, §6, §7, §8.1, §9.5, §12.3–§12.4). These are the Phase 1 contracts: they are
 * fixed now even where the features arrive in later phases.
 *
 * Authored definitions (package files, API bodies, builder tools) refer to fields by **name**. Stored definitions
 * refer to them by **id** (§5.2); `names.ts` converts both ways. Definitions refer to other definitions by name.
 */
import { z } from 'zod';
import { ApiName, FieldDef, FieldType, Value } from './fields.ts';
import { Filter } from './filter.ts';
import { LifecycleDef } from './lifecycle.ts';
import { MessageTemplateDef } from './message-templates.ts';
import { ConnectorDef } from './rest-connector.ts';
import { ActionInput, FlowScreen } from './screen-flows.ts';
import { AppTheme } from './theme.ts';
import { WorkflowStep } from './workflows.ts';

// ---------------------------------------------------------------------------------------------
// Tables (§5.3)
// ---------------------------------------------------------------------------------------------

export const StorageMode = z.enum(['native', 'synced', 'live']);
export type StorageMode = z.infer<typeof StorageMode>;

export const StreamSettings = z.object({
	schedule: z.union([
		z.object({ everyMinutes: z.number().int().positive() }),
		z.object({ cron: z.string() }),
		z.null(),
	]),
	deletionStrategy: z.enum(['archive', 'delete', 'none']).default('archive'),
});
export type StreamSettings = z.infer<typeof StreamSettings>;

export const TableCapabilities = z.object({
	create: z.boolean(),
	update: z.boolean(),
	delete: z.boolean(),
	query: z.boolean(),
	aggregate: z.boolean(),
});

export const TableDef = z.object({
	id: z.string().regex(/^tbl_[a-z0-9]+$/),
	name: ApiName,
	label: z.string().min(1),
	pluralLabel: z.string().min(1),
	description: z.string().optional(),
	storage: StorageMode,
	connection: z
		.object({
			connection: z.string(),
			object: z.string(),
			/**
			 * `'shared'` (default): uses the builder's named connection.
			 * `'perUser'`: in preview uses the builder's connection for testing; in published apps each signed-in user
			 * connects their own account (for synced communication tools like Gmail/Meet or per-user SaaS like Salesforce).
			 */
			userConnection: z.enum(['shared', 'perUser']).optional(),
		})
		.optional(),
	fields: z.array(FieldDef),
	capabilities: TableCapabilities,
	sync: StreamSettings.optional(),
	/** Made and kept by this pipeline (§13.3): its rows come from the pipeline, and people can't change them. */
	pipeline: z.string().optional(),
	retention: z
		.object({
			archiveAfterDays: z.number().int().positive().optional(),
			deleteArchivedAfterDays: z.number().int().positive().optional(),
		})
		.optional(),
});
export type TableDef = z.infer<typeof TableDef>;

// ---------------------------------------------------------------------------------------------
// Record types (§6)
// ---------------------------------------------------------------------------------------------

export const VALUE_SOURCE_KINDS = ['literal', 'context', 'expression', 'template', 'generated'] as const;
export type ValueSourceKind = (typeof VALUE_SOURCE_KINDS)[number];

export const ValueSource = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('literal'), value: Value }),
	z.object({ kind: z.literal('context'), ref: z.enum(['currentUser', 'today', 'now']) }),
	z.object({ kind: z.literal('expression'), cel: z.string().min(1) }),
	z.object({ kind: z.literal('template'), template: z.string().min(1) }),
	z.object({ kind: z.literal('generated'), prompt: z.string().min(1) }),
]);
export type ValueSource = z.infer<typeof ValueSource>;

export const HookEvent = z.enum([
	'beforeCreate',
	'beforeUpdate',
	'beforeDelete',
	'afterCreate',
	'afterUpdate',
	'afterDelete',
]);
export type HookEvent = z.infer<typeof HookEvent>;

export const RecordTypeField = z.object({
	field: z.string().min(1),
	visible: z.boolean(),
	visibleWhen: z.string().optional(),
	requiredWhen: z.string().optional(),
	label: z.string().optional(),
	helpText: z.string().optional(),
	required: z.boolean().optional(),
	readOnly: z.boolean().optional(),
	options: z.array(z.string()).optional(),
	default: ValueSource.optional(),
	component: z.object({ display: z.string().optional(), edit: z.string().optional() }).optional(),
	ai: z.object({ description: z.string().optional(), prompt: z.string().optional() }).optional(),
});
export type RecordTypeField = z.infer<typeof RecordTypeField>;

const TitleSource = z.union([z.object({ field: z.string() }).strict(), z.object({ template: z.string() }).strict()]);

export const CrudFlags = z.object({ create: z.boolean(), read: z.boolean(), update: z.boolean(), delete: z.boolean() });
export type CrudFlags = z.infer<typeof CrudFlags>;

export const RecordTypeDef = z.object({
	id: z.string().regex(/^rt_[a-z0-9]+$/),
	name: ApiName,
	label: z.string().min(1),
	pluralLabel: z.string().min(1),
	description: z.string().optional(),
	table: z.string().min(1),
	operations: CrudFlags,
	scope: Filter.optional(),
	/**
	 * Whether sharing one of these records with someone whose row filter hides it gives them that record (§11.6.3).
	 * On by default; off by default when the data type shows restricted data.
	 */
	allowRecordGrants: z.boolean().optional(),
	fields: z.array(RecordTypeField),
	validations: z
		.array(z.object({ rule: z.string().min(1), message: z.string().min(1), fields: z.array(z.string()).optional() }))
		.optional(),
	/** Governed state machine & optional human-in-the-loop approval gates over a Choice (`select`) field. */
	lifecycle: LifecycleDef.optional(),
	hooks: z.array(z.object({ event: HookEvent, function: z.string() })).optional(),
	display: z.object({
		title: TitleSource,
		subtitle: TitleSource.optional(),
		cardFields: z.array(z.string()),
		icon: z.string().optional(),
		color: z.string().optional(),
	}),
	ai: z.object({
		expose: z.boolean(),
		guidance: z.object({
			create: z.string().optional(),
			read: z.string().optional(),
			update: z.string().optional(),
			delete: z.string().optional(),
		}),
		confirmWrites: z.object({ create: z.boolean(), update: z.boolean(), delete: z.boolean() }),
	}),
	actions: z.array(z.string()).optional(),
});
export type RecordTypeDef = z.infer<typeof RecordTypeDef>;

// ---------------------------------------------------------------------------------------------
// Pages and blocks (§7.3) — declared before views because view layouts can hold blocks.
// ---------------------------------------------------------------------------------------------

/** Allowlisted HTTPS embed hosts for `embed` blocks (prevents framing untrusted or internal origins). */
export const ALLOWED_EMBED_HOSTS = [
	'youtube.com',
	'www.youtube.com',
	'www.youtube-nocookie.com',
	'player.vimeo.com',
	'www.loom.com',
	'loom.com',
	'www.figma.com',
	'embed.figma.com',
	'docs.google.com',
	'maps.google.com',
	'www.google.com',
	'calendly.com',
	'airtable.com',
	'miro.com',
	'www.miro.com',
	'form.typeform.com',
] as const;

export function isAllowedEmbedUrl(raw: string): boolean {
	try {
		const u = new URL(raw);
		if (u.protocol !== 'https:') return false;
		const host = u.hostname.toLowerCase();
		return ALLOWED_EMBED_HOSTS.some((h) => host === h);
	} catch {
		return false;
	}
}

/** A block's heading on the page ("Open deals", "Pipeline by stage"). */
const BlockTitle = { title: z.string().optional() };

export const CHART_KINDS = [
	'bar',
	'horizontalBar',
	'stackedBar',
	'line',
	'area',
	'pie',
	'donut',
	'scatter',
	'combo',
	'funnel',
] as const;
export const ChartKind = z.enum(CHART_KINDS);
export type ChartKind = z.infer<typeof ChartKind>;

export const CalloutTone = z.enum(['neutral', 'info', 'success', 'warning', 'danger']);
export type CalloutTone = z.infer<typeof CalloutTone>;

export const PAGE_ACTION_TARGET_KINDS = ['view', 'page', 'create', 'action', 'url'] as const;
export type PageActionTargetKind = (typeof PAGE_ACTION_TARGET_KINDS)[number];

/** Where a button on an `actions` or `callout` block goes. */
export const PageActionTarget = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('view'), view: z.string().min(1) }),
	z.object({ kind: z.literal('page'), page: z.string().min(1) }),
	z.object({ kind: z.literal('create'), recordType: z.string().min(1) }),
	z.object({ kind: z.literal('action'), action: z.string().min(1) }),
	z.object({
		kind: z.literal('url'),
		url: z
			.string()
			.url()
			.refine((u) => /^https?:\/\//i.test(u), 'Links must use http:// or https://.'),
	}),
]);
export type PageActionTarget = z.infer<typeof PageActionTarget>;

export const PageActionItem = z.object({
	label: z.string().min(1),
	variant: z.enum(['primary', 'secondary', 'soft']).optional(),
	target: PageActionTarget,
});
export type PageActionItem = z.infer<typeof PageActionItem>;

const LEAF_BLOCK_OPTIONS = [
	z.object({
		kind: z.literal('view'),
		view: z.string(),
		filter: Filter.optional(),
		/**
		 * Page cross-filtering (Phase 11d): clicking a row in this list binds its id to `?f.<selectParam>=<id>`,
		 * filtering sibling lists, metrics, charts, and tables on the same page.
		 */
		selectParam: ApiName.optional(),
		...BlockTitle,
	}),
	z.object({ kind: z.literal('form'), formView: z.string(), ...BlockTitle }),
	z.object({
		kind: z.literal('metric'),
		query: z.string(),
		measure: z.string(),
		format: z.enum(['number', 'currency', 'percent']).optional(),
		compare: z.object({ query: z.string(), measure: z.string() }).optional(),
		/** Optional numeric target/goal shown as a progress bar under the KPI. */
		target: z.number().positive().optional(),
		...BlockTitle,
	}),
	z.object({
		kind: z.literal('chart'),
		query: z.string(),
		chart: ChartKind,
		x: z.string(),
		series: z.array(z.string()),
		/** Optional target/threshold line drawn across bar, line, area, or combo charts. */
		referenceLine: z.object({ value: z.number(), label: z.string().optional() }).optional(),
		/**
		 * Page cross-filtering (Phase 11d): clicking a bar/slice toggles `?f.<selectParam>=<value>`,
		 * filtering sibling lists, metrics, charts, and tables on the same page.
		 */
		selectParam: ApiName.optional(),
		...BlockTitle,
	}),
	z.object({ kind: z.literal('table'), query: z.string(), ...BlockTitle }),
	z.object({
		kind: z.literal('pivot'),
		query: z.string(),
		rows: z.string().min(1),
		columns: z.string().min(1),
		measure: z.string().min(1),
		...BlockTitle,
	}),
	z.object({
		kind: z.literal('embed'),
		url: z
			.string()
			.url()
			.refine(
				isAllowedEmbedUrl,
				'Embeds must use HTTPS from an allowlisted provider (YouTube, Vimeo, Loom, Figma, Google Docs/Maps, Calendly, Airtable, Miro, Typeform).',
			),
		height: z.number().int().min(120).max(1200).optional(),
		...BlockTitle,
	}),
	z.object({ kind: z.literal('markdown'), content: z.string() }),
	z.object({ kind: z.literal('image'), file: z.string(), alt: z.string() }),
	z.object({
		kind: z.literal('callout'),
		tone: CalloutTone.optional(),
		content: z.string().min(1),
		action: PageActionItem.optional(),
		...BlockTitle,
	}),
	z.object({
		kind: z.literal('actions'),
		items: z.array(PageActionItem).min(1),
		...BlockTitle,
	}),
	z.object({
		kind: z.literal('detail'),
		/** Data type whose selected record is displayed inline (master-detail split). */
		recordType: z.string().min(1),
		/** Page parameter holding the selected record id (`?f.<param>=<id>`, e.g. from a list block's `selectParam`). */
		param: ApiName,
		emptyTitle: z.string().optional(),
		...BlockTitle,
	}),
	z.object({
		kind: z.literal('component'),
		component: z.string(),
		props: z.record(z.string(), z.unknown()).optional(),
		...BlockTitle,
	}),
	z.object({
		kind: z.literal('connections'),
		/** Optional subset of connector slugs to show; when omitted, lists every `perUser` connector used by the app. */
		connectors: z.array(z.string().min(1)).optional(),
		description: z.string().optional(),
		...BlockTitle,
	}),
] as const;

export const LEAF_BLOCK_KINDS = [
	'view',
	'form',
	'metric',
	'chart',
	'table',
	'pivot',
	'embed',
	'markdown',
	'image',
	'callout',
	'actions',
	'detail',
	'component',
	'connections',
] as const;
export type LeafBlockKind = (typeof LEAF_BLOCK_KINDS)[number];

export const PAGE_BLOCK_KINDS = [...LEAF_BLOCK_KINDS, 'tabs', 'accordion'] as const;
export type PageBlockKind = (typeof PAGE_BLOCK_KINDS)[number];

export const LeafBlock = z.discriminatedUnion('kind', LEAF_BLOCK_OPTIONS);
export type LeafBlock = z.infer<typeof LeafBlock>;

const ContainerCell = z.object({
	span: z.number().int().min(1).max(12),
	block: LeafBlock,
});

export const Block = z.discriminatedUnion('kind', [
	...LEAF_BLOCK_OPTIONS,
	z.object({
		kind: z.literal('tabs'),
		tabs: z
			.array(
				z.object({
					id: ApiName,
					label: z.string().min(1),
					blocks: z.array(ContainerCell),
				}),
			)
			.min(1),
		...BlockTitle,
	}),
	z.object({
		kind: z.literal('accordion'),
		items: z
			.array(
				z.object({
					id: ApiName,
					label: z.string().min(1),
					defaultOpen: z.boolean().optional(),
					blocks: z.array(ContainerCell),
				}),
			)
			.min(1),
		...BlockTitle,
	}),
]);
export type Block = z.infer<typeof Block>;

export const GridLayout = z.object({
	columns: z.number().int().min(1).max(12),
	rows: z.array(
		z.object({
			cells: z.array(
				z.object({
					field: z.string().optional(),
					block: Block.optional(),
					span: z.number().int().min(1).max(12),
					height: z.number().int().positive().optional(),
				}),
			),
		}),
	),
});
export type GridLayout = z.infer<typeof GridLayout>;

// ---------------------------------------------------------------------------------------------
// Views (§7.1)
// ---------------------------------------------------------------------------------------------

export const ActionRef = z.union([
	z.object({ builtin: z.enum(['create', 'edit', 'delete', 'open', 'duplicate']) }).strict(),
	z.object({ action: z.string() }).strict(),
]);
export type ActionRef = z.infer<typeof ActionRef>;

/** A standalone action button rendered in a list view's header toolbar (runs without selecting a record). */
export const ListHeaderAction = z
	.object({
		action: z.string().min(1),
		label: z.string().min(1).optional(),
		variant: z.enum(['primary', 'secondary', 'soft']).optional(),
	})
	.strict();
export type ListHeaderAction = z.infer<typeof ListHeaderAction>;

export const LIST_MODES = ['table', 'cards', 'board', 'calendar', 'timeline', 'tree', 'feed'] as const;
export const ListMode = z.enum(LIST_MODES);
export type ListMode = z.infer<typeof ListMode>;
const SortSpec = z.object({ field: z.string(), direction: z.enum(['asc', 'desc']) });
export type SortSpec = z.infer<typeof SortSpec>;

export const SECTION_KINDS = ['fields', 'related', 'history', 'comments', 'component'] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

export const Section = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('fields'),
		label: z.string().optional(),
		collapsible: z.boolean().optional(),
		layout: GridLayout,
	}),
	z.object({
		kind: z.literal('related'),
		label: z.string(),
		recordType: z.string(),
		via: z.string(),
		listView: z.string().optional(),
	}),
	z.object({ kind: z.literal('history'), label: z.string().optional() }),
	z.object({ kind: z.literal('comments'), label: z.string().optional() }),
	z.object({
		kind: z.literal('component'),
		component: z.string(),
		props: z.record(z.string(), z.unknown()).optional(),
	}),
]);
export type Section = z.infer<typeof Section>;

const ViewBase = {
	id: z.string().regex(/^vw_[a-z0-9]+$/),
	name: ApiName,
	label: z.string().min(1),
	recordType: z.string(),
};

export const TotalFn = z.enum(['sum', 'avg', 'min', 'max']);
export type TotalFn = z.infer<typeof TotalFn>;

export const ListViewDef = z.object({
	kind: z.literal('list'),
	...ViewBase,
	modes: z.array(ListMode).min(1),
	defaultMode: ListMode,
	columns: z.array(
		z.object({
			field: z.string(),
			width: z.number().int().positive().optional(),
			pinned: z.boolean().optional(),
			renderer: z.string().optional(),
		}),
	),
	filter: Filter.optional(),
	userFilters: z.array(z.string()).optional(),
	quickSearch: z.array(z.string()).optional(),
	sort: z.array(SortSpec).optional(),
	groupBy: z.string().optional(),
	board: z
		.object({
			groupField: z.string(),
			/** Optional aggregate shown in each Kanban column header (e.g. sum of deal amount per stage). */
			aggregate: z.object({ field: z.string(), fn: TotalFn }).optional(),
			/** Optional per-column card count limits (option value → max cards before warning highlight). */
			wipLimits: z.record(z.string(), z.number().int().positive()).optional(),
		})
		.optional(),
	calendar: z.object({ startField: z.string(), endField: z.string().optional() }).optional(),
	/** Gantt / Timeline view over start and end date fields, optionally grouped into swimlanes. */
	timeline: z
		.object({
			startField: z.string(),
			endField: z.string(),
			groupField: z.string().optional(),
		})
		.optional(),
	/** Hierarchical tree view over a self-referencing parent `reference` field. */
	tree: z.object({ parentField: z.string() }).optional(),
	/** Reverse-chronological activity timeline (ideal for emails, meeting notes, and communication feeds). */
	feed: z
		.object({
			dateField: z.string(),
			kindField: z.string().optional(),
			bodyField: z.string().optional(),
			actorField: z.string().optional(),
			metaFields: z.array(z.string()).optional(),
		})
		.optional(),
	pageSize: z.number().int().min(1).max(500).optional(),
	headerActions: z.array(ListHeaderAction).optional(),
	rowActions: z.array(ActionRef).optional(),
	bulkActions: z.array(ActionRef).optional(),
	open: z.object({ detailView: z.string().optional(), formView: z.string().optional() }).optional(),
	/** Colour rules: the first whose condition a record matches colours it (a theme colour name). */
	highlights: z.array(z.object({ when: Filter, color: z.string().regex(/^[a-z]+$/) })).optional(),
	/** Totals under the list, over every record it shows (not just the page). */
	totals: z.array(z.object({ field: z.string(), fn: TotalFn })).optional(),
	/** What the list says when it has nothing to show (§7.9.4): one sentence and the main action's words. */
	emptyState: z
		.object({
			title: z.string().min(1).max(80),
			description: z.string().max(200).optional(),
			action: z.string().max(40).optional(),
		})
		.optional(),
	/** Ready-made views of the list, shown as tabs: each narrows it further and may sort it differently. */
	tabs: z
		.array(z.object({ label: z.string().min(1), filter: Filter.optional(), sort: z.array(SortSpec).optional() }))
		.optional(),
});
export type ListViewDef = z.infer<typeof ListViewDef>;

export const DetailViewDef = z.object({
	kind: z.literal('detail'),
	...ViewBase,
	header: z.object({ badges: z.array(z.string()).optional(), actions: z.array(ActionRef).optional() }).optional(),
	sections: z.array(Section),
});
export type DetailViewDef = z.infer<typeof DetailViewDef>;

export const FormViewDef = z.object({
	kind: z.literal('form'),
	...ViewBase,
	mode: z.enum(['create', 'edit', 'both']),
	sections: z.array(Section),
	submitLabel: z.string().optional(),
	/** Show one section at a time, with Next and Back. */
	steps: z.boolean().optional(),
	/** Where people go after saving: the record (default), the list, or a new blank form; with a message. */
	afterSubmit: z.object({ go: z.enum(['record', 'list', 'another']), message: z.string().optional() }).optional(),
});
export type FormViewDef = z.infer<typeof FormViewDef>;

export const ViewDef = z.discriminatedUnion('kind', [ListViewDef, DetailViewDef, FormViewDef]);
export type ViewDef = z.infer<typeof ViewDef>;

// ---------------------------------------------------------------------------------------------
// Queries (§7.3)
// ---------------------------------------------------------------------------------------------

export const QueryJoin = z.object({
	/** Single-cardinality `reference` field on the query's primary record type (e.g. `company`). */
	via: z.string().min(1),
	/** Alias used in `groupBy` / `measures` / `sort` as `<alias>.<field>` (defaults to `via`). */
	as: ApiName.optional(),
});
export type QueryJoin = z.infer<typeof QueryJoin>;

export const QueryDef = z.object({
	id: z.string().regex(/^qry_[a-z0-9]+$/),
	name: ApiName,
	recordType: z.string(),
	/** Optional cross-table joins across single-cardinality reference fields (Phase 12b). */
	joins: z.array(QueryJoin).optional(),
	filter: Filter.optional(),
	groupBy: z
		.array(z.object({ field: z.string(), bucket: z.enum(['day', 'week', 'month', 'quarter', 'year']).optional() }))
		.optional(),
	measures: z
		.array(
			z.object({
				name: ApiName,
				fn: z.enum(['count', 'countDistinct', 'sum', 'avg', 'min', 'max']),
				field: z.string().optional(),
			}),
		)
		.min(1),
	sort: z.array(SortSpec).optional(),
	limit: z.number().int().positive().max(10_000).optional(),
	parameters: z.array(z.object({ name: ApiName, type: FieldType, default: Value.optional() })).optional(),
	cacheTtlSeconds: z.number().int().min(0).max(900).optional(),
});
export type QueryDef = z.infer<typeof QueryDef>;

// ---------------------------------------------------------------------------------------------
// Governance: audience and policies (§12.3–§12.4)
// ---------------------------------------------------------------------------------------------

/** Domains anyone can get an address at: never a whole audience (§11.6.1). Add people there one by one. */
export const FREE_MAIL_DOMAINS = new Set([
	'gmail.com',
	'googlemail.com',
	'outlook.com',
	'hotmail.com',
	'live.com',
	'msn.com',
	'yahoo.com',
	'ymail.com',
	'icloud.com',
	'me.com',
	'mac.com',
	'aol.com',
	'proton.me',
	'protonmail.com',
	'gmx.com',
	'gmx.net',
	'mail.com',
	'zoho.com',
	'yandex.com',
	'fastmail.com',
	'hey.com',
	'qq.com',
	'163.com',
]);

export const Audience = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('private') }),
	/** Only the people on the app's access list (§11.6.2), and its owner. */
	z.object({ kind: z.literal('members') }),
	z.object({ kind: z.literal('workspace') }),
	z.object({
		kind: z.literal('authenticated'),
		/** Invited people outside the workspace may sign in too (§12.4). */
		external: z.boolean(),
		/** Email domains (`acme.com`) whose people may all come in; named people go on the access list (§11.6.2). */
		guests: z
			.object({
				domains: z
					.array(
						z
							.string()
							.regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i)
							.refine((d) => !FREE_MAIL_DOMAINS.has(d.toLowerCase()), {
								message: 'Anyone can get an address there. Add those people by email instead.',
							}),
					)
					.optional(),
			})
			.optional(),
	}),
	z.object({ kind: z.literal('public') }),
]);
export type Audience = z.infer<typeof Audience>;
export const AUDIENCE_ORDER = ['private', 'members', 'workspace', 'authenticated', 'public'] as const;
export type AudienceKind = (typeof AUDIENCE_ORDER)[number];

const DOMAIN_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/i;

/**
 * The custom email domain of an address (`alex@acme.com` → `acme.com`), or `undefined` when it is missing,
 * malformed, or a free email provider (`gmail.com`, `icloud.com`, etc.).
 */
export function emailDomainOf(email?: string | null): string | undefined {
	if (!email) return undefined;
	const at = email.trim().toLowerCase().split('@');
	if (at.length !== 2) return undefined;
	const domain = at[1] ?? '';
	if (!DOMAIN_RE.test(domain) || FREE_MAIL_DOMAINS.has(domain)) return undefined;
	return domain;
}

/**
 * Sensible default audience for a new app: everyone with the builder's company email domain when they have one,
 * otherwise everyone in the workspace.
 */
export function defaultAudienceForEmail(email?: string | null): Audience {
	const domain = emailDomainOf(email);
	return domain ? { kind: 'authenticated', external: true, guests: { domains: [domain] } } : { kind: 'workspace' };
}

// Policies (data rules) and the default pack: see data-rules.ts.

// ---------------------------------------------------------------------------------------------
// Capabilities (§9.5)
// ---------------------------------------------------------------------------------------------

export const Capabilities = z.object({
	data: z.record(z.string(), z.array(z.enum(['read', 'create', 'update', 'delete']))).optional(),
	network: z.array(z.string()).optional(),
	secrets: z.array(z.string()).optional(),
	ai: z.boolean().optional(),
});
export type Capabilities = z.infer<typeof Capabilities>;

// ---------------------------------------------------------------------------------------------
// Apps (§8.1, §11.2)
// ---------------------------------------------------------------------------------------------

export const PrincipalRef = z.union([
	z.object({ member: z.string() }).strict(),
	z.object({ group: z.string() }).strict(),
]);
export type PrincipalRef = z.infer<typeof PrincipalRef>;

export const NAV_ITEM_KINDS = ['page', 'view', 'group', 'link'] as const;
export type NavItemKind = (typeof NAV_ITEM_KINDS)[number];

export type NavItem =
	| { kind: 'page'; page: string; label?: string; icon?: string }
	| { kind: 'view'; view: string; label?: string; icon?: string }
	| { kind: 'group'; label: string; items: NavItem[] }
	| { kind: 'link'; url: string; label: string };
export const NavItem: z.ZodType<NavItem> = z.lazy(() =>
	z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('page'), page: z.string(), label: z.string().optional(), icon: z.string().optional() }),
		z.object({ kind: z.literal('view'), view: z.string(), label: z.string().optional(), icon: z.string().optional() }),
		z.object({ kind: z.literal('group'), label: z.string(), items: z.array(NavItem) }),
		z.object({
			kind: z.literal('link'),
			url: z
				.string()
				.url()
				.refine((u) => /^https?:\/\//i.test(u), 'Navigation links must use http:// or https://.'),
			label: z.string(),
		}),
	]),
);

/**
 * Permissions of one app role on one record type (§11.2).
 * Note: the spec names the key `role`; it identifies the record type the permission applies to, so it is
 * `recordType` here (the enclosing AppRole already names the role).
 */
export const RecordTypePermission = z.object({
	recordType: z.string(),
	operations: CrudFlags,
	rowFilter: Filter.optional(),
	hiddenFields: z.array(z.string()).optional(),
	readOnlyFields: z.array(z.string()).optional(),
});
export type RecordTypePermission = z.infer<typeof RecordTypePermission>;

export const AppRole = z.object({
	name: ApiName,
	label: z.string(),
	default: z.boolean().optional(),
	permissions: z.array(RecordTypePermission),
});
export type AppRole = z.infer<typeof AppRole>;

export const AppApiConfig = z.object({
	enabled: z.boolean(),
	audience: Audience.optional(),
	/** Allowed browser origins for external frontends (CORS), e.g. `https://my-app.lovable.app`, `https://*.vercel.app`, `http://localhost:5173`. */
	allowedOrigins: z.array(z.string().min(1)).optional(),
	/** Registered public OAuth 2.1 PKCE client id for external SPA frontends. */
	oauthClientId: z.string().min(1).optional(),
	/** Allowed OAuth 2.1 PKCE redirect URIs for external SPA frontends. */
	redirectUris: z.array(z.string().url()).optional(),
});
export type AppApiConfig = z.infer<typeof AppApiConfig>;

export const AppDef = z.object({
	id: z.string().regex(/^app_[a-z0-9]+$/),
	slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
	name: z.string().min(1),
	description: z.string().optional(),
	icon: z.string().optional(),
	theme: AppTheme.optional(),
	owner: z.string(),
	editors: z.array(PrincipalRef),
	assets: z.array(z.string()),
	uses: z.array(z.object({ asset: z.string(), range: z.string() })),
	updates: z.enum(['compatible', 'patch', 'manual']),
	navigation: z.array(NavItem),
	home: z.string().optional(),
	roles: z.array(AppRole),
	audience: Audience,
	mcp: z.object({
		enabled: z.boolean(),
		toolStyle: z.enum(['generic', 'perRecordType']),
		audience: Audience.optional(),
		instructions: z.string().optional(),
	}),
	api: AppApiConfig,
	siteDomain: z.string().optional(),
	/**
	 * People using the app can invite (§11.6.3): `teammates` (the default) may add workspace members, `everyone` also
	 * people outside the workspace, `nobody` only sends screens to people who already have access.
	 */
	sharing: z.object({ invite: z.enum(['teammates', 'everyone', 'nobody']).optional() }).optional(),
	/** Declarative Liquid templates for governed emails, Slack messages, and printable documents (Phase 11c). */
	templates: z.array(MessageTemplateDef).optional(),
});
export type AppDef = z.infer<typeof AppDef>;

export const PageDef = z.object({
	id: z.string().regex(/^pg_[a-z0-9]+$/),
	name: ApiName,
	label: z.string().min(1),
	path: z.string().regex(/^\/[a-z0-9\-/]*$/),
	kind: z.enum(['app', 'dashboard', 'site']),
	parameters: z
		.array(
			z.object({
				name: ApiName,
				label: z.string(),
				type: FieldType,
				field: z.string().optional(),
				options: z.array(z.string()).optional(),
				default: Value.optional(),
			}),
		)
		.optional(),
	layout: GridLayout,
	audience: Audience.optional(),
	seo: z.object({ title: z.string().optional(), description: z.string().optional() }).optional(),
});
export type PageDef = z.infer<typeof PageDef>;

// ---------------------------------------------------------------------------------------------
// Functions (§9.3): code the app runs. M1: `schedule` triggers, run by the app.
// ---------------------------------------------------------------------------------------------

/** What an app tells the world about (§13.4 outbound events): to webhooks, and to its `event` automations. */
export const APP_EVENT_TYPES = [
	'record.created',
	'record.updated',
	'record.deleted',
	'run.completed',
	'version.published',
] as const;
export type AppEventType = (typeof APP_EVENT_TYPES)[number];

export const FUNCTION_TRIGGER_KINDS = [
	'schedule',
	'manual',
	'hook',
	'http',
	'pipelineStep',
	'event',
	'action',
] as const;
export type FunctionTriggerKind = (typeof FUNCTION_TRIGGER_KINDS)[number];

export const FunctionTrigger = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('schedule'),
		/** Five-field cron, e.g. `0 7 * * 1-5` (7:00 on weekdays). */
		cron: z.string().min(9),
		/** IANA time zone the cron is read in; the workspace's by default. */
		timeZone: z.string().optional(),
	}),
	/** Run only when someone (or Claude) runs it. */
	z.object({ kind: z.literal('manual') }),
	/**
	 * A button on a record (or on several, `bulk`), a tool for AI, and an API call (§9.3). Runs as the person who
	 * uses it, within its capabilities, and shows them its result.
	 */
	/**
	 * Can be bound to a data type's `hooks` (§9.3): `before*` inside a write (it may change the values or refuse the
	 * write), `after*` shortly after it, for every change, including those a sync brings in.
	 */
	z.object({ kind: z.literal('hook') }),
	/**
	 * A web address of its own (§9.3): `/api/w/:workspace/apps/:app/v1/fn/:name`. Runs as the app; who may call it is
	 * its `audience` (the app's when not set), like any other surface (§12.4).
	 */
	z.object({
		kind: z.literal('http'),
		methods: z.array(z.enum(['GET', 'POST'])).optional(),
		audience: Audience.optional(),
	}),
	/** A step in pipelines (§13.3): rows in, rows out, a batch at a time. */
	z.object({ kind: z.literal('pipelineStep') }),
	/**
	 * When something happens in the app (§13.4 outbound events), in production: records added, changed or deleted
	 * (any origin, sync included; only `recordTypes` when given), automations finishing, versions published. Runs as
	 * the app, at least once per event (its `id` is the idempotency key); its own changes don't start it again.
	 */
	z.object({
		kind: z.literal('event'),
		events: z.array(z.enum(APP_EVENT_TYPES)).min(1),
		recordTypes: z.array(z.string()).optional(),
		/** For `record.updated`: run only when at least one of these fields changed. */
		changedFields: z.array(z.string().min(1)).optional(),
	}),
	z.object({
		kind: z.literal('action'),
		label: z.string().min(1),
		/** The data type whose records it acts on; without one, the action stands on its own. */
		recordType: z.string().optional(),
		bulk: z.boolean().optional(),
		/** Offer it to AI assistants as a tool; `confirm` asks the person before it runs (a Proposal, §10.4). */
		ai: z.object({ expose: z.boolean(), confirm: z.boolean().optional() }).optional(),
	}),
]);

export { ActionInput, FlowScreen, ScreenBranch } from './screen-flows.ts';
export type FunctionTrigger = z.infer<typeof FunctionTrigger>;

export const FunctionDef = z.object({
	id: z.string().regex(/^fn_[a-z0-9]+$/),
	name: ApiName,
	label: z.string().min(1),
	description: z.string().optional(),
	trigger: FunctionTrigger,
	capabilities: Capabilities,
	/** Schedules run as the app (its owner's access, narrowed to the capabilities). */
	/**
	 * Whose access the code has, always narrowed to its capabilities: the person who uses an action (`invoker`, the
	 * default for actions) or the app (its owner's access, the default for everything else).
	 */
	runAs: z.enum(['app', 'invoker']).optional(),
	/** Actions: single-modal inputs (all 18 field types). Mutually exclusive with `screens`. */
	inputs: z.array(ActionInput).optional(),
	/** Actions: multi-step interactive Screen Flow (form → form → form with conditional branching) before running `steps`. */
	screens: z.array(FlowScreen).min(1).optional(),
	/** TypeScript module whose default export is `defineFunction(...)`. Omit when using declarative `steps`. */
	source: z.string().min(1).optional(),
	/** Declarative steps executed directly through the data plane (no TypeScript or Lambda required). */
	steps: z.array(WorkflowStep).min(1).optional(),
	/** Optional trigger condition (Filter AST over the triggering record): skip execution when it does not match. */
	when: Filter.optional(),
	/** Tests, run on the test host at build: failures are warnings. */
	test: z.string().optional(),
	memoryMb: z.number().int().min(128).max(2048).optional(),
	/**
	 * Work that takes longer than a function may (§9.7): up to this many minutes, as its own task with the same
	 * isolation. For scheduled, manual and event automations only; nobody waits for them.
	 */
	longRunning: z.object({ minutes: z.number().int().min(16).max(240) }).optional(),
	/** Who wrote it, for the transparency report (§10.6). */
	generatedBy: z.string().optional(),
});
export type FunctionDef = z.infer<typeof FunctionDef>;

// ---------------------------------------------------------------------------------------------
// Pipelines (§13.3): read tables, transform the rows in declared steps, and keep an output table.
// ---------------------------------------------------------------------------------------------

export const PIPELINE_KINDS = ['standard', 'communications'] as const;
export const PipelineKind = z.enum(PIPELINE_KINDS);
export type PipelineKind = z.infer<typeof PipelineKind>;

export const PIPELINE_STEP_KINDS = [
	'normalise',
	'filter',
	'dedupe',
	'combine',
	'aggregate',
	'function',
	'mask',
	'ingestPolicy',
	'matchRecords',
] as const;
export type PipelineStepKind = (typeof PIPELINE_STEP_KINDS)[number];

export const PipelineStep = z.discriminatedUnion('step', [
	/** Tidy text: trim spaces, change case, lower-case email domains, phone numbers in international form. */
	z.object({
		step: z.literal('normalise'),
		columns: z.array(z.string()).min(1),
		options: z.object({
			trim: z.boolean().optional(),
			case: z.enum(['lower', 'upper']).optional(),
			emailDomain: z.boolean().optional(),
			phoneE164: z.boolean().optional(),
		}),
	}),
	/** Keep only the rows that match. */
	z.object({ step: z.literal('filter'), filter: Filter }),
	/** One row per key: the first, the last, or the one with the most values filled in. */
	z.object({
		step: z.literal('dedupe'),
		keys: z.array(z.string()).min(1),
		keep: z.enum(['first', 'last', 'mostComplete']),
	}),
	/** Merge rows from different sources that share a key; for each column, the sources listed first win. */
	z.object({
		step: z.literal('combine'),
		matchKey: z.array(z.string()).min(1),
		columnOwners: z.array(z.object({ column: z.string(), sources: z.array(z.string()).min(1) })).default([]),
	}),
	/** Group rows and summarise them. */
	z.object({
		step: z.literal('aggregate'),
		groupBy: z.array(z.string()),
		measures: z
			.array(
				z.object({
					to: ApiName,
					fn: z.enum(['count', 'sum', 'min', 'max', 'avg']),
					column: z.string().optional(),
				}),
			)
			.min(1),
	}),
	/** Rows through a function (`pipelineStep` trigger): it returns the rows to keep, with `columns` when they change. */
	z.object({
		step: z.literal('function'),
		function: z.string(),
		columns: z.array(z.object({ name: ApiName, label: z.string().optional(), type: FieldType })).optional(),
	}),
	/** Hide values: all of it, all but the last four characters, or a stand-in that is the same for the same value. */
	z.object({
		step: z.literal('mask'),
		columns: z.array(z.object({ column: z.string(), strategy: z.enum(['full', 'partial', 'hash']) })).min(1),
	}),
	/** Filter and tidy ingested communications (emails, meeting notes): skip drafts, automated senders, internal-only, etc. */
	z.object({
		step: z.literal('ingestPolicy'),
		channel: z.enum(['email', 'transcription', 'communications']),
		fields: z.object({
			from: z.string().optional(),
			participants: z.string().min(1),
			domains: z.string().optional(),
			subject: z.string().optional(),
			durationMinutes: z.string().optional(),
			signals: z.string().optional(),
			kind: z.string().optional(),
		}),
		internalDomains: z.array(z.string().min(1)).optional(),
		rules: z
			.object({
				skipDrafts: z.boolean().optional(),
				skipAutomated: z.boolean().optional(),
				skipInternalOnly: z.boolean().optional(),
				skipShortMinutes: z.number().int().min(0).optional(),
				skipInternalTitles: z.boolean().optional(),
				excludeDomains: z.array(z.string().min(1)).optional(),
				includeDomains: z.array(z.string().min(1)).optional(),
				excludeEmails: z.array(z.string().min(1)).optional(),
				mode: z.enum(['live', 'shadow']).optional(),
			})
			.optional(),
		/** Optional column populated with extracted external non-free-mail domains (`multiSelect`). */
		extractDomainsTo: ApiName.optional(),
	}),
	/** Match communication emails/domains against a target table's email/URL fields into a `reference` (`cardinality: 'many'`) column. */
	z.object({
		step: z.literal('matchRecords'),
		targetTable: z.string().min(1),
		to: ApiName,
		label: z.string().optional(),
		fromEmails: z.array(z.string().min(1)).optional(),
		fromDomains: z.array(z.string().min(1)).optional(),
		/** Explicit email/url/text fields on `targetTable`. When omitted, auto-discovers all `email` and `url` fields. */
		targetFields: z.array(z.string().min(1)).optional(),
		matchBy: z
			.array(z.enum(['email', 'domain']))
			.min(1)
			.optional(),
		ignoreDomains: z.array(z.string().min(1)).optional(),
		onlyMatched: z.boolean().optional(),
	}),
]);
export type PipelineStep = z.infer<typeof PipelineStep>;

export const PipelineDef = z.object({
	id: z.string().regex(/^pl_[a-z0-9]+$/),
	name: ApiName,
	label: z.string().min(1),
	description: z.string().optional(),
	/** `'standard'` (default) or `'communications'` (email & meeting-note ingestion). */
	kind: PipelineKind.optional(),
	/** The native table the pipeline keeps: made and changed by the pipeline, read-only to people. */
	output: ApiName,
	sources: z
		.array(
			z.object({
				table: z.string(),
				/** Source fields, and their column names in the pipeline (and the output). */
				columns: z.array(z.object({ from: z.string(), to: ApiName })).min(1),
				filter: Filter.optional(),
			}),
		)
		.min(1),
	steps: z.array(PipelineStep).default([]),
	refresh: z
		.object({
			/** Run again shortly after a source table changes. */
			afterSources: z.boolean().default(true),
			/** Five-field cron, read in the workspace's time zone. */
			schedule: z.object({ cron: z.string().min(9) }).optional(),
		})
		.default({ afterSources: true }),
});
export type PipelineDef = z.infer<typeof PipelineDef>;

// ---------------------------------------------------------------------------------------------
// Components (§9.4): render functions now; UI components later.
// ---------------------------------------------------------------------------------------------

const ComponentBase = {
	id: z.string().regex(/^cmp_[a-z0-9]+$/),
	name: ApiName,
	label: z.string().min(1),
	description: z.string().optional(),
	/** TypeScript (TSX for UI components) whose default export is `defineRenderer(...)` or `defineComponent(...)`. */
	source: z.string().min(1),
	test: z.string().optional(),
	generatedBy: z.string().optional(),
};

export const COMPONENT_SLOTS = ['block', 'page', 'section', 'field', 'mcpWidget'] as const;
export const ComponentSlot = z.enum(COMPONENT_SLOTS);
export type ComponentSlot = z.infer<typeof ComponentSlot>;

export const ComponentDef = z.discriminatedUnion('kind', [
	/** A render function: a field's value to what is shown, in a worker in the browser, with no network. */
	z.object({
		...ComponentBase,
		kind: z.literal('renderer'),
		/** The field types it can show. */
		appliesTo: z.array(FieldType).min(1),
	}),
	/**
	 * A UI component (§9.4): React and Mantine in a sandboxed frame with no network, reaching the app only through the
	 * bridge, within what it declares here (and never beyond what the person viewing it may do).
	 */
	z.object({
		...ComponentBase,
		kind: z.literal('ui'),
		/**
		 * Where it goes: a block on a page, a whole page, a section on a record's detail view, a field's editor in
		 * forms, or a widget in Claude and other chat apps (MCP Apps).
		 */
		slots: z.array(ComponentSlot).min(1),
		capabilities: z
			.object({
				data: z.record(z.string(), z.array(z.enum(['read', 'create', 'update', 'delete']))).optional(),
				/** Actions (§9.3) it may run, by name. */
				actions: z.array(z.string()).optional(),
			})
			.default({}),
	}),
]);
export type ComponentDef = z.infer<typeof ComponentDef>;

/** Definition kinds stored by the control plane. */
export const DEFINITION_KINDS = [
	'table',
	'recordType',
	'view',
	'query',
	'page',
	'function',
	'component',
	'pipeline',
	'connector',
	'app',
] as const;
export type DefinitionKind = (typeof DEFINITION_KINDS)[number];
export type DefinitionOf<K extends DefinitionKind> = K extends 'table'
	? TableDef
	: K extends 'recordType'
		? RecordTypeDef
		: K extends 'view'
			? ViewDef
			: K extends 'query'
				? QueryDef
				: K extends 'page'
					? PageDef
					: K extends 'function'
						? FunctionDef
						: K extends 'pipeline'
							? PipelineDef
							: K extends 'component'
								? ComponentDef
								: K extends 'connector'
									? ConnectorDef
									: AppDef;

export const DefinitionSchemas = {
	table: TableDef,
	recordType: RecordTypeDef,
	view: ViewDef,
	query: QueryDef,
	page: PageDef,
	function: FunctionDef,
	pipeline: PipelineDef,
	component: ComponentDef,
	connector: ConnectorDef,
	app: AppDef,
} as const;
