/**
 * The control plane's definitions service. Phase 1 edits definitions directly (the draft); Phase 2 adds versions.
 *
 * - Writes take authored definitions (field names), validate them against the workspace, and store field ids (§5.2).
 * - PUT changes only the keys sent (§14.1). Table fields may be sent short-hand: new fields get ids, capabilities
 *   and classification filled in.
 * - Changing a field's type or formula gives it a new id (§8.12); renaming keeps the id and rewrites formulas.
 * - Creating a table creates its default record type; creating a record type scaffolds its views (§6, §7.1).
 * - Every write appends a change-log entry with an RFC 6902 patch and its origin (§8.3).
 */
import type { Db, Tx } from '@sharablework/database';
import { renameIdentifiers } from '@sharablework/expressions';
import {
	type AppDef,
	type ComponentDef,
	canBuild,
	DEFINITION_KINDS,
	type DefinitionKind,
	DefinitionSchemas,
	defaultAudienceForEmail,
	defaultRecordType,
	emptyApp,
	type FieldDef,
	type FieldInput,
	type FunctionDef,
	isAdmin,
	makeField,
	newId,
	type Origin,
	type PageDef,
	type PipelineDef,
	type Principal,
	ProblemError,
	principalRef,
	type RecordTypeDef,
	scaffoldViews,
	type TableDef,
	type ViewDef,
	validateApp,
	validateComponent,
	validateConnector,
	validateFunction,
	validatePage,
	validatePipeline,
	validateQuery,
	validateRecordType,
	validateTable,
	validateView,
	validationProblem,
} from '@sharablework/metadata';
import jsonPatch, { type Operation } from 'fast-json-patch';
import { audit } from './audit.ts';
import { parseAssetRef } from './graph.ts';
import { appRecordTypes, isAppBuilder } from './records/access.ts';
import { type Conversion, convertReplacedFields } from './records/convert.ts';
import { recalculate } from './records/recalculate.ts';
import { definitionKey, Snapshot, type StoredDefinition } from './snapshot.ts';

export interface WriteOptions {
	origin?: Origin;
	/** Optimistic concurrency (§8.3): reject when the stored revision differs. */
	expectedRevision?: number;
	host?: string;
	model?: string;
	/** Plain-language summary for the change log; generated when absent. */
	summary?: string;
	/** The Studio assistant conversation making the change, so its changes can be listed and undone. */
	conversation?: string;
}

/** One change as the undo list shows it. */
export interface ChangeItem {
	id: string;
	at: string;
	kind: DefinitionKind;
	name: string;
	summary: string;
	undone: boolean;
	/** Why it can't be undone now, in plain words; absent when it can. */
	blocked?: string;
}

export interface DefinitionEnvelope<T = unknown> {
	kind: DefinitionKind;
	name: string;
	definition: T;
	revision: number;
	updatedAt: string;
	access: 'rw' | 'read';
	scope?: string | null;
	shared?: boolean;
	ownerApp?: { slug: string; name: string };
	usedBy?: { slug: string; name: string }[];
}

export interface PutResult<T = unknown> extends DefinitionEnvelope<T> {
	created: boolean;
	/** Fields whose type changed: how their values converted. */
	conversions?: Conversion[];
	/** Definitions created alongside, e.g. the default record type and views of a new table. */
	alsoCreated: { kind: DefinitionKind; name: string }[];
}

const ID_PREFIX: Record<DefinitionKind, 'tbl' | 'rt' | 'vw' | 'qry' | 'pg' | 'fn' | 'pl' | 'cmp' | 'cnr' | 'app'> = {
	connector: 'cnr',
	component: 'cmp',
	pipeline: 'pl',
	table: 'tbl',
	recordType: 'rt',
	view: 'vw',
	query: 'qry',
	page: 'pg',
	function: 'fn',
	app: 'app',
};

export const KIND_WORDS: Record<DefinitionKind, string> = {
	connector: 'connector',
	component: 'display',
	pipeline: 'data flow',
	table: 'table',
	recordType: 'data type',
	view: 'view',
	query: 'summary',
	page: 'page',
	function: 'automation',
	app: 'app',
};

/** Who may change a shared asset (§8.7, D18): its owner, its editors and workspace admins. */
export function canEditAsset(
	p: Principal,
	m: { scope?: string | null; owner?: string | null; editors?: unknown[] },
): boolean {
	// An asset imported from the organisation library is changed in the workspace that owns it, by anyone here.
	if (m.owner?.startsWith('org:')) return false;
	if (m.scope !== 'workspace' || isAdmin(p)) return true;
	if (!canBuild(p) || !p.memberId) return false;
	if (!m.owner || m.owner === p.memberId) return true;
	return (m.editors ?? []).some((e) => (e as { member?: string }).member === p.memberId);
}

/** The refusal for someone who uses a shared asset but may not change it, with what they can do instead. */
export function notAssetEditor(kind: DefinitionKind, name: string, owner?: string | null): ProblemError {
	if (owner?.startsWith('org:'))
		return new ProblemError(
			'forbidden',
			`The ${KIND_WORDS[kind]} '${name}' comes from your organisation's library: it is changed in the workspace that owns it, and new versions arrive here. Make your own copy to change it here.`,
			undefined,
			{ nextTool: 'fork_asset' },
		);
	return new ProblemError(
		'forbidden',
		`The shared ${KIND_WORDS[kind]} '${name}' belongs to someone else. Make your own copy of it, or suggest a change to its owner.`,
		undefined,
		{ nextTool: 'fork_asset or request_change' },
	);
}

export function assertKind(kind: string): DefinitionKind {
	if (!(DEFINITION_KINDS as readonly string[]).includes(kind))
		throw new ProblemError('notFound', `Unknown definition kind '${kind}'.`);
	return kind as DefinitionKind;
}

export class DefinitionsService {
	/** Told after a definition is saved, so caches of what definitions say can be dropped. Set by core. */
	onChange?: (workspaceId: string, kind: DefinitionKind) => void;

	constructor(private readonly db: Db) {}

	async snapshot(p: Principal): Promise<Snapshot> {
		return this.db.asMember(p).run((tx) => Snapshot.load(tx));
	}

	private ownershipOf(
		snap: Snapshot,
		kind: DefinitionKind,
		m: StoredDefinition,
	): Pick<DefinitionEnvelope, 'scope' | 'shared' | 'ownerApp' | 'usedBy'> {
		if (kind === 'app' || kind === 'connector') return {};
		const key = `${kind}:${m.name}`;
		const apps = [...snap.apps.values()];
		if (kind === 'table') {
			const rtMeta = snap.meta.get(`recordType:${m.name}`);
			const shared = m.scope === 'workspace' || rtMeta?.scope === 'workspace';
			const scope = shared ? 'workspace' : (m.scope ?? rtMeta?.scope ?? null);
			const ownerAppDef = shared
				? undefined
				: ((scope ? apps.find((a) => a.id === scope) : undefined) ??
					apps.find(
						(a) =>
							a.assets.includes(key) ||
							a.assets.includes(`recordType:${m.name}`) ||
							a.assets.includes(m.name) ||
							[...appRecordTypes(a)].some((rtName) => snap.recordType(rtName)?.table === m.name),
					));
			const usedBy = apps
				.filter(
					(a) =>
						a.assets.includes(key) ||
						a.assets.includes(`recordType:${m.name}`) ||
						a.assets.includes(m.name) ||
						a.uses.some((u) => u.asset === key || u.asset === `recordType:${m.name}` || u.asset === m.name) ||
						[...appRecordTypes(a)].some((rtName) => snap.recordType(rtName)?.table === m.name),
				)
				.map((a) => ({ slug: a.slug, name: a.name }));
			return {
				scope,
				shared,
				...(ownerAppDef ? { ownerApp: { slug: ownerAppDef.slug, name: ownerAppDef.name } } : {}),
				usedBy,
			};
		}
		const shared = m.scope === 'workspace';
		const scope = m.scope ?? null;
		const ownerAppDef = shared
			? undefined
			: ((scope ? apps.find((a) => a.id === scope) : undefined) ??
				apps.find((a) => a.assets.includes(key) || (kind === 'recordType' && a.assets.includes(m.name))));
		const usedBy = apps
			.filter(
				(a) =>
					a.assets.includes(key) ||
					(kind === 'recordType' && a.assets.includes(m.name)) ||
					a.uses.some((u) => u.asset === key || (kind === 'recordType' && u.asset === m.name)),
			)
			.map((a) => ({ slug: a.slug, name: a.name }));
		return {
			scope,
			shared,
			...(ownerAppDef ? { ownerApp: { slug: ownerAppDef.slug, name: ownerAppDef.name } } : {}),
			usedBy,
		};
	}

	async list(p: Principal, kind: DefinitionKind): Promise<DefinitionEnvelope[]> {
		const snap = await this.snapshot(p);
		const access = canBuild(p) ? 'rw' : 'read';
		return [...snap.meta.values()]
			.filter((m) => m.kind === kind)
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((m) => ({
				kind,
				name: m.name,
				definition: snap.authored(kind, m.name),
				revision: m.revision,
				updatedAt: m.updatedAt.toISOString(),
				access,
				...this.ownershipOf(snap, kind, m),
			}));
	}

	async get(p: Principal, kind: DefinitionKind, name: string): Promise<DefinitionEnvelope> {
		const snap = await this.snapshot(p);
		const m = snap.meta.get(`${kind}:${name}`);
		if (!m) throw new ProblemError('notFound', `There is no ${KIND_WORDS[kind]} '${name}'.`);
		return {
			kind,
			name,
			definition: snap.authored(kind, name),
			revision: m.revision,
			updatedAt: m.updatedAt.toISOString(),
			access: canBuild(p) ? 'rw' : 'read',
			...this.ownershipOf(snap, kind, m),
		};
	}

	/** Attach an unshared asset (e.g. a newly created table's default data type) to an app's `assets`. */
	async attachToApp(
		p: Principal,
		appRef: string,
		assetRef: string,
		opts: WriteOptions = {},
	): Promise<{ app: string; asset: string }> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can change apps.');
		const { key, kind, name } = parseAssetRef(assetRef);
		const snap = await this.snapshot(p);
		const app = snap.requireApp(appRef);
		if (!isAppBuilder(p, app)) {
			throw new ProblemError('forbidden', 'Only the owner and editors of this app can change it.');
		}
		const m = snap.meta.get(key);
		if (!m) throw new ProblemError('notFound', `There is no ${KIND_WORDS[kind]} '${name}'.`);
		if (m.scope === 'workspace') {
			throw new ProblemError('validation', `'${name}' is shared in the Library. Add it via uses instead.`);
		}
		if (m.scope && m.scope !== app.id) {
			throw new ProblemError('validation', `'${name}' belongs to another app. Share it first, then use it here.`);
		}
		const already =
			app.assets.some((a) => parseAssetRef(a).key === key) || app.uses.some((u) => parseAssetRef(u.asset).key === key);
		if (!already) {
			await this.put(
				p,
				'app',
				app.slug,
				{ assets: [...app.assets, key] },
				{ ...opts, summary: opts.summary ?? `Added ${KIND_WORDS[kind]} ${name} to ${app.name}` },
			);
		}
		return { app: app.slug, asset: key };
	}

	/** Upsert by name. `input` holds the keys to change; for a new definition, everything not sent gets a default. */
	async put(
		p: Principal,
		kind: DefinitionKind,
		name: string,
		input: Record<string, unknown>,
		opts: WriteOptions = {},
	): Promise<PutResult> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can change apps.');
		let replaced: { previous: TableDef; table: TableDef } | undefined;
		const out = await this.db.writeAs(p).run(async (tx) => {
			const snap = await Snapshot.load(tx);
			const existingMeta = snap.meta.get(`${kind}:${name}`);
			if (existingMeta && !canEditAsset(p, existingMeta)) throw notAssetEditor(kind, name, existingMeta.owner);
			if (existingMeta && opts.expectedRevision !== undefined && opts.expectedRevision !== existingMeta.revision) {
				throw new ProblemError(
					'conflict',
					`Someone else changed this ${KIND_WORDS[kind]}. Reload to see their change.`,
					undefined,
					{
						errors: [
							{
								path: 'revision',
								code: 'conflict',
								message: `Expected revision ${opts.expectedRevision}, found ${existingMeta.revision}.`,
							},
						],
					},
				);
			}
			const previous = snap.authored(kind, name) as Record<string, unknown> | undefined;
			const { definition, renames } = this.merge(kind, name, previous, input, snap, p);
			// `null` for a top-level key removes that setting (e.g. a list's filter): merging alone can't clear it.
			for (const [k, v] of Object.entries(input)) if (v === null) delete definition[k];
			const result = await this.write(tx, p, snap, kind, definition, previous, opts, existingMeta?.revision);
			const alsoCreated: PutResult['alsoCreated'] = [];
			let next = snap.withPending(kind, definition as { name: string });
			if (kind === 'table' && renames.size) await this.applyRenames(tx, p, next, definition as TableDef, renames, opts);
			if (kind === 'table' && previous)
				replaced = { previous: previous as unknown as TableDef, table: definition as TableDef };
			if (kind === 'table' && previous)
				next = await this.followReplacedFields(
					tx,
					p,
					snap,
					next,
					previous as unknown as TableDef,
					definition as TableDef,
					opts,
				);
			if (kind === 'table' && previous && formulasChanged(previous as unknown as TableDef, definition as TableDef))
				await recalculate(tx, definition as TableDef, (p as Principal & { timeZone?: string }).timeZone ?? 'UTC');
			if (kind === 'table' && !previous) {
				const rt = defaultRecordType(definition as TableDef);
				if (!next.storedRecordTypes.has(rt.name)) {
					await this.write(tx, p, next, 'recordType', rt, undefined, {
						...opts,
						origin: 'system',
						summary: `Added data type ${rt.pluralLabel}`,
					});
					next = next.withPending('recordType', rt);
					alsoCreated.push({ kind: 'recordType', name: rt.name });
					next = await this.scaffold(tx, p, next, rt, definition as TableDef, alsoCreated, opts);
				}
			}
			if (kind === 'recordType' && !previous) {
				const rt = definition as RecordTypeDef;
				next = await this.scaffold(tx, p, next, rt, next.requireTable(rt.table), alsoCreated, opts);
			}
			return { ...result, created: !previous, alsoCreated };
		});
		this.onChange?.(p.workspaceId, kind);
		// A field whose type changed gets its values from the old one, in every environment (§8.12).
		if (replaced) {
			const r = replaced;
			const conversions = await this.db
				.systemWrite('convert-fields')
				.run((tx) =>
					convertReplacedFields(
						tx,
						p.workspaceId,
						r.previous,
						r.table,
						(p as Principal & { timeZone?: string }).timeZone ?? 'UTC',
					),
				);
			if (conversions.length) return { ...out, conversions };
		}
		return out;
	}

	async archive(p: Principal, kind: DefinitionKind, name: string, opts: WriteOptions = {}): Promise<void> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can change apps.');
		await this.db.writeAs(p).run(async (tx) => {
			const snap = await Snapshot.load(tx);
			const m = snap.meta.get(`${kind}:${name}`);
			if (!m) throw new ProblemError('notFound', `There is no ${KIND_WORDS[kind]} '${name}'.`);
			if (m.scope === 'workspace')
				throw new ProblemError(
					'validation',
					`'${name}' is shared, so other apps may rely on it: deprecate it instead. Apps using it keep working.`,
					undefined,
					{ nextTool: 'deprecate_asset' },
				);
			const users = this.dependents(snap, kind, name);
			if (users.length) {
				throw validationProblem(
					users.map((u) => ({
						path: `${u.kind}:${u.name}`,
						code: 'in_use',
						message: `${u.name} uses this ${KIND_WORDS[kind]}.`,
					})),
					`This ${KIND_WORDS[kind]} is still used. Remove those first.`,
				);
			}
			await tx
				.updateTable('definitions')
				.set({ archived_at: new Date(), updated_by: principalRef(p) })
				.where('id', '=', m.id)
				.execute();
			await this.logChange(tx, p, {
				id: m.id,
				kind,
				name,
				revision: m.revision,
				before: snap.authored(kind, name),
				patch: [{ op: 'remove', path: '' }],
				summary: `Removed ${KIND_WORDS[kind]} ${name}`,
				opts,
			});
		});
		this.onChange?.(p.workspaceId, kind);
	}

	/** The changes one Studio assistant conversation made, newest first, with whether each can be undone now. */
	async conversationChanges(p: Principal, conversation: string): Promise<ChangeItem[]> {
		return this.db.asMember(p).run(async (tx) => {
			const rows = await tx
				.selectFrom('definition_changes')
				.selectAll()
				.where('conversation', '=', conversation)
				.orderBy('at', 'desc')
				.orderBy('id', 'desc')
				.limit(500)
				.execute();
			const snap = await Snapshot.load(tx);
			return rows.map((r) => ({
				id: r.id,
				at: new Date(r.at).toISOString(),
				kind: r.kind as DefinitionKind,
				name: r.name,
				summary: r.summary,
				undone: Boolean(r.undone_at),
				...(r.undone_at ? {} : { blocked: undoBlocked(snap, r) }),
			}));
		});
	}

	/**
	 * Undo one change: put the definition back as it was before it. Only while the definition is still as the change
	 * left it, so undoing never throws away a later change (undo those first, newest first).
	 */
	async undo(p: Principal, changeId: string, opts: WriteOptions = {}): Promise<void> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can change apps.');
		const { row, snap } = await this.db.asMember(p).run(async (tx) => ({
			row: await tx.selectFrom('definition_changes').selectAll().where('id', '=', changeId).executeTakeFirst(),
			snap: await Snapshot.load(tx),
		}));
		if (!row) throw new ProblemError('notFound', 'There is no such change.');
		if (row.undone_at) throw new ProblemError('conflict', 'That change is already undone.');
		const blocked = undoBlocked(snap, row);
		if (blocked) throw new ProblemError('conflict', blocked);
		const kind = row.kind as DefinitionKind;
		const meta = snap.meta.get(`${kind}:${row.name}`);
		const summary = `Undid: ${row.summary}`;
		const write: WriteOptions = { ...opts, summary, expectedRevision: meta?.revision };
		if (isRemoval(row.patch)) {
			// It was removed: bring the same definition back.
			await this.db.writeAs(p).run(async (tx) => {
				await tx
					.updateTable('definitions')
					.set({ archived_at: null, updated_by: principalRef(p) })
					.where('id', '=', row.definition_id)
					.execute();
				await this.logChange(tx, p, {
					id: row.definition_id,
					kind,
					name: row.name,
					revision: row.revision,
					patch: [],
					summary,
					opts,
				});
			});
			this.onChange?.(p.workspaceId, kind);
		} else if (!row.before) {
			// It was created: remove it again.
			await this.archive(p, kind, row.name, write);
		} else {
			const current = (snap.authored(kind, row.name) ?? {}) as Record<string, unknown>;
			const before = row.before as Record<string, unknown>;
			// Settings the change added are cleared, so the definition is exactly as it was.
			const input: Record<string, unknown> = { ...before };
			for (const k of Object.keys(current)) if (!(k in before)) input[k] = null;
			await this.put(p, kind, row.name, input, write);
		}
		await this.db
			.writeAs(p)
			.run((tx) =>
				tx.updateTable('definition_changes').set({ undone_at: new Date() }).where('id', '=', row.id).execute(),
			);
	}

	/** The change log for one definition, newest first. */
	async history(p: Principal, kind: DefinitionKind, name: string): Promise<unknown[]> {
		return this.db.asMember(p).run(async (tx) => {
			const rows = await tx
				.selectFrom('definition_changes')
				.selectAll()
				.where('kind', '=', kind)
				.where('name', '=', name)
				.orderBy('at', 'desc')
				.limit(200)
				.execute();
			return rows.map((r) => ({
				id: r.id,
				at: new Date(r.at).toISOString(),
				principal: r.principal,
				origin: r.origin,
				host: r.host,
				model: r.model,
				summary: r.summary,
				patch: r.patch,
				revision: r.revision,
			}));
		});
	}

	// --------------------------------------------------------------------------------------------

	private dependents(snap: Snapshot, kind: DefinitionKind, name: string): { kind: DefinitionKind; name: string }[] {
		const out: { kind: DefinitionKind; name: string }[] = [];
		if (kind === 'table') {
			for (const [n, rt] of snap.storedRecordTypes) if (rt.table === name) out.push({ kind: 'recordType', name: n });
			for (const [n, t] of snap.tables) {
				if (n !== name && t.fields.some((f) => f.reference?.targets.includes(name)))
					out.push({ kind: 'table', name: n });
			}
			for (const [n, pl] of snap.pipelines) {
				if (pl.output === name || pl.sources.some((s) => s.table === name)) out.push({ kind: 'pipeline', name: n });
			}
		}
		if (kind === 'function') {
			for (const [n, pl] of snap.pipelines) {
				if (pl.steps.some((st) => st.step === 'function' && st.function === name))
					out.push({ kind: 'pipeline', name: n });
			}
		}
		if (kind === 'recordType') {
			for (const [n, v] of snap.storedViews) if (v.recordType === name) out.push({ kind: 'view', name: n });
			for (const [n, q] of snap.storedQueries) if (q.recordType === name) out.push({ kind: 'query', name: n });
		}
		if (kind === 'view') {
			for (const [n, a] of snap.apps)
				if (JSON.stringify(a.navigation).includes(`"view":"${name}"`)) out.push({ kind: 'app', name: n });
		}
		if (kind === 'connector') {
			const slug = name.replace(/_/g, '-');
			for (const [n, t] of snap.tables) {
				if (t.fields.some((f) => f.source?.connector === slug)) out.push({ kind: 'table', name: n });
			}
		}
		return out;
	}

	private async scaffold(
		tx: Tx,
		p: Principal,
		snap: Snapshot,
		rt: RecordTypeDef,
		table: TableDef,
		alsoCreated: PutResult['alsoCreated'],
		opts: WriteOptions,
	): Promise<Snapshot> {
		let next = snap;
		const { list, detail, form } = scaffoldViews(rt, table);
		// Form and detail first: the list view links to them.
		for (const v of [form, detail, list]) {
			if (next.storedViews.has(v.name)) continue;
			await this.write(tx, p, next, 'view', v, undefined, {
				...opts,
				origin: 'system',
				summary: `Added ${v.kind} view for ${rt.pluralLabel}`,
			});
			next = next.withPending('view', v);
			alsoCreated.push({ kind: 'view', name: v.name });
		}
		return next;
	}

	private merge(
		kind: DefinitionKind,
		name: string,
		previous: Record<string, unknown> | undefined,
		input: Record<string, unknown>,
		snap: Snapshot,
		p: Principal,
	): { definition: Record<string, unknown>; renames: Map<string, string> } {
		const renames = new Map<string, string>();
		const keyField = kind === 'app' ? 'slug' : 'name';
		if (input[keyField] !== undefined && input[keyField] !== name) {
			throw new ProblemError(
				'badRequest',
				`The ${keyField} in the body ('${String(input[keyField])}') differs from the address ('${name}'). Renaming arrives with Phase 2.`,
			);
		}
		// A new definition keeps the id it was sent with, unless that id is already another's (a copy of one).
		const taken = typeof input.id === 'string' && [...snap.meta.values()].some((m) => m.id === input.id);
		const id =
			(previous?.id as string | undefined) ??
			(typeof input.id === 'string' && !taken ? input.id : newId(ID_PREFIX[kind]));
		if (kind === 'table') {
			const prev = previous as TableDef | undefined;
			const base: Partial<TableDef> = prev ?? {
				label: name,
				pluralLabel: `${name}s`,
				storage: 'native',
				capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
				fields: [],
			};
			const merged = { ...base, ...input, id, name } as TableDef;
			if (input.fields !== undefined)
				merged.fields = normalizeFields(input.fields as unknown[], prev?.fields ?? [], renames);
			// Auto-inherit `options` on select/multiSelect lookup fields from the referenced parent field when omitted.
			const fieldMap = new Map(merged.fields.map((f) => [f.name, f]));
			for (const f of merged.fields) {
				if (!f.lookup || (f.type !== 'select' && f.type !== 'multiSelect') || f.options?.length) continue;
				const refField = fieldMap.get(f.lookup.reference);
				const targetName = refField?.reference?.targets.length === 1 ? refField.reference.targets[0] : undefined;
				const targetTable = targetName === merged.name ? merged : targetName ? snap.table(targetName) : undefined;
				const targetField = targetTable?.fields.find((tf) => tf.name === f.lookup?.field);
				if (targetField?.options?.length) f.options = targetField.options;
			}
			if (!prev && merged.fields.length && !merged.fields.some((f) => f.role === 'name' || f.role === 'title')) {
				const first = merged.fields.find((f) => f.type === 'text');
				if (first) first.role = 'name';
			}
			return { definition: merged as unknown as Record<string, unknown>, renames };
		}
		if (kind === 'recordType') {
			let base = previous;
			if (!base) {
				const tableName = (input.table as string) ?? name;
				const table = snap.table(tableName);
				if (!table)
					throw validationProblem([{ path: 'table', code: 'unknown_table', message: `Unknown table '${tableName}'.` }]);
				base = defaultRecordType(table) as unknown as Record<string, unknown>;
			}
			const isPlainObject = (v: unknown): v is Record<string, unknown> =>
				typeof v === 'object' && v !== null && !Array.isArray(v);
			const merged: Record<string, unknown> = { ...base, ...input, id, name };
			if (isPlainObject(base.ai) && isPlainObject(input.ai)) {
				const baseAi = base.ai;
				const inAi = input.ai;
				merged.ai = {
					...baseAi,
					...inAi,
					...(isPlainObject(baseAi.guidance) && isPlainObject(inAi.guidance)
						? { guidance: { ...baseAi.guidance, ...inAi.guidance } }
						: {}),
					...(isPlainObject(baseAi.confirmWrites) && isPlainObject(inAi.confirmWrites)
						? { confirmWrites: { ...baseAi.confirmWrites, ...inAi.confirmWrites } }
						: {}),
				};
			}
			if (isPlainObject(base.display) && isPlainObject(input.display)) {
				merged.display = { ...base.display, ...input.display };
			}
			if (isPlainObject(base.operations) && isPlainObject(input.operations)) {
				merged.operations = { ...base.operations, ...input.operations };
			}
			return { definition: merged, renames };
		}
		if (kind === 'view') {
			const merged: Record<string, unknown> = { ...(previous ?? {}), ...input, id, name };
			if (merged.kind === 'list' && 'actions' in merged) {
				// Strip legacy inert top-level `actions` on list views (toolbar buttons live in `headerActions`).
				delete merged.actions;
			}
			return { definition: merged, renames };
		}
		if (kind === 'query') {
			const merged: Record<string, unknown> = { ...(previous ?? {}), ...input, id, name };
			if (
				merged.filter === null ||
				(typeof merged.filter === 'object' &&
					merged.filter !== null &&
					!Array.isArray(merged.filter) &&
					Object.keys(merged.filter).length === 0)
			) {
				delete merged.filter;
			}
			return { definition: merged, renames };
		}
		if (kind === 'app') {
			// Apps are addressed by slug; their `name` is what people see.
			const base =
				previous ??
				(emptyApp({
					slug: name,
					name,
					owner: p.memberId ?? '',
					audience: defaultAudienceForEmail(p.email),
				}) as unknown as Record<string, unknown>);
			return { definition: { ...base, ...input, id, slug: name } as unknown as Record<string, unknown>, renames };
		}
		return { definition: { ...(previous ?? {}), ...input, id, name }, renames };
	}

	private validate(snap: Snapshot, kind: DefinitionKind, def: Record<string, unknown>) {
		switch (kind) {
			case 'table':
				return validateTable(def as unknown as TableDef, snap);
			case 'recordType':
				return validateRecordType(def as unknown as RecordTypeDef, snap);
			case 'view':
				return validateView(def as unknown as ViewDef, snap);
			case 'query':
				return validateQuery(def as never, snap);
			case 'app':
				return validateApp(def as unknown as AppDef, snap);
			case 'page':
				return validatePage(def as unknown as PageDef, snap);
			case 'function':
				return validateFunction(def as unknown as FunctionDef, snap);
			case 'pipeline':
				return validatePipeline(def as unknown as PipelineDef, snap);
			case 'component':
				return validateComponent(def as unknown as ComponentDef);
			case 'connector':
				return validateConnector(def);
		}
	}

	private async write(
		tx: Tx,
		p: Principal,
		snap: Snapshot,
		kind: DefinitionKind,
		def: unknown,
		previous: unknown,
		opts: WriteOptions,
		prevRevision?: number,
	): Promise<DefinitionEnvelope> {
		const d = def as Record<string, unknown> & { id: string; name: string };
		const key = definitionKey(kind, d);
		// Kinds whose `toStored()` maps field names (`recordType`, `view`, `query`) need their Zod shape checked
		// before `snap.withPending()` calls `toStored()`, so missing required fields (e.g. `query.measures`)
		// return clean 422 validation errors instead of crashing inside field mapping.
		if (kind === 'query' || kind === 'view' || kind === 'recordType') {
			const shapeCheck = DefinitionSchemas[kind].safeParse(d);
			if (!shapeCheck.success) {
				throw validationProblem(
					shapeCheck.error.issues.map((i) => ({
						path: i.path.join('.') || '(root)',
						code: 'invalid_shape',
						message: i.message,
					})),
				);
			}
		}
		const pending = snap.withPending(kind, d);
		const errors = this.validate(pending, kind, d);
		if (errors.length) throw validationProblem(errors);
		const stored = pending.toStored(kind, d);
		const revision = (prevRevision ?? 0) + 1;
		const who = principalRef(p);
		const appId = kind === 'app' ? d.id : null;
		if (previous) {
			await tx
				.updateTable('definitions')
				.set({ body: JSON.stringify(stored) as never, revision, updated_at: new Date(), updated_by: who })
				.where('id', '=', d.id)
				.where('archived_at', 'is', null)
				.execute();
		} else {
			await tx
				.insertInto('definitions')
				.values({
					workspace_id: p.workspaceId,
					id: d.id,
					kind,
					name: key,
					app_id: appId,
					body: JSON.stringify(stored) as never,
					revision,
					created_by: who,
					updated_by: who,
				})
				.execute();
		}
		const patch = jsonPatch.compare((previous ?? {}) as object, d as object);
		await this.logChange(tx, p, {
			id: d.id,
			kind,
			name: key,
			revision,
			before: previous ?? null,
			patch,
			summary: opts.summary ?? describeChange(kind, d, previous as Record<string, unknown> | undefined, patch),
			opts,
		});
		return { kind, name: key, definition: d, revision, updatedAt: new Date().toISOString(), access: 'rw' };
	}

	private async logChange(
		tx: Tx,
		p: Principal,
		c: {
			id: string;
			kind: DefinitionKind;
			name: string;
			revision: number;
			before?: unknown;
			patch: unknown[];
			summary: string;
			opts: WriteOptions;
		},
	): Promise<void> {
		await tx
			.insertInto('definition_changes')
			.values({
				workspace_id: p.workspaceId,
				id: newId('chg'),
				principal: principalRef(p),
				origin: c.opts.origin ?? 'studio',
				host: c.opts.host ?? null,
				model: c.opts.model ?? null,
				definition_id: c.id,
				kind: c.kind,
				name: c.name,
				summary: c.summary,
				patch: JSON.stringify(c.patch) as never,
				revision: c.revision,
				before: c.before ? JSON.stringify(c.before) : null,
				conversation: c.opts.conversation ?? null,
			})
			.execute();
		await audit(tx, p, {
			action: 'definition.change',
			targetKind: c.kind,
			targetId: c.id,
			detail: { name: c.name, summary: c.summary, origin: c.opts.origin ?? 'studio' },
		});
	}

	/** After a field rename, rewrite formulas that use the old name: in the table and in its record types. */
	/**
	 * A field whose type or calculation changed is stored as a new field with the same name (§8.12). Point this
	 * workspace's draft data types, views and queries at the new one, so they keep working.
	 */
	private async followReplacedFields(
		tx: Tx,
		p: Principal,
		before: Snapshot,
		after: Snapshot,
		previous: TableDef,
		table: TableDef,
		opts: WriteOptions,
	): Promise<Snapshot> {
		const ids = new Set(table.fields.map((f) => f.id));
		const names = new Set(table.fields.map((f) => f.name));
		const replaced = previous.fields.some((f) => !ids.has(f.id) && names.has(f.name));
		if (!replaced) return after;
		let next = after;
		const onTable = (rt: string) => before.storedRecordTypes.get(rt)?.table === table.name;
		const pending: [DefinitionKind, string, unknown][] = [
			...[...before.storedRecordTypes.keys()]
				.filter(onTable)
				.map((n) => ['recordType', n, before.recordType(n)] as [DefinitionKind, string, unknown]),
			...[...before.storedViews.entries()]
				.filter(([, v]) => onTable(v.recordType))
				.map(([n]) => ['view', n, before.view(n)] as [DefinitionKind, string, unknown]),
			...[...before.storedQueries.entries()]
				.filter(([, q]) => onTable(q.recordType))
				.map(([n]) => ['query', n, before.query(n)] as [DefinitionKind, string, unknown]),
		];
		const fieldOf = new Map(table.fields.map((f) => [f.name, f]));
		const NUMERIC = ['number', 'currency', 'percent'];
		for (const [kind, name, raw] of pending) {
			if (!raw) continue;
			// What the new type can't do goes from the views: searching a number, sorting long text, totalling text.
			let def = raw;
			if (kind === 'view') {
				const v = { ...(raw as Record<string, unknown>) };
				if (Array.isArray(v.quickSearch))
					v.quickSearch = (v.quickSearch as string[]).filter((n) => fieldOf.get(n)?.capabilities.search !== false);
				if (Array.isArray(v.sort))
					v.sort = (v.sort as { field: string }[]).filter((x) => fieldOf.get(x.field)?.capabilities.sort !== false);
				if (Array.isArray(v.totals))
					v.totals = (v.totals as { field: string }[]).filter((x) =>
						NUMERIC.includes(fieldOf.get(x.field)?.type ?? 'number'),
					);
				def = v;
			}
			const stored = JSON.stringify(next.toStored(kind, def));
			const current =
				kind === 'recordType'
					? next.storedRecordTypes.get(name)
					: kind === 'view'
						? next.storedViews.get(name)
						: next.storedQueries.get(name);
			if (stored === JSON.stringify(current)) continue;
			const meta = before.meta.get(`${kind}:${name}`);
			await this.write(
				tx,
				p,
				next,
				kind,
				def,
				def,
				{ ...opts, origin: 'system', summary: `Follow the changed fields of ${table.label}` },
				meta?.revision,
			);
			next = next.withPending(kind, def as { name: string });
		}
		return next;
	}

	private async applyRenames(
		tx: Tx,
		p: Principal,
		snap: Snapshot,
		table: TableDef,
		renames: Map<string, string>,
		opts: WriteOptions,
	) {
		const map = Object.fromEntries(renames);
		for (const [rtName, stored] of snap.storedRecordTypes) {
			if (stored.table !== table.name) continue;
			const rt = snap.recordType(rtName);
			if (!rt) continue;
			const next: RecordTypeDef = {
				...rt,
				...(rt.validations
					? { validations: rt.validations.map((v) => ({ ...v, rule: renameIdentifiers(v.rule, map) })) }
					: {}),
				fields: rt.fields.map((f) => ({
					...f,
					...(f.visibleWhen ? { visibleWhen: renameIdentifiers(f.visibleWhen, map) } : {}),
					...(f.requiredWhen ? { requiredWhen: renameIdentifiers(f.requiredWhen, map) } : {}),
					...(f.default?.kind === 'expression'
						? { default: { kind: 'expression' as const, cel: renameIdentifiers(f.default.cel, map) } }
						: {}),
				})),
			};
			if (JSON.stringify(next) !== JSON.stringify(rt)) {
				const meta = snap.meta.get(`recordType:${rtName}`);
				await this.write(
					tx,
					p,
					snap,
					'recordType',
					next,
					rt,
					{ ...opts, origin: 'system', summary: `Updated formulas in ${rt.pluralLabel} after a rename` },
					meta?.revision,
				);
			}
		}
	}
}

/** Normalise field input: match existing fields by id or name, fill defaults for new ones, re-id on type change. */
function normalizeFields(input: unknown[], existing: FieldDef[], renames: Map<string, string>): FieldDef[] {
	const byId = new Map(existing.map((f) => [f.id, f]));
	const byName = new Map(existing.map((f) => [f.name, f]));
	// Renames first, so formulas in this table can follow them before they are compared and validated.
	for (const raw of input) {
		const f = raw as Partial<FieldDef>;
		const prev = f.id ? byId.get(f.id) : undefined;
		if (prev && f.name && f.name !== prev.name) renames.set(prev.name, f.name);
	}
	const rename = (expr: string | undefined) =>
		expr && renames.size ? renameIdentifiers(expr, Object.fromEntries(renames)) : expr;
	const out = input.map((raw) => {
		const f = raw as Partial<FieldDef> & FieldInput;
		const prev = (f.id && byId.get(f.id)) || (f.name && byName.get(f.name)) || undefined;
		if (!prev) {
			const made = makeField({ ...f, label: f.label ?? f.name ?? 'Field', type: f.type ?? 'text' });
			const explicit = stripUndefined({
				capabilities: f.capabilities,
				classification: f.classification,
				formulaTemplate: f.formulaTemplate,
				createable: f.createable,
				updateable: f.updateable,
				source: f.source,
			});
			return { ...made, ...explicit } as FieldDef;
		}
		const patch = stripUndefined(f);
		if (Array.isArray(f.options)) patch.options = makeField({ label: 'x', type: 'select', options: f.options }).options;
		// Field ids belong to the server: a field matched by name keeps its stored id (§5.2).
		const merged = { ...prev, ...patch, id: prev.id } as FieldDef;
		// `null` clears a setting of the field (e.g. a calculated field's template).
		for (const [k, v] of Object.entries(f)) if (v === null) delete (merged as Record<string, unknown>)[k];
		if (merged.formula) merged.formula = rename(merged.formula);
		if (merged.lookup && renames.has(merged.lookup.reference)) {
			merged.lookup = { ...merged.lookup, reference: renames.get(merged.lookup.reference) ?? merged.lookup.reference };
		}
		const derived = Boolean(merged.formula || merged.lookup || merged.rollup);
		const typeChanged = merged.type !== prev.type;
		const formulaChanged = (merged.formula ?? '') !== (rename(prev.formula) ?? '');
		if (typeChanged || formulaChanged) {
			// A new field next to the old one (§8.12): stored values always belong to one definition.
			const fresh = makeField({ ...merged, label: merged.label, type: merged.type });
			const migration =
				typeChanged && !derived
					? {
							from: prev.id,
							fromType: prev.type,
							...(f.migration?.forward ? { forward: f.migration.forward } : {}),
							...(f.migration?.backward ? { backward: f.migration.backward } : {}),
						}
					: undefined;
			return {
				...merged,
				id: fresh.id,
				capabilities: typeChanged ? fresh.capabilities : merged.capabilities,
				computed: derived || undefined,
				...(migration ? { migration } : { migration: undefined }),
			};
		}
		return merged;
	});
	return out.map((f) => {
		if (f.formula || f.lookup || f.rollup)
			return { ...f, computed: true, createable: false, updateable: false, required: false };
		const { computed: _c, ...rest } = f;
		return f.computed ? f : (rest as FieldDef);
	});
}

function stripUndefined<T extends object>(o: T): Partial<T> {
	return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** A plain-language summary of a change, for the change log and History (§7.8: "plain-language summaries"). */
export function describeChange(
	kind: DefinitionKind,
	def: Record<string, unknown>,
	previous: Record<string, unknown> | undefined,
	patch: { path: string }[],
): string {
	const label = String(def.pluralLabel ?? def.label ?? def.name);
	if (!previous) return `Added ${KIND_WORDS[kind]} ${label}`;
	if (kind === 'table') {
		const before = new Map(((previous.fields as FieldDef[]) ?? []).map((f) => [f.id, f]));
		const after = (def.fields as FieldDef[]) ?? [];
		const added = after.filter((f) => !before.has(f.id)).map((f) => f.label);
		const removed = [...before.values()].filter((f) => !after.some((a) => a.id === f.id)).map((f) => f.label);
		const parts: string[] = [];
		if (added.length) parts.push(`added ${added.join(', ')}`);
		if (removed.length) parts.push(`removed ${removed.join(', ')}`);
		if (parts.length) return `${capitalize(parts.join('; '))} in ${label}`;
	}
	const top = [...new Set(patch.map((op) => op.path.split('/')[1]).filter(Boolean))];
	return `Changed ${top.slice(0, 3).join(', ') || 'settings'} of ${KIND_WORDS[kind]} ${label}`;
}

function capitalize(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Did any stored calculation of the table appear or change? Those are stored on write, so records need them again. */
function formulasChanged(before: TableDef, after: TableDef): boolean {
	const was = new Map(before.fields.map((f) => [f.id, f.formula]));
	return after.fields.some((f) => f.formula && was.get(f.id) !== f.formula);
}

function isRemoval(patch: unknown): boolean {
	const first = (patch as { op?: string; path?: string }[] | null)?.[0];
	return first?.op === 'remove' && first.path === '';
}

/**
 * Why a change can't be undone now, or undefined when it can: the definition must still be exactly as the change left
 * it (so nothing later is lost), and a removed one must not have been replaced.
 */
function undoBlocked(
	snap: Snapshot,
	row: { kind: string; name: string; before: unknown; patch: unknown },
): string | undefined {
	const kind = row.kind as DefinitionKind;
	const current = snap.authored(kind, row.name);
	const later = 'It was changed again afterwards. Undo the later change first.';
	if (isRemoval(row.patch)) return current ? `There is a ${KIND_WORDS[kind]} called ${row.name} again.` : undefined;
	if (!current) return `The ${KIND_WORDS[kind]} isn't there any more.`;
	let after: unknown;
	try {
		after = jsonPatch.applyPatch(
			structuredClone((row.before ?? {}) as object),
			row.patch as Operation[],
			false,
			false,
		).newDocument;
	} catch {
		return later;
	}
	return jsonPatch.compare(after as object, current as object).length ? later : undefined;
}
