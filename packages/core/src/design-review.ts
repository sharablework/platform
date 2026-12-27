/**
 * The design review (§7.9.9): the checklist the AI runs after building, and that "Polish this app" runs on demand.
 * It reads the app as its people would see it (the resolved runtime model) and answers findings in plain words, each
 * with the fix the AI makes. Pure, so it is tested.
 */
import type { ListViewDef, NavItem, PageDef, ResolvedField, ResolvedRecordType } from '@sharablework/metadata';
import type { AppRuntime } from './apps.ts';

export interface DesignFinding {
	/** Which check: a stable id. */
	check:
		| 'theme'
		| 'columns'
		| 'title_first'
		| 'empty_state'
		| 'better_mode'
		| 'choice_colours'
		| 'colour_meaning'
		| 'dashboard_lead'
		| 'dashboard_no_summary'
		| 'dashboard_narrow_view'
		| 'dashboard_duplicate_views'
		| 'dashboard_redundant_heading'
		| 'unlabelled'
		| 'menu_icons'
		| 'plain_labels'
		| 'unplaced_action'
		| 'inert_view_actions';
	/** Where, in the person's words ("the Bookings list"). */
	where: string;
	problem: string;
	/** What to do, naming the builder tool and the setting. */
	fix: string;
}

export interface DesignReview {
	ok: boolean;
	findings: DesignFinding[];
	/** One line for the person. */
	summary: string;
}

const MAX_COLUMNS = 7;
const STATUS = /\b(status|stage|state|phase|step|pipeline)\b/i;
const DATE = /\b(due|date|start|starts|deadline|when|scheduled|booking|appointment|event)\b/i;
const GOOD = /^(done|complete|completed|closed won|won|resolved|finished|shipped|paid|approved|active|live)$/i;
const BAD = /^(lost|closed lost|overdue|blocked|failed|rejected|cancelled|canceled|late|at risk|churned)$/i;
const WAITING = /^(waiting|pending|on hold|in review|review|paused)$/i;
const GREENS = new Set(['green', 'teal', 'lime']);
const REDS = new Set(['red', 'rose', 'pink']);
const AMBERS = new Set(['amber', 'yellow', 'orange']);

const words = (name: string) => name.replace(/_/g, ' ');

function titleField(rt: ResolvedRecordType): string | undefined {
	return 'field' in rt.display.title ? rt.display.title.field : undefined;
}

function navItems(items: NavItem[]): Exclude<NavItem, { kind: 'group' }>[] {
	return items.flatMap((i) => (i.kind === 'group' ? navItems(i.items) : [i]));
}

/** Does a choice field look like the field a board groups by? */
function isStatus(f: ResolvedField): boolean {
	return f.type === 'select' && (STATUS.test(f.name.replace(/_/g, ' ')) || STATUS.test(f.label));
}

export function reviewDesign(
	app: Pick<AppRuntime, 'app' | 'recordTypes' | 'views' | 'pages'> & { actions?: AppRuntime['actions'] },
): DesignReview {
	const findings: DesignFinding[] = [];
	const add = (f: DesignFinding) => findings.push(f);

	if (!app.app.theme?.personality)
		add({
			check: 'theme',
			where: 'the app',
			problem: 'The app has no look of its own yet.',
			fix: 'set_theme with the personality that fits what the app is for (calm, professional, playful or bold), and the company colour if you know it.',
		});

	const listed = new Set<string>();
	for (const [name, resolved] of Object.entries(app.views)) {
		if (resolved.view.kind !== 'list') continue;
		const view = resolved.view as ListViewDef;
		const rt = resolved.recordType;
		listed.add(rt.name);
		const where = `the ${view.label} list`;
		const columns = resolved.columns ?? [];
		if (columns.length > MAX_COLUMNS)
			add({
				check: 'columns',
				where,
				problem: `It has ${columns.length} columns; only the first ${MAX_COLUMNS} show at first, so the rest are easy to miss.`,
				fix: `upsert_view ${name}: put the ${MAX_COLUMNS} columns people need most first (the rest stay a click away), or drop the ones nobody scans.`,
			});
		const title = titleField(rt);
		if (title && columns[0] && columns[0].name !== title && columns.some((c) => c.name === title))
			add({
				check: 'title_first',
				where,
				problem: `The first column is ${columns[0].label}, not the record's title.`,
				fix: `upsert_view ${name}: move ${rt.fields.find((f) => f.name === title)?.label ?? title} to the first column; it opens the record.`,
			});
		if (!view.emptyState)
			add({
				check: 'empty_state',
				where,
				problem: 'It has no words of its own for when it is empty.',
				fix: `upsert_view ${name} with emptyState: a short, friendly title ("No bookings yet"), one sentence on what goes here, and the action's words ("Add the first booking").`,
			});
		const status = rt.fields.find(isStatus);
		if (status && !view.modes.includes('board') && view.defaultMode === 'table')
			add({
				check: 'better_mode',
				where,
				problem: `${status.label} drives the work, but the list has no board.`,
				fix: `upsert_view ${name}: add the board mode grouped by ${status.name} (board.groupField), and make it the default if people move records through ${status.label.toLowerCase()}.`,
			});
		const date = rt.fields.find(
			(f) => (f.type === 'date' || f.type === 'datetime') && (DATE.test(words(f.name)) || DATE.test(f.label)),
		);
		if (date && !view.modes.includes('calendar') && !status)
			add({
				check: 'better_mode',
				where,
				problem: `Records happen on ${date.label.toLowerCase()}, but the list has no calendar.`,
				fix: `upsert_view ${name}: add the calendar mode on ${date.name} (calendar.startField).`,
			});
		if (Object.hasOwn(view, 'actions') && (view as Record<string, unknown>).actions !== undefined)
			add({
				check: 'inert_view_actions',
				where,
				problem:
					'It has an unused top-level `actions` property that list views ignore, so those buttons do not appear in the UI.',
				fix: `upsert_view ${name}: move standalone toolbar buttons to headerActions ([{ action: "<name>", label, variant: "primary" }]), or re-save the view to strip the legacy actions key.`,
			});
	}

	for (const rt of Object.values(app.recordTypes)) {
		for (const f of rt.fields) {
			if (f.label === f.name && f.name.includes('_'))
				add({
					check: 'plain_labels',
					where: `${rt.pluralLabel}: ${f.name}`,
					problem: `The column is labelled with its system name.`,
					fix: `upsert_fields: label it in plain words ("${words(f.name).replace(/^./, (c) => c.toUpperCase())}").`,
				});
			if (f.type !== 'select' && f.type !== 'multiSelect') continue;
			const options = f.options ?? [];
			if (isStatus(f) && options.length > 1 && options.every((o) => !o.color))
				add({
					check: 'choice_colours',
					where: `${rt.pluralLabel}: ${f.label}`,
					problem: 'The choices all get colours by position, so they carry no meaning.',
					fix: 'upsert_fields: give each choice a colour that means something: green for done or won, red for lost or overdue, amber for waiting, and calm colours (sky, indigo, slate) for the steps in between.',
				});
			for (const o of options) {
				if (!o.color) continue;
				const wrong =
					(GOOD.test(o.label) && !GREENS.has(o.color) && (REDS.has(o.color) || AMBERS.has(o.color))) ||
					(BAD.test(o.label) && !REDS.has(o.color) && GREENS.has(o.color)) ||
					(WAITING.test(o.label) && (GREENS.has(o.color) || REDS.has(o.color)));
				if (wrong)
					add({
						check: 'colour_meaning',
						where: `${rt.pluralLabel}: ${f.label} → ${o.label}`,
						problem: `“${o.label}” is ${o.color}, which reads as the opposite of what it means.`,
						fix: `upsert_fields: make “${o.label}” ${GOOD.test(o.label) ? 'green' : BAD.test(o.label) ? 'red' : 'amber'}.`,
					});
			}
		}
	}

	const navViews = new Set(
		navItems(app.app.navigation)
			.filter((i): i is Extract<NavItem, { kind: 'view' }> => i.kind === 'view')
			.map((i) => i.view),
	);

	for (const page of Object.values(app.pages) as PageDef[]) {
		const where = `the ${page.label} page`;
		const cells = page.layout.rows.flatMap((r) => r.cells);
		const blocks = cells.flatMap((c) => (c.block ? [c.block] : []));
		const first = page.layout.rows[0]?.cells[0]?.block;
		const firstRowBlocks = page.layout.rows[0]?.cells.flatMap((c) => (c.block ? [c.block] : [])) ?? [];
		const leadBlock =
			firstRowBlocks.length > 0 && firstRowBlocks.every((b) => b.kind === 'actions') && page.layout.rows.length > 1
				? page.layout.rows[1]?.cells[0]?.block
				: first;
		const hasMetric = blocks.some((b) => b.kind === 'metric');
		const hasSummary = blocks.some((b) => b.kind === 'metric' || b.kind === 'chart');
		if (page.kind === 'dashboard' && blocks.length > 0 && !hasSummary)
			add({
				check: 'dashboard_no_summary',
				where,
				problem: 'It has no summary numbers or charts, so it does not summarise anything beyond the navigation views.',
				fix: `upsert_page ${page.name}: create KPI and chart summaries with upsert_query first, then lead the page with metric tiles (span 3 or 4) and 1–2 charts (span 6 or 12) instead of duplicating raw lists.`,
			});
		if (page.kind === 'dashboard' && leadBlock && leadBlock.kind !== 'metric' && hasMetric)
			add({
				check: 'dashboard_lead',
				where,
				problem: 'It opens with something other than its most important number.',
				fix: `upsert_page ${page.name}: put the number that matters most in the first row, on the left.`,
			});
		if (page.kind === 'dashboard' && first?.kind === 'markdown' && /^\s*#{1,3}\s+/.test(first.content))
			add({
				check: 'dashboard_redundant_heading',
				where,
				problem:
					'It opens with a markdown heading right below the page title, duplicating the header and pushing key numbers down.',
				fix: `upsert_page ${page.name}: remove the top markdown heading (the page label already renders as the title) and lead directly with metric tiles.`,
			});
		let duplicateNavViews = 0;
		for (const c of cells) {
			const b = c.block;
			if (!b) continue;
			if (page.kind === 'dashboard' && b.kind === 'view' && !b.selectParam && c.span < 12)
				add({
					check: 'dashboard_narrow_view',
					where,
					problem: `The embedded list “${b.title ?? b.view}” is in a narrow column (span ${c.span} of 12), which cramps its columns and toolbar.`,
					fix: `upsert_page ${page.name}: give embedded list blocks full width (span 12), or replace duplicate lists with upsert_query metrics, charts, or a compact query table.`,
				});
			if (page.kind === 'dashboard' && b.kind === 'view' && !b.filter && !b.selectParam && navViews.has(b.view))
				duplicateNavViews++;
			if ((b.kind === 'chart' || b.kind === 'table' || b.kind === 'metric') && !b.title)
				add({
					check: 'unlabelled',
					where,
					problem: `A ${b.kind === 'metric' ? 'number' : b.kind} has no title, so people can't tell what it shows.`,
					fix: `upsert_page ${page.name}: give it a short title that says what it counts ("Bookings this week").`,
				});
		}
		if (duplicateNavViews >= 2)
			add({
				check: 'dashboard_duplicate_views',
				where,
				problem: `It embeds ${duplicateNavViews} unfiltered lists that are already in the navigation menu, adding clutter instead of new insight.`,
				fix: `upsert_page ${page.name}: remove duplicate unfiltered view blocks (people already have them in the sidebar) and replace them with KPI metrics, charts, or a single focused filtered list.`,
			});
	}

	const missingIcons = navItems(app.app.navigation).filter((i) => i.kind !== 'link' && !i.icon);
	if (missingIcons.length)
		add({
			check: 'menu_icons',
			where: 'the menu',
			problem: `${missingIcons.length} menu ${missingIcons.length === 1 ? 'item has' : 'items have'} no icon.`,
			fix: 'set_navigation: give each item an icon that says what it is (calendar, users, inbox, chart, box, ticket, …).',
		});

	// Flag standalone actions that are not wired to any page button or list toolbar (and not exposed as AI-only tools).
	if (app.actions?.length) {
		const placed = new Set<string>();
		for (const page of Object.values(app.pages) as PageDef[]) {
			const pageBlocks = page.layout.rows.flatMap((r) =>
				r.cells.flatMap((c) => {
					if (!c.block) return [];
					if (c.block.kind === 'tabs') return c.block.tabs.flatMap((t) => t.blocks.map((x) => x.block));
					if (c.block.kind === 'accordion') return c.block.items.flatMap((it) => it.blocks.map((x) => x.block));
					return [c.block];
				}),
			);
			for (const b of pageBlocks) {
				if (b.kind === 'actions') {
					for (const it of b.items) {
						if (it.target.kind === 'action') placed.add(it.target.action);
					}
				} else if (b.kind === 'callout' && b.action?.target.kind === 'action') {
					placed.add(b.action.target.action);
				}
			}
		}
		for (const resolved of Object.values(app.views)) {
			const v = resolved.view;
			if (v.kind === 'list') {
				for (const h of v.headerActions ?? []) placed.add(h.action);
				for (const a of [...(v.rowActions ?? []), ...(v.bulkActions ?? [])]) {
					if ('action' in a && a.action) placed.add(a.action);
				}
			} else if (v.kind === 'detail') {
				for (const a of v.header?.actions ?? []) {
					if ('action' in a && a.action) placed.add(a.action);
				}
			}
		}
		for (const a of app.actions) {
			if (!a.recordType && !a.ai?.expose && !placed.has(a.name)) {
				add({
					check: 'unplaced_action',
					where: `the “${a.label}” action (${a.name})`,
					problem:
						'This standalone action is not wired to any button on a page or list toolbar, so users cannot reach it and it clutters Floor 2.',
					fix: `Either place it in an { kind: "actions" } block with upsert_page or list headerActions with upsert_view, or remove it with delete_function (name: "${a.name}").`,
				});
			}
		}
	}

	const ok = findings.length === 0;
	return {
		ok,
		findings,
		summary: ok
			? 'Everything on the checklist looks right.'
			: `${findings.length} ${findings.length === 1 ? 'thing' : 'things'} to polish.`,
	};
}
