/**
 * A workspace's definitions, loaded once per request, with conversion between stored (field ids) and authored
 * (field names) form (§5.2). Phase 1 serves the draft; Phase 2 swaps this for the version lock.
 */
import type { Tx } from '@sharablework/database';
import {
	type AppDef,
	type ComponentDef,
	type ConnectorDef,
	DEFAULT_POLICY_PACK,
	type DefinitionContext,
	type DefinitionKind,
	type FunctionDef,
	idToName,
	mapQueryFields,
	mapRecordTypeFields,
	mapViewFields,
	nameToId,
	type PageDef,
	type PipelineDef,
	type PolicySet,
	ProblemError,
	policiesOf,
	type QueryDef,
	type RecordTypeDef,
	type TableDef,
	type ViewDef,
} from '@sharablework/metadata';
import { evaluateForGuests } from './governance.ts';
import { peopleOf, setPeople } from './records/access.ts';

export interface StoredDefinition {
	id: string;
	kind: DefinitionKind;
	name: string;
	body: Record<string, unknown>;
	revision: number;
	updatedAt: Date;
	updatedBy: string;
	/** 'workspace' for shared assets, an app id for app-local ones, null when not yet in an app (§8.7). */
	scope?: string | null;
	owner?: string | null;
	editors?: unknown[];
	latest?: string | null;
	/** For definitions served from a published version: the asset version they came from. */
	version?: string;
}

/** The key a definition is stored and addressed under: apps by slug, everything else by name. */
export function definitionKey(kind: DefinitionKind, def: { name?: unknown; slug?: unknown }): string {
	return String(kind === 'app' ? def.slug : def.name);
}

export class Snapshot implements DefinitionContext {
	readonly tables = new Map<string, TableDef>();
	/** Stored form (field ids). */
	readonly storedRecordTypes = new Map<string, RecordTypeDef>();
	readonly storedViews = new Map<string, ViewDef>();
	readonly storedQueries = new Map<string, QueryDef>();
	readonly pages = new Map<string, PageDef>();
	readonly functions = new Map<string, FunctionDef>();
	readonly pipelines = new Map<string, PipelineDef>();
	readonly components = new Map<string, ComponentDef>();
	readonly connectors = new Map<string, ConnectorDef>();
	readonly apps = new Map<string, AppDef>();
	readonly meta = new Map<string, StoredDefinition>();
	/**
	 * The workspace's data rules (§12.3). They are workspace settings, not versioned: a live version runs under the
	 * rules in force now. Loaders that serve records attach them with `withPolicies`.
	 */
	policies: PolicySet = DEFAULT_POLICY_PACK;
	private authoredCache = new Map<string, unknown>();

	constructor(rows: StoredDefinition[]) {
		for (const r of rows) {
			this.meta.set(`${r.kind}:${r.name}`, r);
			const body = r.body as never;
			if (r.kind === 'table') this.tables.set(r.name, body);
			else if (r.kind === 'recordType') this.storedRecordTypes.set(r.name, body);
			else if (r.kind === 'view') this.storedViews.set(r.name, body);
			else if (r.kind === 'query') this.storedQueries.set(r.name, body);
			else if (r.kind === 'page') this.pages.set(r.name, body);
			else if (r.kind === 'function') this.functions.set(r.name, body);
			else if (r.kind === 'pipeline') this.pipelines.set(r.name, body);
			else if (r.kind === 'component') this.components.set(r.name, body);
			else if (r.kind === 'connector') this.connectors.set(r.name, body);
			else if (r.kind === 'app') this.apps.set(r.name, body);
		}
	}

	/**
	 * Attach the workspace's data rules (§12.3), and bring classifications up to date: like the rules, they are
	 * workspace settings that apply live (§8.12), so a version pinned to an older table still uses today's.
	 */
	async withPolicies(tx: Tx, workspaceId: string): Promise<Snapshot> {
		const row = await tx.selectFrom('workspaces').select('settings').where('id', '=', workspaceId).executeTakeFirst();
		const current = await tx
			.selectFrom('definitions')
			.select(['id', 'kind', 'body'])
			.where('kind', 'in', ['table', 'app'])
			.where('archived_at', 'is', null)
			.execute();
		const byTable = new Map(
			current
				.filter((r) => r.kind === 'table')
				.map((r) => {
					const t = r.body as unknown as TableDef;
					return [t.id, new Map(t.fields.map((f) => [f.id, f.classification]))];
				}),
		);
		const byApp = new Map(
			current
				.filter((r) => r.kind === 'app')
				.map((r) => {
					const a = r.body as unknown as AppDef;
					return [a.id, { owner: a.owner, editors: a.editors }];
				}),
		);
		// A copy: snapshots of published versions are cached and shared between requests.
		const next = new Snapshot(
			[...this.meta.values()].map((m) => {
				if (m.kind === 'table') {
					const table = m.body as unknown as TableDef;
					const now = byTable.get(table.id);
					if (!now) return m;
					const fields = table.fields.map((f) => ({ ...f, classification: now.get(f.id) ?? f.classification }));
					return { ...m, body: { ...table, fields } as unknown as StoredDefinition['body'] };
				}
				if (m.kind === 'app') {
					const app = m.body as unknown as AppDef;
					const now = byApp.get(app.id);
					if (!now) return m;
					return {
						...m,
						body: { ...app, owner: now.owner, editors: now.editors } as unknown as StoredDefinition['body'],
						owner: now.owner,
						editors: now.editors as unknown[],
					};
				}
				return m;
			}),
		);
		next.policies = policiesOf(row?.settings);
		// Access lists (§11.6.2) stay with their apps; the cap is the data's, under the rules just attached.
		for (const [key, app] of next.apps) {
			const was = this.apps.get(key);
			const people = was && peopleOf(was);
			if (people) setPeople(app, people.entries, () => evaluateForGuests(next, app).maxAllowed);
		}
		return next;
	}

	static async load(tx: Tx): Promise<Snapshot> {
		const rows = await tx
			.selectFrom('definitions')
			.select([
				'id',
				'kind',
				'name',
				'body',
				'revision',
				'updated_at',
				'updated_by',
				'scope',
				'owner',
				'editors',
				'latest',
			])
			.where('archived_at', 'is', null)
			.execute();
		return new Snapshot(
			rows.map((r) => ({
				id: r.id,
				kind: r.kind as DefinitionKind,
				name: r.name,
				body: r.body,
				revision: r.revision,
				updatedAt: new Date(r.updated_at),
				updatedBy: r.updated_by,
				scope: r.scope,
				owner: r.owner,
				editors: r.editors as unknown[],
				latest: r.latest,
			})),
		);
	}

	// DefinitionContext (authored form) -------------------------------------------------------

	table(name: string): TableDef | undefined {
		return this.tables.get(name);
	}

	recordType(name: string): RecordTypeDef | undefined {
		const key = `rt:${name}`;
		if (this.authoredCache.has(key)) return this.authoredCache.get(key) as RecordTypeDef;
		const stored = this.storedRecordTypes.get(name);
		if (!stored) return undefined;
		const table = this.tables.get(stored.table);
		const out = table ? mapRecordTypeFields(stored, idToName(table)) : stored;
		this.authoredCache.set(key, out);
		return out;
	}

	view(name: string): ViewDef | undefined {
		const key = `vw:${name}`;
		if (this.authoredCache.has(key)) return this.authoredCache.get(key) as ViewDef;
		const stored = this.storedViews.get(name);
		if (!stored) return undefined;
		const table = this.tableOfRecordType(stored.recordType);
		const out = table ? mapViewFields(stored, idToName(table), (rt) => this.fieldMap(rt, 'toName')) : stored;
		this.authoredCache.set(key, out);
		return out;
	}

	query(name: string): QueryDef | undefined {
		const stored = this.storedQueries.get(name);
		if (!stored) return undefined;
		const table = this.tableOfRecordType(stored.recordType);
		return table ? mapQueryFields(stored, idToName(table)) : stored;
	}

	page(name: string): PageDef | undefined {
		return this.pages.get(name);
	}

	tableNames(): string[] {
		return [...this.tables.keys()];
	}

	// Helpers ---------------------------------------------------------------------------------

	tableOfRecordType(rtName: string): TableDef | undefined {
		const rt = this.storedRecordTypes.get(rtName);
		return rt ? this.tables.get(rt.table) : undefined;
	}

	fieldMap(rtName: string, dir: 'toId' | 'toName'): (ref: string) => string {
		const table = this.tableOfRecordType(rtName);
		if (!table) return (x) => x;
		return dir === 'toId' ? nameToId(table) : idToName(table);
	}

	/** Authored definition of any kind, or undefined. */
	authored(kind: DefinitionKind, name: string): unknown {
		switch (kind) {
			case 'table':
				return this.table(name);
			case 'recordType':
				return this.recordType(name);
			case 'view':
				return this.view(name);
			case 'query':
				return this.query(name);
			case 'page':
				return this.page(name);
			case 'function':
				return this.functions.get(name);
			case 'pipeline':
				return this.pipelines.get(name);
			case 'component':
				return this.components.get(name);
			case 'connector':
				return this.connectors.get(name);
			case 'app':
				return this.apps.get(name);
		}
	}

	/** Convert an authored definition to stored form, against this snapshot's tables. */
	toStored(kind: DefinitionKind, def: unknown): unknown {
		if (kind === 'recordType') {
			const rt = def as RecordTypeDef;
			const table = this.tables.get(rt.table);
			return table ? mapRecordTypeFields(rt, nameToId(table)) : rt;
		}
		if (kind === 'view') {
			const v = def as ViewDef;
			const table = this.tableForAuthoredRecordType(v.recordType);
			return table ? mapViewFields(v, nameToId(table), (rt) => this.fieldMap(rt, 'toId')) : v;
		}
		if (kind === 'query') {
			const q = def as QueryDef;
			const table = this.tableForAuthoredRecordType(q.recordType);
			return table ? mapQueryFields(q, nameToId(table)) : q;
		}
		return def;
	}

	private tableForAuthoredRecordType(name: string): TableDef | undefined {
		return this.tableOfRecordType(name);
	}

	/** Replace or add a definition in this snapshot (authored input), for validating a pending write. */
	withPending(kind: DefinitionKind, def: { name: string; slug?: string }): Snapshot {
		const key = definitionKey(kind, def);
		const rows = [...this.meta.values()].filter((m) => !(m.kind === kind && m.name === key));
		const next = new Snapshot(rows);
		const stored = this.toStored(kind, def) as Record<string, unknown>;
		next.meta.set(`${kind}:${key}`, {
			id: String((def as { id?: string }).id ?? ''),
			kind,
			name: key,
			body: stored,
			revision: 0,
			updatedAt: new Date(),
			updatedBy: '',
		});
		if (kind === 'table') next.tables.set(key, def as TableDef);
		else if (kind === 'recordType') next.storedRecordTypes.set(key, stored as never);
		else if (kind === 'view') next.storedViews.set(key, stored as never);
		else if (kind === 'query') next.storedQueries.set(key, stored as never);
		else if (kind === 'page') next.pages.set(key, def as PageDef);
		else if (kind === 'function') next.functions.set(key, def as FunctionDef);
		else if (kind === 'pipeline') next.pipelines.set(key, def as PipelineDef);
		else if (kind === 'component') next.components.set(key, def as ComponentDef);
		else if (kind === 'connector') next.connectors.set(key, def as ConnectorDef);
		else if (kind === 'app') next.apps.set(key, def as AppDef);
		return next;
	}

	requireTable(name: string): TableDef {
		const t = this.table(name);
		if (!t) throw new ProblemError('notFound', `There is no table '${name}'.`);
		return t;
	}

	requireRecordType(name: string): RecordTypeDef {
		const rt = this.recordType(name);
		if (!rt) throw new ProblemError('notFound', `There is no data type '${name}'.`);
		return rt;
	}

	requireApp(nameOrSlug: string): AppDef {
		const app =
			this.apps.get(nameOrSlug) ?? [...this.apps.values()].find((a) => a.slug === nameOrSlug || a.id === nameOrSlug);
		if (!app) throw new ProblemError('notFound', `There is no app '${nameOrSlug}'.`);
		return app;
	}
}
