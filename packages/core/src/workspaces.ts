/** Workspaces, members, environments and principals (§2, §11.1, §11.3). */
import {
	type BillingPlan,
	type Db,
	type MarketingAttribution,
	sanitizeAttribution,
	type Tx,
} from '@sharablework/database';
import {
	type AudienceRule,
	CapRule,
	capPolicy,
	capRuleWords,
	DEFAULT_POLICY_PACK,
	isAdmin,
	newId,
	type Policy,
	PolicySet,
	type Principal,
	ProblemError,
	policiesOf,
	ShapeRule,
	shapePolicy,
	shapeRuleWords,
	validateRuleConditions,
	validationProblem,
	WorkspaceBrand,
	type WorkspaceRole,
} from '@sharablework/metadata';
import { audit } from './audit.ts';

export interface User {
	id: string;
	name: string;
	email: string;
}

export const WORKSPACE_SURROUNDS = [
	'sunset-mist',
	'plum-mist',
	'cool-slate',
	'warm-linen',
	'sky-wash',
	'paper',
] as const;

export type WorkspaceSurround = (typeof WORKSPACE_SURROUNDS)[number];

export interface WorkspaceSummary {
	id: string;
	slug: string;
	name: string;
	role: WorkspaceRole;
	memberId: string;
	timeZone: string;
	surround: WorkspaceSurround;
	plan?: BillingPlan;
	createdAt?: string;
}

function surroundOf(settings: unknown): WorkspaceSurround {
	const v = (settings as { surround?: unknown } | null | undefined)?.surround;
	return typeof v === 'string' && (WORKSPACE_SURROUNDS as readonly string[]).includes(v)
		? (v as WorkspaceSurround)
		: 'sunset-mist';
}

export interface Member {
	id: string;
	userId: string;
	role: WorkspaceRole;
	displayName: string;
	email: string;
}

function slugify(s: string): string {
	return (
		s
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 40) || 'workspace'
	);
}

export class WorkspacesService {
	constructor(private readonly db: Db) {}

	/** The personal workspace created on first sign-in (§10.8 step 1): owner, production, default policy pack. */
	async createWorkspace(
		user: User,
		opts: { name?: string; slug?: string; timeZone?: string; attribution?: MarketingAttribution } = {},
	): Promise<WorkspaceSummary> {
		const name = opts.name ?? `${user.name.split(' ')[0] || user.email.split('@')[0]}'s workspace`;
		const attribution = sanitizeAttribution(opts.attribution);
		return this.db.systemWrite('create-workspace').run(async (tx) => {
			let slug = opts.slug ?? slugify(user.name || user.email.split('@')[0]);
			const taken = await tx.selectFrom('workspaces').select('id').where('slug', '=', slug).executeTakeFirst();
			if (taken) {
				if (opts.slug) throw new ProblemError('conflict', `The address '${slug}' is taken.`);
				slug = `${slug}-${newId('ws').slice(-5)}`;
			}
			const id = newId('ws');
			const memberId = newId('mem');
			const timeZone = opts.timeZone ?? 'UTC';
			const createdAt = new Date();
			await tx
				.insertInto('workspaces')
				.values({
					id,
					slug,
					name,
					time_zone: timeZone,
					settings: JSON.stringify({ policies: DEFAULT_POLICY_PACK }) as never,
					attribution: attribution ? JSON.stringify(attribution) : null,
					created_at: createdAt,
					created_by: user.id,
				})
				.execute();
			await tx
				.insertInto('members')
				.values({
					id: memberId,
					workspace_id: id,
					user_id: user.id,
					role: 'owner',
					display_name: user.name || user.email,
					email: user.email,
				})
				.execute();
			await tx
				.insertInto('environments')
				.values({ workspace_id: id, name: 'production', kind: 'production' })
				.execute();
			await audit(
				tx,
				{ workspaceId: id, environment: 'production', memberId, workspaceRole: 'owner', appRoles: [], actor: 'user' },
				{ action: 'workspace.create', targetKind: 'workspace', targetId: id },
			);
			return {
				id,
				slug,
				name,
				role: 'owner' as const,
				memberId,
				timeZone,
				surround: 'sunset-mist' as const,
				plan: 'free' as const,
				createdAt: createdAt.toISOString(),
			};
		});
	}

	/**
	 * Persist incoming marketing attribution on the user's initial workspace (first-write-wins).
	 * Used as a fallback when attribution arrived via URL query params rather than the `sharable_attr` cookie at sign-up.
	 */
	async recordAttribution(userId: string, raw: unknown): Promise<{ recorded: boolean; workspaceId?: string }> {
		const attribution = sanitizeAttribution(raw);
		if (!attribution) return { recorded: false };
		return this.db.systemWrite('record-workspace-attribution').run(async (tx) => {
			const ws = await tx
				.selectFrom('workspaces')
				.select(['id', 'attribution'])
				.where('created_by', '=', userId)
				.orderBy('created_at', 'asc')
				.limit(1)
				.executeTakeFirst();
			if (!ws) return { recorded: false };
			if (ws.attribution) return { recorded: false, workspaceId: ws.id };
			const updated = await tx
				.updateTable('workspaces')
				.set({ attribution: JSON.stringify(attribution) })
				.where('id', '=', ws.id)
				.where('attribution', 'is', null)
				.returning('id')
				.executeTakeFirst();
			return { recorded: Boolean(updated), workspaceId: ws.id };
		});
	}

	async attributionOf(workspaceId: string): Promise<MarketingAttribution | null> {
		return this.db.systemRead('read-workspace-attribution').run(async (tx) => {
			const row = await tx
				.selectFrom('workspaces')
				.select('attribution')
				.where('id', '=', workspaceId)
				.executeTakeFirst();
			return row?.attribution ?? null;
		});
	}

	async listForUser(userId: string): Promise<WorkspaceSummary[]> {
		return this.db.systemRead('list-user-workspaces').run(async (tx) => {
			const rows = await tx
				.selectFrom('members')
				.innerJoin('workspaces', 'workspaces.id', 'members.workspace_id')
				.leftJoin('workspace_billing', 'workspace_billing.workspace_id', 'workspaces.id')
				.select([
					'workspaces.id',
					'workspaces.slug',
					'workspaces.name',
					'workspaces.time_zone',
					'workspaces.settings',
					'workspaces.created_at',
					'members.role',
					'members.id as member_id',
					'workspace_billing.plan as billing_plan',
				])
				.where('members.user_id', '=', userId)
				.orderBy('workspaces.created_at')
				.execute();
			return rows.map((r) => ({
				id: r.id,
				slug: r.slug,
				name: r.name,
				role: r.role as WorkspaceRole,
				memberId: r.member_id,
				timeZone: r.time_zone,
				surround: surroundOf(r.settings),
				plan: (r.billing_plan as BillingPlan | null) ?? 'free',
				createdAt: r.created_at.toISOString(),
			}));
		});
	}

	/**
	 * Build the principal for a signed-in user in a workspace (by id or slug). Only entry points call this (§11.3).
	 * Throws 404 when the user is not a member, so workspace existence does not leak.
	 */
	async principalFor(
		userId: string,
		workspaceRef: string,
		environment = 'production',
	): Promise<Principal & { timeZone: string; workspaceSlug: string }> {
		const row = await this.db.systemRead('resolve-principal').run((tx) =>
			tx
				.selectFrom('members')
				.innerJoin('workspaces', 'workspaces.id', 'members.workspace_id')
				.select([
					'workspaces.id as ws',
					'workspaces.slug',
					'workspaces.time_zone',
					'members.id as member_id',
					'members.role',
					'members.display_name',
					'members.email',
				])
				.where('members.user_id', '=', userId)
				.where((eb) => eb.or([eb('workspaces.id', '=', workspaceRef), eb('workspaces.slug', '=', workspaceRef)]))
				.executeTakeFirst(),
		);
		if (!row) throw new ProblemError('notFound', `There is no workspace '${workspaceRef}'.`);
		const env = await this.db
			.systemRead('resolve-environment')
			.run((tx) =>
				tx
					.selectFrom('environments')
					.select('name')
					.where('workspace_id', '=', row.ws)
					.where('name', '=', environment)
					.executeTakeFirst(),
			);
		if (!env) throw new ProblemError('notFound', `There is no environment '${environment}'.`);
		const groupRows = await this.db.systemRead('resolve-groups').run((tx) =>
			tx
				.selectFrom('workspace_group_members')
				.innerJoin('workspace_groups', (join) =>
					join
						.onRef('workspace_groups.workspace_id', '=', 'workspace_group_members.workspace_id')
						.onRef('workspace_groups.id', '=', 'workspace_group_members.group_id'),
				)
				.select('workspace_groups.name')
				.where('workspace_group_members.workspace_id', '=', row.ws)
				.where('workspace_group_members.member_id', '=', row.member_id)
				.execute(),
		);
		return {
			workspaceId: row.ws,
			workspaceSlug: row.slug,
			environment,
			memberId: row.member_id,
			email: row.email,
			workspaceRole: row.role as WorkspaceRole,
			groups: groupRows.map((g) => g.name),
			appRoles: [],
			actor: 'user',
			displayName: row.display_name,
			timeZone: row.time_zone,
		};
	}

	/**
	 * Someone reaching a workspace's app who isn't a member (§12.4): a signed-in person outside the workspace (an
	 * invited guest, if the app's audience says so) or an anonymous visitor. They get no workspace role; audience and
	 * app roles decide the rest.
	 */
	async visitorPrincipal(
		workspaceRef: string,
		user?: { id: string; email: string; name?: string },
		environment = 'production',
	): Promise<Principal & { timeZone: string; workspaceSlug: string }> {
		const ws = await this.db.systemRead('resolve-visitor').run((tx) =>
			tx
				.selectFrom('workspaces')
				.select(['id', 'slug', 'time_zone'])
				.where((eb) => eb.or([eb('id', '=', workspaceRef), eb('slug', '=', workspaceRef)]))
				.executeTakeFirst(),
		);
		if (!ws) throw new ProblemError('notFound', `There is no workspace '${workspaceRef}'.`);
		return {
			workspaceId: ws.id,
			workspaceSlug: ws.slug,
			environment,
			appRoles: [],
			actor: user ? 'user' : 'public',
			...(user ? { externalUserId: user.id, email: user.email, displayName: user.name || user.email } : {}),
			timeZone: ws.time_zone,
		};
	}

	async members(p: Principal): Promise<Member[]> {
		return this.db.forWorkspace(p, 'list-members').run(async (tx) => {
			const rows = await tx.selectFrom('members').selectAll().orderBy('display_name').execute();
			return rows.map((r) => ({
				id: r.id,
				userId: r.user_id,
				role: r.role as WorkspaceRole,
				displayName: r.display_name,
				email: r.email,
			}));
		});
	}

	/** Add an existing user to a workspace (admins). Invitations by email arrive with Phase 2 sharing. */
	async addMember(p: Principal, user: User, role: WorkspaceRole): Promise<Member> {
		if (p.workspaceRole !== 'owner' && p.workspaceRole !== 'admin')
			throw new ProblemError('forbidden', 'Only admins can add people.');
		if (role === 'owner' && p.workspaceRole !== 'owner')
			throw new ProblemError('forbidden', 'Only the owner can add another owner.');
		return this.db.writeAs(p).run(async (tx) => {
			const id = newId('mem');
			await tx
				.insertInto('members')
				.values({
					id,
					workspace_id: p.workspaceId,
					user_id: user.id,
					role,
					display_name: user.name || user.email,
					email: user.email,
				})
				.execute();
			await audit(tx, p, { action: 'member.add', targetKind: 'member', targetId: id, detail: { role } });
			return { id, userId: user.id, role, displayName: user.name || user.email, email: user.email };
		});
	}

	async userById(id: string): Promise<User | undefined> {
		return this.db
			.systemRead('find-user-by-id')
			.run((tx) => tx.selectFrom('user').select(['id', 'name', 'email']).where('id', '=', id).executeTakeFirst());
	}

	/**
	 * Change a member's workspace role (admins). Only an owner makes or unmakes owners, and a workspace always keeps
	 * one owner.
	 */
	async setRole(p: Principal, memberId: string, role: WorkspaceRole): Promise<Member> {
		if (p.workspaceRole !== 'owner' && p.workspaceRole !== 'admin')
			throw new ProblemError('forbidden', 'Only admins can change roles.');
		return this.db.writeAs(p).run(async (tx) => {
			const row = await tx.selectFrom('members').selectAll().where('id', '=', memberId).executeTakeFirst();
			if (!row) throw new ProblemError('notFound', 'There is no such member.');
			if ((role === 'owner' || row.role === 'owner') && p.workspaceRole !== 'owner')
				throw new ProblemError('forbidden', 'Only an owner can make or unmake owners.');
			if (row.role === 'owner' && role !== 'owner') await keepAnOwner(tx, memberId);
			await tx.updateTable('members').set({ role }).where('id', '=', memberId).execute();
			await audit(tx, p, {
				action: 'member.role',
				targetKind: 'member',
				targetId: memberId,
				detail: { from: row.role, to: role },
			});
			return { id: row.id, userId: row.user_id, role, displayName: row.display_name, email: row.email };
		});
	}

	/**
	 * Take someone out of the workspace (admins): their place on apps' access lists and the records shared with them
	 * go too. What they made stays.
	 */
	async removeMember(p: Principal, memberId: string): Promise<void> {
		if (p.workspaceRole !== 'owner' && p.workspaceRole !== 'admin')
			throw new ProblemError('forbidden', 'Only admins can remove people.');
		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('members')
				.select(['role', 'email', 'user_id'])
				.where('id', '=', memberId)
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', 'There is no such member.');
			if (row.role === 'owner') {
				if (p.workspaceRole !== 'owner') throw new ProblemError('forbidden', 'Only an owner can remove an owner.');
				await keepAnOwner(tx, memberId);
			}
			const email = row.email.trim().toLowerCase();
			await tx.deleteFrom('app_access').where('member_id', '=', memberId).execute();
			await tx.deleteFrom('record_grants').where('member_id', '=', memberId).execute();
			await tx
				.updateTable('invitations')
				.set({ revoked_at: new Date() })
				.where('email', '=', email)
				.where('accepted_at', 'is', null)
				.where('revoked_at', 'is', null)
				.execute();
			await tx
				.updateTable('api_keys')
				.set({ revoked_at: new Date() })
				.where('member_id', '=', memberId)
				.where('revoked_at', 'is', null)
				.execute();
			await tx.deleteFrom('link_tokens').where('user_id', '=', row.user_id).execute();
			// Guests are listed by email.
			if (row.role === 'guest') {
				await tx.deleteFrom('app_access').where('email', '=', email).execute();
				await tx.deleteFrom('record_grants').where('email', '=', email).execute();
			}
			await tx.deleteFrom('members').where('id', '=', memberId).execute();
			await audit(tx, p, { action: 'member.remove', targetKind: 'member', targetId: memberId, detail: {} });
		});
	}

	/** Find a signed-up user by email, for adding them to a workspace. */
	async userByEmail(email: string): Promise<User | undefined> {
		return this.db
			.systemRead('find-user-by-email')
			.run((tx) =>
				tx
					.selectFrom('user')
					.select(['id', 'name', 'email'])
					.where('email', '=', email.trim().toLowerCase())
					.executeTakeFirst(),
			);
	}

	async settings(p: Principal): Promise<Record<string, unknown>> {
		return this.db.forWorkspace(p, 'read-settings').run(async (tx) => {
			const row = await tx
				.selectFrom('workspaces')
				.select(['settings', 'time_zone', 'name', 'slug'])
				.where('id', '=', p.workspaceId)
				.executeTakeFirstOrThrow();
			return {
				...row.settings,
				surround: surroundOf(row.settings),
				timeZone: row.time_zone,
				name: row.name,
				slug: row.slug,
			};
		});
	}

	/** Rename the workspace (admins); the slug stays as it is so existing links keep working. */
	async rename(p: Principal, name: string): Promise<{ name: string }> {
		if (!isAdmin(p)) throw new ProblemError('forbidden', 'Only workspace admins can rename the workspace.');
		const trimmed = name.trim();
		if (!trimmed || trimmed.length > 100)
			throw validationProblem(
				[{ path: 'name', code: 'invalid', message: 'Workspace name must be between 1 and 100 characters.' }],
				'Choose a workspace name between 1 and 100 characters.',
			);
		await this.db.writeAs(p).run(async (tx) => {
			await tx.updateTable('workspaces').set({ name: trimmed }).where('id', '=', p.workspaceId).execute();
			await audit(tx, p, {
				action: 'workspace.rename',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { name: trimmed },
			});
		});
		return { name: trimmed };
	}

	/** Set the workspace's surround colour/backdrop (admins). */
	async setSurround(p: Principal, surround: string): Promise<{ surround: WorkspaceSurround }> {
		if (!isAdmin(p))
			throw new ProblemError('forbidden', "Only workspace admins can change the workspace's appearance.");
		if (!(WORKSPACE_SURROUNDS as readonly string[]).includes(surround)) {
			throw validationProblem(
				[{ path: 'surround', code: 'invalid', message: `Choose one of: ${WORKSPACE_SURROUNDS.join(', ')}.` }],
				"That surround colour isn't available.",
			);
		}
		const chosen = surround as WorkspaceSurround;
		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('workspaces')
				.select('settings')
				.where('id', '=', p.workspaceId)
				.executeTakeFirstOrThrow();
			await tx
				.updateTable('workspaces')
				.set({ settings: JSON.stringify({ ...row.settings, surround: chosen }) as never })
				.where('id', '=', p.workspaceId)
				.execute();
			await audit(tx, p, {
				action: 'workspace.surround',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { surround: chosen },
			});
		});
		return { surround: chosen };
	}

	/** The workspace's brand (§7.10): new apps start from it; apps without their own colour, font or logo use it. */
	async brand(p: Principal): Promise<WorkspaceBrand> {
		const s = await this.settings(p);
		const parsed = WorkspaceBrand.safeParse(s.brand ?? {});
		return parsed.success ? parsed.data : {};
	}

	/** Set the workspace's brand (admins). Every app without its own setting follows it at once. */
	async setBrand(p: Principal, input: unknown): Promise<WorkspaceBrand> {
		if (!isAdmin(p)) throw new ProblemError('forbidden', "Only workspace admins can change the workspace's brand.");
		const parsed = WorkspaceBrand.safeParse(input ?? {});
		if (!parsed.success)
			throw validationProblem(
				parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message })),
				"That brand isn't valid.",
			);
		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('workspaces')
				.select('settings')
				.where('id', '=', p.workspaceId)
				.executeTakeFirstOrThrow();
			await tx
				.updateTable('workspaces')
				.set({ settings: JSON.stringify({ ...row.settings, brand: parsed.data }) as never })
				.where('id', '=', p.workspaceId)
				.execute();
			await audit(tx, p, {
				action: 'workspace.brand',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { brand: parsed.data },
			});
		});
		return parsed.data;
	}

	/** The workspace's data rules (§12.3), each with its sentence in words; members may read them. */
	async dataRules(p: Principal): Promise<DataRulesView> {
		const settings = await this.db.forWorkspace(p, 'read-data-rules').run(async (tx) => {
			const row = await tx
				.selectFrom('workspaces')
				.select('settings')
				.where('id', '=', p.workspaceId)
				.executeTakeFirst();
			return row?.settings;
		});
		return viewOf(policiesOf(settings));
	}

	/**
	 * Replace the data rules (admins). Sentences are compiled to CEL; custom rules are type-checked. They apply at once
	 * to every app and request: audiences re-evaluate on the next request (§12.4). Never blocks a publish.
	 */
	async setDataRules(p: Principal, input: unknown): Promise<DataRulesView> {
		if (!isAdmin(p)) throw new ProblemError('forbidden', 'Only workspace admins can change data rules.');
		const raw = (input ?? {}) as { policies?: unknown[]; audience?: unknown[] };
		const used = new Set<string>();
		const policies = (raw.policies ?? []).map((x, i) => {
			const r = (x ?? {}) as Record<string, unknown>;
			let id = typeof r.id === 'string' && r.id ? r.id : `rule-${i + 1}`;
			while (used.has(id)) id = `${id}-${i + 1}`;
			used.add(id);
			const rule = r.rule ? ShapeRule.safeParse(r.rule) : undefined;
			if (rule && !rule.success)
				throw validationProblem([
					{
						path: `policies.${i}.rule`,
						code: 'invalid_rule',
						message: rule.error.issues[0]?.message ?? 'Not a valid rule.',
					},
				]);
			return rule?.data
				? shapePolicy(id, rule.data, typeof r.description === 'string' ? r.description : undefined)
				: { ...r, id };
		});
		const audience = (raw.audience ?? []).map((x, i) => {
			const r = (x ?? {}) as Record<string, unknown>;
			const rule = r.rule ? CapRule.safeParse(r.rule) : undefined;
			if (rule && !rule.success)
				throw validationProblem([
					{
						path: `audience.${i}.rule`,
						code: 'invalid_rule',
						message: rule.error.issues[0]?.message ?? 'Not a valid rule.',
					},
				]);
			return rule?.data ? capPolicy(rule.data) : r;
		});
		const parsed = PolicySet.safeParse({ policies, audience });
		if (!parsed.success)
			throw validationProblem(
				parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message })),
				'These data rules are not valid.',
			);
		const errors = validateRuleConditions(parsed.data.policies, parsed.data.audience);
		if (errors.length) throw validationProblem(errors, 'Some custom rules are not valid conditions.');
		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('workspaces')
				.select('settings')
				.where('id', '=', p.workspaceId)
				.executeTakeFirstOrThrow();
			const before = policiesOf(row.settings);
			await tx
				.updateTable('workspaces')
				.set({ settings: JSON.stringify({ ...row.settings, policies: parsed.data }) as never })
				.where('id', '=', p.workspaceId)
				.execute();
			await audit(tx, p, {
				action: 'data-rules.update',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: {
					before: { policies: before.policies.map((x) => x.id), audience: before.audience.length },
					after: { policies: parsed.data.policies.map((x) => x.id), audience: parsed.data.audience.length },
				},
			});
		});
		return viewOf(parsed.data);
	}
}

export interface DataRulesView {
	policies: (Policy & { words: string; custom: boolean })[];
	audience: (AudienceRule & { words: string; custom: boolean })[];
	/** The rules are the default pack. */
	isDefault: boolean;
}

function viewOf(set: PolicySet): DataRulesView {
	return {
		policies: set.policies.map((x) => ({
			...x,
			words: x.rule ? shapeRuleWords(x.rule) : (x.description ?? 'Custom rule'),
			custom: !x.rule,
		})),
		audience: set.audience.map((x) => ({
			...x,
			words: x.rule ? capRuleWords(x.rule) : `Custom limit: apps reach ${x.max} at most when it applies.`,
			custom: !x.rule,
		})),
		isDefault: stable(set) === stable(DEFAULT_POLICY_PACK),
	};
}

/** JSON with sorted keys: Postgres stores jsonb with its own key order. */
function stable(v: unknown): string {
	if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
	if (v && typeof v === 'object')
		return `{${Object.keys(v)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
			.join(',')}}`;
	return JSON.stringify(v);
}

/** Refuse to leave a workspace without an owner. */
async function keepAnOwner(tx: Tx, leaving: string): Promise<void> {
	const others = await tx
		.selectFrom('members')
		.select('id')
		.where('role', '=', 'owner')
		.where('id', '!=', leaving)
		.executeTakeFirst();
	if (!others) throw new ProblemError('validation', 'A workspace needs an owner. Make someone else an owner first.');
}
