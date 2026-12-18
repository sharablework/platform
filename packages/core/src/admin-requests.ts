/**
 * Admin setup requests (§10.9). Many companies let only admin-approved apps connect to systems such as Salesforce.
 * When a sign-in is refused for that reason, the person asks their admin here: a request, a link to a page that says
 * in plain words what Sharable will read and write and the steps on the system's side, and a message ready to send.
 * Once anyone in the workspace connects that system, the request is done, and the person who asked sees it in the
 * Studio and in their next conversation.
 */
import type { Db } from '@sharablework/database';
import { isAdmin, newId, type Principal, ProblemError } from '@sharablework/metadata';
import { audit } from './audit.ts';
import type { ConnectionsService } from './connections.ts';

export type AdminRequestStatus = 'needed' | 'open' | 'done' | 'dismissed';

export interface AdminRequest {
	id: string;
	connector: string;
	system: string;
	status: AdminRequestStatus;
	requestedBy: string;
	mine: boolean;
	note?: string;
	createdAt: string;
	resolvedAt?: string;
	/** Done, and the person who asked hasn't seen it yet. */
	news: boolean;
	/** The Studio page for the admin. */
	path: string;
}

export interface AdminRequestDetail extends AdminRequest {
	/** What Sharable does with the connection, in words. */
	uses: string[];
	/** The permissions it asks the system for. */
	scopes: string[];
	/** The steps on the system's side, from the connector (markdown). */
	instructions: string;
	/** Whether the system is connected in this workspace now. */
	connected: boolean;
}

/** The message the person sends their admin, by email or chat. */
export function adminRequestMessage(a: { system: string; from: string; url: string; note?: string }): string {
	return [
		`Hi, I'd like to use our ${a.system} in Sharable, but our ${a.system} only lets apps an admin has approved connect.`,
		a.note ? `${a.note}` : '',
		`Could you approve Sharable? This page says what it reads and writes, and the steps (about five minutes): ${a.url}`,
		`Thanks! ${a.from}`,
	]
		.filter(Boolean)
		.join('\n\n');
}

export class AdminRequestsService {
	constructor(
		private readonly db: Db,
		private readonly connections: ConnectionsService,
	) {}

	/** Ask the admin (or ask again): turns the refusal into an open request, or makes one. */
	async create(p: Principal, connector: string, note?: string): Promise<AdminRequest> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only members of the workspace can ask their admin.');
		const m = this.connections.manifest(connector);
		if (!m.adminSetup)
			throw new ProblemError(
				'validation',
				`${m.label} doesn't need an admin to approve Sharable: connect it directly.`,
			);
		const id = await this.db.asMember(p).run(async (tx) => {
			const existing = await tx
				.selectFrom('admin_requests')
				.select('id')
				.where('connector', '=', connector)
				.where('requested_by', '=', p.memberId as string)
				.where('status', 'in', ['needed', 'open'])
				.executeTakeFirst();
			const rid = existing?.id ?? newId('adm');
			if (existing)
				await tx
					.updateTable('admin_requests')
					.set({ status: 'open', ...(note ? { note } : {}) })
					.where('id', '=', rid)
					.execute();
			else
				await tx
					.insertInto('admin_requests')
					.values({
						workspace_id: p.workspaceId,
						id: rid,
						environment: p.environment,
						connector,
						requested_by: p.memberId as string,
						status: 'open',
						note: note ?? null,
					})
					.execute();
			await audit(tx, p, { action: 'admin-request.open', targetKind: 'admin-request', targetId: rid });
			return rid;
		});
		return this.find(p, id);
	}

	/** Admins: every request still waiting. Others: their own, including the ones done they haven't seen. */
	async list(p: Principal): Promise<AdminRequest[]> {
		const rows = await this.rows(p);
		return rows
			.filter((r) =>
				isAdmin(p)
					? r.status === 'open' || (r.mine && r.news)
					: r.mine && (r.status === 'needed' || r.status === 'open' || r.news),
			)
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	}

	/** One request with what the admin needs to decide; the asker sees theirs, admins see all. */
	async get(p: Principal, id: string): Promise<AdminRequestDetail> {
		const r = await this.find(p, id);
		const m = this.connections.manifest(r.connector);
		const c = m.capabilities;
		const uses = [
			c.query || c.aggregate
				? `Read records from ${m.label}, as each person who connects, with their own access there`
				: '',
			c.changes ? `Copy records into Sharable and keep them up to date, when a builder chooses to` : '',
			c.create || c.update || c.delete
				? `Save changes people make in Sharable apps back to ${m.label}, as them, under ${m.label}'s own rules`
				: '',
			'Sign-ins are kept encrypted; Sharable never sees passwords',
		].filter(Boolean);
		const connected = (await this.connections.list(p)).some(
			(x) => x.connector === r.connector && x.status === 'active',
		);
		const scopes = m.auth.kind === 'oauth2' ? (m.auth.scopes ?? []) : [];
		return { ...r, uses, scopes, instructions: m.adminSetup?.instructions ?? '', connected };
	}

	/** The asker has seen that it's done (Studio banner, or the AI told them). */
	async seen(p: Principal, id: string): Promise<void> {
		await this.db.asMember(p).run((tx) =>
			tx
				.updateTable('admin_requests')
				.set({ seen_at: new Date() })
				.where('id', '=', id)
				.where('requested_by', '=', p.memberId ?? '')
				.execute(),
		);
	}

	/** Admins close a request without connecting (or after connecting elsewhere). */
	async dismiss(p: Principal, id: string): Promise<void> {
		if (!isAdmin(p)) throw new ProblemError('forbidden', 'Only workspace owners and admins can close requests.');
		await this.db.asMember(p).run(async (tx) => {
			await tx
				.updateTable('admin_requests')
				.set({ status: 'dismissed', resolved_at: new Date(), resolved_by: p.memberId ?? null })
				.where('id', '=', id)
				.execute();
			await audit(tx, p, { action: 'admin-request.dismiss', targetKind: 'admin-request', targetId: id });
		});
	}

	private async find(p: Principal, id: string): Promise<AdminRequest> {
		const r = (await this.rows(p, id))[0];
		if (!r || (!r.mine && !isAdmin(p))) throw new ProblemError('notFound', `There is no request '${id}'.`);
		return r;
	}

	private async rows(p: Principal, id?: string): Promise<AdminRequest[]> {
		const rows = await this.db.asMember(p).run((tx) => {
			let q = tx
				.selectFrom('admin_requests')
				.innerJoin('members', 'members.id', 'admin_requests.requested_by')
				.selectAll('admin_requests')
				.select('members.display_name');
			if (id) q = q.where('admin_requests.id', '=', id);
			return q.execute();
		});
		return rows.flatMap((r) => {
			let system = r.connector;
			try {
				system = this.connections.manifest(r.connector).label;
			} catch {
				return [];
			}
			return [
				{
					id: r.id,
					connector: r.connector,
					system,
					status: r.status,
					requestedBy: r.display_name,
					mine: r.requested_by === p.memberId,
					...(r.note ? { note: r.note } : {}),
					createdAt: new Date(r.created_at as unknown as string).toISOString(),
					...(r.resolved_at ? { resolvedAt: new Date(r.resolved_at as unknown as string).toISOString() } : {}),
					news: r.status === 'done' && !r.seen_at,
					path: `/workspace/admin-requests/${r.id}`,
				},
			];
		});
	}
}
