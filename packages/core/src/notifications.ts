/**
 * Notifications (§11.6.7): the bell beside a person's apps. Sharing writes them in the same transaction as what
 * they are about; people read them per workspace, by their sign-in user, so guests outside the workspace have them
 * too. Emails are unchanged.
 */
import type { Db, Tx } from '@sharablework/database';
import { newId, ProblemError } from '@sharablework/metadata';

export type NotificationKind =
	| 'access-request'
	| 'shared'
	| 'invite-accepted'
	| 'request-approved'
	| 'automation'
	| 'approval-request'
	| 'approval-decided'
	| 'mention';

export interface NotificationInput {
	workspaceId: string;
	userId: string;
	kind: NotificationKind;
	title: string;
	body?: string;
	link: string;
	ref?: string;
}

export interface Notification {
	id: string;
	kind: NotificationKind;
	title: string;
	body?: string;
	link: string;
	read: boolean;
	createdAt: Date;
}

/** How many the bell lists: the newest. Older ones stay until there are more than `KEEP`. */
const SHOWN = 30;
const KEEP = 200;

/** Write notifications inside the caller's transaction (its workspace). */
export async function notify(tx: Tx, items: NotificationInput[]): Promise<void> {
	if (!items.length) return;
	await tx
		.insertInto('notifications')
		.values(
			items.map((n) => ({
				workspace_id: n.workspaceId,
				id: newId('ntf'),
				user_id: n.userId,
				kind: n.kind,
				title: n.title.slice(0, 300),
				body: n.body?.slice(0, 1000) ?? null,
				link: n.link,
				ref: n.ref ?? null,
			})),
		)
		.execute();
}

/** Mark read what is about something now answered (an access request), for everyone told of it. */
export async function settle(tx: Tx, workspaceId: string, ref: string): Promise<void> {
	await tx
		.updateTable('notifications')
		.set({ read_at: new Date() })
		.where('workspace_id', '=', workspaceId)
		.where('ref', '=', ref)
		.where('read_at', 'is', null)
		.execute();
}

export class NotificationsService {
	constructor(private readonly db: Db) {}

	private async workspaceOf(tx: Tx, wsRef: string): Promise<string> {
		const ws = await tx
			.selectFrom('workspaces')
			.select('id')
			.where((eb) => eb.or([eb('id', '=', wsRef), eb('slug', '=', wsRef)]))
			.executeTakeFirst();
		if (!ws) throw new ProblemError('notFound', `There is no workspace '${wsRef}'.`);
		return ws.id;
	}

	/** One person's newest notifications in a workspace, and how many are unread. */
	async list(userId: string, wsRef: string): Promise<{ items: Notification[]; unread: number }> {
		return this.db.systemRead('notifications').run(async (tx) => {
			const workspaceId = await this.workspaceOf(tx, wsRef);
			const rows = await tx
				.selectFrom('notifications')
				.selectAll()
				.where('workspace_id', '=', workspaceId)
				.where('user_id', '=', userId)
				.orderBy('created_at', 'desc')
				.limit(SHOWN)
				.execute();
			const unread = await tx
				.selectFrom('notifications')
				.select((eb) => eb.fn.countAll<number>().as('n'))
				.where('workspace_id', '=', workspaceId)
				.where('user_id', '=', userId)
				.where('read_at', 'is', null)
				.executeTakeFirst();
			return {
				items: rows.map((r) => ({
					id: r.id,
					kind: r.kind as NotificationKind,
					title: r.title,
					...(r.body ? { body: r.body } : {}),
					link: r.link,
					read: Boolean(r.read_at),
					createdAt: r.created_at,
				})),
				unread: Number(unread?.n ?? 0),
			};
		});
	}

	/** Mark some, or all, of one person's notifications in a workspace read; older ones beyond `KEEP` go. */
	async markRead(userId: string, wsRef: string, ids: string[] | 'all'): Promise<void> {
		await this.db.systemWrite('notifications-read').run(async (tx) => {
			const workspaceId = await this.workspaceOf(tx, wsRef);
			let q = tx
				.updateTable('notifications')
				.set({ read_at: new Date() })
				.where('workspace_id', '=', workspaceId)
				.where('user_id', '=', userId)
				.where('read_at', 'is', null);
			if (ids !== 'all') {
				if (!ids.length) return;
				q = q.where('id', 'in', ids);
			}
			await q.execute();
			const keep = tx
				.selectFrom('notifications')
				.select('id')
				.where('workspace_id', '=', workspaceId)
				.where('user_id', '=', userId)
				.orderBy('created_at', 'desc')
				.limit(KEEP);
			await tx
				.deleteFrom('notifications')
				.where('workspace_id', '=', workspaceId)
				.where('user_id', '=', userId)
				.where('id', 'not in', keep)
				.execute();
		});
	}
}
