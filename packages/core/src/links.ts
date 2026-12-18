/**
 * Links with one-time sign-in tokens (§10.8). A builder tool's links carry a token so a person clicking through
 * from a conversation lands signed in, for that one app:
 *
 * - one token per link, issued only to the authenticated principal, bound to the member and the target path;
 * - single use, valid for 5 minutes, audited; only a hash is stored;
 * - redeemed only by `GET /api/link?t=…`, which starts a 12-hour link session limited to that app (see the API);
 * - never grants more than the member's own session would; a workspace setting turns tokens off.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '@sharablework/database';
import { newId, type Principal, ProblemError } from '@sharablework/metadata';
import { audit } from './audit.ts';

export const LINK_TOKEN_TTL_MS = 5 * 60 * 1000;

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export interface LinkTargets {
	[name: string]: string;
}

export interface Redeemed {
	userId: string;
	memberId: string;
	workspaceId: string;
	appSlug: string;
	path: string;
}

export class LinksService {
	constructor(private readonly db: Db) {}

	/** Turn web paths into links. With tokens on, each gets its own one-time token. */
	async issue(
		p: Principal & { userId?: string },
		app: string,
		targets: LinkTargets,
		base: string,
	): Promise<LinkTargets> {
		const out: LinkTargets = {};
		const enabled = await this.enabled(p);
		const userId = p.userId;
		for (const [name, path] of Object.entries(targets)) {
			if (!enabled || !userId || !p.memberId) {
				out[name] = `${base}${path}`;
				continue;
			}
			const token = randomBytes(24).toString('base64url');
			await this.db.writeAs(p).run(async (tx) => {
				await tx
					.insertInto('link_tokens')
					.values({
						workspace_id: p.workspaceId,
						id: newId('evt'),
						token_hash: hash(token),
						user_id: userId,
						member_id: p.memberId as string,
						app_slug: app,
						target_path: path,
						expires_at: new Date(Date.now() + LINK_TOKEN_TTL_MS),
					})
					.execute();
				await audit(tx, p, { action: 'link.issue', targetKind: 'app', targetId: app, detail: { path } });
			});
			out[name] = `${base}/api/link?t=${token}`;
		}
		return out;
	}

	private async enabled(p: Principal): Promise<boolean> {
		const row = await this.db
			.forWorkspace(p, 'link-token-setting')
			.run((tx) => tx.selectFrom('workspaces').select('settings').where('id', '=', p.workspaceId).executeTakeFirst());
		return (row?.settings as { linkTokens?: boolean } | undefined)?.linkTokens !== false;
	}

	/** Use a token once. Expired, used or unknown tokens all fail the same way. */
	async redeem(token: string): Promise<Redeemed> {
		return this.db.systemWrite('redeem-link-token').run(async (tx) => {
			const row = await tx
				.updateTable('link_tokens')
				.set({ used_at: new Date() })
				.where('token_hash', '=', hash(token))
				.where('used_at', 'is', null)
				.where('expires_at', '>', new Date())
				.returning(['workspace_id', 'user_id', 'member_id', 'app_slug', 'target_path', 'id'])
				.executeTakeFirst();
			if (!row)
				throw new ProblemError('unauthorized', 'This link has expired or was already used. Sign in to continue.');
			await tx
				.insertInto('audit_log')
				.values({
					workspace_id: row.workspace_id,
					id: newId('aud'),
					principal: `member:${row.member_id}`,
					actor: 'user',
					action: 'link.redeem',
					target_kind: 'app',
					target_id: row.app_slug,
					environment: null,
					channel: 'ui',
					detail: JSON.stringify({ path: row.target_path }) as never,
				})
				.execute();
			return {
				userId: row.user_id,
				memberId: row.member_id,
				workspaceId: row.workspace_id,
				appSlug: row.app_slug,
				path: row.target_path,
			};
		});
	}
}
