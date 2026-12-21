/**
 * Record Comments & `@mentions` (Phase 11a): built-in discussion threads on any record detail page.
 *
 * - Reads and writes verify access to the underlying record through `RecordsService.get()` so roles, scopes,
 *   row filters, and single-record grants are always honored ("One data plane", §1.3 #4).
 * - Detects `@email` and explicit `mentions: string[]` (member IDs), notifies mentioned workspace members in the
 *   workspace bell (`kind: 'mention'`), and pushes lightweight live signals over `host.realtime` (Phase 11b).
 */
import type { Db } from '@sharablework/database';
import { newId, ProblemError } from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from './audit.ts';
import { notify } from './notifications.ts';
import { isAppBuilder } from './records/access.ts';
import type { RecordPrincipal, RecordsService } from './records/service.ts';

export interface RecordComment {
	id: string;
	recordId: string;
	authorMemberId: string;
	authorName: string;
	body: string;
	mentions: string[];
	createdAt: string;
	updatedAt: string;
}

const MAX_BODY_LENGTH = 5000;
const EMAIL_MENTION_RE = /@([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/gi;

function toComment(row: {
	id: string;
	record_id: string;
	author_member_id: string;
	author_name: string;
	body: string;
	mentions: string[];
	created_at: Date;
	updated_at: Date;
}): RecordComment {
	return {
		id: row.id,
		recordId: row.record_id,
		authorMemberId: row.author_member_id,
		authorName: row.author_name,
		body: row.body,
		mentions: row.mentions ?? [],
		createdAt: row.created_at.toISOString(),
		updatedAt: row.updated_at.toISOString(),
	};
}

export function appRealtimeTopic(workspaceId: string, appSlug: string): string {
	return `ws:${workspaceId}:app:${appSlug}`;
}

export function userRealtimeTopic(workspaceId: string, userId: string): string {
	return `ws:${workspaceId}:user:${userId}`;
}

export class CommentsService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly records: RecordsService,
	) {}

	private async resolveTable(p: RecordPrincipal, appRef: string, recordTypeName: string, draft: boolean) {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await this.records.snapshot(tx, p, { app: appRef, draft });
			const app = snap.requireApp(appRef);
			const rt = snap.recordType(recordTypeName);
			if (!rt) throw new ProblemError('notFound', `There is no data type '${recordTypeName}'.`);
			const table = snap.table(rt.table);
			if (!table) throw new ProblemError('notFound', `There is no table '${rt.table}'.`);
			const ws = await tx.selectFrom('workspaces').select('slug').where('id', '=', p.workspaceId).executeTakeFirst();
			return { app, rt, table, wsSlug: ws?.slug ?? p.workspaceId };
		});
	}

	/** List non-deleted comments on a record (only if the caller can read the record). */
	async list(
		p: RecordPrincipal,
		appRef: string,
		recordTypeName: string,
		recordId: string,
		opts: { draft?: boolean } = {},
	): Promise<RecordComment[]> {
		const draft = Boolean(opts.draft);
		// Enforce record-level read access (roles, row filters, record grants).
		await this.records.get(p, recordTypeName, recordId, { app: appRef, draft, channel: 'ui' });
		const { table } = await this.resolveTable(p, appRef, recordTypeName, draft);
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('record_comments')
					.selectAll()
					.where('table_id', '=', table.id)
					.where('record_id', '=', recordId)
					.where('deleted_at', 'is', null)
					.orderBy('created_at', 'asc')
					.limit(200)
					.execute(),
			);
		return rows.map(toComment);
	}

	/** Add a comment to a record, notify `@mentioned` workspace members, and push realtime events. */
	async create(
		p: RecordPrincipal,
		appRef: string,
		recordTypeName: string,
		recordId: string,
		input: { body: string; mentions?: string[]; draft?: boolean },
	): Promise<RecordComment> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can post comments.');
		const body = input.body.trim();
		if (!body) throw new ProblemError('validation', 'Comment cannot be empty.');
		if (body.length > MAX_BODY_LENGTH) {
			throw new ProblemError('validation', `Comment is too long (at most ${MAX_BODY_LENGTH} characters).`);
		}
		const draft = Boolean(input.draft);
		// Enforce record-level read access before allowing a comment.
		await this.records.get(p, recordTypeName, recordId, { app: appRef, draft, channel: 'ui' });
		const { app, rt, table, wsSlug } = await this.resolveTable(p, appRef, recordTypeName, draft);

		const emailMatches = [...body.matchAll(EMAIL_MENTION_RE)].map((m) => m[1].toLowerCase());
		const explicitIds = (input.mentions ?? []).filter((x) => typeof x === 'string' && x.trim().length > 0);

		const notifiedUsers: { userId: string; title: string }[] = [];
		const created = await this.db.writeAs(p).run(async (tx) => {
			// Resolve mentioned workspace members by explicit member id or `@email`.
			const mentionedMembers: { id: string; user_id: string }[] = [];
			if (explicitIds.length || emailMatches.length) {
				const allMembers = await tx
					.selectFrom('members')
					.select(['id', 'user_id', 'email'])
					.where('workspace_id', '=', p.workspaceId)
					.execute();
				const seen = new Set<string>();
				for (const m of allMembers) {
					if (m.id === p.memberId || seen.has(m.id)) continue;
					if (explicitIds.includes(m.id) || emailMatches.includes(m.email.toLowerCase())) {
						seen.add(m.id);
						mentionedMembers.push({ id: m.id, user_id: m.user_id });
					}
				}
			}

			const id = newId('cmt');
			const authorName = p.displayName ?? p.email ?? 'Someone';
			const row = await tx
				.insertInto('record_comments')
				.values({
					workspace_id: p.workspaceId,
					environment: p.environment,
					id,
					table_id: table.id,
					record_id: recordId,
					author_member_id: p.memberId!,
					author_name: authorName,
					body,
					mentions: JSON.stringify(mentionedMembers.map((m) => m.id)) as never,
					deleted_at: null,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			if (mentionedMembers.length) {
				const title = `${authorName} mentioned you on ${rt.label}`;
				const link = `/w/${wsSlug}/${draft ? 'p' : 'a'}/${app.slug}`;
				await notify(
					tx,
					mentionedMembers.map((m) => ({
						workspaceId: p.workspaceId,
						userId: m.user_id,
						kind: 'mention' as const,
						title,
						body: body.slice(0, 240),
						link,
						ref: `comment:${id}`,
					})),
				);
				for (const m of mentionedMembers) notifiedUsers.push({ userId: m.user_id, title });
			}

			await audit(tx, p, {
				action: 'comment.create',
				targetKind: 'record',
				targetId: recordId,
				detail: { comment: id, recordType: recordTypeName, mentions: mentionedMembers.length },
			});
			return row;
		});

		const at = new Date().toISOString();
		await this.host.realtime?.publish({
			topic: appRealtimeTopic(p.workspaceId, app.slug),
			type: 'comment.created',
			data: { recordType: recordTypeName, recordId, id: created.id },
			at,
		});
		for (const u of notifiedUsers) {
			await this.host.realtime?.publish({
				topic: userRealtimeTopic(p.workspaceId, u.userId),
				type: 'notification',
				data: { kind: 'mention', title: u.title },
				at,
			});
		}

		return toComment(created);
	}

	/** Soft-delete a comment (author, app builder, or workspace admin only). */
	async remove(
		p: RecordPrincipal,
		appRef: string,
		recordTypeName: string,
		recordId: string,
		commentId: string,
		opts: { draft?: boolean } = {},
	): Promise<void> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can delete comments.');
		const draft = Boolean(opts.draft);
		await this.records.get(p, recordTypeName, recordId, { app: appRef, draft, channel: 'ui' });
		const { app, table } = await this.resolveTable(p, appRef, recordTypeName, draft);

		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('record_comments')
				.selectAll()
				.where('table_id', '=', table.id)
				.where('record_id', '=', recordId)
				.where('id', '=', commentId)
				.where('deleted_at', 'is', null)
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', `There is no comment '${commentId}'.`);
			const allowed =
				row.author_member_id === p.memberId ||
				p.workspaceRole === 'owner' ||
				p.workspaceRole === 'admin' ||
				isAppBuilder(p, app);
			if (!allowed) throw new ProblemError('forbidden', 'Only the comment author or an app builder can delete it.');
			await tx
				.updateTable('record_comments')
				.set({ deleted_at: new Date(), updated_at: new Date() })
				.where('id', '=', row.id)
				.execute();
			await audit(tx, p, {
				action: 'comment.delete',
				targetKind: 'record',
				targetId: recordId,
				detail: { comment: commentId, recordType: recordTypeName },
			});
		});

		await this.host.realtime?.publish({
			topic: appRealtimeTopic(p.workspaceId, app.slug),
			type: 'comment.deleted',
			data: { recordType: recordTypeName, recordId, id: commentId },
			at: new Date().toISOString(),
		});
	}
}
