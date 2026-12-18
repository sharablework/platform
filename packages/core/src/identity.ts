/**
 * Single sign-on and SCIM provisioning (§11.1), the workspace's side. The sign-in protocols (OIDC, SAML) are Better
 * Auth's SSO plugin, wired in the API; this keeps which provider belongs to which workspace, the proof that the
 * workspace owns the email domain, and who the identity provider says belongs.
 *
 * - **SSO** signs people in through the company's identity provider, for one email domain the workspace has proved
 *   it owns (a DNS TXT record). Signing in adds the person to the workspace, with the default role, unless the
 *   workspace provisions people with SCIM: then only people SCIM sent may join.
 * - **SCIM** (RFC 7643/7644, the Users resource): the identity provider adds people, changes their names and
 *   deactivates them. A deactivated person leaves the workspace at once; their data stays. People who have no
 *   Sharable sign-in yet wait, and join on their first sign-in. The owner can't be removed this way.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import type { Db, Tx } from '@sharablework/database';
import {
	isAdmin,
	newId,
	type Principal,
	ProblemError,
	WORKSPACE_ROLES,
	type WorkspaceRole,
} from '@sharablework/metadata';
import { audit } from './audit.ts';

const SCIM_TOKEN = /^ulscim_([0-9a-f]{16})_([0-9a-f]{48})$/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export const SCIM_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const SCIM_LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const SCIM_ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
export const SCIM_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

/** A SCIM error: the status and the words, in SCIM's own error shape (RFC 7644 §3.12). */
export class ScimError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly scimType?: string,
	) {
		super(message);
		this.name = 'ScimError';
	}
	body() {
		return {
			schemas: [SCIM_ERROR_SCHEMA],
			status: String(this.status),
			detail: this.message,
			...(this.scimType ? { scimType: this.scimType } : {}),
		};
	}
}

export interface ScimUser {
	schemas: string[];
	id: string;
	externalId?: string;
	userName: string;
	displayName: string;
	name: { formatted: string };
	emails: { value: string; primary: boolean }[];
	active: boolean;
	meta: { resourceType: 'User'; created: string; lastModified: string; location: string };
}

export interface SsoSettings {
	providerId: string;
	kind: 'oidc' | 'saml';
	domain: string;
	defaultRole: WorkspaceRole;
	verified: boolean;
	/** The DNS record that proves the workspace owns the domain. */
	verification: { name: string; value: string };
}

type ScimRow = {
	id: string;
	external_id: string | null;
	user_name: string;
	display_name: string;
	active: boolean;
	member_id: string | null;
	created_at: Date;
	updated_at: Date;
};

export class IdentityService {
	/** DNS TXT lookups, replaceable in tests. */
	resolveTxt: (name: string) => Promise<string[][]> = resolveTxt;

	constructor(private readonly db: Db) {}

	private requireAdmin(p: Principal): void {
		if (!isAdmin(p) || !p.memberId || p.apiKey)
			throw new ProblemError('forbidden', 'Only workspace admins set up sign-in and provisioning.');
	}

	// ---------------------------------------------------------------------------------------------
	// SSO: which provider signs this workspace in
	// ---------------------------------------------------------------------------------------------

	/** The provider id a workspace's SSO uses, by its address. */
	static providerIdFor(slug: string): string {
		return `ws-${slug}`;
	}

	async sso(p: Principal): Promise<SsoSettings | null> {
		this.requireAdmin(p);
		const r = await this.db
			.asMember(p)
			.run((tx) =>
				tx.selectFrom('workspace_sso').selectAll().where('workspace_id', '=', p.workspaceId).executeTakeFirst(),
			);
		return r ? settings(r) : null;
	}

	/**
	 * Record the workspace's provider (after the API registered it with Better Auth). Checks the domain looks like
	 * one, and that no other workspace has claimed it.
	 */
	async saveSso(
		p: Principal,
		a: { providerId: string; kind: 'oidc' | 'saml'; domain: string; defaultRole?: string },
	): Promise<SsoSettings> {
		this.requireAdmin(p);
		const domain = normaliseDomain(a.domain);
		const role = (a.defaultRole ?? 'member') as WorkspaceRole;
		if (!WORKSPACE_ROLES.includes(role) || role === 'owner')
			throw new ProblemError('validation', `People who sign in can't start as '${a.defaultRole}'.`);
		const taken = await this.db
			.systemRead('sso-domain')
			.run((tx) =>
				tx
					.selectFrom('workspace_sso')
					.select('workspace_id')
					.where('domain', '=', domain)
					.where('workspace_id', '<>', p.workspaceId)
					.executeTakeFirst(),
			);
		if (taken) throw new ProblemError('conflict', `Another workspace signs in people at ${domain}.`);
		const token = `sharable-verify=${randomBytes(16).toString('hex')}`;
		await this.db.writeAs(p).run(async (tx) => {
			const existing = await tx
				.selectFrom('workspace_sso')
				.select(['domain', 'verification_token', 'verified_at'])
				.where('workspace_id', '=', p.workspaceId)
				.executeTakeFirst();
			// The same domain keeps its proof; a new domain needs proving again.
			const same = existing?.domain === domain;
			await tx
				.insertInto('workspace_sso')
				.values({
					workspace_id: p.workspaceId,
					provider_id: a.providerId,
					kind: a.kind,
					domain,
					default_role: role,
					verification_token: same ? (existing?.verification_token ?? token) : token,
					verified_at: same ? (existing?.verified_at ?? null) : null,
					created_by: p.memberId as string,
				})
				.onConflict((oc) =>
					oc.column('workspace_id').doUpdateSet({
						provider_id: a.providerId,
						kind: a.kind,
						domain,
						default_role: role,
						verification_token: same ? (existing?.verification_token ?? token) : token,
						verified_at: same ? (existing?.verified_at ?? null) : null,
					}),
				)
				.execute();
			await audit(tx, p, {
				action: 'sso.configure',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { kind: a.kind, domain },
			});
		});
		return (await this.sso(p)) as SsoSettings;
	}

	/** Check the domain's TXT record; true once it carries the workspace's token. */
	async verifyDomain(p: Principal): Promise<SsoSettings> {
		const s = await this.sso(p);
		if (!s) throw new ProblemError('notFound', 'Set up single sign-on first.');
		if (s.verified) return s;
		const records = await this.resolveTxt(s.verification.name).catch(() => [] as string[][]);
		if (!records.some((r) => r.join('') === s.verification.value))
			throw new ProblemError(
				'validation',
				`The TXT record isn't there yet: add ${s.verification.name} with the value ${s.verification.value}, then try again (DNS can take a few minutes).`,
			);
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.updateTable('workspace_sso')
				.set({ verified_at: new Date() })
				.where('workspace_id', '=', p.workspaceId)
				.execute();
			await audit(tx, p, {
				action: 'sso.verify',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { domain: s.domain },
			});
		});
		return (await this.sso(p)) as SsoSettings;
	}

	async removeSso(p: Principal): Promise<string | null> {
		const s = await this.sso(p);
		if (!s) return null;
		await this.db.writeAs(p).run(async (tx) => {
			await tx.deleteFrom('workspace_sso').where('workspace_id', '=', p.workspaceId).execute();
			await audit(tx, p, { action: 'sso.remove', targetKind: 'workspace', targetId: p.workspaceId });
		});
		return s.providerId;
	}

	/** Whether a provider may sign people in: its workspace proved the domain. */
	async providerVerified(providerId: string): Promise<boolean> {
		const r = await this.db
			.systemRead('sso-verified')
			.run((tx) =>
				tx.selectFrom('workspace_sso').select('verified_at').where('provider_id', '=', providerId).executeTakeFirst(),
			);
		return Boolean(r?.verified_at);
	}

	/**
	 * Someone signed in through a workspace's provider: make them a member (default role), unless the workspace
	 * provisions with SCIM and the identity provider didn't send them.
	 */
	async signedIn(user: { id: string; email: string; name: string }, providerId: string): Promise<void> {
		await this.db.systemWrite('sso-sign-in').run(async (tx) => {
			const sso = await tx
				.selectFrom('workspace_sso')
				.selectAll()
				.where('provider_id', '=', providerId)
				.executeTakeFirst();
			if (!sso?.verified_at) return;
			const email = user.email.toLowerCase();
			if (!email.endsWith(`@${sso.domain}`)) return;
			const scim = await this.scimEnabled(tx, sso.workspace_id);
			if (scim) {
				await this.claim(tx, sso.workspace_id, user);
				return;
			}
			await ensureMember(tx, sso.workspace_id, user, sso.default_role as WorkspaceRole, 'sso');
		});
	}

	/** A new Sharable sign-in: join the workspaces whose SCIM provisioned them. */
	async userCreated(user: { id: string; email: string; name: string }): Promise<void> {
		await this.db.systemWrite('scim-claim').run(async (tx) => {
			const pending = await tx
				.selectFrom('scim_users')
				.select('workspace_id')
				.where('user_name', '=', user.email.toLowerCase())
				.where('active', '=', true)
				.where('member_id', 'is', null)
				.execute();
			for (const r of pending) await this.claim(tx, r.workspace_id, user);
		});
	}

	private async claim(tx: Tx, workspaceId: string, user: { id: string; email: string; name: string }): Promise<void> {
		const row = await tx
			.selectFrom('scim_users')
			.selectAll()
			.where('workspace_id', '=', workspaceId)
			.where('user_name', '=', user.email.toLowerCase())
			.where('active', '=', true)
			.executeTakeFirst();
		if (!row) return;
		const role = await defaultRole(tx, workspaceId);
		const member = await ensureMember(tx, workspaceId, { ...user, name: row.display_name || user.name }, role, 'scim');
		await tx
			.updateTable('scim_users')
			.set({ member_id: member, updated_at: new Date() })
			.where('workspace_id', '=', workspaceId)
			.where('id', '=', row.id)
			.execute();
	}

	private async scimEnabled(tx: Tx, workspaceId: string): Promise<boolean> {
		const t = await tx
			.selectFrom('scim_tokens')
			.select('id')
			.where('workspace_id', '=', workspaceId)
			.where('revoked_at', 'is', null)
			.executeTakeFirst();
		return Boolean(t);
	}

	// ---------------------------------------------------------------------------------------------
	// SCIM tokens (admins)
	// ---------------------------------------------------------------------------------------------

	async scimTokens(
		p: Principal,
	): Promise<{ id: string; label: string; createdAt: string; lastUsedAt: string | null }[]> {
		this.requireAdmin(p);
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx.selectFrom('scim_tokens').selectAll().where('revoked_at', 'is', null).orderBy('created_at').execute(),
			);
		return rows.map((r) => ({
			id: r.id,
			label: r.label,
			createdAt: r.created_at.toISOString(),
			lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
		}));
	}

	/** A token for the identity provider, shown once. */
	async createScimToken(p: Principal, label: string): Promise<{ id: string; token: string }> {
		this.requireAdmin(p);
		const idHex = randomBytes(8).toString('hex');
		const secret = randomBytes(24).toString('hex');
		const id = `scim_${idHex}`;
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.insertInto('scim_tokens')
				.values({
					workspace_id: p.workspaceId,
					id,
					hash: sha(secret),
					label: label.trim().slice(0, 80) || 'Identity provider',
					created_by: p.memberId as string,
				})
				.execute();
			await audit(tx, p, {
				action: 'scim.token.create',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { token: id },
			});
		});
		return { id, token: `ulscim_${idHex}_${secret}` };
	}

	async revokeScimToken(p: Principal, id: string): Promise<void> {
		this.requireAdmin(p);
		await this.db.writeAs(p).run(async (tx) => {
			const r = await tx
				.updateTable('scim_tokens')
				.set({ revoked_at: new Date() })
				.where('id', '=', id)
				.where('revoked_at', 'is', null)
				.returning('id')
				.executeTakeFirst();
			if (!r) throw new ProblemError('notFound', 'There is no such token.');
			await audit(tx, p, {
				action: 'scim.token.revoke',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { token: id },
			});
		});
	}

	/** The workspace a SCIM token belongs to; anything wrong reads as 401. */
	async scimWorkspace(token: string): Promise<string> {
		const m = SCIM_TOKEN.exec(token);
		const refused = new ScimError(401, 'That token is not valid.');
		if (!m) throw refused;
		const [, idHex, secret] = m as unknown as [string, string, string];
		const row = await this.db
			.systemRead('scim-token')
			.run((tx) =>
				tx
					.selectFrom('scim_tokens')
					.select(['workspace_id', 'id', 'hash', 'last_used_at'])
					.where('id', '=', `scim_${idHex}`)
					.where('revoked_at', 'is', null)
					.executeTakeFirst(),
			);
		if (!row) throw refused;
		const a = Buffer.from(row.hash, 'hex');
		const b = Buffer.from(sha(secret), 'hex');
		if (a.length !== b.length || !timingSafeEqual(a, b)) throw refused;
		if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000)
			await this.db
				.systemWrite('scim-token-used')
				.run((tx) =>
					tx.updateTable('scim_tokens').set({ last_used_at: new Date() }).where('id', '=', row.id).execute(),
				);
		return row.workspace_id;
	}

	// ---------------------------------------------------------------------------------------------
	// SCIM Users
	// ---------------------------------------------------------------------------------------------

	private scope(workspaceId: string) {
		return this.db.systemWrite(`scim:${workspaceId}`);
	}

	async listUsers(
		workspaceId: string,
		base: string,
		q: { filter?: string; startIndex?: number; count?: number },
	): Promise<{
		schemas: string[];
		totalResults: number;
		startIndex: number;
		itemsPerPage: number;
		Resources: ScimUser[];
	}> {
		const filter = q.filter ? parseFilter(q.filter) : undefined;
		const start = Math.max(1, q.startIndex ?? 1);
		const count = Math.min(Math.max(0, q.count ?? 100), 200);
		const rows = await this.scope(workspaceId).run((tx) =>
			tx
				.selectFrom('scim_users')
				.selectAll()
				.where('workspace_id', '=', workspaceId)
				.$if(Boolean(filter), (qb) =>
					qb.where(
						filter?.attr === 'externalId' ? 'external_id' : 'user_name',
						'=',
						filter?.attr === 'externalId' ? (filter?.value ?? '') : (filter?.value ?? '').toLowerCase(),
					),
				)
				.orderBy('created_at')
				.execute(),
		);
		const page = rows.slice(start - 1, start - 1 + count);
		return {
			schemas: [SCIM_LIST_SCHEMA],
			totalResults: rows.length,
			startIndex: start,
			itemsPerPage: page.length,
			Resources: page.map((r) => toScim(r, base)),
		};
	}

	async getUser(workspaceId: string, base: string, id: string): Promise<ScimUser> {
		return toScim(await this.row(workspaceId, id), base);
	}

	private async row(workspaceId: string, id: string): Promise<ScimRow> {
		const r = await this.scope(workspaceId).run((tx) =>
			tx
				.selectFrom('scim_users')
				.selectAll()
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', id)
				.executeTakeFirst(),
		);
		if (!r) throw new ScimError(404, `There is no user ${id}.`);
		return r;
	}

	async createUser(workspaceId: string, base: string, body: Record<string, unknown>): Promise<ScimUser> {
		const input = readUser(body);
		if (!input.userName) throw new ScimError(400, 'userName (the email address) is required.', 'invalidValue');
		const id = newId('mem').replace(/^mem_/, 'scu_');
		const row = await this.scope(workspaceId).run(async (tx) => {
			const dup = await tx
				.selectFrom('scim_users')
				.select('id')
				.where('workspace_id', '=', workspaceId)
				.where('user_name', '=', input.userName as string)
				.executeTakeFirst();
			if (dup) throw new ScimError(409, `${input.userName} is already provisioned.`, 'uniqueness');
			await tx
				.insertInto('scim_users')
				.values({
					workspace_id: workspaceId,
					id,
					external_id: input.externalId ?? null,
					user_name: input.userName as string,
					display_name: input.displayName ?? (input.userName as string),
					active: input.active ?? true,
				})
				.execute();
			return this.apply(tx, workspaceId, id);
		});
		return toScim(row, base);
	}

	async replaceUser(workspaceId: string, base: string, id: string, body: Record<string, unknown>): Promise<ScimUser> {
		const input = readUser(body);
		const row = await this.scope(workspaceId).run(async (tx) => {
			await this.exists(tx, workspaceId, id);
			await tx
				.updateTable('scim_users')
				.set({
					...(input.userName ? { user_name: input.userName } : {}),
					external_id: input.externalId ?? null,
					...(input.displayName ? { display_name: input.displayName } : {}),
					active: input.active ?? true,
					updated_at: new Date(),
				})
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', id)
				.execute();
			return this.apply(tx, workspaceId, id);
		});
		return toScim(row, base);
	}

	/** PATCH (RFC 7644 §3.5.2): replace or add `active`, `displayName`, `name.formatted`, `externalId`, `userName`. */
	async patchUser(workspaceId: string, base: string, id: string, body: Record<string, unknown>): Promise<ScimUser> {
		const ops = Array.isArray(body.Operations) ? (body.Operations as Record<string, unknown>[]) : [];
		const set: Partial<{ active: boolean; display_name: string; external_id: string; user_name: string }> = {};
		const take = (path: string, value: unknown) => {
			const p = path.toLowerCase();
			if (p === 'active') set.active = value === true || value === 'true' || value === 'True';
			else if (p === 'displayname' || p === 'name.formatted') set.display_name = String(value);
			else if (p === 'externalid') set.external_id = String(value);
			else if (p === 'username') set.user_name = String(value).toLowerCase();
		};
		for (const op of ops) {
			const kind = String(op.op ?? '').toLowerCase();
			if (kind !== 'replace' && kind !== 'add') continue;
			if (typeof op.path === 'string') take(op.path, op.value);
			// Azure AD and Okta also send the value as an object of attributes.
			else if (op.value && typeof op.value === 'object')
				for (const [k, v] of Object.entries(op.value as Record<string, unknown>)) take(k, v);
		}
		const row = await this.scope(workspaceId).run(async (tx) => {
			await this.exists(tx, workspaceId, id);
			if (Object.keys(set).length)
				await tx
					.updateTable('scim_users')
					.set({ ...set, updated_at: new Date() })
					.where('workspace_id', '=', workspaceId)
					.where('id', '=', id)
					.execute();
			return this.apply(tx, workspaceId, id);
		});
		return toScim(row, base);
	}

	async deleteUser(workspaceId: string, id: string): Promise<void> {
		await this.scope(workspaceId).run(async (tx) => {
			await this.exists(tx, workspaceId, id);
			await tx
				.updateTable('scim_users')
				.set({ active: false, updated_at: new Date() })
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', id)
				.execute();
			await this.apply(tx, workspaceId, id);
			await tx.deleteFrom('scim_users').where('workspace_id', '=', workspaceId).where('id', '=', id).execute();
		});
	}

	private async exists(tx: Tx, workspaceId: string, id: string): Promise<void> {
		const r = await tx
			.selectFrom('scim_users')
			.select('id')
			.where('workspace_id', '=', workspaceId)
			.where('id', '=', id)
			.executeTakeFirst();
		if (!r) throw new ScimError(404, `There is no user ${id}.`);
	}

	/** Make membership match what SCIM says: active people are members (once they can sign in); others aren't. */
	private async apply(tx: Tx, workspaceId: string, id: string): Promise<ScimRow> {
		const row = (await tx
			.selectFrom('scim_users')
			.selectAll()
			.where('workspace_id', '=', workspaceId)
			.where('id', '=', id)
			.executeTakeFirst()) as ScimRow;
		if (row.active) {
			const user = await tx
				.selectFrom('user')
				.select(['id', 'email', 'name'])
				.where((eb) => eb(eb.fn('lower', ['email']), '=', row.user_name))
				.executeTakeFirst();
			if (user) {
				const member = await ensureMember(
					tx,
					workspaceId,
					{ ...user, name: row.display_name },
					await defaultRole(tx, workspaceId),
					'scim',
				);
				await tx.updateTable('members').set({ display_name: row.display_name }).where('id', '=', member).execute();
				if (row.member_id !== member)
					await tx
						.updateTable('scim_users')
						.set({ member_id: member })
						.where('workspace_id', '=', workspaceId)
						.where('id', '=', id)
						.execute();
				row.member_id = member;
			}
		} else if (row.member_id) {
			const m = await tx
				.selectFrom('members')
				.select(['role', 'email', 'user_id'])
				.where('id', '=', row.member_id)
				.executeTakeFirst();
			if (m?.role === 'owner')
				throw new ScimError(400, "The workspace's owner can't be removed by provisioning.", 'mutability');
			if (m) {
				const email = m.email.trim().toLowerCase();
				await tx
					.deleteFrom('app_access')
					.where('workspace_id', '=', workspaceId)
					.where('member_id', '=', row.member_id)
					.execute();
				await tx
					.deleteFrom('record_grants')
					.where('workspace_id', '=', workspaceId)
					.where('member_id', '=', row.member_id)
					.execute();
				await tx
					.updateTable('invitations')
					.set({ revoked_at: new Date() })
					.where('workspace_id', '=', workspaceId)
					.where('email', '=', email)
					.where('accepted_at', 'is', null)
					.where('revoked_at', 'is', null)
					.execute();
				await tx
					.updateTable('api_keys')
					.set({ revoked_at: new Date() })
					.where('workspace_id', '=', workspaceId)
					.where('member_id', '=', row.member_id)
					.where('revoked_at', 'is', null)
					.execute();
				await tx
					.deleteFrom('link_tokens')
					.where('workspace_id', '=', workspaceId)
					.where('user_id', '=', m.user_id)
					.execute();
				await tx.deleteFrom('members').where('id', '=', row.member_id).execute();
				await audit(
					tx,
					{ workspaceId, environment: 'production', appRoles: [], actor: 'automation', displayName: 'SCIM' },
					{ action: 'member.remove', targetKind: 'member', targetId: row.member_id, detail: { via: 'scim' } },
				);
			}
			await tx
				.updateTable('scim_users')
				.set({ member_id: null })
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', id)
				.execute();
			row.member_id = null;
		}
		return row;
	}
}

async function defaultRole(tx: Tx, workspaceId: string): Promise<WorkspaceRole> {
	const r = await tx
		.selectFrom('workspace_sso')
		.select('default_role')
		.where('workspace_id', '=', workspaceId)
		.executeTakeFirst();
	return (r?.default_role as WorkspaceRole | undefined) ?? 'member';
}

/** The person's membership of the workspace, made when missing. Returns the member id. */
async function ensureMember(
	tx: Tx,
	workspaceId: string,
	user: { id: string; email: string; name: string },
	role: WorkspaceRole,
	via: 'sso' | 'scim',
): Promise<string> {
	const existing = await tx
		.selectFrom('members')
		.select('id')
		.where('workspace_id', '=', workspaceId)
		.where('user_id', '=', user.id)
		.executeTakeFirst();
	if (existing) return existing.id;
	const id = newId('mem');
	await tx
		.insertInto('members')
		.values({
			id,
			workspace_id: workspaceId,
			user_id: user.id,
			role,
			display_name: user.name || user.email,
			email: user.email,
		})
		.execute();
	await audit(
		tx,
		{ workspaceId, environment: 'production', appRoles: [], actor: 'automation', displayName: via.toUpperCase() },
		{ action: 'member.add', targetKind: 'member', targetId: id, detail: { role, via } },
	);
	return id;
}

function normaliseDomain(d: string): string {
	const domain = d.trim().toLowerCase().replace(/^@/, '');
	if (!/^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain))
		throw new ProblemError('validation', `'${d}' isn't an email domain, like example.com.`);
	return domain;
}

function settings(r: {
	provider_id: string;
	kind: 'oidc' | 'saml';
	domain: string;
	default_role: string;
	verification_token: string;
	verified_at: Date | null;
}): SsoSettings {
	return {
		providerId: r.provider_id,
		kind: r.kind,
		domain: r.domain,
		defaultRole: r.default_role as WorkspaceRole,
		verified: Boolean(r.verified_at),
		verification: { name: `_sharable-verify.${r.domain}`, value: r.verification_token },
	};
}

function readUser(body: Record<string, unknown>): {
	userName?: string;
	externalId?: string;
	displayName?: string;
	active?: boolean;
} {
	const emails = Array.isArray(body.emails) ? (body.emails as { value?: unknown; primary?: unknown }[]) : [];
	const primary = emails.find((e) => e.primary) ?? emails[0];
	const userName =
		typeof body.userName === 'string' ? body.userName : typeof primary?.value === 'string' ? primary.value : undefined;
	const name = body.name as { formatted?: unknown; givenName?: unknown; familyName?: unknown } | undefined;
	const formatted =
		typeof body.displayName === 'string'
			? body.displayName
			: typeof name?.formatted === 'string'
				? name.formatted
				: [name?.givenName, name?.familyName].filter((x) => typeof x === 'string').join(' ') || undefined;
	return {
		...(userName ? { userName: userName.trim().toLowerCase() } : {}),
		...(typeof body.externalId === 'string' ? { externalId: body.externalId } : {}),
		...(formatted ? { displayName: formatted } : {}),
		...(typeof body.active === 'boolean' ? { active: body.active } : {}),
	};
}

/** The filters identity providers send: `userName eq "x"`, `externalId eq "x"`, `emails.value eq "x"`. */
function parseFilter(f: string): { attr: 'userName' | 'externalId'; value: string } {
	const m = /^\s*(userName|externalId|emails(?:\.value)?)\s+eq\s+"([^"]*)"\s*$/i.exec(f);
	if (!m)
		throw new ScimError(400, `Only 'userName eq "…"' and 'externalId eq "…"' filters are supported.`, 'invalidFilter');
	return { attr: m[1]?.toLowerCase() === 'externalid' ? 'externalId' : 'userName', value: m[2] ?? '' };
}

function toScim(r: ScimRow, base: string): ScimUser {
	return {
		schemas: [SCIM_USER_SCHEMA],
		id: r.id,
		...(r.external_id ? { externalId: r.external_id } : {}),
		userName: r.user_name,
		displayName: r.display_name,
		name: { formatted: r.display_name },
		emails: [{ value: r.user_name, primary: true }],
		active: r.active,
		meta: {
			resourceType: 'User',
			created: r.created_at.toISOString(),
			lastModified: r.updated_at.toISOString(),
			location: `${base}/Users/${r.id}`,
		},
	};
}
