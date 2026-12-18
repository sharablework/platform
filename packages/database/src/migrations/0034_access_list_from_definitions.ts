/**
 * The access list is the one list of named people (§11.6.2). The older lists kept in definitions (an audience's
 * `members`, `authenticated` guests' `emails` and an app role's `members`) move onto it, then leave the definitions
 * and their published versions. Groups named in those lists were never resolved, so they are dropped.
 */
import { randomUUID } from 'node:crypto';
import { type Kysely, sql } from 'kysely';

export const name = '0034_access_list_from_definitions';

type Body = Record<string, unknown>;
type Entry = { memberId?: string; email?: string; level: string };

// biome-ignore lint/suspicious/noExplicitAny: migrations run on any schema
export async function up(db: Kysely<any>): Promise<void> {
	await sql`select set_config('sharable.bypass', 'on', false)`.execute(db);
	try {
		const apps = await db
			.selectFrom('definitions')
			.select(['workspace_id', 'id', 'body'])
			.where('kind', '=', 'app')
			.execute();
		for (const app of apps) {
			const bodies: Body[] = [app.body];
			const versions = await db
				.selectFrom('app_versions')
				.select(['app'])
				.where('workspace_id', '=', app.workspace_id)
				.where('app_id', '=', app.id)
				.orderBy('number', 'desc')
				.limit(1)
				.execute();
			for (const v of versions) bodies.push(v.app);
			const owner = String(app.body.owner ?? '');
			for (const entry of bodies.flatMap(entriesOf)) {
				if (entry.memberId === owner) continue;
				await db
					.insertInto('app_access')
					.values({
						workspace_id: app.workspace_id,
						id: `acc_${randomUUID().replaceAll('-', '')}`,
						app_id: app.id,
						member_id: entry.memberId ?? null,
						email: entry.email ?? null,
						level: entry.level,
						added_by: owner,
						source: JSON.stringify({ migrated: true }),
					})
					.onConflict((oc) => oc.doNothing())
					.execute();
			}
		}

		for (const d of await db.selectFrom('definitions').select(['workspace_id', 'id', 'body']).execute()) {
			const body = strip(d.body);
			if (JSON.stringify(body) !== JSON.stringify(d.body))
				await db
					.updateTable('definitions')
					.set({ body: JSON.stringify(body) })
					.where('workspace_id', '=', d.workspace_id)
					.where('id', '=', d.id)
					.execute();
		}
		const versions = await db
			.selectFrom('app_versions')
			.select(['workspace_id', 'id', 'app', 'local', 'audiences'])
			.execute();
		for (const v of versions) {
			const next = { app: strip(v.app), local: strip(v.local), audiences: strip(v.audiences) };
			if (JSON.stringify(next) !== JSON.stringify({ app: v.app, local: v.local, audiences: v.audiences }))
				await db
					.updateTable('app_versions')
					.set({
						app: JSON.stringify(next.app),
						local: JSON.stringify(next.local),
						audiences: JSON.stringify(next.audiences),
					})
					.where('workspace_id', '=', v.workspace_id)
					.where('id', '=', v.id)
					.execute();
		}
	} finally {
		await sql`select set_config('sharable.bypass', '', false)`.execute(db);
	}
}

/** The people an app definition names in its older lists, at the level each list meant. */
function entriesOf(app: Body): Entry[] {
	const roles = Array.isArray(app.roles) ? (app.roles as Body[]) : [];
	const fallback = roles.find((r) => r.default) ?? roles[0];
	const audience = (app.audience ?? {}) as Body;
	const out: Entry[] = [];
	if (audience.kind === 'members')
		for (const m of (audience.members as string[] | undefined) ?? [])
			out.push({ memberId: m, level: fallback ? `role:${fallback.name}` : 'edit' });
	const guests = (audience.guests ?? {}) as Body;
	if (audience.kind === 'authenticated')
		for (const e of (guests.emails as string[] | undefined) ?? [])
			out.push({ email: e.trim().toLowerCase(), level: fallback ? `role:${fallback.name}` : 'view' });
	// A role's own members come last, so the role they were given wins over the general level.
	const seen = new Map<string, Entry>();
	for (const e of out) seen.set(e.memberId ?? `@${e.email}`, e);
	for (const r of roles)
		for (const m of (r.members as Body[] | undefined) ?? [])
			if (typeof m.member === 'string') seen.set(m.member, { memberId: m.member, level: `role:${r.name}` });
	return [...seen.values()];
}

/** The same JSON without the older lists, wherever an audience or a role sits in it. */
function strip<T>(value: T): T {
	if (Array.isArray(value)) return value.map(strip) as T;
	if (!value || typeof value !== 'object') return value;
	const o: Body = {};
	for (const [k, v] of Object.entries(value as Body)) o[k] = strip(v);
	if (o.kind === 'members') {
		delete o.members;
		delete o.groups;
	}
	if (o.kind === 'authenticated' && o.guests && typeof o.guests === 'object') {
		const { emails: _emails, ...rest } = o.guests as Body;
		if (Object.keys(rest).length) o.guests = rest;
		else delete o.guests;
	}
	if (typeof o.name === 'string' && Array.isArray(o.permissions)) delete o.members;
	return o as T;
}
