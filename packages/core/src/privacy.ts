/**
 * Data subject requests (§12.7): a workspace admin finds what is held about a person by the fields marked as
 * personal data, then gives them a copy, anonymises it, or deletes it, every step in the audit log. A legal hold on a
 * person stops anonymising and deleting until it is released.
 *
 * - **Where it looks.** Every table stored here (native, and copies of connected tables), in every environment,
 *   archived records included, on fields labelled `pii`. Matching is exact (trimmed, any case; phone numbers by
 *   their digits), so a request never sweeps up someone with a similar name.
 * - **What it can't change.** Live tables live in the other system, and a copied table's next sync brings records
 *   back: both are listed as "held in <system>", to be handled there.
 * - **What it keeps.** Requests are logged by a hash of the person's details and a hint, never the details.
 */
import { createHash } from 'node:crypto';
import type { Db } from '@sharablework/database';
import {
	type FieldDef,
	isAdmin,
	newId,
	type Principal,
	ProblemError,
	type TableDef,
	titleField,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from './audit.ts';
import {
	dropTrails,
	findSubject,
	historyOf,
	holdTrails,
	normaliseSubject,
	purgeRecords,
	type SubjectMatch,
	scrubFields,
	trailsOf,
} from './records/privacy.ts';
import { Snapshot } from './snapshot.ts';

export interface SubjectSearch {
	/** What was found, by table and environment. */
	found: {
		table: string;
		label: string;
		environment: string;
		storage: TableDef['storage'];
		records: { id: string; title: string; matched: string[]; archived: boolean }[];
	}[];
	/** Tables whose records are in another system: searched there, not here. */
	elsewhere: { table: string; label: string; system: string }[];
	/** Active legal holds on this person. */
	holds: { id: string; reason: string; createdAt: string }[];
}

export interface PrivacyRequestSummary {
	id: string;
	kind: 'access' | 'anonymise' | 'delete';
	subject: string;
	counts: Record<string, number>;
	createdAt: string;
	createdBy: string;
	/** For a copy: where to download it. */
	file?: boolean;
}

const hashSubject = (workspaceId: string, s: string) =>
	createHash('sha256')
		.update(`${workspaceId}:${normaliseSubject(s).text}`)
		.digest('hex');

/** a•••@example.com, J••• S•••, •••• 0100 */
function hint(s: string): string {
	const t = s.trim();
	const at = t.indexOf('@');
	if (at > 0) return `${t[0]}•••${t.slice(at)}`;
	const digits = t.replace(/\D/g, '');
	if (digits.length >= 6 && digits.length >= t.replace(/\s/g, '').length - 3) return `•••• ${digits.slice(-4)}`;
	return t
		.split(/\s+/)
		.map((w) => `${w[0] ?? ''}•••`)
		.join(' ');
}

const piiFields = (t: TableDef): FieldDef[] =>
	t.fields.filter(
		(f) => f.classification.labels.includes('pii') && !f.computed && !f.formula && !f.lookup && !f.rollup,
	);

export class PrivacyService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
	) {}

	private requireAdmin(p: Principal): void {
		if (!isAdmin(p) || !p.memberId || p.apiKey)
			throw new ProblemError('forbidden', 'Only workspace admins handle requests about personal data.');
	}

	private async environments(workspaceId: string): Promise<string[]> {
		const rows = await this.db
			.systemRead('privacy-environments')
			.run((tx) => tx.selectFrom('environments').select('name').where('workspace_id', '=', workspaceId).execute());
		return rows.map((r) => r.name);
	}

	/** Every match in every environment, with the definitions to read it. */
	private async matches(p: Principal, subject: string) {
		const s = subject.trim();
		if (s.length < 3) throw new ProblemError('validation', 'Give an email address, a phone number or a full name.');
		const out: { environment: string; table: TableDef; match: SubjectMatch }[] = [];
		const elsewhere: SubjectSearch['elsewhere'] = [];
		const envs = await this.environments(p.workspaceId);
		let tables: TableDef[] = [];
		for (const environment of envs) {
			const scope = { workspaceId: p.workspaceId, environment };
			await this.db.forWorkspace(scope, 'privacy-search').run(async (tx) => {
				const snap = await Snapshot.load(tx);
				tables = [...snap.tables.values()];
				for (const table of tables) {
					const fields = piiFields(table);
					if (!fields.length || table.storage === 'live') continue;
					for (const match of await findSubject(tx, scope, table, fields, s)) out.push({ environment, table, match });
				}
			});
		}
		for (const t of tables)
			if (t.storage !== 'native' && piiFields(t).length)
				elsewhere.push({ table: t.name, label: t.pluralLabel, system: t.connection?.connection ?? 'another system' });
		return { out, elsewhere };
	}

	private async holdsFor(p: Principal, subject: string) {
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('legal_holds')
					.select(['id', 'reason', 'created_at'])
					.where('subject', '=', normaliseSubject(subject).text)
					.where('released_at', 'is', null)
					.execute(),
			);
		return rows.map((r) => ({ id: r.id, reason: r.reason, createdAt: r.created_at.toISOString() }));
	}

	/** What is held about a person. */
	async search(p: Principal, subject: string): Promise<SubjectSearch> {
		this.requireAdmin(p);
		const { out, elsewhere } = await this.matches(p, subject);
		const found = new Map<string, SubjectSearch['found'][number]>();
		for (const { environment, table, match } of out) {
			const key = `${environment}:${table.id}`;
			let g = found.get(key);
			if (!g) {
				g = { table: table.name, label: table.pluralLabel, environment, storage: table.storage, records: [] };
				found.set(key, g);
			}
			const title = titleField(table);
			g.records.push({
				id: match.id,
				title: String((title && match.values[title.id]) ?? 'Untitled'),
				matched: match.matched.map((id) => table.fields.find((f) => f.id === id)?.label ?? id),
				archived: match.archived,
			});
		}
		return { found: [...found.values()], elsewhere, holds: await this.holdsFor(p, subject) };
	}

	private async log(
		p: Principal,
		kind: PrivacyRequestSummary['kind'],
		subject: string,
		counts: Record<string, number>,
		result: Record<string, unknown> | null,
	): Promise<string> {
		const id = newId('dsr');
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.insertInto('privacy_requests')
				.values({
					workspace_id: p.workspaceId,
					id,
					kind,
					subject_hash: hashSubject(p.workspaceId, subject),
					subject_hint: hint(subject),
					counts: JSON.stringify(counts),
					result: result ? JSON.stringify(result) : null,
					created_by: p.memberId as string,
				})
				.execute();
			await audit(tx, p, {
				action: `privacy.${kind}`,
				targetKind: 'person',
				targetId: hashSubject(p.workspaceId, subject).slice(0, 16),
				detail: { request: id, ...counts },
			});
		});
		return id;
	}

	/** A copy of everything held about a person (JSON): each record, all its fields, and its history. */
	async access(p: Principal, subject: string): Promise<PrivacyRequestSummary> {
		this.requireAdmin(p);
		const { out } = await this.matches(p, subject);
		const records = [];
		for (const { environment, table, match } of out) {
			const byName = (v: Record<string, unknown> | null) =>
				v ? Object.fromEntries(table.fields.map((f) => [f.name, v[f.id] ?? null])) : null;
			const scope = { workspaceId: p.workspaceId, environment };
			const [history, trails] = await this.db
				.forWorkspace(scope, 'privacy-access')
				.run(async (tx) => [await historyOf(tx, scope, match.id), await trailsOf(tx, scope, [match.id])] as const);
			records.push({
				table: table.pluralLabel,
				environment,
				id: match.id,
				archived: match.archived,
				values: byName(match.values),
				history: history.map((h) => ({
					at: h.at.toISOString(),
					operation: h.operation,
					before: byName(h.before),
					after: byName(h.after),
				})),
				// How each recent change moved through the apps (§12.9).
				trails,
			});
		}
		const doc = { subject: subject.trim(), generatedAt: new Date().toISOString(), records };
		const blob = await this.host.blobs.put(new TextEncoder().encode(JSON.stringify(doc, null, 2)), {
			contentType: 'application/json',
		});
		const id = await this.log(p, 'access', subject, { records: records.length }, { blob });
		return this.summary(p, id);
	}

	/** The copy made for a person, to send them. */
	async file(p: Principal, id: string): Promise<{ bytes: Uint8Array; filename: string }> {
		this.requireAdmin(p);
		const row = await this.db
			.asMember(p)
			.run((tx) => tx.selectFrom('privacy_requests').selectAll().where('id', '=', id).executeTakeFirst());
		const blob = (row?.result as { blob?: string } | null)?.blob;
		if (row?.kind !== 'access' || !blob) throw new ProblemError('notFound', 'There is no such copy.');
		const bytes = await this.host.blobs.get(blob);
		if (!bytes) throw new ProblemError('notFound', 'This copy is gone. Make it again.');
		return { bytes, filename: `personal-data-${row.created_at.toISOString().slice(0, 10)}.json` };
	}

	private async checkHolds(p: Principal, subject: string): Promise<void> {
		const holds = await this.holdsFor(p, subject);
		if (holds.length)
			throw new ProblemError(
				'conflict',
				`A legal hold keeps this person's records (${holds.map((h) => h.reason).join('; ')}). Release it first.`,
			);
	}

	/** Clear the person's personal-data fields wherever they appear, history included. The records stay. */
	async anonymise(p: Principal, subject: string): Promise<PrivacyRequestSummary> {
		return this.change(p, subject, 'anonymise');
	}

	/** Delete the person's records and their history, for good. */
	async erase(p: Principal, subject: string): Promise<PrivacyRequestSummary> {
		return this.change(p, subject, 'delete');
	}

	private async change(p: Principal, subject: string, kind: 'anonymise' | 'delete'): Promise<PrivacyRequestSummary> {
		this.requireAdmin(p);
		await this.checkHolds(p, subject);
		const { out } = await this.matches(p, subject);
		const by = `privacy:${p.memberId}`;
		let changed = 0;
		let skipped = 0;
		const groups = new Map<string, { environment: string; table: TableDef; ids: string[] }>();
		for (const { environment, table, match } of out) {
			// A copy of another system's table comes back with the next sync: handled in that system.
			if (table.storage !== 'native') {
				skipped++;
				continue;
			}
			const key = `${environment}:${table.id}`;
			const g = groups.get(key) ?? { environment, table, ids: [] };
			g.ids.push(match.id);
			groups.set(key, g);
		}
		for (const g of groups.values()) {
			const scope = { workspaceId: p.workspaceId, environment: g.environment };
			await this.db.writeAs(scope).run(async (tx) => {
				// Record trails hold the same values (§12.9): they go, either way.
				await dropTrails(tx, scope, g.ids);
				if (kind === 'delete') await purgeRecords(tx, scope, g.ids);
				else
					await scrubFields(
						tx,
						scope,
						g.ids,
						piiFields(g.table).map((f) => f.id),
						by,
						() => newId('chg'),
					);
			});
			changed += g.ids.length;
		}
		const id = await this.log(p, kind, subject, { records: changed, elsewhere: skipped }, null);
		return this.summary(p, id);
	}

	private async summary(p: Principal, id: string): Promise<PrivacyRequestSummary> {
		const r = (await this.requests(p)).find((x) => x.id === id);
		if (!r) throw new ProblemError('notFound', 'There is no such request.');
		return r;
	}

	/** Requests handled, newest first. */
	async requests(p: Principal): Promise<PrivacyRequestSummary[]> {
		this.requireAdmin(p);
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('privacy_requests')
					.innerJoin('members', 'members.id', 'privacy_requests.created_by')
					.select([
						'privacy_requests.id',
						'privacy_requests.kind',
						'privacy_requests.subject_hint',
						'privacy_requests.counts',
						'privacy_requests.result',
						'privacy_requests.created_at',
						'members.display_name',
					])
					.orderBy('privacy_requests.created_at', 'desc')
					.limit(200)
					.execute(),
			);
		return rows.map((r) => ({
			id: r.id,
			kind: r.kind,
			subject: r.subject_hint,
			counts: r.counts,
			createdAt: r.created_at.toISOString(),
			createdBy: r.display_name,
			...(r.kind === 'access' && r.result ? { file: true } : {}),
		}));
	}

	// ---------------------------------------------------------------------------------------------
	// Legal holds
	// ---------------------------------------------------------------------------------------------

	async holds(p: Principal): Promise<{ id: string; subject: string; reason: string; createdAt: string }[]> {
		this.requireAdmin(p);
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx.selectFrom('legal_holds').selectAll().where('released_at', 'is', null).orderBy('created_at').execute(),
			);
		return rows.map((r) => ({ id: r.id, subject: r.subject, reason: r.reason, createdAt: r.created_at.toISOString() }));
	}

	async hold(p: Principal, subject: string, reason: string): Promise<{ id: string }> {
		this.requireAdmin(p);
		if (!reason.trim()) throw new ProblemError('validation', 'Say why the records are held (a case or matter).');
		const id = newId('hld');
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.insertInto('legal_holds')
				.values({
					workspace_id: p.workspaceId,
					id,
					subject: normaliseSubject(subject).text,
					reason: reason.trim(),
					created_by: p.memberId as string,
				})
				.execute();
			await audit(tx, p, {
				action: 'privacy.hold',
				targetKind: 'person',
				targetId: hashSubject(p.workspaceId, subject).slice(0, 16),
				detail: { hold: id, reason: reason.trim() },
			});
		});
		await this.keepTrailsFor(p, subject);
		return { id };
	}

	/** A held person's record trails stay past the 7 days (§12.7, §12.9). */
	private async keepTrailsFor(p: Principal, subject: string): Promise<number> {
		const { out } = await this.matches(p, subject);
		let kept = 0;
		const byEnv = new Map<string, string[]>();
		for (const { environment, match } of out) byEnv.set(environment, [...(byEnv.get(environment) ?? []), match.id]);
		for (const [environment, ids] of byEnv) {
			const scope = { workspaceId: p.workspaceId, environment };
			kept += await this.db.writeAs(scope).run((tx) => holdTrails(tx, scope, ids));
		}
		return kept;
	}

	/**
	 * Before the daily drop of old trails: every held person's trails are copied to keep (the store calls this). Runs as
	 * the system, workspace by workspace.
	 */
	async keepHeldTrails(): Promise<void> {
		const holds = await this.db
			.systemRead('privacy-held-trails')
			.run((tx) =>
				tx.selectFrom('legal_holds').select(['workspace_id', 'subject']).where('released_at', 'is', null).execute(),
			);
		for (const h of holds) {
			const p: Principal = {
				workspaceId: h.workspace_id,
				environment: 'production',
				appRoles: [],
				actor: 'automation',
				workspaceRole: 'admin',
			};
			await this.keepTrailsFor(p, h.subject).catch(() => 0);
		}
	}

	async release(p: Principal, id: string): Promise<void> {
		this.requireAdmin(p);
		await this.db.writeAs(p).run(async (tx) => {
			const r = await tx
				.updateTable('legal_holds')
				.set({ released_at: new Date(), released_by: p.memberId as string })
				.where('id', '=', id)
				.where('released_at', 'is', null)
				.returning('id')
				.executeTakeFirst();
			if (!r) throw new ProblemError('notFound', 'There is no such hold.');
			await audit(tx, p, { action: 'privacy.release', targetKind: 'hold', targetId: id });
		});
		// Trails kept for the hold go, unless another hold on the same person still needs them.
		const held = await this.db
			.asMember(p)
			.run((tx) =>
				tx.selectFrom('legal_holds').select(['subject', 'released_at']).where('id', '=', id).executeTakeFirst(),
			);
		if (held && !(await this.holdsFor(p, held.subject)).length) {
			const { out } = await this.matches(p, held.subject);
			for (const { environment, match } of out) {
				const scope = { workspaceId: p.workspaceId, environment };
				await this.db
					.writeAs(scope)
					.run((tx) =>
						tx
							.deleteFrom('record_trails_held')
							.where('workspace_id', '=', p.workspaceId)
							.where('environment', '=', environment)
							.where('record_id', '=', match.id)
							.execute(),
					);
			}
		}
	}
}
