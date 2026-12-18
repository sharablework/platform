/**
 * Templates (§10.9): ready-made apps a maker copies and adapts. `use_template` builds the template's tables, data
 * types, views, summaries, pages and app in the workspace as app-local assets, with sample rows, through the same
 * definition writes the builder tools make; then the AI adapts it to the prompt. Names that clash get a suffix.
 */
import { defaultAudienceForEmail, type Principal, ProblemError } from '@sharablework/metadata';
import type { DefinitionsService } from './definitions.ts';
import type { RecordPrincipal, RecordsService } from './records/service.ts';

type FieldSpec = {
	label: string;
	name?: string;
	type: string;
	options?: string[];
	required?: boolean;
	unique?: boolean;
	formula?: string;
	/** A link to another of the template's tables (its name in the template). */
	link?: string;
};

interface TemplateSpec {
	slug: string;
	name: string;
	description: string;
	icon: string;
	/** In dependency order: linked tables first. */
	tables: { name: string; label: string; pluralLabel: string; fields: FieldSpec[] }[];
	/** Sample rows by table. A link is `@<table>:<index>`; a date is `+n` or `-n` days from today. */
	rows: Record<string, Record<string, unknown>[]>;
	queries?: {
		name: string;
		recordType: string;
		groupBy?: { field: string; bucket?: 'day' | 'week' | 'month' | 'quarter' | 'year' }[];
		measures: { name: string; fn: string; field?: string }[];
		filter?: unknown;
	}[];
	/** Pages; block queries and views use the template's names. `public`: a form page anyone with the link can open. */
	pages?: {
		name: string;
		label: string;
		public?: boolean;
		blocks: { span: number; block: Record<string, unknown> }[];
	}[];
	/** The page the app opens on. */
	home?: string;
}

const T: TemplateSpec[] = [
	{
		slug: 'simple-crm',
		name: 'Simple CRM',
		description: 'Companies, contacts and a pipeline of deals, with a sales overview.',
		icon: 'briefcase',
		tables: [
			{
				name: 'company',
				label: 'Company',
				pluralLabel: 'Companies',
				fields: [
					{ label: 'Name', type: 'text', required: true },
					{
						label: 'Industry',
						type: 'select',
						options: ['Software', 'Retail', 'Healthcare', 'Manufacturing', 'Services'],
					},
					{ label: 'Website', type: 'url' },
				],
			},
			{
				name: 'contact',
				label: 'Contact',
				pluralLabel: 'Contacts',
				fields: [
					{ label: 'Full name', type: 'text', required: true },
					{ label: 'Email', type: 'email' },
					{ label: 'Phone', type: 'phone' },
					{ label: 'Company', type: 'reference', link: 'company' },
				],
			},
			{
				name: 'deal',
				label: 'Deal',
				pluralLabel: 'Deals',
				fields: [
					{ label: 'Title', type: 'text', required: true },
					{ label: 'Company', type: 'reference', link: 'company' },
					{ label: 'Stage', type: 'select', options: ['Lead', 'Qualified', 'Proposal', 'Won', 'Lost'] },
					{ label: 'Amount', type: 'currency' },
					{ label: 'Close date', type: 'date' },
				],
			},
		],
		rows: {
			company: [
				{ name: 'Acme Robotics', industry: 'Manufacturing', website: 'https://acme.example' },
				{ name: 'Bluebird Health', industry: 'Healthcare', website: 'https://bluebird.example' },
				{ name: 'Cedar Software', industry: 'Software', website: 'https://cedar.example' },
			],
			contact: [
				{ full_name: 'Ada Park', email: 'ada@acme.example', company: '@company:0' },
				{ full_name: 'Ben Ortiz', email: 'ben@bluebird.example', company: '@company:1' },
				{ full_name: 'Chen Li', email: 'chen@cedar.example', phone: '+1 555 0100', company: '@company:2' },
			],
			deal: [
				{ title: 'Warehouse automation', company: '@company:0', stage: 'Proposal', amount: 120000, close_date: '+30' },
				{ title: 'Clinic scheduling', company: '@company:1', stage: 'Qualified', amount: 45000, close_date: '+45' },
				{ title: 'Developer seats', company: '@company:2', stage: 'Won', amount: 18000, close_date: '-10' },
				{ title: 'Line sensors pilot', company: '@company:0', stage: 'Lead', amount: 30000, close_date: '+60' },
				{ title: 'Patient portal', company: '@company:1', stage: 'Lead', amount: 60000, close_date: '+90' },
			],
		},
		queries: [
			{
				name: 'value_by_stage',
				recordType: 'deal',
				groupBy: [{ field: 'stage' }],
				measures: [{ name: 'value', fn: 'sum', field: 'amount' }],
			},
			{
				name: 'open_value',
				recordType: 'deal',
				filter: { field: 'stage', op: 'notIn', value: ['Won', 'Lost'] },
				measures: [{ name: 'value', fn: 'sum', field: 'amount' }],
			},
		],
		pages: [
			{
				name: 'overview',
				label: 'Sales overview',
				blocks: [
					{
						span: 4,
						block: {
							kind: 'metric',
							query: 'open_value',
							measure: 'value',
							title: 'Open pipeline',
							format: 'currency',
						},
					},
					{
						span: 8,
						block: {
							kind: 'chart',
							query: 'value_by_stage',
							chart: 'bar',
							x: 'stage',
							series: ['value'],
							title: 'Value by stage',
						},
					},
					{ span: 12, block: { kind: 'view', view: 'deal_list', title: 'Deals' } },
				],
			},
		],
		home: 'overview',
	},
	{
		slug: 'bookings',
		name: 'Bookings',
		description: 'Services and bookings, with a public booking form anyone with the link can fill in.',
		icon: 'calendar',
		tables: [
			{
				name: 'service',
				label: 'Service',
				pluralLabel: 'Services',
				fields: [
					{ label: 'Name', type: 'text', required: true },
					{ label: 'Duration (minutes)', name: 'duration_minutes', type: 'number' },
					{ label: 'Price', type: 'currency' },
				],
			},
			{
				name: 'booking',
				label: 'Booking',
				pluralLabel: 'Bookings',
				fields: [
					{ label: 'Customer name', type: 'text', required: true },
					{ label: 'Email', type: 'email', required: true },
					{ label: 'Phone', type: 'phone' },
					{ label: 'Preferred date', type: 'date' },
					{ label: 'Service', type: 'reference', link: 'service' },
					{ label: 'Status', type: 'select', options: ['Requested', 'Confirmed', 'Cancelled'] },
					{ label: 'Notes', type: 'longText' },
				],
			},
		],
		rows: {
			service: [
				{ name: 'Intro class', duration_minutes: 45, price: 15 },
				{ name: 'Private session', duration_minutes: 60, price: 60 },
				{ name: 'Workshop', duration_minutes: 120, price: 40 },
			],
			booking: [
				{
					customer_name: 'Maya Rossi',
					email: 'maya@example.com',
					preferred_date: '+3',
					service: '@service:0',
					status: 'Confirmed',
				},
				{
					customer_name: 'Tom Adler',
					email: 'tom@example.com',
					preferred_date: '+5',
					service: '@service:1',
					status: 'Requested',
				},
				{
					customer_name: 'Ines Duarte',
					email: 'ines@example.com',
					preferred_date: '+8',
					service: '@service:2',
					status: 'Requested',
				},
				{
					customer_name: 'Sam Kerr',
					email: 'sam@example.com',
					preferred_date: '-2',
					service: '@service:0',
					status: 'Cancelled',
				},
			],
		},
		queries: [
			{
				name: 'bookings_by_status',
				recordType: 'booking',
				groupBy: [{ field: 'status' }],
				measures: [{ name: 'count', fn: 'count' }],
			},
		],
		pages: [
			{
				name: 'book',
				label: 'Book a session',
				public: true,
				blocks: [
					{ span: 12, block: { kind: 'markdown', content: 'Tell us when suits you and we will confirm by email.' } },
					{ span: 12, block: { kind: 'form', formView: 'booking_form', title: 'Your booking' } },
				],
			},
			{
				name: 'desk',
				label: 'Bookings desk',
				blocks: [
					{ span: 4, block: { kind: 'table', query: 'bookings_by_status', title: 'By status' } },
					{ span: 8, block: { kind: 'view', view: 'booking_list', title: 'All bookings' } },
				],
			},
		],
		home: 'desk',
	},
	{
		slug: 'inventory',
		name: 'Inventory',
		description: 'Products, stock levels and suppliers, with what to reorder.',
		icon: 'package',
		tables: [
			{
				name: 'supplier',
				label: 'Supplier',
				pluralLabel: 'Suppliers',
				fields: [
					{ label: 'Name', type: 'text', required: true },
					{ label: 'Email', type: 'email' },
				],
			},
			{
				name: 'product',
				label: 'Product',
				pluralLabel: 'Products',
				fields: [
					{ label: 'Name', type: 'text', required: true },
					{ label: 'SKU', name: 'sku', type: 'text', unique: true },
					{ label: 'Category', type: 'select', options: ['Hardware', 'Consumables', 'Packaging'] },
					{ label: 'In stock', name: 'quantity', type: 'number' },
					{ label: 'Reorder at', name: 'reorder_level', type: 'number' },
					{ label: 'Unit cost', type: 'currency' },
					{ label: 'Supplier', type: 'reference', link: 'supplier' },
					{
						label: 'Stock value',
						type: 'currency',
						formula: '(quantity == null ? 0.0 : quantity) * (unit_cost == null ? 0.0 : unit_cost)',
					},
				],
			},
		],
		rows: {
			supplier: [
				{ name: 'Northwind Parts', email: 'orders@northwind.example' },
				{ name: 'BoxCo', email: 'sales@boxco.example' },
			],
			product: [
				{
					name: 'Hex bolts M6',
					sku: 'HB-M6',
					category: 'Hardware',
					quantity: 1200,
					reorder_level: 500,
					unit_cost: 0.05,
					supplier: '@supplier:0',
				},
				{
					name: 'Cable ties',
					sku: 'CT-200',
					category: 'Consumables',
					quantity: 80,
					reorder_level: 200,
					unit_cost: 0.02,
					supplier: '@supplier:0',
				},
				{
					name: 'Shipping box S',
					sku: 'BX-S',
					category: 'Packaging',
					quantity: 40,
					reorder_level: 100,
					unit_cost: 0.6,
					supplier: '@supplier:1',
				},
				{
					name: 'Shipping box L',
					sku: 'BX-L',
					category: 'Packaging',
					quantity: 300,
					reorder_level: 100,
					unit_cost: 1.1,
					supplier: '@supplier:1',
				},
			],
		},
		queries: [
			{
				name: 'value_by_category',
				recordType: 'product',
				groupBy: [{ field: 'category' }],
				measures: [{ name: 'value', fn: 'sum', field: 'stock_value' }],
			},
			{ name: 'stock_value', recordType: 'product', measures: [{ name: 'value', fn: 'sum', field: 'stock_value' }] },
		],
		pages: [
			{
				name: 'stock',
				label: 'Stock',
				blocks: [
					{
						span: 4,
						block: { kind: 'metric', query: 'stock_value', measure: 'value', title: 'Stock value', format: 'currency' },
					},
					{
						span: 8,
						block: {
							kind: 'chart',
							query: 'value_by_category',
							chart: 'bar',
							x: 'category',
							series: ['value'],
							title: 'Value by category',
						},
					},
					{ span: 12, block: { kind: 'view', view: 'product_list', title: 'Products' } },
				],
			},
		],
		home: 'stock',
	},
	{
		slug: 'project-tracker',
		name: 'Project tracker',
		description: 'Projects and their tasks, on a board by status.',
		icon: 'checklist',
		tables: [
			{
				name: 'project',
				label: 'Project',
				pluralLabel: 'Projects',
				fields: [
					{ label: 'Name', type: 'text', required: true },
					{ label: 'Status', type: 'select', options: ['Planned', 'Active', 'Done'] },
					{ label: 'Due date', type: 'date' },
				],
			},
			{
				name: 'task',
				label: 'Task',
				pluralLabel: 'Tasks',
				fields: [
					{ label: 'Title', type: 'text', required: true },
					{ label: 'Project', type: 'reference', link: 'project' },
					{ label: 'Status', type: 'select', options: ['To do', 'Doing', 'Done'] },
					{ label: 'Priority', type: 'select', options: ['Low', 'Medium', 'High'] },
					{ label: 'Due date', type: 'date' },
				],
			},
		],
		rows: {
			project: [
				{ name: 'Website refresh', status: 'Active', due_date: '+30' },
				{ name: 'Office move', status: 'Planned', due_date: '+75' },
			],
			task: [
				{ title: 'Draft the new home page', project: '@project:0', status: 'Doing', priority: 'High', due_date: '+5' },
				{ title: 'Pick photos', project: '@project:0', status: 'To do', priority: 'Medium', due_date: '+10' },
				{ title: 'Set up redirects', project: '@project:0', status: 'To do', priority: 'Low', due_date: '+20' },
				{ title: 'Book movers', project: '@project:1', status: 'To do', priority: 'High', due_date: '+30' },
				{ title: 'Choose desks', project: '@project:1', status: 'Done', priority: 'Medium', due_date: '-3' },
			],
		},
		queries: [
			{
				name: 'tasks_by_status',
				recordType: 'task',
				groupBy: [{ field: 'status' }],
				measures: [{ name: 'count', fn: 'count' }],
			},
		],
		pages: [
			{
				name: 'overview',
				label: 'Overview',
				blocks: [
					{
						span: 5,
						block: {
							kind: 'chart',
							query: 'tasks_by_status',
							chart: 'donut',
							x: 'status',
							series: ['count'],
							title: 'Tasks by status',
						},
					},
					{ span: 7, block: { kind: 'view', view: 'task_list', title: 'Tasks' } },
				],
			},
		],
		home: 'overview',
	},
	{
		slug: 'client-portal',
		name: 'Client portal',
		description: 'Clients and their requests, with a public form for new requests.',
		icon: 'users',
		tables: [
			{
				name: 'client',
				label: 'Client',
				pluralLabel: 'Clients',
				fields: [
					{ label: 'Name', type: 'text', required: true },
					{ label: 'Email', type: 'email' },
				],
			},
			{
				name: 'request',
				label: 'Request',
				pluralLabel: 'Requests',
				fields: [
					{ label: 'Subject', type: 'text', required: true },
					{ label: 'Your email', name: 'email', type: 'email', required: true },
					{ label: 'Details', type: 'longText' },
					{ label: 'Client', type: 'reference', link: 'client' },
					{ label: 'Status', type: 'select', options: ['New', 'In progress', 'Done'] },
				],
			},
		],
		rows: {
			client: [
				{ name: 'Harbor Cafe', email: 'owner@harbor.example' },
				{ name: 'Lumen Studio', email: 'hello@lumen.example' },
			],
			request: [
				{ subject: 'Update opening hours', email: 'owner@harbor.example', client: '@client:0', status: 'New' },
				{ subject: 'New logo files', email: 'hello@lumen.example', client: '@client:1', status: 'In progress' },
			],
		},
		pages: [
			{
				name: 'new_request',
				label: 'Send a request',
				public: true,
				blocks: [
					{ span: 12, block: { kind: 'markdown', content: 'Tell us what you need. We will reply by email.' } },
					{ span: 12, block: { kind: 'form', formView: 'request_form', title: 'Your request' } },
				],
			},
		],
	},
	{
		slug: 'survey',
		name: 'Survey',
		description: 'A public feedback form, and the results as they come in.',
		icon: 'message',
		tables: [
			{
				name: 'response',
				label: 'Response',
				pluralLabel: 'Responses',
				fields: [
					{ label: 'Name', type: 'text' },
					{ label: 'Rating', type: 'select', options: ['1', '2', '3', '4', '5'], required: true },
					{ label: 'Would recommend', type: 'boolean' },
					{ label: 'Comments', type: 'longText' },
				],
			},
		],
		rows: {
			response: [
				{ name: 'Lena', rating: '5', would_recommend: true, comments: 'Loved it.' },
				{ name: 'Omar', rating: '4', would_recommend: true },
				{ name: 'Priya', rating: '3', would_recommend: false, comments: 'Too long.' },
			],
		},
		queries: [
			{
				name: 'by_rating',
				recordType: 'response',
				groupBy: [{ field: 'rating' }],
				measures: [{ name: 'count', fn: 'count' }],
			},
			{ name: 'responses', recordType: 'response', measures: [{ name: 'count', fn: 'count' }] },
		],
		pages: [
			{
				name: 'feedback',
				label: 'Give feedback',
				public: true,
				blocks: [{ span: 12, block: { kind: 'form', formView: 'response_form', title: 'How did we do?' } }],
			},
			{
				name: 'results',
				label: 'Results',
				blocks: [
					{ span: 4, block: { kind: 'metric', query: 'responses', measure: 'count', title: 'Responses' } },
					{
						span: 8,
						block: {
							kind: 'chart',
							query: 'by_rating',
							chart: 'bar',
							x: 'rating',
							series: ['count'],
							title: 'By rating',
						},
					},
				],
			},
		],
		home: 'results',
	},
	{
		slug: 'sales-dashboard',
		name: 'Sales dashboard',
		description: 'Deals by region, owner and month, with the totals that matter.',
		icon: 'chart',
		tables: [
			{
				name: 'sale',
				label: 'Sale',
				pluralLabel: 'Sales',
				fields: [
					{ label: 'Title', type: 'text', required: true },
					{ label: 'Owner', type: 'text' },
					{ label: 'Region', type: 'select', options: ['North', 'South', 'East', 'West'] },
					{ label: 'Stage', type: 'select', options: ['Open', 'Won', 'Lost'] },
					{ label: 'Amount', type: 'currency' },
					{ label: 'Close date', type: 'date' },
				],
			},
		],
		rows: {
			sale: [
				{ title: 'Northline renewal', owner: 'Ana', region: 'North', stage: 'Won', amount: 42000, close_date: '-40' },
				{ title: 'Southgate expansion', owner: 'Ben', region: 'South', stage: 'Won', amount: 65000, close_date: '-20' },
				{ title: 'Eastwood pilot', owner: 'Ana', region: 'East', stage: 'Open', amount: 18000, close_date: '+15' },
				{ title: 'Westfield upgrade', owner: 'Cy', region: 'West', stage: 'Won', amount: 27000, close_date: '-5' },
				{ title: 'Northline add-on', owner: 'Ben', region: 'North', stage: 'Lost', amount: 9000, close_date: '-12' },
				{ title: 'Southgate support', owner: 'Cy', region: 'South', stage: 'Open', amount: 31000, close_date: '+25' },
			],
		},
		queries: [
			{
				name: 'won_total',
				recordType: 'sale',
				filter: { field: 'stage', op: 'eq', value: 'Won' },
				measures: [{ name: 'value', fn: 'sum', field: 'amount' }],
			},
			{
				name: 'won_by_region',
				recordType: 'sale',
				filter: { field: 'stage', op: 'eq', value: 'Won' },
				groupBy: [{ field: 'region' }],
				measures: [{ name: 'value', fn: 'sum', field: 'amount' }],
			},
			{
				name: 'by_month',
				recordType: 'sale',
				groupBy: [{ field: 'close_date', bucket: 'month' }],
				measures: [{ name: 'value', fn: 'sum', field: 'amount' }],
			},
			{
				name: 'by_owner',
				recordType: 'sale',
				groupBy: [{ field: 'owner' }],
				measures: [
					{ name: 'deals', fn: 'count' },
					{ name: 'value', fn: 'sum', field: 'amount' },
				],
			},
		],
		pages: [
			{
				name: 'dashboard',
				label: 'Dashboard',
				blocks: [
					{
						span: 4,
						block: { kind: 'metric', query: 'won_total', measure: 'value', title: 'Won', format: 'currency' },
					},
					{
						span: 8,
						block: {
							kind: 'chart',
							query: 'won_by_region',
							chart: 'bar',
							x: 'region',
							series: ['value'],
							title: 'Won by region',
						},
					},
					{
						span: 6,
						block: {
							kind: 'chart',
							query: 'by_month',
							chart: 'line',
							x: 'close_date',
							series: ['value'],
							title: 'By close month',
						},
					},
					{ span: 6, block: { kind: 'table', query: 'by_owner', title: 'By owner' } },
				],
			},
		],
		home: 'dashboard',
	},
];

export interface TemplateSummary {
	slug: string;
	name: string;
	description: string;
	icon: string;
	tables: string[];
	hasPublicForm: boolean;
}

function day(offset: number): string {
	const d = new Date(Date.now() + offset * 86_400_000);
	return d.toISOString().slice(0, 10);
}

export class TemplatesService {
	constructor(
		private readonly definitions: DefinitionsService,
		private readonly records: RecordsService,
	) {}

	list(): TemplateSummary[] {
		return T.map((t) => ({
			slug: t.slug,
			name: t.name,
			description: t.description,
			icon: t.icon,
			tables: t.tables.map((x) => x.pluralLabel),
			hasPublicForm: Boolean(t.pages?.some((p) => p.public)),
		}));
	}

	/**
	 * Copy a template into the workspace: tables (with their data types and views), sample rows, summaries, pages
	 * and the app, which starts as "Only me". Returns the app's slug.
	 */
	async use(
		p: RecordPrincipal,
		template: string,
		opts: { slug?: string; name?: string; origin?: 'studio' | 'builder-mcp' | 'assistant' } = {},
	): Promise<{ app: string; name: string; tables: Record<string, string> }> {
		const t = T.find((x) => x.slug === template);
		if (!t)
			throw new ProblemError(
				'notFound',
				`There is no template '${template}'. Choose one of: ${T.map((x) => x.slug).join(', ')}.`,
			);
		const write = { origin: opts.origin ?? 'studio' } as const;
		const exists = async (kind: 'table' | 'app' | 'query' | 'page', name: string) => {
			try {
				await this.definitions.get(p as Principal, kind, name);
				return true;
			} catch {
				return false;
			}
		};
		const free = async (kind: 'table' | 'app' | 'query' | 'page', base: string, sep = '_') => {
			let name = base;
			for (let i = 2; await exists(kind, name); i++) name = `${base}${sep}${i}`;
			return name;
		};
		const slug = await free('app', opts.slug ?? t.slug, '-');
		const tables: Record<string, string> = {};
		for (const tb of t.tables) tables[tb.name] = await free('table', tb.name);
		const renamed = (rtView: string) => {
			// `deal_list` → `<table>_list` for the renamed table.
			for (const [from, to] of Object.entries(tables))
				if (rtView === from || rtView.startsWith(`${from}_`)) return `${to}${rtView.slice(from.length)}`;
			return rtView;
		};
		for (const tb of t.tables) {
			await this.definitions.put(
				p as Principal,
				'table',
				tables[tb.name],
				{
					label: tb.label,
					pluralLabel: tb.pluralLabel,
					fields: tb.fields.map(({ link, ...f }) =>
						link ? { ...f, reference: { targets: [tables[link]], cardinality: 'one' } } : f,
					),
				},
				write,
			);
		}
		// Sample rows, linked by the ids just created.
		const ids: Record<string, string[]> = {};
		for (const tb of t.tables) {
			ids[tb.name] = [];
			for (const row of t.rows[tb.name] ?? []) {
				const values = Object.fromEntries(
					Object.entries(row).map(([k, v]) => {
						if (typeof v === 'string' && v.startsWith('@')) {
							const [target, i] = v.slice(1).split(':');
							return [k, ids[target]?.[Number(i)] ?? null];
						}
						if (typeof v === 'string' && /^[+-]\d+$/.test(v)) return [k, day(Number(v))];
						return [k, v];
					}),
				);
				const r = await this.records.create(p, tables[tb.name], values, {
					sample: true,
					channel: 'ui',
					origin: write.origin,
				});
				ids[tb.name].push(r.id);
			}
		}
		const queries: Record<string, string> = {};
		for (const q of t.queries ?? []) {
			queries[q.name] = await free('query', `${slug.replace(/-/g, '_')}_${q.name}`);
			await this.definitions.put(
				p as Principal,
				'query',
				queries[q.name],
				{
					recordType: tables[q.recordType],
					...(q.groupBy ? { groupBy: q.groupBy } : {}),
					measures: q.measures,
					...(q.filter ? { filter: q.filter } : {}),
				},
				write,
			);
		}
		const pages: Record<string, string> = {};
		for (const pg of t.pages ?? []) {
			pages[pg.name] = await free('page', `${slug.replace(/-/g, '_')}_${pg.name}`);
			const rows: { cells: { span: number; block: Record<string, unknown> }[] }[] = [];
			let used = 12;
			for (const b of pg.blocks) {
				const block = { ...b.block };
				if (typeof block.query === 'string') block.query = queries[block.query];
				if (typeof block.view === 'string') block.view = renamed(block.view);
				if (typeof block.formView === 'string') block.formView = renamed(block.formView);
				if (used + b.span > 12) {
					rows.push({ cells: [] });
					used = 0;
				}
				rows[rows.length - 1].cells.push({ span: b.span, block });
				used += b.span;
			}
			const formOnly = pg.blocks.every((b) => b.block.kind === 'form' || b.block.kind === 'markdown');
			await this.definitions.put(
				p as Principal,
				'page',
				pages[pg.name],
				{
					label: pg.label,
					path: `/${pages[pg.name].replace(/_/g, '-')}`,
					kind: formOnly ? 'site' : 'dashboard',
					layout: { columns: 12, rows },
					...(pg.public ? { audience: { kind: 'public' } } : {}),
				},
				write,
			);
		}
		const navigation = [
			...(t.pages ?? []).map((pg) => ({ kind: 'page', page: pages[pg.name] })),
			...t.tables.map((tb) => ({ kind: 'view', view: `${tables[tb.name]}_list` })),
		];
		const name = opts.name ?? t.name;
		await this.definitions.put(
			p as Principal,
			'app',
			slug,
			{
				name,
				description: t.description,
				icon: t.icon,
				assets: [...Object.values(tables), ...Object.values(pages).map((n) => `page:${n}`)],
				navigation,
				...(t.home ? { home: pages[t.home] } : {}),
				audience: defaultAudienceForEmail(p.email),
			},
			write,
		);
		return { app: slug, name, tables };
	}
}
