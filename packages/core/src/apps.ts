/**
 * The App Runtime model (§7.2): everything a client needs to render an app for one person, resolved on the server.
 * Clients never re-derive permissions, hidden fields or masking; they render what this returns.
 */
import type { Db } from '@sharablework/database';
import {
	type AppDef,
	type AudienceKind,
	accentOf,
	canBuild,
	emptyApp,
	type FunctionDef,
	type NavItem,
	type PageDef,
	type Principal,
	ProblemError,
	type QueryDef,
	type ResolvedRecordType,
	type ResolvedView,
	resolveView,
	type ShelfApp,
	WorkspaceBrand,
} from '@sharablework/metadata';
import { canDeleteApp } from './app-delete.ts';
import { type ActionSummary, appActions, ownsFunction } from './functions/actions.ts';
import { type ComponentScript, componentScript, type RendererScript, rendererScript } from './functions/components.ts';
import { effectiveAudience, ownAudience } from './governance.ts';
import { buildMachine, type Machine } from './machine.ts';
import {
	admitted,
	appRecordTypes,
	filterFields,
	isAppBuilder,
	isVisitor,
	listCounts,
	notAdmitted,
	rolesOf,
} from './records/access.ts';
import { countTableRecords } from './records/counts.ts';
import type { RecordPrincipal, RecordsService, SnapshotLoader } from './records/service.ts';
import { Snapshot } from './snapshot.ts';

export interface AppSummary {
	id: string;
	slug: string;
	name: string;
	description?: string;
	icon?: string;
	logo?: string;
	accent?: string;
	canBuild: boolean;
	canDelete: boolean;
}

export interface AppRuntime {
	app: Pick<AppDef, 'id' | 'slug' | 'name' | 'description' | 'icon' | 'theme' | 'home'> & { navigation: NavItem[] };
	/** Effective UI audience of this app (`public`, `authenticated`, `workspace`, `members`, `private`). */
	audience?: AudienceKind;
	canBuild: boolean;
	canDelete?: boolean;
	roles: string[];
	recordTypes: Record<string, ResolvedRecordType>;
	views: Record<string, ResolvedView>;
	pages: Record<string, PageDef>;
	/** Workspace members, for "assigned to"-style pickers. */
	members: { id: string; displayName: string }[];
	/** The workspace's brand (§7.10): what the app's theme falls back to. */
	brand?: WorkspaceBrand;
	timeZone: string;
	/** The environment whose data this is: `production`, or a sandbox (previews, §8.5). */
	environment: string;
	/** Actions (§9.3): buttons on records (by data type) and on their own. */
	actions?: ActionSummary[];
	/** Render functions the app's fields and columns use (§9.4), as scripts the browser runs in a worker. */
	renderers?: Record<string, RendererScript>;
	/** UI components its pages and detail views place (§9.4), as scripts for their sandboxed frames. */
	components?: Record<string, ComponentScript>;
	currentMember?: string;
	/** Builders: the app's roles, for "Preview as" and the roles editor. */
	appRoles?: { name: string; label: string }[];
	/** Set while a builder previews the app as someone else: who, in words. */
	previewAs?: string;
	/** Set when previewing as a member who also builds this app. */
	previewAsBuilder?: boolean;
	/**
	 * Forms on pages shared on their own (public forms, §12.4), by form view: the data type as the form may write it
	 * (its fields only, add only), whatever the person may otherwise do in the app.
	 */
	forms?: Record<string, { recordType: ResolvedRecordType; view: ResolvedView; page: string }>;
	/** Someone outside the workspace (a guest, or not signed in): no way back to the workspace. */
	visitor?: boolean;
	/** Someone signed in (a member, or a guest outside the workspace): they have a bell (§11.6.7). */
	signedIn?: boolean;
	/** End-user (`perUser`) connectors used by this app (Gmail, Meet, per-user Salesforce, etc.). */
	userConnections?: {
		connectors: string[];
		unconnected: string[];
		preview?: boolean;
		/** Name of an app page containing a `connections` block, if one exists. */
		page?: string;
	};
}

export class AppsService {
	constructor(
		private readonly db: Db,
		private readonly records: RecordsService,
		private readonly loadSnapshot: SnapshotLoader = (tx) => Snapshot.load(tx),
	) {}

	async list(p: Principal): Promise<AppSummary[]> {
		const snap = await this.db.asMember(p).run(async (tx) => (await Snapshot.load(tx)).withPolicies(tx, p.workspaceId));
		return [...snap.apps.values()]
			.filter((a) => admitted(p, a, effectiveAudience(snap, a, 'ui')))
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((a) => ({
				id: a.id,
				slug: a.slug,
				name: a.name,
				description: a.description,
				icon: a.icon,
				...(a.theme?.logo ? { logo: a.theme.logo } : {}),
				...(accentOf(a.theme?.accent ?? a.theme?.primaryColor)
					? { accent: accentOf(a.theme?.accent ?? a.theme?.primaryColor) }
					: {}),
				canBuild: isAppBuilder(p, a),
				canDelete: canDeleteApp(p, a),
			}));
	}

	/**
	 * The runtime model of one app, or with no app the builders' workspace model (Studio): every data type, with
	 * full access, over the draft.
	 */
	/** See `previewPrincipal`. */
	previewAs<P extends RecordPrincipal>(p: P, appRef: string, as: string): Promise<P> {
		return previewPrincipal(this.db, this.loadSnapshot, p, appRef, as);
	}

	/** The fields a form view places. */
	private formFields(snap: Snapshot, view: string): { recordType: string; fields: string[] } | undefined {
		const v = snap.view(view);
		if (v?.kind !== 'form') return undefined;
		const fields = v.sections.flatMap((s) =>
			s.kind === 'fields' ? s.layout.rows.flatMap((r) => r.cells.flatMap((c) => (c.field ? [c.field] : []))) : [],
		);
		// Links aren't offered: someone filling in a shared form can't see the records they would pick from.
		const table = snap.tableOfRecordType(v.recordType);
		const links = new Set((table?.fields ?? []).filter((f) => f.type === 'reference').map((f) => f.name));
		return { recordType: v.recordType, fields: fields.filter((f) => !links.has(f)) };
	}

	/** Forms on the app's pages that have their own audience and admit this person (public forms, §12.4). */
	private sharedForms(snap: Snapshot, p: RecordPrincipal, app: AppDef): NonNullable<AppRuntime['forms']> {
		const out: NonNullable<AppRuntime['forms']> = {};
		const names = new Set([
			...app.assets.filter((a) => a.startsWith('page:')).map((a) => a.slice(5)),
			...navPages(app.navigation),
		]);
		for (const name of names) {
			const page = snap.page(name);
			if (!page?.audience || !admitted(p, app, page.audience, listCounts(app, page.audience))) continue;
			for (const cell of page.layout.rows.flatMap((r) => r.cells)) {
				if (cell.block?.kind !== 'form') continue;
				const form = this.formFields(snap, cell.block.formView);
				const view = snap.view(cell.block.formView);
				if (!form || !view || !snap.storedRecordTypes.has(form.recordType)) continue;
				const ctx = this.records.contextFrom(snap, p, form.recordType, {
					app: app.slug,
					channel: 'ui',
					formGrant: form.fields,
				});
				out[cell.block.formView] = { recordType: ctx.resolved, view: resolveView(view, ctx.resolved), page: name };
			}
		}
		return out;
	}

	/**
	 * Submit a form on a page shared on its own (a public form, §12.4): add one record with the form's fields only,
	 * from whoever the page admits. Nothing is shown back: a public form is write-only.
	 */
	async submitForm(
		p: RecordPrincipal,
		appRef: string,
		pageName: string,
		formView: string,
		values: Record<string, unknown>,
	): Promise<{ message: string }> {
		const found = await this.db.asMember(p).run(async (tx) => {
			const snap = await this.loadSnapshot(tx, p, { app: appRef });
			const app = snap.requireApp(appRef);
			const page = snap.page(pageName);
			const onPage = page?.layout.rows.some((r) =>
				r.cells.some((c) => c.block?.kind === 'form' && c.block.formView === formView),
			);
			const inApp = app.assets.includes(`page:${pageName}`) || navPages(app.navigation).includes(pageName);
			if (!page?.audience || !onPage || !inApp || !admitted(p, app, page.audience, listCounts(app, page.audience)))
				throw new ProblemError('notFound', 'There is no such form.');
			const form = this.formFields(snap, formView);
			if (!form) throw new ProblemError('notFound', 'There is no such form.');
			return { form, view: snap.view(formView) };
		});
		const picked = Object.fromEntries(Object.entries(values).filter(([k]) => found.form.fields.includes(k)));
		await this.records.create(p, found.form.recordType, picked, {
			app: appRef,
			channel: 'api',
			origin: 'system',
			formGrant: found.form.fields,
			// Its record trail (§12.9) names the form's page and view.
			surface: `form:${pageName}`,
			view: formView,
		});
		const after = found.view?.kind === 'form' ? found.view.afterSubmit?.message : undefined;
		return { message: after ?? 'Thank you. We have it.' };
	}

	/**
	 * The workspace's apps as objects (§7.11.4): each app's layers with how many blocks each has, and how many records
	 * moved through it today. Builders see every app; others the apps they can open.
	 */
	async shelf(p: RecordPrincipal): Promise<ShelfApp[]> {
		return this.db.asMember(p).run(async (tx) => {
			const builder = canBuild(p);
			const snap = await (await this.loadSnapshot(tx, p, { draft: builder })).withPolicies(tx, p.workspaceId);
			const since = new Date();
			since.setUTCHours(0, 0, 0, 0);
			// What moved through each app is trail data: builders only (§12.9).
			const counts = !builder
				? []
				: await tx
						.selectFrom('record_trail_counts')
						.select(['app', 'block', 'passed', 'stopped'])
						.where('hour', '>=', since)
						.where('block', 'like', 'surface:%')
						.execute();
			const out = [];
			for (const app of snap.apps.values()) {
				const appSnap = builder
					? snap
					: await (await this.loadSnapshot(tx, p, { app: app.slug, draft: false })).withPolicies(tx, p.workspaceId);
				const shown = [...appSnap.apps.values()].find((a) => a.slug === app.slug || a.id === app.id) ?? app;
				if (!builder && !admitted(p, shown, effectiveAudience(appSnap, shown, 'ui'))) continue;
				const m = buildMachine(appSnap, shown, appSnap.policies);
				out.push({
					slug: shown.slug,
					name: shown.name,
					layers: m.layers.map((l) => ({ id: l.id, blocks: l.blocks.length, kinds: l.blocks.map((b) => b.kind) })),
					blocks: m.blockCount,
					today: counts.filter((c) => c.app === shown.slug).reduce((a, c) => a + c.passed + c.stopped, 0),
				});
			}
			return out.sort((a, b) => a.name.localeCompare(b.name));
		});
	}

	/**
	 * The app as a machine (§7.11), from its unpublished changes, for its builders: layers, blocks and wires, with an
	 * amber mark where something needs attention (a connection to sign in again, an update to look at).
	 */
	async machine(p: RecordPrincipal, appRef: string): Promise<Machine> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can open the machine.');
		return this.db.asMember(p).run(async (tx) => {
			const snap = await (await this.loadSnapshot(tx, p, { app: appRef, draft: true })).withPolicies(tx, p.workspaceId);
			const app = snap.requireApp(appRef);
			const machine = buildMachine(snap, app, snap.policies);
			const connections = await tx.selectFrom('connections').select(['name', 'label', 'status']).execute();
			const notices = await tx
				.selectFrom('upgrade_notices')
				.select(['asset'])
				.where('consumer_app', '=', app.id)
				.where('status', '=', 'open')
				.execute();
			const tableByName = new Map([...snap.tables.values()].map((t) => [t.name, t]));
			const pipelineByName = new Map([...snap.pipelines.values()].map((pl) => [pl.name, pl]));
			const countedIds = machine.layers
				.flatMap((l) => l.blocks)
				.filter((b) => b.kind === 'table')
				.map((b) => tableByName.get(b.ref.slice(6)))
				.filter((t): t is NonNullable<typeof t> => Boolean(t && t.storage !== 'live'))
				.map((t) => t.id);
			const rowCountById = await countTableRecords(tx, p.workspaceId, p.environment, countedIds);
			const pipelineIds = machine.layers
				.flatMap((l) => l.blocks)
				.filter((b) => b.kind === 'dataFlow')
				.map((b) => pipelineByName.get(b.ref.slice(9))?.id)
				.filter((id): id is string => Boolean(id));
			const lastPipelineRunById = new Map<string, { status: string; error: string | null }>();
			if (pipelineIds.length) {
				const runRows = await tx
					.selectFrom('runs')
					.select(['target', 'status', 'error'])
					.where('kind', '=', 'pipeline')
					.where('target', 'in', pipelineIds)
					.orderBy('started_at', 'desc')
					.execute();
				for (const r of runRows)
					if (!lastPipelineRunById.has(r.target))
						lastPipelineRunById.set(r.target, { status: r.status, error: r.error?.message ?? null });
			}
			for (const layer of machine.layers)
				for (const b of layer.blocks) {
					if (b.kind === 'connection') {
						const c = connections.find((x) => x.name === b.label);
						if (c) {
							b.label = c.label;
							if (c.status === 'needs_reconnect') b.warnings = ['Needs signing in again'];
						}
					}
					if (b.kind === 'table') {
						const t = tableByName.get(b.ref.slice(6));
						if (t && t.storage !== 'live') b.recordCount = rowCountById.get(t.id) ?? 0;
					}
					if (b.kind === 'dataFlow') {
						const pl = pipelineByName.get(b.ref.slice(9));
						const last = pl ? lastPipelineRunById.get(pl.id) : undefined;
						if (last?.status === 'failed') {
							b.warnings = [
								...(b.warnings ?? []),
								last.error ? `Last run failed: ${last.error}` : 'Last run did not finish',
							];
						}
					}
					const [kind, name] = [b.ref.split(':')[0], b.ref.split(':').slice(1).join(':')];
					if (notices.some((n) => n.asset === `${kind}:${name}` || n.asset === name))
						b.warnings = [...(b.warnings ?? []), 'An update is waiting'];
				}
			return machine;
		});
	}

	/**
	 * Whether someone gets into the app at all, by its audience or its access list (§11.6.2): for entry points that
	 * check before they load anything, like the app's MCP endpoint.
	 */
	async admits(p: Principal, appRef: string, surface: 'ui' | 'mcp' | 'api' = 'ui'): Promise<boolean> {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await (await this.loadSnapshot(tx, p, { app: appRef })).withPolicies(tx, p.workspaceId);
			const app = [...snap.apps.values()].find((a) => a.slug === appRef || a.id === appRef);
			if (!app) return false;
			const own = ownAudience(app, surface);
			return admitted(p, app, effectiveAudience(snap, app, surface), listCounts(app, own));
		});
	}

	async runtime(
		p: RecordPrincipal,
		appRef?: string,
		opts: { draft?: boolean; contract?: number } = {},
	): Promise<AppRuntime> {
		if (!appRef && !canBuild(p)) throw new ProblemError('forbidden', 'Only builders can open Studio.');
		return this.db.asMember(p).run(async (tx) => {
			const snap = await (
				await this.loadSnapshot(tx, p, {
					app: appRef,
					draft: opts.draft,
					...(opts.contract !== undefined ? { contract: opts.contract } : {}),
				})
			).withPolicies(tx, p.workspaceId);
			if (appRef) await this.records.loadGrants(tx, p, snap, appRef);
			const app: AppDef = appRef
				? snap.requireApp(appRef)
				: {
						...emptyApp({ slug: '', name: 'Studio', owner: p.memberId ?? '' }),
						id: '',
						assets: [...snap.storedRecordTypes.keys()],
					};
			// Someone the app doesn't admit may still reach its pages shared on their own (public forms).
			const visitor = isVisitor(p);
			const uiAudience = appRef ? effectiveAudience(snap, app, 'ui') : app.audience;
			const inApp = !appRef || admitted(p, app, uiAudience);
			const forms = appRef ? this.sharedForms(snap, p, app) : {};
			if (!inApp) {
				const formPages = [...new Set(Object.values(forms).map((f) => f.page))];
				if (!formPages.length) throw notAdmitted(p, app);
				const pages = Object.fromEntries(formPages.map((n) => [n, snap.page(n) as PageDef]));
				return {
					app: {
						id: app.id,
						slug: app.slug,
						name: app.name,
						icon: app.icon,
						theme: app.theme,
						home: formPages[0],
						navigation: formPages.map((n) => ({ kind: 'page' as const, page: n })),
					},
					audience: 'public',
					canBuild: false,
					roles: [],
					recordTypes: {},
					views: {},
					pages,
					forms,
					visitor: true,
					...(p.externalUserId ? { signedIn: true } : {}),
					members: [],
					timeZone: p.timeZone ?? 'UTC',
					environment: p.environment,
				};
			}
			const recordTypes: Record<string, ResolvedRecordType> = {};
			for (const name of appRecordTypes(app)) {
				if (!snap.storedRecordTypes.has(name)) continue;
				const ctx = this.records.contextFrom(snap, p, name, {
					...(appRef ? { app: app.slug } : {}),
					channel: 'ui',
				});
				if (!ctx.resolved.operations.read) continue;
				const g = ctx.access.granted;
				// Changing only the records shared to change: the screens offer editing on those, not on every one.
				recordTypes[name] =
					g && !g.baseUpdate && g.update.length && ctx.resolved.operations.update
						? {
								...ctx.resolved,
								operations: { ...ctx.resolved.operations, update: false },
								editableRecords: { ids: g.update, lockedFields: [...filterFields(ctx.access.rowFilter)] },
							}
						: ctx.resolved;
			}
			const views: Record<string, ResolvedView> = {};
			for (const name of snap.storedViews.keys()) {
				const view = snap.view(name);
				if (!view) continue;
				// Another app's own views of a shared data type are not this app's.
				const scope = snap.meta.get(`view:${name}`)?.scope;
				if (appRef && scope && scope !== 'workspace' && scope !== app.id) continue;
				const rt = recordTypes[view.recordType];
				if (rt) views[name] = resolveView(view, rt);
			}
			const pages: Record<string, PageDef> = {};
			// The app's pages: `page:<name>` in its assets, and any page its menu opens.
			const pageNames = new Set([
				...app.assets.filter((a) => a.startsWith('page:')).map((a) => a.slice(5)),
				...navPages(app.navigation),
			]);
			for (const name of pageNames) {
				const page = snap.page(name);
				if (page) pages[name] = page;
			}
			const brand = await workspaceBrand(tx, p.workspaceId);
			// People outside the workspace never see who is in it.
			const members = visitor
				? []
				: await tx.selectFrom('members').select(['id', 'display_name']).orderBy('display_name').execute();
			const navigation = app.navigation.length ? app.navigation : defaultNavigation(recordTypes, views);
			// The render functions its fields and list columns name.
			const renderers: Record<string, RendererScript> = {};
			const named = new Set<string>();
			for (const rt of Object.values(recordTypes)) for (const f of rt.fields) if (f.renderer) named.add(f.renderer);
			for (const v of Object.values(views))
				for (const c of (v as { columns?: { renderer?: string }[] }).columns ?? [])
					if (c.renderer) named.add(c.renderer);
			for (const name of named) {
				const c = snap.components.get(name);
				const script = c ? await rendererScript(c) : undefined;
				if (script) renderers[name] = script;
			}
			// The UI components its pages, detail views and field editors place, and its widgets for chat apps.
			const placed = new Set<string>();
			for (const rt of Object.values(recordTypes)) for (const f of rt.fields) if (f.editor) placed.add(f.editor);
			for (const c of snap.components.values())
				if (
					c.kind === 'ui' &&
					c.slots.includes('mcpWidget') &&
					(app.assets.includes(`component:${c.name}`) || snap.meta.get(`component:${c.name}`)?.scope === app.id)
				)
					placed.add(c.name);
			for (const page of Object.values(pages))
				for (const row of page.layout.rows)
					for (const cell of row.cells) if (cell.block?.kind === 'component') placed.add(cell.block.component);
			for (const v of Object.values(views))
				for (const sec of (v.view as { sections?: { kind: string; component?: string }[] }).sections ?? [])
					if (sec.kind === 'component' && sec.component) placed.add(sec.component);
			const components: Record<string, ComponentScript> = {};
			for (const name of placed) {
				const c = snap.components.get(name);
				const script = c ? await componentScript(c) : undefined;
				if (script) components[name] = script;
			}
			// End-user (`perUser`) connectors required by this app (Gmail, Meet, per-user Salesforce, etc.).
			const userConnections =
				appRef && !visitor
					? await resolveUserConnectionsSummary(tx, snap, app, pages, p, Boolean(opts.draft))
					: undefined;
			return {
				app: {
					id: app.id,
					slug: app.slug,
					name: app.name,
					description: app.description,
					icon: app.icon,
					theme: app.theme,
					home: app.home,
					navigation,
				},
				audience: uiAudience.kind,
				canBuild: appRef ? isAppBuilder(p, app) : true,
				...(appRef ? { canDelete: canDeleteApp(p, app) } : {}),
				roles: rolesOf(p, app),
				...(appRef && isAppBuilder(p, app)
					? { appRoles: app.roles.map((r) => ({ name: r.name, label: r.label })) }
					: {}),
				...(p.previewAs ? { previewAs: p.previewAs.label } : {}),
				...(p.previewAs?.builder ? { previewAsBuilder: true } : {}),
				recordTypes,
				views,
				pages,
				...(Object.keys(renderers).length ? { renderers } : {}),
				...(Object.keys(components).length ? { components } : {}),
				...(Object.keys(forms).length ? { forms } : {}),
				...(visitor ? { visitor: true } : {}),
				...(p.memberId || p.externalUserId ? { signedIn: true } : {}),
				members: members.map((m) => ({ id: m.id, displayName: m.display_name })),
				...(brand ? { brand } : {}),
				timeZone: p.timeZone ?? 'UTC',
				environment: p.environment,
				// Members use actions; visitors don't run code.
				...(p.memberId ? { actions: appActions(snap, app) } : {}),
				currentMember: p.previewAs?.memberId ?? p.memberId,
				...(userConnections ? { userConnections } : {}),
			};
		});
	}

	/** Return the `perUser` connector slugs used by an app (including upstream of its data flows). */
	async userConnectorSlugs(
		p: RecordPrincipal,
		appRef: string,
		opts: { draft?: boolean } = {},
	): Promise<{ connectors: string[]; syncedConnectors: string[] }> {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await this.loadSnapshot(tx, p, { app: appRef, draft: opts.draft });
			const app = snap.requireApp(appRef);
			// Published apps consuming a `'flow'`-mode shared data flow don't pin its private source tables in `lock`,
			// so pass the workspace draft as a fallback when discovering upstream `perUser` connectors.
			const fallback = opts.draft ? undefined : await Snapshot.load(tx);
			const tables = appPerUserTables(snap, app, fallback);
			if (!tables.length) return { connectors: [], syncedConnectors: [] };
			const connRows = await tx
				.selectFrom('connections')
				.select(['name', 'connector'])
				.where('status', '<>', 'retired')
				.execute();
			const byName = new Map(connRows.map((c) => [c.name, c.connector]));
			const connectors = new Set<string>();
			const synced = new Set<string>();
			for (const t of tables) {
				const cname = t.connection?.connection;
				if (!cname) continue;
				const slug = byName.get(cname) ?? cname.replace(/_\d+$/, '');
				connectors.add(slug);
				if (t.storage === 'synced') synced.add(slug);
			}
			return { connectors: [...connectors], syncedConnectors: [...synced] };
		});
	}

	/** Queries and HTTP endpoint functions belonging to an app, for OpenAPI generation. */
	async openApiExtras(
		p: RecordPrincipal,
		appRef: string,
		opts: { draft?: boolean; contract?: number } = {},
	): Promise<{ queries: QueryDef[]; endpoints: FunctionDef[] }> {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await this.loadSnapshot(tx, p, {
				app: appRef,
				draft: opts.draft,
				...(opts.contract !== undefined ? { contract: opts.contract } : {}),
			});
			const app = snap.requireApp(appRef);
			const allowedRts = new Set(appRecordTypes(app));
			const queries: QueryDef[] = [];
			for (const name of snap.storedQueries.keys()) {
				const q = snap.query(name);
				if (!q || !allowedRts.has(q.recordType)) continue;
				const scope = snap.meta.get(`query:${name}`)?.scope;
				if (scope && scope !== 'workspace' && scope !== app.id && !app.assets.includes(`query:${name}`)) continue;
				queries.push(q);
			}
			const endpoints: FunctionDef[] = [...snap.functions.values()].filter(
				(f) => f.trigger.kind === 'http' && ownsFunction(snap, app, f.name),
			);
			return { queries, endpoints };
		});
	}
}

/**
 * "Preview as" (design mode): the principal a builder's preview runs as. `as` is `role:<name>` or
 * `member:<id>`. Only the app's builders may ask, and the result only ever narrows their access.
 */
export async function previewPrincipal<P extends RecordPrincipal>(
	db: Db,
	loadSnapshot: SnapshotLoader,
	p: P,
	appRef: string,
	as: string,
): Promise<P> {
	return db.asMember(p).run(async (tx) => {
		const snap = await loadSnapshot(tx, p, { app: appRef, draft: true });
		const app = snap.requireApp(appRef);
		if (!isAppBuilder(p, app))
			throw new ProblemError('forbidden', "Only the app's builders can preview it as someone else.");
		const [kind, ...rest] = as.split(':');
		const id = rest.join(':');
		if (kind === 'role') {
			const role = app.roles.find((r) => r.name === id);
			if (!role) throw new ProblemError('notFound', 'This app has no such role.');
			return { ...p, previewAs: { label: role.label, roles: [role.name] } };
		}
		if (kind === 'member') {
			const m = await tx
				.selectFrom('members')
				.select(['id', 'display_name', 'role'])
				.where('id', '=', id)
				.executeTakeFirst();
			if (!m) throw new ProblemError('notFound', 'There is no such person in this workspace.');
			const who: Principal = { ...p, memberId: m.id, workspaceRole: m.role as Principal['workspaceRole'] };
			delete who.previewAs;
			if (!admitted(who, app))
				throw new ProblemError('forbidden', `${m.display_name} can't open this app. Share it with them first.`);
			return {
				...p,
				previewAs: {
					label: m.display_name,
					memberId: m.id,
					roles: rolesOf(who, app),
					builder: isAppBuilder(who, app),
				},
			};
		}
		throw new ProblemError('badRequest', 'Preview as a role or a person.');
	});
}

/** One navigation item per record type with a list view, when the app has none of its own. */
function defaultNavigation(
	recordTypes: Record<string, ResolvedRecordType>,
	views: Record<string, ResolvedView>,
): NavItem[] {
	const out: NavItem[] = [];
	for (const rt of Object.values(recordTypes)) {
		const list = Object.entries(views).find(([, v]) => v.view.kind === 'list' && v.recordType.name === rt.name);
		if (list) out.push({ kind: 'view', label: rt.pluralLabel, view: list[0] });
	}
	return out;
}

function navPages(items: NavItem[]): string[] {
	return items.flatMap((i) => (i.kind === 'page' ? [i.page] : i.kind === 'group' ? navPages(i.items) : []));
}

/** Collect all tables reachable from an app (directly via recordTypes or upstream through its data flows) with `userConnection === 'perUser'`. */
export function appPerUserTables(snap: Snapshot, app: AppDef, fallback?: Snapshot) {
	const tableOf = (n: string) => snap.table(n) ?? fallback?.table(n);
	const pipelineOf = (n: string) => snap.pipelines.get(n) ?? fallback?.pipelines.get(n);
	const visitedTables = new Set<string>();
	const queue: string[] = [];
	for (const rtName of appRecordTypes(app)) {
		const rt = snap.recordType(rtName);
		if (rt) queue.push(rt.table);
	}
	for (const asset of [...app.assets, ...app.uses.map((u) => u.asset)]) {
		if (asset.startsWith('pipeline:')) {
			const pl = pipelineOf(asset.slice(9));
			if (pl) {
				queue.push(pl.output);
				for (const s of pl.sources) queue.push(s.table);
			}
		}
	}
	const out: NonNullable<ReturnType<Snapshot['table']>>[] = [];
	while (queue.length) {
		const tname = queue.pop()!;
		if (visitedTables.has(tname)) continue;
		visitedTables.add(tname);
		const t = tableOf(tname);
		if (!t) continue;
		if (t.connection?.userConnection === 'perUser') out.push(t);
		if (t.pipeline) {
			const pl = pipelineOf(t.pipeline);
			if (pl) for (const s of pl.sources) queue.push(s.table);
		}
	}
	return out;
}

function pageHasConnectionsBlock(page: PageDef): boolean {
	for (const row of page.layout.rows) {
		for (const cell of row.cells) {
			const b = cell.block;
			if (!b) continue;
			if (b.kind === 'connections') return true;
			if (b.kind === 'tabs' && b.tabs.some((t) => t.blocks.some((c) => c.block.kind === 'connections'))) return true;
			if (b.kind === 'accordion' && b.items.some((i) => i.blocks.some((c) => c.block.kind === 'connections')))
				return true;
		}
	}
	return false;
}

async function resolveUserConnectionsSummary(
	tx: Parameters<Parameters<ReturnType<Db['asMember']>['run']>[0]>[0],
	snap: Snapshot,
	app: AppDef,
	pages: Record<string, PageDef>,
	p: RecordPrincipal,
	draft: boolean,
): Promise<AppRuntime['userConnections']> {
	const fallback = draft ? undefined : await Snapshot.load(tx);
	const tables = appPerUserTables(snap, app, fallback);
	if (!tables.length) return undefined;
	const connRows = await tx
		.selectFrom('connections')
		.select(['name', 'connector', 'member_id', 'status'])
		.where('status', '<>', 'retired')
		.execute();
	const byName = new Map(connRows.map((c) => [c.name, c.connector]));
	const connectors = [
		...new Set(
			tables
				.map((t) => t.connection?.connection)
				.filter((n): n is string => Boolean(n))
				.map((n) => byName.get(n) ?? n.replace(/_\d+$/, '')),
		),
	];
	if (!connectors.length) return undefined;
	const memberId = p.previewAs?.memberId ?? p.memberId;
	const myConnected = new Set(
		connRows.filter((c) => c.member_id === memberId && c.status === 'active').map((c) => c.connector),
	);
	const unconnected = connectors.filter((slug) => !myConnected.has(slug));
	const connPage = Object.values(pages).find(pageHasConnectionsBlock)?.name;
	return {
		connectors,
		unconnected,
		...(draft || p.environment !== 'production' ? { preview: true } : {}),
		...(connPage ? { page: connPage } : {}),
	};
}

/** The workspace's brand from its settings, when it has one (§7.10). Visitors may not read the workspace: none then. */
async function workspaceBrand(
	tx: Parameters<Parameters<ReturnType<Db['asMember']>['run']>[0]>[0],
	workspaceId: string,
): Promise<WorkspaceBrand | undefined> {
	try {
		const row = await tx.selectFrom('workspaces').select('settings').where('id', '=', workspaceId).executeTakeFirst();
		const parsed = WorkspaceBrand.safeParse(row?.settings?.brand);
		return parsed.success && Object.keys(parsed.data).length ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}
