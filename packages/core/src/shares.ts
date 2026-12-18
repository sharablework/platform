/**
 * Table shares (§13.4): a workspace shares one data type's records with another workspace. Nobody approves; the
 * owner's data rules shape what crosses, as for anyone outside the workspace, on the `share` channel.
 *
 * - **Through a data type.** The other workspace sees the records the data type's scope lets through, with its
 *   fields only, and the owner workspace's masking (rules for "people outside the workspace" and "in other
 *   workspaces").
 * - **Restricted data goes to named people only.** A data type that shows restricted data can be shared only with
 *   named members of the other workspace.
 * - **The other workspace connects to it like a system.** Using a share makes a connection there to a built-in
 *   connector for that share; its builders add the data type as a live table, with the usual catalog. Each read runs
 *   here, in the owner workspace, as the share, on behalf of the person over there.
 */
import type {
	AggregateRequest,
	CatalogField,
	CatalogObject,
	Connector,
	QueryRequest,
	VendorRecord,
	WriteResult,
} from '@sharablework/connector-sdk';
import { CONTRACT_VERSION } from '@sharablework/connector-sdk';
import type { Db } from '@sharablework/database';
import {
	canBuild,
	type Principal,
	ProblemError,
	type QueryDef,
	type ResolvedField,
	type ResolvedRecordType,
} from '@sharablework/metadata';
import type { ConnectorHandle } from '@sharablework/platform';
import { audit } from './audit.ts';
import type { ConnectionsService } from './connections.ts';
import type { RecordPrincipal, RecordsService } from './records/service.ts';

/** Connections to a share use the connector `share_<share id>`: one per share, so each is its own connection. */
export const SHARE_CONNECTOR_PREFIX = 'share_';

/** Shares are of production data. */
const SHARED_ENV = 'production';

export interface TableShareSummary {
	id: string;
	recordType: string;
	label: string;
	/** The other workspace. */
	workspace: { id: string; slug: string; name: string };
	/** Named people there, by email; absent when it is shared with everyone there. */
	people?: string[];
	canChange: boolean;
	createdAt: string;
}

export interface IncomingShare {
	id: string;
	recordType: string;
	label: string;
	/** The workspace that shares it. */
	from: { id: string; name: string };
	canChange: boolean;
	/** Only named people here may see it; whether the person asking is one of them. */
	namedOnly: boolean;
	forYou: boolean;
	/** The connection to it here, once someone used it. */
	connection?: string;
}

interface ShareRow {
	workspace_id: string;
	id: string;
	record_type: string;
	target_workspace_id: string;
	members: string[] | null;
	can_change: boolean;
	created_at: Date;
}

const newShareId = () => `shr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

export class SharesService {
	constructor(
		private readonly db: Db,
		private readonly records: RecordsService,
		private readonly connections: ConnectionsService,
	) {}

	/** The owner workspace's principal for one share, acting for a person (or code) in the other workspace. */
	private ownerPrincipal(row: ShareRow, from: Principal): RecordPrincipal {
		return {
			workspaceId: row.workspace_id,
			environment: SHARED_ENV,
			appRoles: [],
			actor: from.actor === 'public' ? 'public' : 'user',
			displayName: from.displayName ? `${from.displayName} (shared)` : 'A shared workspace',
			share: {
				id: row.id,
				recordType: row.record_type,
				canChange: row.can_change,
				from: { workspaceId: from.workspaceId, ...(from.memberId ? { memberId: from.memberId } : {}) },
			},
		};
	}

	// ---------------------------------------------------------------------------------------------
	// The owner workspace
	// ---------------------------------------------------------------------------------------------

	/**
	 * Share a data type with another workspace (by its address or id). `people` are emails of members there; a data
	 * type that shows restricted data needs them.
	 */
	async create(
		p: Principal,
		a: { recordType: string; workspace: string; people?: string[]; canChange?: boolean },
	): Promise<TableShareSummary> {
		if (!canBuild(p) || !p.memberId) throw new ProblemError('forbidden', 'Only builders can share tables.');
		const target = await this.workspace(a.workspace);
		if (!target || target.id === p.workspaceId)
			throw new ProblemError('validation', `There is no other workspace '${a.workspace}'.`);
		const resolved = await this.sharedView(p, a.recordType);
		const from = await this.sharedFrom(p, a.recordType);
		if (from)
			throw new ProblemError(
				'validation',
				`${resolved.pluralLabel} come from ${from}. Only ${from} can share them with other workspaces.`,
			);
		const emails = [...new Set((a.people ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean))];
		const restricted = resolved.fields.filter((f) => f.classification.level === 'restricted' && !f.mask);
		if (restricted.length && !emails.length)
			throw new ProblemError(
				'validation',
				`${resolved.pluralLabel} show restricted data (${restricted.map((f) => f.label).join(', ')}), so they can only be shared with named people in ${target.name}.`,
				[{ path: 'people', code: 'required', message: 'Name the people who may see it.' }],
			);
		const members = emails.length ? await this.membersByEmail(target.id, emails) : null;
		const row = await this.db.writeAs(p).run(async (tx) => {
			const r = await tx
				.insertInto('table_shares')
				.values({
					workspace_id: p.workspaceId,
					id: newShareId(),
					record_type: resolved.name,
					target_workspace_id: target.id,
					members: (members ? JSON.stringify(members.map((m) => m.id)) : null) as never,
					can_change: Boolean(a.canChange),
					created_by: p.memberId as string,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
			await audit(tx, p, {
				action: 'share.create',
				targetKind: 'recordType',
				targetId: resolved.name,
				detail: {
					share: r.id,
					workspace: target.id,
					...(members ? { people: members.map((m) => m.email) } : {}),
					canChange: Boolean(a.canChange),
				},
			});
			return r;
		});
		return {
			id: row.id,
			recordType: resolved.name,
			label: resolved.pluralLabel,
			workspace: target,
			...(members ? { people: members.map((m) => m.email) } : {}),
			canChange: row.can_change,
			createdAt: row.created_at.toISOString(),
		};
	}

	/** The data type as the other workspace would see it: the owner's rules for people outside, on `share`. */
	private async sharedView(p: Principal, recordType: string): Promise<ResolvedRecordType> {
		const probe: Principal = {
			workspaceId: p.workspaceId,
			environment: SHARED_ENV,
			appRoles: [],
			actor: 'user',
			share: { id: 'probe', recordType, canChange: false, from: { workspaceId: '' } },
		};
		return this.records.resolvedType(probe, recordType, { channel: 'share' });
	}

	/** This workspace's shares to others. */
	async list(p: Principal): Promise<TableShareSummary[]> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can see what is shared.');
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx.selectFrom('table_shares').selectAll().where('revoked_at', 'is', null).orderBy('created_at').execute(),
			);
		if (!rows.length) return [];
		const ids = [...new Set(rows.map((r) => r.target_workspace_id))];
		const { workspaces, members } = await this.db.systemRead('table-shares').run(async (tx) => ({
			workspaces: await tx.selectFrom('workspaces').select(['id', 'slug', 'name']).where('id', 'in', ids).execute(),
			members: await tx.selectFrom('members').select(['id', 'email']).where('workspace_id', 'in', ids).execute(),
		}));
		const snapLabels = await this.labels(p);
		return rows.flatMap((r) => {
			const ws = workspaces.find((w) => w.id === r.target_workspace_id);
			if (!ws) return [];
			const people = r.members?.map((id) => members.find((m) => m.id === id)?.email ?? id);
			return [
				{
					id: r.id,
					recordType: r.record_type,
					label: snapLabels.get(r.record_type) ?? r.record_type,
					workspace: ws,
					...(people ? { people } : {}),
					canChange: r.can_change,
					createdAt: r.created_at.toISOString(),
				},
			];
		});
	}

	/** Stop sharing: the other workspace's tables on it stop reading at once. */
	async revoke(p: Principal, id: string): Promise<void> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can stop sharing.');
		await this.db.writeAs(p).run(async (tx) => {
			const r = await tx
				.updateTable('table_shares')
				.set({ revoked_at: new Date() })
				.where('id', '=', id)
				.where('revoked_at', 'is', null)
				.returning(['record_type', 'target_workspace_id'])
				.executeTakeFirst();
			if (!r) throw new ProblemError('notFound', 'There is no such share.');
			await audit(tx, p, {
				action: 'share.revoke',
				targetKind: 'recordType',
				targetId: r.record_type,
				detail: { share: id, workspace: r.target_workspace_id },
			});
		});
	}

	// ---------------------------------------------------------------------------------------------
	// The other workspace
	// ---------------------------------------------------------------------------------------------

	/** Tables other workspaces share with this one. */
	async incoming(p: Principal): Promise<IncomingShare[]> {
		const rows = await this.db
			.systemRead('table-shares-incoming')
			.run((tx) =>
				tx
					.selectFrom('table_shares')
					.innerJoin('workspaces', 'workspaces.id', 'table_shares.workspace_id')
					.select([
						'table_shares.workspace_id',
						'table_shares.id',
						'table_shares.record_type',
						'table_shares.target_workspace_id',
						'table_shares.members',
						'table_shares.can_change',
						'table_shares.created_at',
						'workspaces.name as from_name',
					])
					.where('table_shares.target_workspace_id', '=', p.workspaceId)
					.where('table_shares.revoked_at', 'is', null)
					.orderBy('table_shares.created_at')
					.execute(),
			);
		if (!rows.length) return [];
		const connections = await this.connections.list(p);
		const out: IncomingShare[] = [];
		for (const r of rows) {
			const forYou = !r.members || Boolean(p.memberId && r.members.includes(p.memberId));
			let label = r.record_type;
			if (forYou)
				label = await this.sharedView(
					{ workspaceId: r.workspace_id, environment: SHARED_ENV, appRoles: [], actor: 'user' },
					r.record_type,
				)
					.then((t) => t.pluralLabel)
					.catch(() => r.record_type);
			const conn = connections.find((c) => c.connector === `${SHARE_CONNECTOR_PREFIX}${r.id}`);
			out.push({
				id: r.id,
				recordType: r.record_type,
				label,
				from: { id: r.workspace_id, name: r.from_name },
				canChange: r.can_change,
				namedOnly: Boolean(r.members),
				forYou,
				...(conn ? { connection: conn.name } : {}),
			});
		}
		return out;
	}

	/**
	 * Use a share here: a connection to it, which builders add as a live table from (the catalog lists its one data
	 * type). Using it again returns the same connection.
	 */
	async use(p: Principal, id: string): Promise<{ connection: string; object: string; label: string }> {
		if (!canBuild(p) || !p.memberId)
			throw new ProblemError('forbidden', 'Only builders can add a shared table to this workspace.');
		const row = await this.incomingRow(p, id);
		const from = await this.db
			.systemRead('table-share-use')
			.run((tx) =>
				tx.selectFrom('workspaces').select('name').where('id', '=', row.workspace_id).executeTakeFirstOrThrow(),
			);
		const resolved = await this.records.resolvedType(this.ownerPrincipal(row, p), row.record_type, {
			channel: 'share',
		});
		const connector = `${SHARE_CONNECTOR_PREFIX}${row.id}`;
		const existing = (await this.connections.list(p)).find((c) => c.connector === connector);
		if (existing) return { connection: existing.name, object: row.record_type, label: resolved.pluralLabel };
		const name = await this.connections.connectShare(p, connector, { share: row.id }, from.name, resolved.pluralLabel);
		return { connection: name, object: row.record_type, label: resolved.pluralLabel };
	}

	private async incomingRow(p: Principal, id: string): Promise<ShareRow> {
		const row = await this.db
			.systemRead('table-share')
			.run((tx) =>
				tx
					.selectFrom('table_shares')
					.selectAll()
					.where('id', '=', id)
					.where('target_workspace_id', '=', p.workspaceId)
					.executeTakeFirst(),
			);
		if (!row) throw new ProblemError('notFound', 'There is no such shared table.');
		if (row.revoked_at)
			throw new ProblemError('unavailable', 'The workspace that shared this table has stopped sharing it.');
		if (row.members && !(p.memberId && row.members.includes(p.memberId)))
			throw new ProblemError('forbidden', 'This table was shared with named people only, and you are not one of them.');
		return row;
	}

	/**
	 * The connector behind a connection to a share, for one person (or code) in the other workspace: every call checks
	 * the share is still there and still theirs, then runs in the owner workspace.
	 */
	async handle(p: Principal, shareId: string): Promise<ConnectorHandle> {
		const row = await this.incomingRow(p, shareId);
		const owner = this.ownerPrincipal(row, p);
		const rt = row.record_type;
		const opts = { channel: 'share' as const };
		const records = this.records;
		const resolved = await records.resolvedType(owner, rt, opts);
		const fields = resolved.fields;
		const values = (r: Record<string, unknown>, wanted?: string[]): Record<string, unknown> => {
			const out: Record<string, unknown> = {};
			for (const f of fields) {
				if (wanted && !wanted.includes(f.name)) continue;
				const v = r[f.name];
				out[f.name] = f.type === 'reference' ? referenceText(v) : (v ?? null);
			}
			return out;
		};
		const write = async (ref: string, run: () => Promise<{ id: string }>): Promise<WriteResult> => {
			try {
				const r = await run();
				return { ref, ok: true, id: r.id };
			} catch (e) {
				if (!(e instanceof ProblemError)) throw e;
				const fieldsAt = e.problem.errors?.map((x) => x.path.split('.')[0] ?? x.path);
				return { ref, ok: false, error: { message: e.message, ...(fieldsAt?.length ? { fields: fieldsAt } : {}) } };
			}
		};
		const object: CatalogObject = {
			name: rt,
			label: resolved.label,
			pluralLabel: resolved.pluralLabel,
			...(resolved.description ? { description: resolved.description } : {}),
			capabilities: { ...resolved.operations, query: true, aggregate: true },
		};
		const connector: Connector = {
			manifest: {
				name: `${SHARE_CONNECTOR_PREFIX}${row.id}`,
				label: 'Shared table',
				contractVersion: CONTRACT_VERSION,
				auth: { kind: 'none' },
				capabilities: {
					catalog: true,
					query: true,
					aggregate: true,
					changes: 'none',
					create: row.can_change,
					update: row.can_change,
					delete: row.can_change,
					webhooks: false,
					actions: false,
				},
				limits: { maxPageSize: 500, maxBatchWrite: 200 },
			},
			async catalog(_ctx, req) {
				if (req.object && req.object !== rt) return { objects: [] };
				return { objects: [req.object ? { ...object, fields: fields.map(catalogField) } : object] };
			},
			records: {
				async query(_ctx, req: QueryRequest) {
					const r = await records.list(owner, rt, {
						...opts,
						...(req.filter ? { filter: req.filter } : {}),
						...(req.sort ? { sort: req.sort } : {}),
						...(req.search ? { search: req.search } : {}),
						...(req.cursor ? { cursor: req.cursor } : {}),
						limit: req.pageSize,
					});
					return {
						items: r.items.map((x): VendorRecord => ({ id: x.id, values: values(x, req.fields) })),
						pagination: {
							hasMore: Boolean(r.nextCursor),
							...(r.nextCursor ? { cursor: r.nextCursor } : {}),
							pageSize: req.pageSize,
						},
					};
				},
				async get(_ctx, req) {
					const out: VendorRecord[] = [];
					for (const id of req.ids) {
						const r = await records.get(owner, rt, id, opts).catch((e) => {
							if (e instanceof ProblemError && e.problem.status === 404) return undefined;
							throw e;
						});
						if (r) out.push({ id: r.id, values: values(r, req.fields) });
					}
					return out;
				},
				async aggregate(_ctx, req: AggregateRequest) {
					const q: QueryDef = {
						id: 'qry_shared',
						name: 'shared',
						recordType: rt,
						...(req.filter ? { filter: req.filter } : {}),
						groupBy: req.groupBy,
						measures: req.measures,
						...(req.sort ? { sort: req.sort } : {}),
						...(req.limit ? { limit: req.limit } : {}),
					};
					return (await records.aggregate(owner, q, opts)).rows;
				},
				async create(_ctx, req) {
					const out: WriteResult[] = [];
					for (const r of req.records)
						out.push(await write(r.clientId, () => records.create(owner, rt, r.values, opts)));
					return out;
				},
				async update(_ctx, req) {
					const out: WriteResult[] = [];
					for (const r of req.records)
						out.push(await write(r.id, () => records.update(owner, rt, r.id, r.values, opts)));
					return out;
				},
				async delete(_ctx, req) {
					const out: WriteResult[] = [];
					for (const id of req.ids)
						out.push(
							await write(id, async () => {
								await records.delete(owner, rt, id, opts);
								return { id };
							}),
						);
					return out;
				},
			},
		};
		return {
			connector,
			fetch: () => Promise.reject(new Error('A shared table reads in Sharable, never over the network.')),
		};
	}

	// ---------------------------------------------------------------------------------------------

	private async workspace(ref: string): Promise<{ id: string; slug: string; name: string } | undefined> {
		return this.db.systemRead('table-share-target').run((tx) =>
			tx
				.selectFrom('workspaces')
				.select(['id', 'slug', 'name'])
				.where((eb) => eb.or([eb('id', '=', ref), eb('slug', '=', ref.trim().toLowerCase())]))
				.executeTakeFirst(),
		);
	}

	/** The workspace a data type's table was shared from, when it is someone else's share. */
	private async sharedFrom(p: Principal, recordType: string): Promise<string | undefined> {
		const connector = await this.db.asMember(p).run(async (tx) => {
			const rt = await tx
				.selectFrom('definitions')
				.select('body')
				.where('kind', '=', 'recordType')
				.where('name', '=', recordType)
				.where('archived_at', 'is', null)
				.executeTakeFirst();
			const tableName = (rt?.body as { table?: string } | undefined)?.table;
			if (!tableName) return undefined;
			const table = await tx
				.selectFrom('definitions')
				.select('body')
				.where('kind', '=', 'table')
				.where('name', '=', tableName)
				.where('archived_at', 'is', null)
				.executeTakeFirst();
			const conn = (table?.body as { connection?: { connection: string } } | undefined)?.connection?.connection;
			if (!conn) return undefined;
			return await tx
				.selectFrom('connections')
				.select(['connector', 'account'])
				.where('name', '=', conn)
				.executeTakeFirst();
		});
		if (!connector?.connector.startsWith(SHARE_CONNECTOR_PREFIX)) return undefined;
		return connector.account ?? 'another workspace';
	}

	private async membersByEmail(workspaceId: string, emails: string[]): Promise<{ id: string; email: string }[]> {
		const found = await this.db
			.systemRead('table-share-people')
			.run((tx) =>
				tx.selectFrom('members').select(['id', 'email', 'role']).where('workspace_id', '=', workspaceId).execute(),
			);
		const byEmail = new Map(found.map((m) => [m.email.toLowerCase(), m]));
		const missing = emails.filter((e) => !byEmail.has(e));
		if (missing.length)
			throw new ProblemError('validation', `Not in that workspace: ${missing.join(', ')}.`, [
				{ path: 'people', code: 'invalid', message: 'Only members of that workspace can be named.' },
			]);
		return emails.map((e) => {
			const m = byEmail.get(e) as { id: string; email: string };
			return { id: m.id, email: m.email };
		});
	}

	private async labels(p: Principal): Promise<Map<string, string>> {
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('definitions')
					.select(['name', 'body'])
					.where('kind', '=', 'recordType')
					.where('archived_at', 'is', null)
					.execute(),
			);
		return new Map(rows.map((r) => [r.name, String((r.body as { pluralLabel?: string }).pluralLabel ?? r.name)]));
	}
}

/** A link crosses as the title of the record it points at: its id means nothing in another workspace. */
function referenceText(v: unknown): string | null {
	const one = (x: unknown) =>
		x && typeof x === 'object' ? String((x as { display?: unknown; id?: unknown }).display ?? '') : '';
	if (Array.isArray(v)) return v.map(one).filter(Boolean).join(', ') || null;
	return one(v) || null;
}

/** A field as the other workspace sees it: links and formulas become plain, read-only values. */
function catalogField(f: ResolvedField): CatalogField {
	const plain = f.type === 'reference' || f.computed || Boolean(f.mask);
	const type = f.type === 'reference' || f.mask ? 'text' : f.type;
	return {
		name: f.name,
		label: f.label,
		...(f.description ? { description: f.description } : {}),
		type,
		...(f.options && !f.mask ? { options: f.options } : {}),
		required: plain ? false : f.required,
		createable: !plain && f.createable && !f.readOnly,
		updateable: !plain && f.updateable && !f.readOnly,
		capabilities: plain ? { filter: [], sort: false, search: false, aggregate: false } : f.capabilities,
		classification: f.classification,
		...(f.role ? { role: f.role } : {}),
		source: { connector: 'sharable', nativeName: f.name, nativeType: f.type },
	};
}
