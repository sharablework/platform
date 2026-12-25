/**
 * Working on shared assets you don't own (§8.7, D18). The owner and editors change an asset; everyone else who uses
 * it can **fork** it (a detached copy they own, in the Library next to its origin) or send a **change request** (a
 * patch the owner accepts into the asset's draft). Owners **deprecate** a shared asset instead of deleting it:
 * existing pins keep working, new apps can't add it, and every app using it gets a notice naming the replacement.
 *
 * None of this ever stands between anyone and publishing their own app.
 */
import type { Db, Tx } from '@sharablework/database';
import {
	canBuild,
	type DefinitionKind,
	isAdmin,
	newId,
	type Origin,
	type Principal,
	ProblemError,
	principalRef,
	validationProblem,
} from '@sharablework/metadata';
import jsonPatch, { type Operation } from 'fast-json-patch';
import { audit } from './audit.ts';
import { canEditAsset, type DefinitionsService, KIND_WORDS, notAssetEditor } from './definitions.ts';
import { type AssetKey, parseAssetRef } from './graph.ts';
import { Snapshot, type StoredDefinition } from './snapshot.ts';
import { authoredOf, type Lock, splitKey, type VersionsService } from './versions.ts';

export interface CollaborationOptions {
	origin?: Origin;
	host?: string;
	model?: string;
}

export interface ChangeRequest {
	id: string;
	asset: string;
	baseVersion: string;
	author: string;
	message: string;
	status: 'open' | 'accepted' | 'declined';
	/** RFC 6902, against the asset's authored form at `baseVersion`; the same format as the change log. */
	patch: Operation[];
	createdAt: string;
	decidedAt?: string;
	decidedBy?: string;
	note?: string;
}

export interface Deprecation {
	at: string;
	by: string;
	replacement?: string;
	note?: string;
}

/** Keys that identify a definition rather than describe it: never part of a copy or a suggested change. */
function withoutIdentity(def: Record<string, unknown>): Record<string, unknown> {
	const { id: _id, name: _name, ...rest } = def;
	return rest;
}

/**
 * Does the patch `add` a key that the document has since been given a different value for? JSON Patch's `add`
 * replaces such a value silently; for a change request that means losing the owner's own edit.
 */
function overwrites(doc: Record<string, unknown>, patch: Operation[]): boolean {
	return patch.some((op) => {
		if (op.op !== 'add') return false;
		const parentPath = op.path.slice(0, op.path.lastIndexOf('/'));
		let parent: unknown;
		let existing: unknown;
		try {
			parent = parentPath ? jsonPatch.getValueByPointer(doc, parentPath) : doc;
			existing = jsonPatch.getValueByPointer(doc, op.path);
		} catch {
			return false;
		}
		// Inserting into a list never overwrites; adding a key that is still unset doesn't either.
		if (Array.isArray(parent) || existing === undefined) return false;
		return JSON.stringify(existing) !== JSON.stringify(op.value);
	});
}

export class CollaborationService {
	/** Optional hook wired by `createCore` so forking a data flow also creates & populates its new output table. */
	savePipeline?: (
		p: Principal,
		name: string,
		input: Record<string, unknown>,
		opts?: CollaborationOptions & { summary?: string },
	) => Promise<unknown>;

	constructor(
		private readonly db: Db,
		private readonly definitions: DefinitionsService,
		private readonly versions: VersionsService,
	) {}

	/** A shared asset and the authored form of its latest version: what a fork copies and a change request patches. */
	private async latestOf(tx: Tx, ref: string) {
		const { key, kind, name } = parseAssetRef(ref);
		const draft = await Snapshot.load(tx);
		const m = draft.meta.get(key);
		if (m?.scope !== 'workspace' || !m.latest)
			throw new ProblemError('notFound', `There is no shared ${KIND_WORDS[kind]} '${name}' in the Library.`);
		const v = await tx
			.selectFrom('asset_versions')
			.select(['body'])
			.where('definition_id', '=', m.id)
			.where('version', '=', m.latest)
			.executeTakeFirstOrThrow();
		const authored = authoredOf(draft, kind, v.body as Record<string, unknown>);
		return { key, kind, name, m, draft, version: m.latest, authored };
	}

	// Fork ------------------------------------------------------------------------------------------

	/**
	 * Make a detached copy of a shared asset's latest version (`fork_asset`). The copy is shared too, at 1.0.0, owned
	 * by whoever forked it, and records where it came from. It takes no upstream changes unless its owner re-bases.
	 * A table's copy starts with no rows.
	 */
	async fork(p: Principal, ref: string, opts: CollaborationOptions & { name?: string; label?: string } = {}) {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can make copies of building blocks.');
		const src = await this.db.asMember(p).run((tx) => this.latestOf(tx, ref));
		if (src.kind === 'app') throw new ProblemError('validation', 'Apps are not shared building blocks.');
		let target = opts.name ?? `${src.name}_copy`;
		if (opts.name && src.draft.meta.has(`${src.kind}:${target}`))
			throw new ProblemError('conflict', `There is already a ${KIND_WORDS[src.kind]} named '${target}'.`);
		for (let i = 2; src.draft.meta.has(`${src.kind}:${target}`); i++) target = `${src.name}_copy_${i}`;

		const input = withoutIdentity(src.authored);
		for (const k of ['label', 'pluralLabel'] as const) {
			if (typeof input[k] === 'string') input[k] = k === 'label' && opts.label ? opts.label : `${input[k]} (copy)`;
		}
		if (opts.label && typeof src.authored.label !== 'string') input.label = opts.label;
		if (src.kind === 'pipeline') {
			// A forked data flow needs its own output table name; also require source tables to be shared (or editable).
			const sources = (input.sources as { table: string }[] | undefined) ?? [];
			const privateSources = sources
				.map((s) => s.table)
				.filter((t) => {
					const tm = src.draft.meta.get(`table:${t}`);
					return tm?.scope && tm.scope !== 'workspace' && !isAdmin(p) && tm.owner !== p.memberId;
				});
			if (privateSources.length) {
				throw new ProblemError(
					'forbidden',
					`Can't copy '${src.name}': its source table${privateSources.length > 1 ? 's' : ''} (${privateSources.join(', ')}) ${privateSources.length > 1 ? 'are' : 'is'} private to another app. Ask the owner to share sources, data flow & output first.`,
				);
			}
			let outTarget = target;
			for (let i = 2; src.draft.meta.has(`table:${outTarget}`); i++) outTarget = `${target}_${i}`;
			input.output = outTarget;
		}
		if (src.kind === 'pipeline' && this.savePipeline) {
			await this.savePipeline(p, target, input, {
				...opts,
				summary: `Copied from ${src.name} ${src.version}`,
			});
		} else {
			await this.definitions.put(p, src.kind, target, input, {
				...opts,
				summary: `Copied from ${src.name} ${src.version}`,
			});
		}
		const key = `${src.kind}:${target}` as AssetKey;
		await this.versions.shareAsset(p, key, src.kind === 'pipeline' ? { ...opts, mode: 'flow' } : opts);
		const forkedFrom = { asset: src.key, version: src.version };
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.updateTable('definitions')
				.set({ forked_from: JSON.stringify(forkedFrom) as never, owner: p.memberId ?? null })
				.where('kind', '=', src.kind)
				.where('name', '=', target)
				.where('archived_at', 'is', null)
				.execute();
			await audit(tx, p, {
				action: 'asset.fork',
				targetKind: src.kind,
				targetId: src.m.id,
				detail: { key, forkedFrom },
			});
		});
		return { asset: key, version: '1.0.0', forkedFrom, owner: p.memberId ?? null };
	}

	/**
	 * Bring the original's changes since the copy was made into the copy's draft (re-base, §8.7). The original's
	 * change from the copied version to its latest is applied as a patch with `test` operations, so nothing the copy
	 * changed itself is overwritten. Labels stay the copy's own. If the copy changed the same things, nothing is
	 * applied and the places are listed. The copy's owner publishes when ready.
	 */
	async rebase(p: Principal, ref: string, opts: CollaborationOptions = {}) {
		const { key, kind, name } = parseAssetRef(ref);
		const found = await this.db.asMember(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const m = draft.meta.get(key);
			if (m?.scope !== 'workspace')
				throw new ProblemError('notFound', `There is no shared ${KIND_WORDS[kind]} '${name}'.`);
			const forkedFrom = (await assetStatus(tx)).get(key)?.forkedFrom;
			if (!forkedFrom) throw new ProblemError('validation', `${name} isn't a copy of another building block.`);
			const origin = draft.meta.get(forkedFrom.asset);
			if (!origin?.latest) throw new ProblemError('notFound', 'The original no longer exists.');
			const bodies = await tx
				.selectFrom('asset_versions')
				.select(['version', 'body'])
				.where('definition_id', '=', origin.id)
				.where('version', 'in', [forkedFrom.version, origin.latest])
				.execute();
			const body = (v: string) => bodies.find((b) => b.version === v)?.body as Record<string, unknown> | undefined;
			const from = body(forkedFrom.version);
			const to = body(origin.latest);
			if (!from || !to) throw new ProblemError('notFound', 'That version of the original is no longer available.');
			return {
				draft,
				m,
				forkedFrom,
				origin,
				from: withoutIdentity(authoredOf(draft, kind, from)),
				to: withoutIdentity(authoredOf(draft, kind, to)),
			};
		});
		const { draft, m, forkedFrom, origin } = found;
		const latest = origin.latest as string;
		if (!canEditAsset(p, m)) throw notAssetEditor(kind, name);
		const originName = splitKey(forkedFrom.asset).name;
		if (latest === forkedFrom.version) return { asset: key, upToDate: true, conflicts: [] as string[] };

		const patch = jsonPatch
			.compare(found.from, found.to, true)
			.filter((op) => !/^\/(label|pluralLabel)(\/|$)/.test(op.path));
		const doc = structuredClone(withoutIdentity(draft.authored(kind, name) as Record<string, unknown>));
		const conflicts: string[] = [];
		for (let i = 0; i < patch.length; i++) {
			const op = patch[i] as Operation;
			try {
				if (overwrites(doc, [op])) throw new Error('overwrites');
				jsonPatch.applyOperation(doc, op, true, true);
			} catch {
				conflicts.push(op.path);
				// A failed check guards the change right after it, on the same place: skip that too.
				const next = patch[i + 1];
				if (op.op === 'test' && next && next.path === op.path) i++;
			}
		}
		if (conflicts.length) {
			throw validationProblem(
				[...new Set(conflicts)].map((path) => ({
					path,
					code: 'conflict',
					message: `Your copy and ${originName} both changed ${path.replace(/^\//, '').replace(/\//g, ' › ')}.`,
				})),
				`Some of ${originName}'s changes touch things your copy changed too, so none were brought in. Make those changes yourself, or ask the assistant to.`,
			);
		}
		if (!patch.some((op) => op.op !== 'test')) {
			await this.markRebased(p, m, { asset: forkedFrom.asset, version: latest });
			return { asset: key, upToDate: true, conflicts: [] as string[] };
		}
		await this.definitions.put(p, kind, name, doc, {
			...opts,
			summary: `Brought in the changes to ${originName} since this copy was made`,
		});
		await this.markRebased(p, m, { asset: forkedFrom.asset, version: latest });
		return { asset: key, upToDate: false, from: forkedFrom.version, to: latest, conflicts: [] as string[] };
	}

	private async markRebased(p: Principal, m: StoredDefinition, forkedFrom: { asset: string; version: string }) {
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.updateTable('definitions')
				.set({ forked_from: JSON.stringify(forkedFrom) as never })
				.where('id', '=', m.id)
				.execute();
			await audit(tx, p, { action: 'asset.rebase', targetKind: m.kind, targetId: m.id, detail: { forkedFrom } });
		});
	}

	// People ----------------------------------------------------------------------------------------

	/**
	 * Set who looks after a shared asset (D18): its editors, who change and publish it with the owner, and optionally
	 * a new owner. The owner and workspace admins do this; everyone named must be able to build.
	 */
	async setPeople(p: Principal, ref: string, input: { owner?: string; editors?: string[] }) {
		const { key, kind, name } = parseAssetRef(ref);
		return this.db.writeAs(p).run(async (tx) => {
			const draft = await Snapshot.load(tx);
			const m = draft.meta.get(key);
			if (m?.scope !== 'workspace')
				throw new ProblemError('notFound', `There is no shared ${KIND_WORDS[kind]} '${name}'.`);
			if (!isAdmin(p) && m.owner && m.owner !== p.memberId)
				throw new ProblemError(
					'forbidden',
					`Only the owner of ${name} and workspace admins choose who looks after it.`,
				);
			const members = await tx.selectFrom('members').select(['id', 'role', 'display_name']).execute();
			const builders = new Set(members.filter((x) => ['owner', 'admin', 'builder'].includes(x.role)).map((x) => x.id));
			const named = [...(input.owner ? [input.owner] : []), ...(input.editors ?? [])];
			const problems = named
				.filter((id) => !builders.has(id))
				.map((id) => {
					const who = members.find((x) => x.id === id);
					return {
						path: id,
						code: 'not_builder',
						message: who
							? `${who.display_name} can't build apps. Make them a builder first.`
							: `There is no member '${id}' in this workspace.`,
					};
				});
			if (problems.length) throw validationProblem(problems);
			const owner = input.owner ?? m.owner ?? null;
			const editors =
				input.editors !== undefined
					? [...new Set(input.editors)].filter((id) => id !== owner).map((member) => ({ member }))
					: ((m.editors ?? []) as { member: string }[]).filter((e) => e.member !== owner);
			await tx
				.updateTable('definitions')
				.set({ owner, editors: JSON.stringify(editors) })
				.where('id', '=', m.id)
				.execute();
			await audit(tx, p, { action: 'asset.people', targetKind: kind, targetId: m.id, detail: { owner, editors } });
			return { asset: key, owner, editors };
		});
	}

	// Change requests -------------------------------------------------------------------------------

	/**
	 * Suggest a change to a shared asset's owner (`request_change`). Send `definition` (the keys to change, as for
	 * an edit) or a JSON `patch` against the latest version. The patch keeps `test` operations for the values it
	 * changes, so it applies only while those values are still what the author saw.
	 */
	async requestChange(
		p: Principal,
		ref: string,
		input: { message: string; definition?: Record<string, unknown>; patch?: Operation[] },
	): Promise<ChangeRequest> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can suggest changes.');
		const message = input.message?.trim();
		if (!message) throw new ProblemError('validation', 'Say in a sentence what the change is for.');
		return this.db.writeAs(p).run(async (tx) => {
			const src = await this.latestOf(tx, ref);
			const base = withoutIdentity(src.authored);
			let patch: Operation[];
			if (input.patch) {
				const error = jsonPatch.validate(input.patch, structuredClone(base));
				if (error)
					throw new ProblemError(
						'validation',
						`That change doesn't fit ${src.name} as it is now (${error.message}). Read it with get_asset first.`,
					);
				patch = input.patch;
			} else if (input.definition) {
				patch = jsonPatch.compare(base, { ...base, ...withoutIdentity(input.definition) }, true);
			} else {
				throw new ProblemError('badRequest', 'Send the change as `definition` (the keys to change) or `patch`.');
			}
			if (!patch.some((op) => op.op !== 'test'))
				throw new ProblemError('validation', `That is what ${src.name} already has: there is no change to suggest.`);
			const row = {
				workspace_id: p.workspaceId,
				id: newId('chr'),
				definition_id: src.m.id,
				asset: src.key,
				base_version: src.version,
				author: principalRef(p),
				patch: JSON.stringify(patch) as never,
				message,
				status: 'open',
				decided_at: null,
				decided_by: null,
				decision_note: null,
			};
			await tx.insertInto('change_requests').values(row).execute();
			await audit(tx, p, {
				action: 'asset.change-request',
				targetKind: src.kind,
				targetId: src.m.id,
				detail: { id: row.id, message },
			});
			return {
				id: row.id,
				asset: src.key,
				baseVersion: src.version,
				author: row.author,
				message,
				status: 'open',
				patch,
				createdAt: new Date().toISOString(),
			};
		});
	}

	async listChangeRequests(p: Principal, ref?: string, status = 'open'): Promise<ChangeRequest[]> {
		return this.db.asMember(p).run(async (tx) => {
			let q = tx.selectFrom('change_requests').selectAll().orderBy('created_at', 'desc');
			if (ref) q = q.where('asset', '=', parseAssetRef(ref).key);
			if (status !== 'all') q = q.where('status', '=', status);
			return (await q.execute()).map((r) => ({
				id: r.id,
				asset: r.asset,
				baseVersion: r.base_version,
				author: r.author,
				message: r.message,
				status: r.status as ChangeRequest['status'],
				patch: r.patch as Operation[],
				createdAt: new Date(r.created_at).toISOString(),
				...(r.decided_at ? { decidedAt: new Date(r.decided_at).toISOString() } : {}),
				...(r.decided_by ? { decidedBy: r.decided_by } : {}),
				...(r.decision_note ? { note: r.decision_note } : {}),
			}));
		});
	}

	private async openRequest(tx: Tx, id: string) {
		const row = await tx.selectFrom('change_requests').selectAll().where('id', '=', id).executeTakeFirst();
		if (!row) throw new ProblemError('notFound', `There is no change request '${id}'.`);
		if (row.status !== 'open') throw new ProblemError('conflict', `This change request was already ${row.status}.`);
		const draft = await Snapshot.load(tx);
		const m = [...draft.meta.values()].find((d) => d.id === row.definition_id);
		if (!m) throw new ProblemError('notFound', 'The building block of this change request no longer exists.');
		return { row, draft, m };
	}

	/**
	 * Merge a change request into the asset's draft (owners and editors). The owner publishes when ready. If the
	 * draft has moved on where the change applies, it is refused rather than merged into the wrong place.
	 */
	async acceptChangeRequest(p: Principal, id: string, opts: CollaborationOptions & { note?: string } = {}) {
		const { row, draft, m } = await this.db.asMember(p).run((tx) => this.openRequest(tx, id));
		if (!canEditAsset(p, m)) throw notAssetEditor(m.kind, m.name);
		const current = withoutIdentity(draft.authored(m.kind, m.name) as Record<string, unknown>);
		let next: Record<string, unknown>;
		try {
			const patch = row.patch as Operation[];
			if (overwrites(current, patch)) throw new Error('overwrites');
			next = jsonPatch.applyPatch(structuredClone(current), patch, true, false).newDocument;
		} catch {
			throw new ProblemError(
				'conflict',
				`${m.name} has changed where this suggestion applies since it was made (on version ${row.base_version}). Make the change yourself, or ask its author to suggest it again.`,
			);
		}
		const put = await this.definitions.put(p, m.kind, m.name, next, {
			...opts,
			summary: `Accepted a suggested change: ${row.message}`,
		});
		await this.decide(p, row.id, m, 'accepted', opts.note);
		return { id: row.id, status: 'accepted' as const, asset: row.asset, revision: put.revision };
	}

	/** Decline a change request (owners and editors), or withdraw your own. */
	async declineChangeRequest(p: Principal, id: string, opts: { note?: string } = {}) {
		const { row, m } = await this.db.asMember(p).run((tx) => this.openRequest(tx, id));
		if (!canEditAsset(p, m) && row.author !== principalRef(p)) throw notAssetEditor(m.kind, m.name);
		await this.decide(p, row.id, m, 'declined', opts.note);
		return { id: row.id, status: 'declined' as const, asset: row.asset };
	}

	private async decide(p: Principal, id: string, m: StoredDefinition, status: string, note?: string): Promise<void> {
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.updateTable('change_requests')
				.set({ status, decided_at: new Date(), decided_by: principalRef(p), decision_note: note ?? null })
				.where('id', '=', id)
				.execute();
			await audit(tx, p, {
				action: `asset.change-request.${status}`,
				targetKind: m.kind,
				targetId: m.id,
				detail: { id },
			});
		});
	}

	// Deprecation -----------------------------------------------------------------------------------

	/**
	 * Deprecate a shared asset (`deprecate_asset`; deleting a shared asset means this). It leaves the Library for new
	 * apps, apps already using it keep working on their pins, and each of them gets a notice naming the replacement.
	 */
	async deprecate(p: Principal, ref: string, opts: { replacement?: string; note?: string } = {}) {
		return this.db.writeAs(p).run(async (tx) => {
			const { key, kind, name } = parseAssetRef(ref);
			const draft = await Snapshot.load(tx);
			const m = draft.meta.get(key);
			if (m?.scope !== 'workspace')
				throw new ProblemError('notFound', `There is no shared ${KIND_WORDS[kind]} '${name}'.`);
			if (!canEditAsset(p, m)) throw notAssetEditor(kind, name);
			let replacement: AssetKey | undefined;
			if (opts.replacement) {
				const r = parseAssetRef(opts.replacement.includes(':') ? opts.replacement : `${kind}:${opts.replacement}`);
				const rm = draft.meta.get(r.key);
				const problems = [];
				if (r.key === key) problems.push('it is the same building block');
				else if (rm?.scope !== 'workspace' || !rm.latest) problems.push(`there is no shared '${r.name}'`);
				else if (r.kind !== kind) problems.push(`it is a ${KIND_WORDS[r.kind]}, not a ${KIND_WORDS[kind]}`);
				else if (await this.isDeprecated(tx, rm.id)) problems.push('it is deprecated too');
				if (problems.length)
					throw validationProblem(
						problems.map((message) => ({ path: 'replacement', code: 'invalid', message: `Can't use it: ${message}.` })),
					);
				replacement = r.key;
			}
			const deprecation: Deprecation = {
				at: new Date().toISOString(),
				by: principalRef(p),
				...(replacement ? { replacement } : {}),
				...(opts.note ? { note: opts.note } : {}),
			};
			await tx
				.updateTable('definitions')
				.set({ deprecated: JSON.stringify(deprecation) as never })
				.where('id', '=', m.id)
				.execute();

			// Every app that pins it, live or in its draft, hears about it once.
			const pinned = new Map<string, string>();
			const lives = await tx
				.selectFrom('app_live')
				.innerJoin('app_versions', 'app_versions.id', 'app_live.version_id')
				.select(['app_versions.app_id', 'app_versions.lock'])
				.execute();
			for (const l of lives) {
				const v = (l.lock as Lock)[key]?.version;
				if (v) pinned.set(l.app_id, v);
			}
			for (const app of draft.apps.values()) {
				if (!pinned.has(app.id) && app.uses.some((u) => parseAssetRef(u.asset).key === key))
					pinned.set(app.id, m.latest ?? '1.0.0');
			}
			const replacementName = replacement ? splitKey(replacement).name : undefined;
			const fix = replacementName
				? `Switch to ${replacementName} with AI when it suits you; until then the app keeps working as it is.`
				: 'Nothing to do now: the app keeps working as it is.';
			for (const [appId, version] of pinned) {
				await tx
					.updateTable('upgrade_notices')
					.set({ status: 'superseded', updated_at: new Date() })
					.where('consumer_app', '=', appId)
					.where('asset', '=', key)
					.where('kind', '=', 'deprecated')
					.where('status', '=', 'open')
					.execute();
				await tx
					.insertInto('upgrade_notices')
					.values({
						workspace_id: p.workspaceId,
						id: newId('evt'),
						kind: 'deprecated',
						consumer_app: appId,
						asset: key,
						from_version: version,
						to_version: version,
						changes: JSON.stringify([]) as never,
						impact: JSON.stringify({ broken: [], noImpact: true, replacement: replacement ?? null }) as never,
						suggested_fixes: JSON.stringify([fix]) as never,
					})
					.execute();
			}
			await audit(tx, p, { action: 'asset.deprecate', targetKind: kind, targetId: m.id, detail: { ...deprecation } });
			const slugs = [...pinned.keys()].map((id) => [...draft.apps.values()].find((a) => a.id === id)?.slug ?? id);
			return { asset: key, deprecated: deprecation, notified: slugs };
		});
	}

	private async isDeprecated(tx: Tx, definitionId: string): Promise<boolean> {
		const r = await tx.selectFrom('definitions').select('deprecated').where('id', '=', definitionId).executeTakeFirst();
		return Boolean(r?.deprecated);
	}
}

/** Deprecation and fork details for shared assets, by key: what the Library shows next to each one. */
export async function assetStatus(
	tx: Tx,
): Promise<Map<string, { deprecated?: Deprecation; forkedFrom?: { asset: string; version: string } }>> {
	const rows = await tx
		.selectFrom('definitions')
		.select(['kind', 'name', 'deprecated', 'forked_from'])
		.where('scope', '=', 'workspace')
		.where('archived_at', 'is', null)
		.execute();
	const out = new Map<string, { deprecated?: Deprecation; forkedFrom?: { asset: string; version: string } }>();
	for (const r of rows) {
		if (!r.deprecated && !r.forked_from) continue;
		out.set(`${r.kind as DefinitionKind}:${r.name}`, {
			...(r.deprecated ? { deprecated: r.deprecated as unknown as Deprecation } : {}),
			...(r.forked_from ? { forkedFrom: r.forked_from as unknown as { asset: string; version: string } } : {}),
		});
	}
	return out;
}
