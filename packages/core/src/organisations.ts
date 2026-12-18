/**
 * Organisations and their asset library (§8.7, phase 6): the Library across workspaces, on the same version model.
 *
 * - **An organisation** groups workspaces. Someone who is an admin of each workspace makes it and adds them.
 * - **Publishing to it**: a workspace's shared asset (and the shared assets it depends on) goes into the
 *   organisation's library. It stays owned, edited and published where it is.
 * - **Using it** in another workspace imports a pinned copy: the same definition and version numbers, read-only
 *   there, a shared asset its apps use with ranges like any other. Its data is that workspace's own.
 * - **New versions** reach the workspaces that imported it, and then their apps as automatic updates or upgrade
 *   notices, exactly as a publish there would (§8.10). Nothing waits for anyone.
 */
import type { Db } from '@sharablework/database';
import {
	type ChangeItem,
	canBuild,
	type DefinitionKind,
	isAdmin,
	type Level,
	type Principal,
	ProblemError,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from './audit.ts';
import { type AssetKey, parseAssetRef, sortByKind } from './graph.ts';
import type { DependentImpact, VersionsService } from './versions.ts';

export const ORG_PROPAGATE_JOB = 'org.propagate';

export interface OrganisationSummary {
	id: string;
	name: string;
	workspaces: { id: string; slug: string; name: string }[];
}

export interface OrgLibraryItem {
	organisation: { id: string; name: string };
	/** The workspace that owns it. */
	workspace: { id: string; name: string };
	asset: string;
	kind: string;
	name: string;
	label: string;
	version: string;
	/** The version imported here, when it was. */
	imported?: string;
	mine: boolean;
}

interface SourceVersion {
	id: string;
	kind: DefinitionKind;
	name: string;
	version: string;
	body: Record<string, unknown>;
	level: Level;
	items: ChangeItem[];
	dependencies: { asset: string; range: string }[];
}

export class OrganisationsService {
	constructor(
		private readonly db: Db,
		host: Host,
		private readonly versions: VersionsService,
	) {
		this.jobs = host.jobs;
		host.jobs.handle(ORG_PROPAGATE_JOB, async (payload) => {
			await this.propagate((payload as { workspaceId: string }).workspaceId);
		});
		versions.onAssetPublished = async (workspaceId, definitionId) => {
			const published = await this.db
				.systemRead('org-published')
				.run((tx) =>
					tx
						.selectFrom('org_assets')
						.select('organisation_id')
						.where('workspace_id', '=', workspaceId)
						.where('definition_id', '=', definitionId)
						.executeTakeFirst(),
				);
			if (published)
				// One job per owning workspace at a time; it brings in whatever is newer, so dispatches can fold together.
				await this.jobs.dispatch(ORG_PROPAGATE_JOB, { workspaceId }, { singletonKey: `org:${workspaceId}` });
		};
	}

	private readonly jobs: Host['jobs'];

	private requireAdmin(p: Principal): void {
		if (!isAdmin(p) || !p.memberId || p.apiKey)
			throw new ProblemError('forbidden', 'Only workspace admins manage organisations.');
	}

	/** The user behind a member. */
	private async userOf(p: Principal): Promise<string> {
		const m = await this.db.systemRead('org-user').run((tx) =>
			tx
				.selectFrom('members')
				.select('user_id')
				.where('id', '=', p.memberId ?? '')
				.executeTakeFirst(),
		);
		if (!m) throw new ProblemError('forbidden', 'Sign in to manage organisations.');
		return m.user_id;
	}

	private async orgIds(workspaceId: string): Promise<string[]> {
		const rows = await this.db
			.systemRead('org-of-workspace')
			.run((tx) =>
				tx
					.selectFrom('organisation_workspaces')
					.select('organisation_id')
					.where('workspace_id', '=', workspaceId)
					.execute(),
			);
		return rows.map((r) => r.organisation_id);
	}

	async create(p: Principal, name: string): Promise<OrganisationSummary> {
		this.requireAdmin(p);
		if (!name.trim()) throw new ProblemError('validation', 'Name the organisation.');
		const user = await this.userOf(p);
		const id = `org_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
		await this.db.systemWrite('org-create').run(async (tx) => {
			await tx.insertInto('organisations').values({ id, name: name.trim(), created_by: user }).execute();
			await tx
				.insertInto('organisation_workspaces')
				.values({ organisation_id: id, workspace_id: p.workspaceId, added_by: user })
				.execute();
		});
		await this.db
			.writeAs(p)
			.run((tx) =>
				audit(tx, p, { action: 'organisation.create', targetKind: 'organisation', targetId: id, detail: { name } }),
			);
		return (await this.list(p)).find((o) => o.id === id) as OrganisationSummary;
	}

	/** The organisations this workspace belongs to, with their workspaces. */
	async list(p: Principal): Promise<OrganisationSummary[]> {
		const ids = await this.orgIds(p.workspaceId);
		if (!ids.length) return [];
		return this.db.systemRead('org-list').run(async (tx) => {
			const orgs = await tx
				.selectFrom('organisations')
				.selectAll()
				.where('id', 'in', ids)
				.orderBy('created_at')
				.execute();
			const ws = await tx
				.selectFrom('organisation_workspaces')
				.innerJoin('workspaces', 'workspaces.id', 'organisation_workspaces.workspace_id')
				.select(['organisation_workspaces.organisation_id', 'workspaces.id', 'workspaces.slug', 'workspaces.name'])
				.where('organisation_workspaces.organisation_id', 'in', ids)
				.orderBy('organisation_workspaces.added_at')
				.execute();
			return orgs.map((o) => ({
				id: o.id,
				name: o.name,
				workspaces: ws.filter((w) => w.organisation_id === o.id).map((w) => ({ id: w.id, slug: w.slug, name: w.name })),
			}));
		});
	}

	/** Add another workspace (by address): its admin must be the same person. */
	async addWorkspace(p: Principal, organisationId: string, workspaceRef: string): Promise<OrganisationSummary> {
		this.requireAdmin(p);
		if (!(await this.orgIds(p.workspaceId)).includes(organisationId))
			throw new ProblemError('notFound', 'There is no such organisation here.');
		const user = await this.userOf(p);
		const target = await this.db.systemRead('org-add-workspace').run((tx) =>
			tx
				.selectFrom('workspaces')
				.innerJoin('members', 'members.workspace_id', 'workspaces.id')
				.select(['workspaces.id', 'members.role'])
				.where((eb) => eb.or([eb('workspaces.slug', '=', workspaceRef), eb('workspaces.id', '=', workspaceRef)]))
				.where('members.user_id', '=', user)
				.executeTakeFirst(),
		);
		if (!target || !['owner', 'admin'].includes(target.role))
			throw new ProblemError('forbidden', `You need to be an admin of '${workspaceRef}' to add it.`);
		await this.db.systemWrite('org-add').run((tx) =>
			tx
				.insertInto('organisation_workspaces')
				.values({ organisation_id: organisationId, workspace_id: target.id, added_by: user })
				.onConflict((oc) => oc.columns(['organisation_id', 'workspace_id']).doNothing())
				.execute(),
		);
		await this.db.writeAs(p).run((tx) =>
			audit(tx, p, {
				action: 'organisation.add',
				targetKind: 'organisation',
				targetId: organisationId,
				detail: { workspace: target.id },
			}),
		);
		return (await this.list(p)).find((o) => o.id === organisationId) as OrganisationSummary;
	}

	/**
	 * Put a shared asset (and the shared assets it depends on) in the organisation's library. Its owner and editors
	 * do; it must be shared in the workspace first.
	 */
	async publish(
		p: Principal,
		ref: string,
		organisationId?: string,
	): Promise<{ organisation: string; assets: string[] }> {
		if (!canBuild(p) || !p.memberId) throw new ProblemError('forbidden', 'Only builders add to the library.');
		const orgs = await this.orgIds(p.workspaceId);
		const org = organisationId ?? (orgs.length === 1 ? orgs[0] : undefined);
		if (!org || !orgs.includes(org))
			throw new ProblemError(
				'validation',
				orgs.length ? 'Say which organisation.' : 'This workspace belongs to no organisation yet.',
			);
		const { key } = parseAssetRef(ref);
		const closure = await this.closure(p.workspaceId, [key]);
		const first = closure.find((c) => `${c.kind}:${c.name}` === key);
		if (!first) throw new ProblemError('notFound', `There is no shared asset '${ref}' here. Share it first.`);
		const owners = await this.db.asMember(p).run((tx) =>
			tx
				.selectFrom('definitions')
				.select(['id', 'owner', 'editors'])
				.where(
					'id',
					'in',
					closure.map((c) => c.id),
				)
				.execute(),
		);
		const top = owners.find((o) => o.id === first.id);
		if (top?.owner?.startsWith('org:'))
			throw new ProblemError('validation', 'This came from the organisation library: its own workspace publishes it.');
		const editor =
			isAdmin(p) ||
			!top?.owner ||
			top.owner === p.memberId ||
			(top.editors as { member?: string }[]).some((e) => e.member === p.memberId);
		if (!editor) throw new ProblemError('forbidden', 'Only its owner and editors put it in the library.');
		await this.db.systemWrite('org-publish').run(async (tx) => {
			for (const c of closure)
				await tx
					.insertInto('org_assets')
					.values({
						organisation_id: org,
						workspace_id: p.workspaceId,
						definition_id: c.id,
						kind: c.kind,
						name: c.name,
						published_by: p.memberId as string,
					})
					.onConflict((oc) => oc.columns(['organisation_id', 'workspace_id', 'definition_id']).doNothing())
					.execute();
		});
		await this.db.writeAs(p).run((tx) =>
			audit(tx, p, {
				action: 'organisation.publish',
				targetKind: 'organisation',
				targetId: org,
				detail: { assets: closure.map((c) => `${c.kind}:${c.name}`) },
			}),
		);
		return { organisation: org, assets: closure.map((c) => `${c.kind}:${c.name}`) };
	}

	/**
	 * The latest published versions of some shared assets of a workspace and of everything they depend on, dependencies
	 * first.
	 */
	private async closure(workspaceId: string, keys: AssetKey[]): Promise<SourceVersion[]> {
		return this.db.systemRead('org-closure').run(async (tx) => {
			const out = new Map<string, SourceVersion>();
			const queue = [...keys];
			while (queue.length) {
				const key = queue.shift() as AssetKey;
				if (out.has(key)) continue;
				const { kind, name } = parseAssetRef(key);
				const def = await tx
					.selectFrom('definitions')
					.select(['id', 'latest', 'scope'])
					.where('workspace_id', '=', workspaceId)
					.where('kind', '=', kind)
					.where('name', '=', name)
					.where('archived_at', 'is', null)
					.executeTakeFirst();
				if (def?.scope !== 'workspace' || !def.latest) continue;
				const v = await tx
					.selectFrom('asset_versions')
					.selectAll()
					.where('workspace_id', '=', workspaceId)
					.where('definition_id', '=', def.id)
					.where('version', '=', def.latest)
					.executeTakeFirst();
				if (!v) continue;
				const change = (v.change ?? {}) as { level?: Level; items?: ChangeItem[] };
				out.set(key, {
					id: def.id,
					kind,
					name,
					version: v.version,
					body: v.body,
					level: change.level ?? 'major',
					items: change.items ?? [],
					dependencies: v.dependencies,
				});
				queue.push(...v.dependencies.map((d) => d.asset as AssetKey));
			}
			const order = sortByKind([...out.keys()] as AssetKey[]);
			return order.map((k) => out.get(k) as SourceVersion);
		});
	}

	/** Assets other workspaces of this workspace's organisations published, and what this workspace imported. */
	async library(p: Principal): Promise<OrgLibraryItem[]> {
		const orgs = await this.orgIds(p.workspaceId);
		if (!orgs.length) return [];
		return this.db.systemRead('org-library').run(async (tx) => {
			const rows = await tx
				.selectFrom('org_assets')
				.innerJoin('organisations', 'organisations.id', 'org_assets.organisation_id')
				.innerJoin('workspaces', 'workspaces.id', 'org_assets.workspace_id')
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.workspace_id', '=', 'org_assets.workspace_id')
						.onRef('definitions.id', '=', 'org_assets.definition_id'),
				)
				.select([
					'org_assets.organisation_id',
					'organisations.name as org_name',
					'org_assets.workspace_id',
					'workspaces.name as ws_name',
					'org_assets.definition_id',
					'org_assets.kind',
					'org_assets.name',
					'definitions.body',
					'definitions.latest',
					'definitions.archived_at',
				])
				.where('org_assets.organisation_id', 'in', orgs)
				.orderBy('org_assets.published_at')
				.execute();
			const imports = await tx
				.selectFrom('org_imports')
				.select(['definition_id', 'version'])
				.where('workspace_id', '=', p.workspaceId)
				.execute();
			return rows
				.filter((r) => !r.archived_at && r.latest)
				.map((r) => {
					const body = r.body as { label?: string; pluralLabel?: string };
					const imported = imports.find((i) => i.definition_id === r.definition_id);
					return {
						organisation: { id: r.organisation_id, name: r.org_name },
						workspace: { id: r.workspace_id, name: r.ws_name },
						asset: `${r.kind}:${r.name}`,
						kind: r.kind,
						name: r.name,
						label: body.pluralLabel ?? body.label ?? r.name,
						version: r.latest as string,
						...(imported ? { imported: imported.version } : {}),
						mine: r.workspace_id === p.workspaceId,
					};
				});
		});
	}

	/** Bring an asset from the organisation library into this workspace, with what it depends on. */
	async importAsset(
		p: Principal,
		a: { organisation: string; workspace: string; asset: string },
	): Promise<{ imported: string[]; impact: DependentImpact[] }> {
		if (!canBuild(p) || !p.memberId) throw new ProblemError('forbidden', 'Only builders bring assets in.');
		if (a.workspace === p.workspaceId) throw new ProblemError('validation', 'This workspace owns it already.');
		const orgs = await this.orgIds(p.workspaceId);
		if (!orgs.includes(a.organisation)) throw new ProblemError('notFound', 'There is no such organisation here.');
		const listed = await this.db
			.systemRead('org-import-check')
			.run((tx) =>
				tx
					.selectFrom('org_assets')
					.select('definition_id')
					.where('organisation_id', '=', a.organisation)
					.where('workspace_id', '=', a.workspace)
					.execute(),
			);
		const { key } = parseAssetRef(a.asset);
		const items = await this.closure(a.workspace, [key]);
		const allowed = new Set(listed.map((l) => l.definition_id));
		if (!items.some((i) => `${i.kind}:${i.name}` === key && allowed.has(i.id)))
			throw new ProblemError('notFound', `'${a.asset}' isn't in the organisation's library.`);
		return this.bringIn(p, a.organisation, a.workspace, items);
	}

	private async bringIn(
		p: Principal,
		organisation: string,
		source: string,
		items: SourceVersion[],
	): Promise<{ imported: string[]; impact: DependentImpact[] }> {
		const impact = await this.versions.applyExternalVersions(p, `org:${source}`, items);
		await this.db.systemWrite('org-imported').run(async (tx) => {
			for (const i of items)
				await tx
					.insertInto('org_imports')
					.values({
						workspace_id: p.workspaceId,
						definition_id: i.id,
						organisation_id: organisation,
						source_workspace_id: source,
						kind: i.kind,
						name: i.name,
						version: i.version,
					})
					.onConflict((oc) =>
						oc.columns(['workspace_id', 'definition_id']).doUpdateSet({ version: i.version, imported_at: new Date() }),
					)
					.execute();
		});
		await this.db.writeAs(p).run((tx) =>
			audit(tx, p, {
				action: 'organisation.import',
				targetKind: 'organisation',
				targetId: organisation,
				detail: { from: source, assets: items.map((i) => `${i.kind}:${i.name}@${i.version}`) },
			}),
		);
		return { imported: items.map((i) => `${i.kind}:${i.name}`), impact };
	}

	/**
	 * New versions in the library from one workspace: every workspace that imported its assets gets what is newer than
	 * what it has (and any new dependency), one workspace at a time. Reads current state, so it can run any number of
	 * times.
	 */
	private async propagate(sourceWorkspace: string): Promise<void> {
		const stale = await this.db.systemRead('org-consumers').run((tx) =>
			tx
				.selectFrom('org_imports')
				.innerJoin('organisation_workspaces', (j) =>
					j
						.onRef('organisation_workspaces.organisation_id', '=', 'org_imports.organisation_id')
						.onRef('organisation_workspaces.workspace_id', '=', 'org_imports.workspace_id'),
				)
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.id', '=', 'org_imports.definition_id')
						.onRef('definitions.workspace_id', '=', 'org_imports.source_workspace_id'),
				)
				.select([
					'org_imports.workspace_id',
					'org_imports.organisation_id',
					'org_imports.kind',
					'org_imports.name',
					'org_imports.version',
					'definitions.latest',
				])
				.where('org_imports.source_workspace_id', '=', sourceWorkspace)
				.execute(),
		);
		const byConsumer = new Map<string, { organisation: string; keys: AssetKey[] }>();
		for (const r of stale) {
			if (!r.latest || r.latest === r.version) continue;
			const c = byConsumer.get(r.workspace_id) ?? { organisation: r.organisation_id, keys: [] };
			c.keys.push(`${r.kind}:${r.name}` as AssetKey);
			byConsumer.set(r.workspace_id, c);
		}
		for (const [consumer, c] of byConsumer) {
			const items = await this.closure(sourceWorkspace, c.keys);
			// New dependencies join the library with it.
			await this.db.systemWrite('org-new-deps').run(async (tx) => {
				for (const i of items)
					await tx
						.insertInto('org_assets')
						.values({
							organisation_id: c.organisation,
							workspace_id: sourceWorkspace,
							definition_id: i.id,
							kind: i.kind,
							name: i.name,
							published_by: 'system',
						})
						.onConflict((oc) => oc.columns(['organisation_id', 'workspace_id', 'definition_id']).doNothing())
						.execute();
			});
			const p: Principal = {
				workspaceId: consumer,
				environment: 'production',
				workspaceRole: 'admin',
				appRoles: [],
				actor: 'automation',
				displayName: 'Organisation library',
			};
			try {
				await this.bringIn(p, c.organisation, sourceWorkspace, items);
			} catch (e) {
				console.error(`Organisation library: ${c.keys.join(', ')} into ${consumer}`, e);
			}
		}
	}
}
