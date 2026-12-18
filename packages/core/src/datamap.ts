/**
 * The data map and the activity log (§12.6), for workspace admins.
 *
 * - **Data map**: every sensitive column, and each live app surface that shows it (the app, Claude, the data API,
 *   public form pages), with who that surface actually reaches. It answers "where is Contact.Email shown, and to
 *   whom?" and "which live apps show restricted data?". It reads the live versions with today's classifications
 *   and data rules, exactly as requests are served.
 * - **Activity**: the audit log, newest first: publishes, data rule changes, automation runs, audited reads.
 */
import type { Db } from '@sharablework/database';
import {
	type AppDef,
	AUDIENCE_WORDS,
	type Classification,
	DEFAULT_CLASSIFICATION,
	isAdmin,
	type Principal,
	ProblemError,
	sensitivityWords,
} from '@sharablework/metadata';
import { evaluateSurface, exposureOf, type Surface, sharedPages } from './governance.ts';
import type { VersionsService } from './versions.ts';

export interface DataMapColumn {
	table: string;
	tableLabel: string;
	column: string;
	columnLabel: string;
	/** "Personal", "Restricted, Health" … */
	sensitivity: string;
	level: Classification['level'];
	labels: string[];
	suggested: boolean;
	/** Live app surfaces that show this column. */
	shownIn: { app: string; appName: string; where: string; reaches: string; via?: string }[];
	/** Live public forms that collect it (write-only). */
	collectedBy: { app: string; appName: string; page: string }[];
}

const SURFACE_WORDS: Record<Surface, string> = { ui: 'The app', mcp: 'In Claude', api: 'The data API' };

export class DataMapService {
	constructor(
		private readonly db: Db,
		private readonly versions: VersionsService,
	) {}

	async dataMap(p: Principal, opts: { all?: boolean } = {}): Promise<{ columns: DataMapColumn[] }> {
		if (!isAdmin(p)) throw new ProblemError('forbidden', 'Only workspace admins can see the data map.');
		return this.db.asMember(p).run(async (tx) => {
			const apps = await tx
				.selectFrom('definitions')
				.select(['id', 'name', 'body'])
				.where('kind', '=', 'app')
				.where('archived_at', 'is', null)
				.execute();
			// Every table's columns as they are classified now (classification is a workspace setting, §8.12).
			const tables = await tx
				.selectFrom('definitions')
				.select(['name', 'body'])
				.where('kind', '=', 'table')
				.where('archived_at', 'is', null)
				.execute();
			const columns = new Map<string, DataMapColumn>();
			for (const t of tables) {
				const table = t.body as unknown as {
					name: string;
					label: string;
					pluralLabel: string;
					fields: { name: string; label: string; classification?: Classification; formula?: string }[];
				};
				for (const f of table.fields) {
					const c = f.classification ?? DEFAULT_CLASSIFICATION;
					const words = sensitivityWords(c);
					if (!opts.all && !words) continue;
					columns.set(`${table.name}.${f.name}`, {
						table: table.name,
						tableLabel: table.pluralLabel,
						column: f.name,
						columnLabel: f.label,
						sensitivity: words || 'Not sensitive',
						level: c.level,
						labels: c.labels,
						suggested: c.source === 'suggested',
						shownIn: [],
						collectedBy: [],
					});
				}
			}
			for (const a of apps) {
				const live = await this.versions.liveRow(tx, a.id);
				if (!live) continue;
				const snap = await (await this.versions.versionSnapshot(tx, live)).withPolicies(tx, p.workspaceId);
				const app = live.app as unknown as AppDef;
				const enabled: Record<Surface, boolean> = { ui: true, mcp: app.mcp.enabled, api: app.api.enabled };
				for (const surface of ['ui', 'mcp', 'api'] as Surface[]) {
					if (!enabled[surface]) continue;
					const reaches = AUDIENCE_WORDS[evaluateSurface(snap, app, surface).effective];
					for (const e of exposureOf(snap, app, surface)) {
						const table = snap.recordType(e.recordType)?.table;
						const col = table ? columns.get(`${table}.${e.name}`) : undefined;
						if (!col) continue;
						col.shownIn.push({
							app: app.slug,
							appName: app.name,
							where: SURFACE_WORDS[surface],
							reaches,
							...(e.via ? { via: e.via } : {}),
						});
					}
				}
				for (const pg of sharedPages(snap, app)) {
					const page = snap.page(pg.name);
					for (const cell of page?.layout.rows.flatMap((r) => r.cells) ?? []) {
						if (cell.block?.kind !== 'form') continue;
						const view = snap.view(cell.block.formView);
						if (view?.kind !== 'form') continue;
						const table = snap.recordType(view.recordType)?.table;
						for (const s of view.sections)
							for (const name of s.kind === 'fields' ? s.layout.rows.flatMap((r) => r.cells.map((c) => c.field)) : []) {
								const col = name && table ? columns.get(`${table}.${name}`) : undefined;
								if (col && !col.collectedBy.some((x) => x.app === app.slug && x.page === pg.label))
									col.collectedBy.push({ app: app.slug, appName: app.name, page: pg.label });
							}
					}
				}
			}
			const rank = { restricted: 0, confidential: 1, internal: 2, public: 3 } as const;
			return {
				columns: [...columns.values()].sort(
					(x, y) =>
						rank[x.level] - rank[y.level] ||
						x.tableLabel.localeCompare(y.tableLabel) ||
						x.columnLabel.localeCompare(y.columnLabel),
				),
			};
		});
	}

	/** The audit log, newest first (admins). */
	async activity(
		p: Principal,
		opts: { action?: string; limit?: number; before?: string } = {},
	): Promise<{ items: ActivityItem[]; nextBefore: string | null }> {
		if (!isAdmin(p)) throw new ProblemError('forbidden', 'Only workspace admins can see the activity log.');
		return this.db.asMember(p).run(async (tx) => {
			const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
			let q = tx
				.selectFrom('audit_log')
				.selectAll()
				.orderBy('at', 'desc')
				.orderBy('id', 'desc')
				.limit(limit + 1);
			if (opts.action) q = q.where('action', 'like', `${opts.action.replace(/[%_]/g, '')}%`);
			if (opts.before) q = q.where('at', '<', new Date(opts.before));
			const rows = await q.execute();
			const page = rows.slice(0, limit);
			const members = await tx.selectFrom('members').select(['id', 'display_name']).execute();
			const names = new Map(members.map((m) => [`member:${m.id}`, m.display_name]));
			// What each entry is about, in words: never ids.
			const defs = await tx.selectFrom('definitions').select(['id', 'kind', 'name', 'body']).execute();
			const label = new Map(
				defs.map((d) => {
					const b = d.body as { label?: string; pluralLabel?: string; name?: string };
					return [d.id, b.pluralLabel ?? b.label ?? b.name ?? d.name];
				}),
			);
			const tableLabel = new Map(
				defs
					.filter((d) => d.kind === 'table')
					.map((d) => [d.name, (d.body as { pluralLabel?: string }).pluralLabel ?? d.name]),
			);
			const about = (r: (typeof rows)[number]): string => {
				const detail = (r.detail ?? {}) as { summary?: string; name?: string };
				if (r.action.startsWith('record.'))
					return tableLabel.has(r.target_kind) ? `in ${tableLabel.get(r.target_kind)}` : '';
				if (r.action.startsWith('definition.') && detail.summary) return detail.summary;
				if (r.target_kind === 'function') return r.target_id.split('/').slice(1).join('/').replace(/_/g, ' ');
				return label.get(r.target_id) ?? (r.target_kind === 'workspace' ? '' : (detail.name ?? ''));
			};
			return {
				items: page.map((r) => ({
					id: r.id,
					at: new Date(r.at).toISOString(),
					who:
						names.get(r.principal) ??
						(r.principal.startsWith('function:') ? `Automation ${r.principal.slice(9)}` : r.principal),
					action: r.action,
					about: about(r),
					target: `${r.target_kind}:${r.target_id}`,
					channel: r.channel,
					detail: r.detail,
				})),
				nextBefore: rows.length > limit ? new Date(page[page.length - 1].at).toISOString() : null,
			};
		});
	}
}

export interface ActivityItem {
	id: string;
	at: string;
	who: string;
	action: string;
	/** What it was about, in words: "in Deals", "CRM", a design change's summary. */
	about: string;
	target: string;
	channel: string | null;
	detail: Record<string, unknown>;
}
