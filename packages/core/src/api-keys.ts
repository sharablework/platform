/**
 * Data API keys (§13.4, §14.2): a key for one app's data API, for programs that call it without a person signing in.
 *
 * - **A person's key.** It acts as the person who made it, in that one app: their roles, their row filters, the
 *   app's API audience (the effective one, after data rules) and the data rules for the data API. When they leave
 *   the workspace, or can no longer reach the app, the key stops working.
 * - **One app.** It reaches that app's data API only: not the admin API, not previews, not other apps.
 * - **Optionally read-only.**
 * - **Shown once.** Only a hash of its secret is kept.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '@sharablework/database';
import { type AppDef, type Principal, ProblemError } from '@sharablework/metadata';
import { audit } from './audit.ts';
import { effectiveAudience } from './governance.ts';
import { admitted, isAppBuilder } from './records/access.ts';
import { Snapshot } from './snapshot.ts';
import type { WorkspacesService } from './workspaces.ts';

const KEY = /^swk_([0-9a-f]{16})_([0-9a-f]{48})$/;

export interface ApiKeySummary {
	id: string;
	label: string;
	readOnly: boolean;
	/** The person it acts as. */
	owner: string;
	mine: boolean;
	createdAt: string;
	lastUsedAt: string | null;
	/** The start of the key, to tell keys apart. */
	hint: string;
}

const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');

export function looksLikeApiKey(token: string): boolean {
	return token.startsWith('swk_');
}

export class ApiKeysService {
	constructor(
		private readonly db: Db,
		private readonly workspaces: WorkspacesService,
	) {}

	private async app(p: Principal, appRef: string): Promise<AppDef> {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await (await Snapshot.load(tx)).withPolicies(tx, p.workspaceId);
			const app = snap.requireApp(appRef);
			// Only people the data API admits can make a key for it: a key never reaches further than its maker.
			if (!admitted(p, app, effectiveAudience(snap, app, 'api')))
				throw new ProblemError('notFound', `There is no app '${appRef}'.`);
			return app;
		});
	}

	async create(
		p: Principal,
		appRef: string,
		a: { label: string; readOnly?: boolean },
	): Promise<ApiKeySummary & { key: string }> {
		if (!p.memberId || p.apiKey) throw new ProblemError('forbidden', 'Sign in to make a key.');
		const app = await this.app(p, appRef);
		const label = a.label.trim();
		if (!label) throw new ProblemError('validation', 'Name the key, after what will use it.');
		const idHex = randomBytes(8).toString('hex');
		const secret = randomBytes(24).toString('hex');
		const id = `key_${idHex}`;
		const row = await this.db.writeAs(p).run(async (tx) => {
			const r = await tx
				.insertInto('api_keys')
				.values({
					workspace_id: p.workspaceId,
					id,
					app_id: app.id,
					member_id: p.memberId as string,
					label: label.slice(0, 80),
					hash: hash(secret),
					read_only: Boolean(a.readOnly),
				})
				.returningAll()
				.executeTakeFirstOrThrow();
			await audit(tx, p, {
				action: 'apiKey.create',
				targetKind: 'app',
				targetId: app.name,
				detail: { key: id, label, readOnly: Boolean(a.readOnly) },
			});
			return r;
		});
		return {
			id,
			label: row.label,
			readOnly: row.read_only,
			owner: p.displayName ?? '',
			mine: true,
			createdAt: row.created_at.toISOString(),
			lastUsedAt: null,
			hint: `swk_${idHex.slice(0, 6)}…`,
			key: `swk_${idHex}_${secret}`,
		};
	}

	/** The app's keys: your own, or all of them for its builders. */
	async list(p: Principal, appRef: string): Promise<ApiKeySummary[]> {
		const app = await this.app(p, appRef);
		const all = isAppBuilder(p, app);
		const rows = await this.db.asMember(p).run((tx) =>
			tx
				.selectFrom('api_keys')
				.innerJoin('members', 'members.id', 'api_keys.member_id')
				.select([
					'api_keys.id',
					'api_keys.label',
					'api_keys.read_only',
					'api_keys.member_id',
					'api_keys.created_at',
					'api_keys.last_used_at',
					'members.display_name',
				])
				.where('api_keys.app_id', '=', app.id)
				.where('api_keys.revoked_at', 'is', null)
				.$if(!all, (q) => q.where('api_keys.member_id', '=', p.memberId ?? ''))
				.orderBy('api_keys.created_at')
				.execute(),
		);
		return rows.map((r) => ({
			id: r.id,
			label: r.label,
			readOnly: r.read_only,
			owner: r.display_name,
			mine: r.member_id === p.memberId,
			createdAt: r.created_at.toISOString(),
			lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
			hint: `swk_${r.id.slice(4, 10)}…`,
		}));
	}

	/** Revoke a key: its owner, or a builder of the app. */
	async revoke(p: Principal, appRef: string, id: string): Promise<void> {
		const app = await this.app(p, appRef);
		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('api_keys')
				.select(['member_id'])
				.where('id', '=', id)
				.where('app_id', '=', app.id)
				.where('revoked_at', 'is', null)
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', 'There is no such key.');
			if (row.member_id !== p.memberId && !isAppBuilder(p, app))
				throw new ProblemError('forbidden', "Only the key's owner or the app's builders can revoke it.");
			await tx.updateTable('api_keys').set({ revoked_at: new Date() }).where('id', '=', id).execute();
			await audit(tx, p, { action: 'apiKey.revoke', targetKind: 'app', targetId: app.name, detail: { key: id } });
		});
	}

	/**
	 * Who a request with a key is: the key's owner, in production, limited to the key's app (`apiKey`). Anything wrong
	 * with the key reads as "not signed in", without saying what.
	 */
	async principal(
		token: string,
		workspaceRef: string,
		appRef: string,
	): Promise<Principal & { timeZone: string; workspaceSlug: string }> {
		const m = KEY.exec(token);
		const refused = new ProblemError('unauthorized', 'That key is not valid here.');
		if (!m) throw refused;
		const [, idHex, secret] = m as unknown as [string, string, string];
		const row = await this.db.systemRead('api-key').run((tx) =>
			tx
				.selectFrom('api_keys')
				.innerJoin('members', (j) =>
					j.onRef('members.id', '=', 'api_keys.member_id').onRef('members.workspace_id', '=', 'api_keys.workspace_id'),
				)
				.innerJoin('workspaces', 'workspaces.id', 'api_keys.workspace_id')
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.workspace_id', '=', 'api_keys.workspace_id')
						.onRef('definitions.id', '=', 'api_keys.app_id'),
				)
				.select([
					'api_keys.workspace_id',
					'api_keys.id',
					'api_keys.hash',
					'api_keys.read_only',
					'api_keys.last_used_at',
					'api_keys.app_id',
					'members.user_id',
					'workspaces.slug',
					'definitions.name as app_name',
					'definitions.body as app_body',
					'definitions.archived_at as app_archived',
				])
				.where('api_keys.id', '=', `key_${idHex}`)
				.where('api_keys.revoked_at', 'is', null)
				.executeTakeFirst(),
		);
		if (!row || row.app_archived) throw refused;
		const a = Buffer.from(row.hash, 'hex');
		const b = Buffer.from(hash(secret), 'hex');
		if (a.length !== b.length || !timingSafeEqual(a, b)) throw refused;
		if (workspaceRef !== row.slug && workspaceRef !== row.workspace_id) throw refused;
		const slug = (row.app_body as { slug?: string }).slug;
		if (appRef !== row.app_name && appRef !== row.app_id && appRef !== slug)
			throw new ProblemError('forbidden', 'This key is for another app.');
		const p = await this.workspaces.principalFor(row.user_id, row.workspace_id, 'production').catch(() => {
			throw refused;
		});
		if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000)
			await this.db
				.systemWrite('api-key-used')
				.run((tx) => tx.updateTable('api_keys').set({ last_used_at: new Date() }).where('id', '=', row.id).execute());
		return { ...p, apiKey: { id: row.id, app: row.app_id, readOnly: row.read_only } };
	}
}
