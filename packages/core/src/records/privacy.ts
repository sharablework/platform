/**
 * Data subject requests in the data plane (§12.7, §11.3): find a person's records by their personal-data fields,
 * scrub those fields (in the records and in their history), or remove the records and their history. Callers run
 * these in a scope for one workspace and environment; core/privacy.ts decides what may be done.
 */
import type { Tx } from '@sharablework/database';
import type { FieldDef, TableDef } from '@sharablework/metadata';
import { sql } from 'kysely';

export interface SubjectMatch {
	tableId: string;
	id: string;
	values: Record<string, unknown>;
	archived: boolean;
	/** Field ids whose value matched. */
	matched: string[];
}

const PHONE_LIKE = new Set(['phone']);

/** How a value is compared: trimmed and lower case; phone numbers by their digits. */
export function normaliseSubject(s: string): { text: string; digits: string } {
	return { text: s.trim().toLowerCase(), digits: s.replace(/\D/g, '') };
}

/** Records of one table whose personal-data fields equal the subject (archived ones too). */
export async function findSubject(
	tx: Tx,
	scope: { workspaceId: string; environment: string },
	table: TableDef,
	fields: FieldDef[],
	subject: string,
): Promise<SubjectMatch[]> {
	if (!fields.length) return [];
	const { text, digits } = normaliseSubject(subject);
	const conds = fields.map((f) =>
		PHONE_LIKE.has(f.type)
			? digits.length >= 6
				? sql`regexp_replace(coalesce(values->>${f.id}, ''), '\\D', '', 'g') = ${digits}`
				: sql`false`
			: sql`lower(btrim(values->>${f.id})) = ${text}`,
	);
	const rows = await sql<{ id: string; values: Record<string, unknown>; archived_at: Date | null }>`
		select id, values, archived_at from records
		where workspace_id = ${scope.workspaceId} and environment = ${scope.environment} and table_id = ${table.id}
		and (${sql.join(conds, sql` or `)})
		limit 1000
	`.execute(tx);
	return rows.rows.map((r) => ({
		tableId: table.id,
		id: r.id,
		values: r.values,
		archived: Boolean(r.archived_at),
		matched: fields
			.filter((f) => {
				const v = r.values[f.id];
				if (typeof v !== 'string') return false;
				return PHONE_LIKE.has(f.type) ? v.replace(/\D/g, '') === digits : v.trim().toLowerCase() === text;
			})
			.map((f) => f.id),
	}));
}

/** A record's history, oldest first (for a person's copy of what is held about them). */
export async function historyOf(
	tx: Tx,
	scope: { workspaceId: string; environment: string },
	recordId: string,
): Promise<
	{ at: Date; operation: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[]
> {
	return tx
		.selectFrom('record_history')
		.select(['at', 'operation', 'before', 'after'])
		.where('workspace_id', '=', scope.workspaceId)
		.where('environment', '=', scope.environment)
		.where('record_id', '=', recordId)
		.orderBy('at')
		.execute();
}

/**
 * Clear some fields of some records, and the same fields in every history entry of those records, then note it in
 * their history (without the values).
 */
export async function scrubFields(
	tx: Tx,
	scope: { workspaceId: string; environment: string },
	ids: string[],
	fieldIds: string[],
	by: string,
	newId: () => string,
): Promise<void> {
	if (!ids.length || !fieldIds.length) return;
	const nulls = sql`jsonb_build_object(${sql.join(fieldIds.flatMap((f) => [sql`${f}::text`, sql`null::jsonb`]))})`;
	await sql`
		update records set values = values || ${nulls}, version = version + 1, updated_at = now(), updated_by = ${by}
		where workspace_id = ${scope.workspaceId} and environment = ${scope.environment} and id in (${sql.join(ids)})
	`.execute(tx);
	await sql`
		update record_history set
			before = case when before is null then null else before || ${nulls} end,
			after = case when after is null then null else after || ${nulls} end
		where workspace_id = ${scope.workspaceId} and environment = ${scope.environment} and record_id in (${sql.join(ids)})
	`.execute(tx);
	const rows = await tx
		.selectFrom('records')
		.select(['id', 'table_id'])
		.where('workspace_id', '=', scope.workspaceId)
		.where('environment', '=', scope.environment)
		.where('id', 'in', ids)
		.execute();
	for (const r of rows)
		await tx
			.insertInto('record_history')
			.values({
				workspace_id: scope.workspaceId,
				environment: scope.environment,
				id: newId(),
				record_id: r.id,
				table_id: r.table_id,
				principal: by,
				channel: 'api',
				origin: 'system',
				operation: 'update',
				before: null,
				after: null,
				changed: fieldIds,
			})
			.execute();
}

/** Remove records and their whole history, for good. */
export async function purgeRecords(
	tx: Tx,
	scope: { workspaceId: string; environment: string },
	ids: string[],
): Promise<void> {
	if (!ids.length) return;
	await tx
		.deleteFrom('record_history')
		.where('workspace_id', '=', scope.workspaceId)
		.where('environment', '=', scope.environment)
		.where('record_id', 'in', ids)
		.execute();
	await tx
		.deleteFrom('records')
		.where('workspace_id', '=', scope.workspaceId)
		.where('environment', '=', scope.environment)
		.where('id', 'in', ids)
		.execute();
}

/** The record trails of some records (§12.9), steps included, newest first: kept ones and held ones. */
export async function trailsOf(
	tx: Tx,
	scope: { workspaceId: string; environment: string },
	recordIds: string[],
): Promise<Record<string, unknown>[]> {
	if (!recordIds.length) return [];
	const trails = await tx
		.selectFrom('record_trails')
		.selectAll()
		.where('workspace_id', '=', scope.workspaceId)
		.where('environment', '=', scope.environment)
		.where('record_id', 'in', recordIds)
		.orderBy('started_at', 'desc')
		.execute();
	const steps = trails.length
		? await tx
				.selectFrom('record_trail_steps')
				.selectAll()
				.where('workspace_id', '=', scope.workspaceId)
				.where(
					'trail_id',
					'in',
					trails.map((t) => t.id),
				)
				.orderBy('seq')
				.execute()
		: [];
	const live = trails.map((t) => ({
		id: t.id,
		recordId: t.record_id,
		at: new Date(t.started_at).toISOString(),
		operation: t.operation,
		outcome: t.outcome,
		surface: t.surface,
		summary: t.summary,
		steps: steps
			.filter((s) => s.trail_id === t.id)
			.map((s) => ({
				at: new Date(s.at).toISOString(),
				block: s.block,
				kind: s.kind,
				outcome: s.outcome,
				title: s.title,
				detail: s.detail,
			})),
	}));
	const held = await tx
		.selectFrom('record_trails_held')
		.select(['id', 'trail'])
		.where('workspace_id', '=', scope.workspaceId)
		.where('environment', '=', scope.environment)
		.where('record_id', 'in', recordIds)
		.execute();
	const seen = new Set(live.map((t) => t.id));
	return [...live, ...held.filter((h) => !seen.has(h.id)).map((h) => h.trail as Record<string, unknown>)];
}

/** Keep these records' trails past the 7 days (a legal hold, §12.7). */
export async function holdTrails(
	tx: Tx,
	scope: { workspaceId: string; environment: string },
	recordIds: string[],
): Promise<number> {
	const trails = await trailsOf(tx, scope, recordIds);
	let kept = 0;
	for (const t of trails) {
		const r = await tx
			.insertInto('record_trails_held')
			.values({
				workspace_id: scope.workspaceId,
				environment: scope.environment,
				id: String(t.id),
				record_id: String(t.recordId),
				started_at: String(t.at),
				trail: JSON.stringify(t) as never,
			})
			.onConflict((oc) => oc.columns(['workspace_id', 'id']).doNothing())
			.executeTakeFirst();
		kept += Number(r.numInsertedOrUpdatedRows ?? 0);
	}
	return kept;
}

/** Remove these records' trails, kept and held (anonymising or deleting a person's data, §12.7). */
export async function dropTrails(
	tx: Tx,
	scope: { workspaceId: string; environment: string },
	recordIds: string[],
): Promise<void> {
	if (!recordIds.length) return;
	const ids = (
		await tx
			.selectFrom('record_trails')
			.select('id')
			.where('workspace_id', '=', scope.workspaceId)
			.where('environment', '=', scope.environment)
			.where('record_id', 'in', recordIds)
			.execute()
	).map((r) => r.id);
	if (ids.length)
		await tx
			.deleteFrom('record_trail_steps')
			.where('workspace_id', '=', scope.workspaceId)
			.where('trail_id', 'in', ids)
			.execute();
	await tx
		.deleteFrom('record_trails')
		.where('workspace_id', '=', scope.workspaceId)
		.where('environment', '=', scope.environment)
		.where('record_id', 'in', recordIds)
		.execute();
	await tx
		.deleteFrom('record_trails_held')
		.where('workspace_id', '=', scope.workspaceId)
		.where('environment', '=', scope.environment)
		.where('record_id', 'in', recordIds)
		.execute();
}
