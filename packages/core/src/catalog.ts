/**
 * The catalog (§4.3) and installing tables from it (§10.9 `browse_catalog`, `install_table`): pick an object from a
 * connection, and Sharable makes a `live` table (read from the vendor on each request) or a `synced` one (copied into
 * Sharable on a schedule, §13.1) for it, with its data type and views. Installing again switches between the two. Links to objects already
 * installed from the same connection become links; others stay as the linked record's id until that object is
 * installed too, and then become links.
 */
import type { CatalogField, CatalogObject } from '@sharablework/connector-sdk';
import type { Db } from '@sharablework/database';
import {
	defaultCapabilities,
	type FieldDef,
	newId,
	type Principal,
	ProblemError,
	RESERVED_FIELD_NAMES,
	suggestClassification,
	type TableDef,
	toApiName,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { sql } from 'kysely';
import type { ConnectionsService } from './connections.ts';
import type { DefinitionsService, WriteOptions } from './definitions.ts';
import { appRecordTypes } from './records/access.ts';
import { Snapshot } from './snapshot.ts';
import type { StreamsService } from './streams.ts';

/** How often a newly synced table is copied again, unless the builder says otherwise. */
const DEFAULT_SYNC = { schedule: { everyMinutes: 15 }, deletionStrategy: 'archive' as const };

/** An unlinked reference keeps its target in its native type, so it can be linked later. */
const UNLINKED = /^reference\(([^)]+)\)$/;

/** Once a day, connected tables are checked against their systems for changed fields (§8.12). */
export const CATALOG_REFRESH_JOB = 'catalog.refresh';

/** Who refreshes tables on the daily check: the workspace's automation, as an admin. */
function refreshPrincipal(workspaceId: string): Principal {
	return {
		workspaceId,
		environment: 'production',
		workspaceRole: 'admin',
		appRoles: [],
		actor: 'automation',
		displayName: 'Sharable',
	};
}

export class CatalogService {
	constructor(
		private readonly connections: ConnectionsService,
		private readonly definitions: DefinitionsService,
		private readonly streams?: StreamsService,
		private readonly db?: Db,
		private readonly host?: Host,
	) {
		host?.jobs.handle(CATALOG_REFRESH_JOB, async () => {
			await this.refreshAll();
		});
	}

	async start(): Promise<void> {
		await this.host?.jobs.schedule(CATALOG_REFRESH_JOB, '17 4 * * *');
	}

	/**
	 * Check one connected table against its system now (§8.12): new fields are added, changes there are taken, and a
	 * field deleted there (or whose type changed) is marked unavailable at source. When that breaks something, every
	 * app using the table gets a notice naming what is affected.
	 */
	async refresh(
		p: Principal,
		tableName: string,
		opts: WriteOptions = {},
	): Promise<{ table: string; drift: Drift; breaking: boolean; notified: string[] }> {
		const snap = await this.definitions.snapshot(p);
		const table = snap.table(tableName);
		if (!table?.connection || table.storage === 'native')
			throw new ProblemError('validation', `${table?.label ?? tableName} doesn't come from a connection.`);
		const conn = (await this.connections.list(p)).find(
			(c) => c.name === table.connection?.connection && c.status === 'active',
		);
		if (!conn)
			throw new ProblemError(
				'unavailable',
				`${table.label}'s connection needs connecting again before it can be checked.`,
			);
		const r = await this.install(
			p,
			{ connection: conn.id, object: table.connection.object, storage: table.storage },
			opts,
		);
		const drift = r.drift ?? { added: [], removed: [], retyped: [], restored: [], changed: [] };
		const breaking = isBreaking(drift);
		const notified = breaking ? await this.notify(p, table, drift, conn.connectorLabel) : [];
		return { table: table.name, drift, breaking, notified };
	}

	/** The daily check: every connected table in every workspace. A table whose check fails is skipped until tomorrow. */
	async refreshAll(): Promise<{ checked: number; failed: number }> {
		if (!this.db) return { checked: 0, failed: 0 };
		const rows = await this.db
			.systemRead('catalog-refresh')
			.run((tx) =>
				tx
					.selectFrom('definitions')
					.select(['workspace_id', 'name'])
					.where('kind', '=', 'table')
					.where('archived_at', 'is', null)
					.where(sql<boolean>`body ->> 'storage' in ('live', 'synced')`)
					.execute(),
			);
		let checked = 0;
		let failed = 0;
		for (const r of rows) {
			try {
				await this.refresh(refreshPrincipal(r.workspace_id), r.name, { origin: 'system' });
				checked++;
			} catch {
				failed++;
			}
		}
		return { checked, failed };
	}

	/** An upgrade notice (kind `source_drift`) for each app using the table, with what in it the change affects. */
	private async notify(p: Principal, table: TableDef, drift: Drift, system: string): Promise<string[]> {
		if (!this.db) return [];
		const gone = new Set([...drift.removed, ...drift.retyped]);
		const fields = table.fields.filter((f) => gone.has(f.label)).map((f) => f.name);
		return this.db.writeAs(p).run(async (tx) => {
			const snap = await Snapshot.load(tx);
			const notified: string[] = [];
			for (const app of snap.apps.values()) {
				const types = [...appRecordTypes(app)].map((n) => snap.recordType(n)).filter((rt) => rt?.table === table.name);
				if (!types.length) continue;
				const references = types.flatMap((rt) =>
					(rt?.fields ?? [])
						.filter((f) => fields.includes(f.field))
						.map((f) => `${rt?.label}: ${table.fields.find((x) => x.name === f.field)?.label ?? f.field}`),
				);
				const asset = `table:${table.name}`;
				await tx
					.updateTable('upgrade_notices')
					.set({ status: 'superseded', updated_at: new Date() })
					.where('consumer_app', '=', app.id)
					.where('asset', '=', asset)
					.where('kind', '=', 'source_drift')
					.where('status', '=', 'open')
					.execute();
				await tx
					.insertInto('upgrade_notices')
					.values({
						workspace_id: p.workspaceId,
						id: newId('evt'),
						kind: 'source_drift',
						consumer_app: app.id,
						asset,
						from_version: '-',
						to_version: '-',
						changes: JSON.stringify([
							...drift.removed.map((l) => ({
								path: l,
								kind: 'removed',
								breaking: true,
								reason: `Deleted in ${system}`,
								level: 'major',
							})),
							...drift.retyped.map((l) => ({
								path: l,
								kind: 'changed',
								breaking: true,
								reason: `Its type changed in ${system}`,
								level: 'major',
							})),
						]) as never,
						impact: JSON.stringify({ broken: references, noImpact: references.length === 0, system }) as never,
						suggested_fixes: JSON.stringify([
							references.length
								? `These now show as empty and can't be changed: ${references.join('; ')}. Take them out of the app, or use another field.`
								: 'Nothing in this app uses them: no change needed.',
						]) as never,
					})
					.execute();
				notified.push(app.slug);
			}
			return notified;
		});
	}

	/** Objects on a connection, or one object's fields (sanitized to valid Sharable table field definitions). */
	async browse(p: Principal, connectionId: string, object?: string): Promise<CatalogObject[]> {
		const conn = await this.connections.byId(p, connectionId);
		const r = await this.connections.call(p, conn, () =>
			conn.handle.connector.catalog(conn.ctx, object ? { object } : {}),
		);
		return r.objects.map(sanitizeCatalogObject);
	}

	/** Make a live or synced table for one object, with its data type and views. */
	async install(
		p: Principal,
		a: {
			connection: string;
			object: string;
			name?: string;
			label?: string;
			storage?: 'live' | 'synced';
			userConnection?: 'shared' | 'perUser';
		},
		opts: WriteOptions = {},
	): Promise<{
		table: string;
		created: boolean;
		linked: string[];
		storage: 'live' | 'synced';
		userConnection: 'shared' | 'perUser';
		drift?: Drift;
	}> {
		const summaries = await this.connections.list(p);
		const summary = summaries.find((c) => c.id === a.connection || c.name === a.connection);
		if (!summary)
			throw new ProblemError('notFound', `There is no connection '${a.connection}'.`, undefined, {
				nextTool: 'list_connections',
			});
		const [obj] = await this.browse(p, summary.id, a.object);
		if (!obj?.fields?.length)
			throw new ProblemError('notFound', `${summary.connectorLabel} has no object '${a.object}'.`, undefined, {
				nextTool: 'browse_catalog',
			});
		const snap = await this.definitions.snapshot(p);
		const installed = connectedTables(snap, summary.name);
		const existing = installed.find((t) => t.connection?.object === a.object);
		const storage = a.storage ?? (existing?.storage === 'synced' ? 'synced' : (obj.defaultStorage ?? 'live'));
		const userConnection =
			a.userConnection ?? existing?.connection?.userConnection ?? obj.defaultUserConnection ?? 'shared';
		const { manifest } = (await this.connections.byId(p, summary.id)).handle.connector;
		if (storage === 'synced' && manifest.capabilities.changes !== 'cursor')
			throw new ProblemError(
				'validation',
				`${summary.connectorLabel} can't be copied into Sharable yet. Read it live instead.`,
			);
		let name = existing?.name ?? a.name ?? toApiName(obj.label);
		if (!existing) for (let i = 2; snap.table(name); i++) name = withSuffix(toApiName(obj.label), `_${i}`);
		// A synced copy is in Postgres: every field can be filtered and sorted like a native one.
		const fields = obj.fields.map((f) => {
			const field = toTableField(f, installed);
			return storage === 'synced'
				? { ...field, capabilities: defaultCapabilities(field.type as FieldDef['type']) }
				: field;
		});
		// Changes go through to the vendor (write-through) where both the connector and the object allow them.
		const capabilities = {
			create: Boolean(manifest.capabilities.create && obj.capabilities.create),
			update: Boolean(manifest.capabilities.update && obj.capabilities.update),
			delete: Boolean(manifest.capabilities.delete && obj.capabilities.delete),
			query: true,
			aggregate: obj.capabilities.aggregate,
		};
		const merged = existing
			? mergeFields(existing.fields, fields, summary.connectorLabel, new Date().toISOString())
			: undefined;
		const r = await this.definitions.put(
			p,
			'table',
			name,
			{
				label: a.label ?? existing?.label ?? obj.label,
				pluralLabel: existing?.pluralLabel ?? obj.pluralLabel ?? `${obj.label}s`,
				...(obj.description ? { description: obj.description } : {}),
				storage,
				connection: {
					connection: summary.name,
					object: a.object,
					...(userConnection === 'perUser' ? { userConnection } : {}),
				},
				capabilities,
				...(storage === 'synced'
					? {
							sync: existing?.sync ?? {
								schedule: obj.defaultSync?.schedule ?? DEFAULT_SYNC.schedule,
								deletionStrategy: obj.defaultSync?.deletionStrategy ?? DEFAULT_SYNC.deletionStrategy,
							},
						}
					: {}),
				fields: merged?.fields ?? fields,
			},
			{
				...opts,
				summary:
					existing && existing.storage !== storage
						? storage === 'synced'
							? `Copied ${obj.pluralLabel ?? obj.label} from ${summary.connectorLabel} into Sharable`
							: `Read ${obj.pluralLabel ?? obj.label} live from ${summary.connectorLabel}`
						: existing
							? `Refreshed ${existing.pluralLabel} from ${summary.connectorLabel}${merged ? driftSummary(merged.drift) : ''}`
							: `Added ${obj.pluralLabel ?? obj.label} from ${summary.connectorLabel}`,
			},
		);
		// A first copy, or a switch to copying, starts syncing; refreshing a table already copied leaves its sync be.
		if (storage === 'synced' && existing?.storage !== 'synced') await this.streams?.started(p, name);
		// The system's own record id is there for links and lookups, not to read: left out of the new views.
		if (r.created) {
			const keys = new Set(fields.filter((f) => f.role === 'key' && f.type === 'text').map((f) => f.name as string));
			for (const kind of ['list', 'detail', 'form'] as const) {
				const viewName = `${name}_${kind}`;
				const view = (await this.definitions.get(p, 'view', viewName).catch(() => undefined))?.definition as
					| Record<string, unknown>
					| undefined;
				if (!view) continue;
				const patch: Record<string, unknown> = {};
				if (Array.isArray(view.columns))
					patch.columns = (view.columns as { field: string }[]).filter((c) => !keys.has(c.field));
				if (Array.isArray(view.sections))
					patch.sections = (
						view.sections as { kind: string; layout?: { rows: { cells: { field?: string }[] }[] } }[]
					).map((sec) =>
						sec.kind === 'fields' && sec.layout
							? {
									...sec,
									layout: {
										...sec.layout,
										rows: sec.layout.rows
											.map((row) => ({ ...row, cells: row.cells.filter((c) => !c.field || !keys.has(c.field)) }))
											.filter((row) => row.cells.length),
									},
								}
							: sec,
					);
				await this.definitions.put(p, 'view', viewName, patch, { ...opts, summary: `Left out the record id` });
			}
		}
		// Tables installed earlier that point at this object now link to it.
		const linked: string[] = [];
		for (const t of installed) {
			if (t.name === name) continue;
			const relink = t.fields.some((f) => UNLINKED.exec(f.source?.nativeType ?? '')?.[1] === a.object);
			if (!relink) continue;
			await this.definitions.put(
				p,
				'table',
				t.name,
				{
					fields: t.fields.map((f) =>
						UNLINKED.exec(f.source?.nativeType ?? '')?.[1] === a.object
							? {
									...f,
									type: 'reference',
									reference: { targets: [name], cardinality: 'one' },
									source: { ...(f.source as NonNullable<FieldDef['source']>), nativeType: 'reference' },
									capabilities: {
										...f.capabilities,
										filter: ['eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty'],
										search: false,
									},
								}
							: f,
					),
				},
				{ ...opts, summary: `Linked ${t.pluralLabel} to ${obj.pluralLabel ?? obj.label}` },
			);
			linked.push(t.name);
		}
		return {
			table: name,
			created: Boolean(r.created),
			linked,
			storage,
			userConnection,
			...(merged ? { drift: merged.drift } : {}),
		};
	}
}

export function connectedTables(snap: Snapshot, connection: string): TableDef[] {
	return snap.tableNames().flatMap((n) => {
		const t = snap.table(n);
		return t && t.storage !== 'native' && t.connection?.connection === connection ? [t] : [];
	});
}

const RESERVED = new Set(RESERVED_FIELD_NAMES);
const MAX_API_NAME = 63;

function withSuffix(base: string, suffix: string): string {
	const clean = base.slice(0, Math.max(1, MAX_API_NAME - suffix.length)).replace(/_+$/, '') || 'field';
	return `${clean}${suffix}`;
}

function uniqueSafeFieldName(rawName: string, nativeName: string | undefined, taken: Set<string>): string {
	let base = toApiName(rawName || nativeName || 'field');
	if (RESERVED.has(base)) {
		// Prefer the native name when it yields a distinct, non-reserved name (e.g. Salesforce CreatedById → created_by_id).
		const fromNative = nativeName ? toApiName(nativeName) : '';
		base = fromNative && !RESERVED.has(fromNative) ? fromNative : withSuffix(base, '_field');
	}
	let name = base;
	for (let i = 2; taken.has(name) || RESERVED.has(name); i++) {
		name = withSuffix(base, `_${i}`);
	}
	taken.add(name);
	return name;
}

/**
 * Normalize connector catalog fields so any real vendor schema installs cleanly: de-collide reserved API names
 * (`created_by`, `id`, `version`, …) and duplicates within 63 chars, dedupe/clean picklist options (allowing custom
 * values when a vendor picklist has no active choices), and clamp constraints to valid bounds.
 */
export function sanitizeCatalogObject(obj: CatalogObject): CatalogObject {
	if (!obj.fields?.length) return obj;
	const taken = new Set<string>();
	const fields: CatalogField[] = obj.fields.map((f) => {
		const name = uniqueSafeFieldName(f.name, f.source?.nativeName, taken);
		const label = f.label?.trim() || f.source?.nativeName || name;
		let constraints = f.constraints ? { ...f.constraints } : undefined;
		if (constraints) {
			if (constraints.maxLength !== undefined) {
				if (
					typeof constraints.maxLength !== 'number' ||
					!Number.isFinite(constraints.maxLength) ||
					constraints.maxLength < 1
				) {
					delete constraints.maxLength;
				} else {
					constraints.maxLength = Math.trunc(constraints.maxLength);
				}
			}
			if (constraints.scale !== undefined) {
				if (typeof constraints.scale !== 'number' || !Number.isFinite(constraints.scale)) {
					delete constraints.scale;
				} else {
					constraints.scale = Math.max(0, Math.min(10, Math.trunc(constraints.scale)));
				}
			}
		}
		let options = f.options;
		if (f.type === 'select' || f.type === 'multiSelect') {
			const seen = new Set<string>();
			const cleaned = (f.options ?? []).flatMap((o) => {
				const value = o.value?.trim();
				if (!value || seen.has(value)) return [];
				seen.add(value);
				return [{ ...o, value, label: o.label?.trim() || value }];
			});
			options = cleaned.length ? cleaned : undefined;
			if (!options?.length) {
				constraints = { ...(constraints ?? {}), allowCustom: true };
			}
		}
		const hasConstraints = Boolean(constraints && Object.keys(constraints).length > 0);
		const out: CatalogField = {
			...f,
			name,
			label,
		};
		if (hasConstraints) out.constraints = constraints;
		else delete out.constraints;
		if (options) out.options = options;
		else delete out.options;
		return out;
	});
	return { ...obj, fields };
}

/** A catalog field as a table field: links to installed objects become links; others keep the id as text. */
function toTableField(f: CatalogField, installed: TableDef[]): Record<string, unknown> {
	// Connector hints first, then name and type patterns (§12.1 automatic detection).
	const base = { ...f, classification: f.classification ?? suggestClassification(f.name, f.type) };
	if (f.type !== 'reference') return base;
	const target = f.reference?.targets[0];
	const table = target ? installed.find((t) => t.connection?.object === target) : undefined;
	if (table) return { ...base, reference: { targets: [table.name], cardinality: 'one' } };
	const { reference: _r, ...rest } = base;
	return {
		...rest,
		type: 'text',
		source: { ...f.source, nativeType: target ? `reference(${target})` : f.source.nativeType },
		capabilities: { ...f.capabilities, filter: ['eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty'], search: false },
	};
}

/** What changed in a connected object's fields since it was installed or last refreshed (§8.12), by label. */
export interface Drift {
	added: string[];
	/** Gone from the system: marked unavailable at source. */
	removed: string[];
	/** Their type changed there: the old field is marked unavailable, and a new one added next to it. */
	retyped: string[];
	/** Back in the system after being gone. */
	restored: string[];
	/** Options, labels there, or whether they can be set, changed. */
	changed: string[];
}

export function isBreaking(d: Drift): boolean {
	return d.removed.length > 0 || d.retyped.length > 0;
}

function driftSummary(d: Drift): string {
	const parts = [
		d.added.length ? `added ${d.added.join(', ')}` : '',
		d.removed.length ? `${d.removed.join(', ')} deleted there` : '',
		d.retyped.length ? `${d.retyped.join(', ')} changed type there` : '',
		d.restored.length ? `${d.restored.join(', ')} back` : '',
		d.changed.length ? `${d.changed.join(', ')} changed` : '',
	].filter(Boolean);
	return parts.length ? `: ${parts.join('; ')}` : '';
}

/** Native types compared as kinds: a link not yet linked (`reference(X)`) is the same kind as a link. */
const kindOf = (t: string) => (UNLINKED.test(t) ? 'reference' : t);

/**
 * Refreshing an installed object (§8.12): fields keep their ids, names and labels and what people set on them, and
 * take the system's options and rules. Nothing is dropped: a field gone from the system is marked unavailable at
 * source, so the views and rules that use it keep working; a field whose type changed there becomes a new field next
 * to the old one. Fields made in Sharable (formulas) stay.
 */
function mergeFields(
	current: FieldDef[],
	fresh: Record<string, unknown>[],
	system: string,
	now: string,
): { fields: Record<string, unknown>[]; drift: Drift } {
	const drift: Drift = { added: [], removed: [], retyped: [], restored: [], changed: [] };
	const freshByNative = new Map(fresh.map((f) => [(f.source as { nativeName: string }).nativeName, f]));
	const taken = new Set(current.map((f) => f.name));
	const unique = (base: string, nativeName?: string) => uniqueSafeFieldName(base, nativeName, taken);
	const out: Record<string, unknown>[] = [];
	const newcomers: Record<string, unknown>[] = [];
	for (const prev of current) {
		if (!prev.source) {
			out.push(prev);
			continue;
		}
		const f = freshByNative.get(prev.source.nativeName);
		const gone = (reason: string) => ({
			...prev,
			source: { ...prev.source, unavailable: prev.source?.unavailable ?? { since: now, reason } },
		});
		if (!f) {
			if (!prev.source.unavailable) drift.removed.push(prev.label);
			out.push(gone(`Deleted in ${system}`));
			continue;
		}
		freshByNative.delete(prev.source.nativeName);
		const fs = f.source as NonNullable<FieldDef['source']>;
		if (kindOf(fs.nativeType) !== kindOf(prev.source.nativeType)) {
			if (!prev.source.unavailable) drift.retyped.push(prev.label);
			out.push(gone(`Its type changed in ${system}`));
			newcomers.push({ ...f, name: unique(prev.name, fs.nativeName), label: prev.label });
			continue;
		}
		if (prev.source.unavailable) drift.restored.push(prev.label);
		const next = {
			...f,
			id: prev.id,
			name: prev.name,
			label: prev.label,
			// A classification someone confirmed stays theirs.
			...(prev.classification?.source === 'confirmed' ? { classification: prev.classification } : {}),
		};
		const same = (k: string) =>
			JSON.stringify((prev as Record<string, unknown>)[k] ?? null) === JSON.stringify(f[k] ?? null);
		if (!prev.source.unavailable && !['options', 'required', 'createable', 'updateable', 'constraints'].every(same))
			drift.changed.push(prev.label);
		out.push(next);
	}
	for (const f of freshByNative.values()) {
		drift.added.push(String(f.label));
		newcomers.push({
			...f,
			name: unique(String(f.name), (f.source as { nativeName?: string } | undefined)?.nativeName),
		});
	}
	return { fields: [...out, ...newcomers], drift };
}
