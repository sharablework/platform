/**
 * Proposals (§10.4): a data write that a person's own AI assistant prepared, which that person confirms. A record
 * type asks for them with `ai.confirmWrites`. They are never used for publishing or definition changes, and never go
 * to anyone else.
 *
 * - The write is checked when it is proposed (it runs and is rolled back), so the person is never asked to confirm
 *   something that can't be saved, and sees exactly what will change.
 * - Confirming takes a one-time token that the server hands only to the confirmation widget, in the tool result's
 *   `_meta`, which the model never sees. The web app confirms without one: the person is there, signed in.
 * - A proposal expires after a day.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '@sharablework/database';
import {
	type Channel,
	isProblemError,
	newId,
	type Principal,
	ProblemError,
	type ResolvedRecordType,
} from '@sharablework/metadata';
import type { RecordOutput, RecordPrincipal, RecordsService } from './records/service.ts';

export const PROPOSAL_TTL_HOURS = 24;
/** How long reading untrusted text makes a conversation's writes need confirming (D24). */
export const UNTRUSTED_TTL_MINUTES = 60;

/** A record write, or using an action (§9.3) that asks to be confirmed (`ai.confirm`). */
export type ProposalOperation = 'create' | 'update' | 'delete' | 'action';
export type ProposalStatus = 'pending' | 'confirmed' | 'dismissed' | 'expired' | 'failed';

export interface ProposalChange {
	field: string;
	label: string;
	from?: string;
	to?: string;
}

export interface Proposal {
	id: string;
	app: string;
	operation: ProposalOperation;
	recordType: string;
	recordTypeLabel: string;
	recordId?: string;
	/** The record's title: what the person recognises it by. */
	title: string;
	changes: ProposalChange[];
	status: ProposalStatus;
	createdAt: string;
	expiresAt: string;
	origin: { server: 'app-mcp' | 'internal'; host?: string; model?: string; reason?: string };
	error?: string;
	/** Once confirmed: the record written. */
	result?: { recordId?: string; output?: unknown };
	/** Actions: which one, as people see it. */
	action?: { name: string; label: string };
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** A value as a person reads it: references by their title, lists joined. */
function shown(v: unknown): string | undefined {
	if (v === null || v === undefined || v === '') return undefined;
	if (Array.isArray(v)) return v.map(shown).filter(Boolean).join(', ') || undefined;
	if (typeof v === 'object') {
		const o = v as { display?: unknown; label?: unknown; id?: unknown };
		return String(o.display ?? o.label ?? o.id ?? JSON.stringify(v));
	}
	return String(v);
}

function titleOf(r: ResolvedRecordType, rec: RecordOutput | null): string {
	if (!rec) return r.label;
	const f = r.fields.find((x) => x.role === 'name' || x.role === 'title') ?? r.fields.find((x) => x.type === 'text');
	return (f && shown(rec[f.name])) ?? r.label;
}

/** What the person is asked to confirm, field by field, in their words. */
function changesOf(
	r: ResolvedRecordType,
	op: ProposalOperation,
	before: RecordOutput | null,
	after: RecordOutput | null,
): ProposalChange[] {
	if (op === 'delete') return [];
	const out: ProposalChange[] = [];
	for (const f of r.fields) {
		const from = shown(before?.[f.name]);
		const to = shown(after?.[f.name]);
		if (op === 'create' ? to === undefined : from === to) continue;
		out.push({
			field: f.name,
			label: f.label,
			...(from !== undefined ? { from } : {}),
			...(to !== undefined ? { to } : {}),
		});
	}
	return out;
}

type Row = {
	id: string;
	app: string;
	member_id: string;
	operation: string;
	record_type: string;
	record_id: string | null;
	payload: Record<string, unknown>;
	diff: unknown[];
	origin: Record<string, unknown>;
	token_hash: string;
	status: string;
	created_at: Date;
	expires_at: Date;
	error: string | null;
	result: Record<string, unknown> | null;
};

function view(row: Row): Proposal {
	const d = row.diff as unknown as [{ recordTypeLabel: string; title: string; changes: ProposalChange[] }];
	const meta = d[0];
	return {
		id: row.id,
		app: row.app,
		operation: row.operation as ProposalOperation,
		recordType: row.record_type,
		recordTypeLabel: meta.recordTypeLabel,
		...(row.record_id ? { recordId: row.record_id } : {}),
		title: meta.title,
		changes: meta.changes,
		status: row.status as ProposalStatus,
		createdAt: new Date(row.created_at).toISOString(),
		expiresAt: new Date(row.expires_at).toISOString(),
		origin: row.origin as Proposal['origin'],
		...(row.error ? { error: row.error } : {}),
		...(row.result ? { result: row.result as Proposal['result'] } : {}),
		...(row.operation === 'action'
			? {
					action: {
						name: String(row.payload.action),
						label: String((meta as { actionLabel?: string }).actionLabel ?? row.payload.action),
					},
				}
			: {}),
	};
}

export class ProposalsService {
	constructor(
		private readonly db: Db,
		private readonly records: RecordsService,
	) {}

	/** Check a write and hold it for the person to confirm. Returns the proposal and its one-time token. */
	/** Runs a confirmed action (set by core: the functions service). */
	runAction?: (
		p: RecordPrincipal,
		app: string,
		name: string,
		a: { recordIds: string[]; input: Record<string, unknown>; channel: Channel },
	) => Promise<{ status: string; output?: unknown; error?: string | null }>;

	/**
	 * Hold an action for the person to confirm (`ai: { confirm: true }`, or after untrusted text): what it will act on
	 * and the input it will get, in words. Nothing runs until they confirm.
	 */
	async proposeAction(
		p: RecordPrincipal,
		input: {
			app: string;
			action: { name: string; label: string; recordType?: string; inputs: { name: string; label: string }[] };
			recordId?: string;
			values: Record<string, unknown>;
			origin: Proposal['origin'];
		},
	): Promise<{ proposal: Proposal; token: string }> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only members of the workspace can confirm changes.');
		const a = input.action;
		let title = a.label;
		let recordTypeLabel = a.label;
		if (a.recordType && input.recordId) {
			// The record, as the person sees it: they can't be asked about one they can't see.
			const rec = await this.records.get(p, a.recordType, input.recordId, { app: input.app, channel: 'mcp' });
			const ctx = await this.records.resolvedType(p, a.recordType, { app: input.app, channel: 'mcp' });
			title = titleOf(ctx, rec);
			recordTypeLabel = ctx.label;
		}
		const changes: ProposalChange[] = a.inputs
			.filter((i) => input.values[i.name] !== undefined && input.values[i.name] !== null)
			.map((i) => ({ field: i.name, label: i.label, to: shown(input.values[i.name]) }));
		const token = randomBytes(24).toString('base64url');
		const id = newId('prp');
		await this.db.writeAs(p).run((tx) =>
			tx
				.insertInto('proposals')
				.values({
					workspace_id: p.workspaceId,
					environment: p.environment,
					id,
					app: input.app,
					member_id: p.memberId as string,
					operation: 'action',
					record_type: a.recordType ?? '',
					record_id: input.recordId ?? null,
					payload: JSON.stringify({ action: a.name, input: input.values }) as never,
					diff: JSON.stringify([{ recordTypeLabel, title, changes, actionLabel: a.label }]) as never,
					origin: JSON.stringify(input.origin) as never,
					token_hash: hash(token),
					status: 'pending',
					expires_at: new Date(Date.now() + PROPOSAL_TTL_HOURS * 3600_000),
					decided_at: null,
					result: null,
					error: null,
				})
				.execute(),
		);
		return { proposal: await this.get(p, id), token };
	}

	async propose(
		p: RecordPrincipal,
		input: {
			app: string;
			operation: Exclude<ProposalOperation, 'action'>;
			recordType: string;
			recordId?: string;
			values?: Record<string, unknown>;
			origin: Proposal['origin'];
		},
	): Promise<{ proposal: Proposal; token: string }> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only members of the workspace can confirm changes.');
		const { before, after, resolved } = await this.records.preview(
			p,
			input.operation,
			input.recordType,
			input.recordId,
			input.values ?? {},
			{ app: input.app, channel: 'mcp' },
		);
		const changes = changesOf(resolved, input.operation, before, after);
		if (input.operation === 'update' && !changes.length)
			throw new ProblemError('validation', 'That changes nothing: the record already has those values.');
		const token = randomBytes(24).toString('base64url');
		const row = {
			workspace_id: p.workspaceId,
			environment: p.environment,
			id: newId('prp'),
			app: input.app,
			member_id: p.memberId,
			operation: input.operation,
			record_type: input.recordType,
			record_id: input.recordId ?? null,
			payload: JSON.stringify(input.values ?? {}) as never,
			diff: JSON.stringify([
				{ recordTypeLabel: resolved.label, title: titleOf(resolved, after ?? before), changes },
			]) as never,
			origin: JSON.stringify(input.origin) as never,
			token_hash: hash(token),
			status: 'pending',
			expires_at: new Date(Date.now() + PROPOSAL_TTL_HOURS * 3600_000),
			decided_at: null,
			result: null,
			error: null,
		};
		await this.db.writeAs(p).run((tx) => tx.insertInto('proposals').values(row).execute());
		return { proposal: await this.get(p, row.id), token };
	}

	/** One of the person's own proposals. Nobody else's are visible to them. */
	async get(p: Principal, id: string): Promise<Proposal> {
		return view(await this.row(p, id));
	}

	async list(p: Principal, opts: { app?: string; status?: string } = {}): Promise<Proposal[]> {
		return this.db.asMember(p).run(async (tx) => {
			let q = tx
				.selectFrom('proposals')
				.selectAll()
				.where('member_id', '=', p.memberId ?? '')
				.orderBy('created_at', 'desc')
				.limit(50);
			if (opts.app) q = q.where('app', '=', opts.app);
			if (opts.status) q = q.where('status', '=', opts.status);
			return (await q.execute()).map((r) => view(r as unknown as Row));
		});
	}

	private async row(p: Principal, id: string): Promise<Row> {
		const row = await this.db
			.asMember(p)
			.run((tx) => tx.selectFrom('proposals').selectAll().where('id', '=', id).executeTakeFirst());
		if (!row || row.member_id !== p.memberId) throw new ProblemError('notFound', 'There is no such change to confirm.');
		return row as unknown as Row;
	}

	/** Pending, not expired, and (from a chat) with the right token; else a plain refusal. */
	private async pending(p: Principal, id: string, token: string | undefined, requireToken: boolean): Promise<Row> {
		const row = await this.row(p, id);
		if (requireToken) {
			const a = Buffer.from(hash(token ?? ''));
			const b = Buffer.from(row.token_hash);
			if (!token || a.length !== b.length || !timingSafeEqual(a, b))
				throw new ProblemError(
					'forbidden',
					'Only the person can confirm this change, with the confirmation card in the conversation or in the app.',
				);
		}
		if (row.status !== 'pending') throw new ProblemError('conflict', `This change was already ${row.status}.`);
		if (new Date(row.expires_at).getTime() < Date.now()) {
			await this.decide(p, id, 'expired');
			throw new ProblemError('conflict', 'This change waited too long and expired. Ask for it again.');
		}
		return row;
	}

	/** Make the write, as the person, through the same checks as any other write. */
	async confirm(
		p: RecordPrincipal,
		id: string,
		opts: { token?: string; requireToken: boolean; channel: Channel },
	): Promise<{ proposal: Proposal; record?: RecordOutput }> {
		const row = await this.pending(p, id, opts.token, opts.requireToken);
		const call = { app: row.app, channel: opts.channel, origin: 'assistant' as const };
		let record: RecordOutput | undefined;
		if (row.operation === 'action') {
			if (!this.runAction) throw new ProblemError('unavailable', 'Actions can’t run on this server.');
			const run = await this.runAction(p, row.app, String(row.payload.action), {
				recordIds: row.record_id ? [row.record_id] : [],
				input: (row.payload.input ?? {}) as Record<string, unknown>,
				channel: opts.channel,
			});
			if (run.status !== 'succeeded') {
				await this.decide(p, id, 'failed', { error: run.error ?? 'The action didn’t work.' });
				throw new ProblemError('validation', run.error ?? 'The action didn’t work.');
			}
			await this.decide(p, id, 'confirmed', {
				result: {
					...(row.record_id ? { recordId: row.record_id } : {}),
					...(run.output !== undefined ? { output: run.output } : {}),
				},
			});
			return { proposal: await this.get(p, id) };
		}
		try {
			if (row.operation === 'create') record = await this.records.create(p, row.record_type, row.payload, call);
			else if (row.operation === 'update')
				record = await this.records.update(p, row.record_type, row.record_id ?? '', row.payload, call);
			else await this.records.delete(p, row.record_type, row.record_id ?? '', call);
		} catch (e) {
			const message = isProblemError(e)
				? [e.problem.detail ?? e.problem.title, ...(e.problem.errors ?? []).map((x) => x.message)].join(' ')
				: 'It could not be saved.';
			await this.decide(p, id, 'failed', { error: message });
			throw e;
		}
		await this.decide(p, id, 'confirmed', { result: { recordId: record?.id ?? row.record_id ?? '' } });
		return { proposal: await this.get(p, id), ...(record ? { record } : {}) };
	}

	async dismiss(p: Principal, id: string, opts: { token?: string; requireToken: boolean }): Promise<Proposal> {
		await this.pending(p, id, opts.token, opts.requireToken);
		await this.decide(p, id, 'dismissed');
		return this.get(p, id);
	}

	// The untrusted-content guard (D24) ------------------------------------------------------------

	/** Note that a conversation has read untrusted text: for the next hour, its writes become proposals. */
	async markUntrusted(p: Principal, keys: string[], fields: string[]): Promise<void> {
		const expires = new Date(Date.now() + UNTRUSTED_TTL_MINUTES * 60_000);
		await this.db.writeAs(p).run(async (tx) => {
			for (const key of keys)
				await tx
					.insertInto('mcp_taint')
					.values({
						workspace_id: p.workspaceId,
						environment: p.environment,
						key,
						fields: JSON.stringify(fields) as never,
						expires_at: expires,
					})
					.onConflict((oc) =>
						oc
							.columns(['workspace_id', 'environment', 'key'])
							.doUpdateSet({ expires_at: expires, fields: JSON.stringify(fields) as never }),
					)
					.execute();
		});
	}

	/** The untrusted fields a conversation has read within the hour, if any. */
	async untrustedRead(p: Principal, key: string): Promise<string[] | undefined> {
		const row = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('mcp_taint')
					.select(['fields'])
					.where('key', '=', key)
					.where('expires_at', '>', new Date())
					.executeTakeFirst(),
			);
		return row ? (row.fields as string[]) : undefined;
	}

	private async decide(
		p: Principal,
		id: string,
		status: ProposalStatus,
		extra: { error?: string; result?: Record<string, unknown> } = {},
	): Promise<void> {
		await this.db.writeAs(p).run((tx) =>
			tx
				.updateTable('proposals')
				.set({
					status,
					decided_at: new Date(),
					...(extra.error ? { error: extra.error } : {}),
					...(extra.result ? { result: JSON.stringify(extra.result) as never } : {}),
				})
				.where('id', '=', id)
				.execute(),
		);
	}
}
