/**
 * Sharing with people (§11.6). One pipeline behind every Share:
 *
 * 1. pick people (emails or workspace members) and a level (`view`, `edit`, `role:<name>`), never above the sharer's;
 * 2. check each person against what the app's data allows (§12.4) before anything is sent;
 * 3. grant: an entry on the app's access list, live, outside the version (D46);
 * 4. invite: an email with a one-time link, valid 7 days and bound to the address;
 * 5. land: a new person types only their name and arrives signed in on the shared screen (D49). Someone who already
 *    has an account signs in first, so a forwarded invite never opens anyone's account.
 *
 * Requests for access come back the other way: someone signed in who follows a link they can't open asks, and a
 * builder says yes (an entry on the list) or no.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Db, Tx } from '@sharablework/database';
import {
	type AppDef,
	type AudienceKind,
	type AudienceResult,
	newId,
	type Principal,
	ProblemError,
	type WorkspaceRole,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { sql } from 'kysely';
import { audit } from './audit.ts';
import { evaluateForGuests } from './governance.ts';
import { notify, settle } from './notifications.ts';
import {
	type AccessEntry,
	admitted,
	capAdmits,
	grantOf,
	isAppBuilder,
	isVisitor,
	recordGrantsAllowed,
	rolesOf,
	setPeople,
} from './records/access.ts';
import type { RecordsService, SnapshotLoader } from './records/service.ts';
import {
	accessGrantedMail,
	accessRequestMail,
	builderInviteMail,
	inviteMail,
	inviteReminderMail,
	type MailBrand,
	memberInviteMail,
} from './sharing-mail.ts';
import type { Snapshot } from './snapshot.ts';
import type { Member, WorkspacesService } from './workspaces.ts';

export const INVITE_TTL_DAYS = 7;
/** The daily job that reminds people of invitations they haven't used (§11.6.4). */
export const REMIND_JOB = 'sharing.remind';
const INVITE_TTL_MS = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;
/** Invites one person and one workspace may send in a day (§11.6.4). */
export const INVITE_LIMITS = { perPerson: 50, perWorkspace: 500 };

const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const normaliseEmail = (e: string) => e.trim().toLowerCase();

/**
 * Attach every app's access list to the snapshot a request runs on (§11.6.2). One query per request; the cap is
 * evaluated only when someone on a list asks to get in.
 */
export async function attachPeople(tx: Tx, snap: Snapshot): Promise<void> {
	if (snap.apps.size === 0) return;
	const [rows, guests] = await Promise.all([
		tx.selectFrom('app_access').select(['id', 'app_id', 'member_id', 'email', 'level']).execute(),
		// Members with the guest role are listed by email, as guests are; their member id finds them too.
		tx.selectFrom('members').select(['id', 'email']).where('role', '=', 'guest').execute(),
	]);
	const guestByEmail = new Map(guests.map((g) => [normaliseEmail(g.email), g.id]));
	const byApp = new Map<string, AccessEntry[]>();
	for (const r of rows) {
		const list = byApp.get(r.app_id) ?? [];
		const memberId = r.member_id ?? (r.email ? (guestByEmail.get(r.email) ?? null) : null);
		list.push({ id: r.id, memberId, email: r.email, level: r.level });
		byApp.set(r.app_id, list);
	}
	for (const app of snap.apps.values())
		setPeople(app, byApp.get(app.id) ?? [], () => evaluateForGuests(snap, app).maxAllowed);
}

/** An invitation to join the workspace, not used yet. */
export interface MemberInvite {
	id: string;
	email: string;
	role: WorkspaceRole;
	invitedBy?: string;
	sentAt: Date;
	state: 'pending' | 'expired';
}

export interface PersonOnList {
	id: string;
	kind: 'member' | 'guest';
	memberId?: string;
	email: string;
	name?: string;
	level: string;
	addedBy?: string;
	addedAt: Date;
	/** Their invitation, while they haven't used it. */
	invite?: { state: 'pending' | 'expired'; sentAt?: Date };
}

/** One record shared with one person on its own (§11.6.3), as the Studio lists it. */
export interface RecordGrantView {
	id: string;
	email: string;
	name?: string;
	recordType: string;
	recordId: string;
	title?: string;
	level: 'view' | 'edit';
	addedBy?: string;
	addedAt: Date;
}

export interface ShareResult {
	person: string;
	email?: string;
	name?: string;
	outcome: 'added' | 'updated' | 'unchanged' | 'blocked' | 'invalid';
	/** Why someone couldn't be added, in one sentence; with the changes that would let them in. */
	reason?: string;
	suggestions?: string[];
	level?: string;
	emailed?: boolean;
	/** The invite link, for copying when email isn't available. Only returned to the person who shared. */
	inviteUrl?: string;
	/** The shared record was given to them one by one (§11.6.3), at this level. */
	recordGranted?: 'view' | 'edit';
	/** They can't see the shared record, and its data type doesn't allow giving it. */
	recordHidden?: boolean;
}

export interface ShareInput {
	/** Email addresses or member ids. */
	people: string[];
	level?: string;
	note?: string;
	/** The screen shared, as a path in the app (`/v/deals?open=deal:7`); the app's home when not given. */
	path?: string;
	/** What the screen is called, for the email ("Q4 pipeline › Acme renewal"). */
	title?: string;
	/** Don't email (the dialog's "Copy invite link"). */
	silent?: boolean;
	/** The screen is one record: someone whose row filter hides it gets that record (§11.6.3). */
	record?: { type: string; id: string };
	/** Let them change that record too, when the sharer can. */
	recordLevel?: 'view' | 'edit';
}

/** What someone may do from Share inside an app (§11.6.3). */
export interface ShareContext {
	builder: boolean;
	/** Who they can add that doesn't have access yet. */
	invite: 'teammates' | 'everyone' | 'nobody';
	/** The levels they can give: their own or less. */
	levels: LevelOption[];
}

/** One thing shared with the person asking (§11.6.3): an app, or one record in it. */
export interface SharedWithMe {
	kind: 'app' | 'record';
	app: { slug: string; name: string };
	/** Where it opens, inside the workspace. */
	path: string;
	title?: string;
	note?: string;
	from?: string;
	level: string;
	at: Date;
}

export interface InviteInfo {
	state: 'valid' | 'expired' | 'used' | 'unknown';
	email?: string;
	workspace?: string;
	app?: string;
	from?: string;
	/** The address already has a Sharable account: they sign in to open it. */
	hasAccount?: boolean;
	/** The address signs in through its company's single sign-on. */
	sso?: boolean;
}

export interface AccessRequestDetail {
	id: string;
	app: { slug: string; name: string };
	email: string;
	name: string;
	path: string;
	note?: string;
	requestedLevel?: string;
	requestedLevelLabel?: string;
	status: 'open' | 'approved' | 'declined';
	decidedBy?: string;
	createdAt: Date;
	levels: LevelOption[];
}

export interface AccessRequestView {
	id: string;
	email: string;
	name: string;
	path: string;
	note?: string;
	requestedLevel?: string;
	requestedLevelLabel?: string;
	createdAt: Date;
}

export interface AppBuilderPerson {
	id: string;
	email: string;
	name: string;
	role: WorkspaceRole;
	kind: 'owner' | 'editor' | 'admin';
}

export interface AppBuilderInvite {
	id: string;
	email: string;
	invitedBy?: string;
	sentAt: Date;
	state: 'pending' | 'expired';
}

export interface AppBuilderResult {
	person: string;
	email?: string;
	name?: string;
	outcome: 'added' | 'promoted' | 'invited' | 'unchanged' | 'blocked' | 'invalid';
	reason?: string;
	emailed?: boolean;
	inviteUrl?: string;
}

export interface AppBuildersView {
	builders: AppBuilderPerson[];
	pending: AppBuilderInvite[];
	members: { id: string; displayName: string; email: string; role: WorkspaceRole }[];
	canPromote: boolean;
}

export class SharingService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly workspaces: WorkspacesService,
		private readonly load: SnapshotLoader,
		private readonly records?: RecordsService,
	) {
		host.jobs.handle(REMIND_JOB, async () => {
			if (this.base) await this.remindAll(this.base);
		});
	}

	/** The workspace's brand for the emails its people receive (§7.10): its accent and its name. */
	private async brandOf(workspaceId: string): Promise<MailBrand> {
		const row = await this.db
			.systemRead('mail-brand')
			.run((tx) =>
				tx.selectFrom('workspaces').select(['name', 'settings']).where('id', '=', workspaceId).executeTakeFirst(),
			);
		const accent = (row?.settings as { brand?: { accent?: unknown } } | undefined)?.brand?.accent;
		return { ...(typeof accent === 'string' ? { accent } : {}), ...(row ? { workspace: row.name } : {}) };
	}

	/** Where links in emails point, once the server knows (reminders run without a request). */
	private base?: string;

	/** Reminders for unopened invitations, once a day (§11.6.4). */
	async start(base: string): Promise<void> {
		this.base = base;
		await this.host.jobs.schedule(REMIND_JOB, '13 9 * * *');
	}

	/**
	 * Remind people who haven't used their invitation (§11.6.4): once, after 3 days, while it still has a day to run,
	 * only for addresses with no Sharable account yet (anyone with one is let in by the list without it), and not
	 * when a newer invitation went to the same address since. The reminder carries a fresh link.
	 */
	async remindAll(base: string, now = new Date()): Promise<number> {
		const day = 24 * 60 * 60 * 1000;
		const due = await this.db.systemRead('invite-reminders').run((tx) =>
			tx
				.selectFrom('invitations as i')
				.select(['i.workspace_id', 'i.id', 'i.app_id', 'i.email'])
				.where('i.accepted_at', 'is', null)
				.where('i.revoked_at', 'is', null)
				.where('i.reminded_at', 'is', null)
				.where('i.sent_at', '<', new Date(now.getTime() - 3 * day))
				.where('i.expires_at', '>', new Date(now.getTime() + day))
				.where(({ not, exists, selectFrom }) =>
					not(exists(selectFrom('user').select('user.id').where(sql<boolean>`lower("user".email) = i.email`))),
				)
				.where(({ not, exists, selectFrom }) =>
					not(
						exists(
							selectFrom('invitations as n')
								.select('n.id')
								.whereRef('n.workspace_id', '=', 'i.workspace_id')
								.whereRef('n.email', '=', 'i.email')
								.whereRef('n.created_at', '>', 'i.created_at')
								.where(sql<boolean>`n.app_id is not distinct from i.app_id`),
						),
					),
				)
				.orderBy('i.created_at')
				.limit(500)
				.execute(),
		);
		let sent = 0;
		for (const r of due) if (await this.remindOne(r.workspace_id, r.id, base, now)) sent++;
		return sent;
	}

	private async remindOne(workspaceId: string, id: string, base: string, now: Date): Promise<boolean> {
		const fresh = randomBytes(24).toString('base64url');
		const found = await this.db.systemWrite('invite-reminder').run(async (tx) => {
			const row = await tx
				.updateTable('invitations')
				.set({ reminded_at: now })
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', id)
				.where('reminded_at', 'is', null)
				.returningAll()
				.executeTakeFirst();
			if (!row) return undefined;
			// Removed from the app since (or the app itself was deleted): nothing to remind them of.
			let app: { body: Record<string, unknown> } | undefined;
			if (row.app_id) {
				app = await tx
					.selectFrom('definitions')
					.select('body')
					.where('workspace_id', '=', workspaceId)
					.where('id', '=', row.app_id)
					.where('archived_at', 'is', null)
					.executeTakeFirst();
				if (!app) return undefined;
				const on = await tx
					.selectFrom('app_access')
					.select('id')
					.where('workspace_id', '=', workspaceId)
					.where('app_id', '=', row.app_id)
					.where('email', '=', row.email)
					.executeTakeFirst();
				if (!on) return undefined;
			}
			await tx
				.insertInto('invitations')
				.values({
					workspace_id: workspaceId,
					id: newId('inv'),
					app_id: row.app_id,
					email: row.email,
					workspace_role: row.workspace_role,
					level: row.level,
					target_path: row.target_path,
					note: null,
					invited_by: row.invited_by,
					token_hash: hash(fresh),
					expires_at: new Date(now.getTime() + INVITE_TTL_MS),
					sent_at: now,
					reminded_at: now,
				})
				.execute();
			const ws = await tx
				.selectFrom('workspaces')
				.select('name')
				.where('id', '=', workspaceId)
				.executeTakeFirstOrThrow();
			const inviter = await tx
				.selectFrom('members')
				.select('display_name')
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', row.invited_by)
				.executeTakeFirst();
			return {
				email: row.email,
				what: app ? String((app.body as { name?: string }).name ?? '') : ws.name,
				ws: ws.name,
				from: inviter?.display_name ?? ws.name,
			};
		});
		if (!found || !this.host.mail) return false;
		try {
			await this.host.mail.send(
				inviteReminderMail({
					brand: await this.brandOf(workspaceId),
					to: found.email,
					from: found.from,
					what: found.what,
					workspace: found.ws,
					url: `${base}/invite#t=${fresh}`,
					days: INVITE_TTL_DAYS,
				}),
			);
			return true;
		} catch {
			return false;
		}
	}

	/** The app, as live (or the draft before its first publish), with the data rules attached for evaluation. */
	private async appFor(tx: Tx, p: Principal, appRef: string): Promise<{ app: AppDef; snap: Snapshot }> {
		const loaded = await this.load(tx, p, { app: appRef });
		const snap = await loaded.withPolicies(tx, p.workspaceId);
		const app = [...snap.apps.values()].find((a) => a.slug === appRef || a.id === appRef);
		if (!app) throw new ProblemError('notFound', `There is no app '${appRef}'.`);
		return { app, snap };
	}

	private requireBuilder(p: Principal, app: AppDef): void {
		if (!isAppBuilder(p, app))
			throw new ProblemError('forbidden', `Only the people who build ${app.name} can add people to it.`);
	}

	/** Who has access, with pending invitations (builders). */
	async people(
		p: Principal,
		appRef: string,
	): Promise<{ people: PersonOnList[]; levels: LevelOption[]; records: RecordGrantView[] }> {
		return this.db.forWorkspace(p, 'access-list').run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			const [rows, members, invites] = await Promise.all([
				tx.selectFrom('app_access').selectAll().where('app_id', '=', app.id).orderBy('created_at').execute(),
				tx.selectFrom('members').select(['id', 'display_name', 'email']).execute(),
				tx
					.selectFrom('invitations')
					.select(['email', 'sent_at', 'expires_at', 'accepted_at', 'revoked_at', 'created_at'])
					.where('app_id', '=', app.id)
					.where('workspace_role', 'is', null)
					.orderBy('created_at', 'desc')
					.execute(),
			]);
			const memberById = new Map(members.map((m) => [m.id, m]));
			const emails = rows.flatMap((r) => (r.email ? [r.email] : []));
			const users = emails.length
				? await tx.selectFrom('user').select(['email', 'name']).where('email', 'in', emails).execute()
				: [];
			const people = rows.map((r): PersonOnList => {
				const m = r.member_id ? memberById.get(r.member_id) : undefined;
				const email = m?.email ?? r.email ?? '';
				const latest = invites.find((i) => i.email === normaliseEmail(email) && !i.revoked_at);
				const invite =
					latest && !latest.accepted_at
						? {
								state: latest.expires_at > new Date() ? ('pending' as const) : ('expired' as const),
								...(latest.sent_at ? { sentAt: latest.sent_at } : {}),
							}
						: undefined;
				return {
					id: r.id,
					kind: r.member_id ? 'member' : 'guest',
					...(r.member_id ? { memberId: r.member_id } : {}),
					email,
					...nameOf(m?.display_name ?? users.find((u) => u.email === r.email)?.name),
					level: r.level,
					addedBy: memberById.get(r.added_by)?.display_name,
					addedAt: r.created_at,
					...(invite ? { invite } : {}),
				};
			});
			const grants = await tx
				.selectFrom('record_grants')
				.selectAll()
				.where('app_id', '=', app.id)
				.orderBy('created_at', 'desc')
				.execute();
			const records = grants.map((g): RecordGrantView => {
				const m = g.member_id ? memberById.get(g.member_id) : undefined;
				const src = (g.source ?? {}) as { title?: string };
				return {
					id: g.id,
					email: m?.email ?? g.email ?? '',
					...nameOf(m?.display_name),
					recordType: g.record_type,
					recordId: g.record_id,
					...(src.title ? { title: String(src.title) } : {}),
					level: g.level as RecordGrantView['level'],
					addedBy: memberById.get(g.added_by)?.display_name,
					addedAt: g.created_at,
				};
			});
			return { people, levels: levelsOf(app), records };
		});
	}

	/**
	 * What one person may do from the Share action inside an app (§11.6.3): the levels they can give, and whether they
	 * can add people who don't have access yet. Builders can always add people, at any level.
	 */
	async shareContext(p: Principal, appRef: string): Promise<ShareContext> {
		return this.db.asMember(p).run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			return this.sharerOf(p, app);
		});
	}

	private sharerOf(p: Principal, app: AppDef): ShareContext {
		if (isAppBuilder(p, app)) return { builder: true, invite: 'everyone', levels: levelsOf(app) };
		if (p.actor !== 'user' || (!p.memberId && !p.externalUserId) || !admitted(p, app))
			throw new ProblemError('forbidden', `You can't share ${app.name}.`);
		const setting = app.sharing?.invite ?? 'teammates';
		// People outside the workspace pass a screen on only to people who already have it.
		const invite = isVisitor(p) || p.workspaceRole === 'guest' ? 'nobody' : setting;
		const all = levelsOf(app);
		const levels =
			app.roles.length > 0
				? all.filter((l) => rolesOf(p, app).includes(l.value.slice('role:'.length)) || l.value === defaultLevel(app))
				: all.filter((l) => l.value === 'view' || (!isVisitor(p) && grantOf(p, app)?.level !== 'view'));
		return { builder: false, invite, levels };
	}

	/**
	 * Share an app, or one screen of it, with people (§11.6.1). Builders add anyone at any level. People using the app
	 * share at most their own level, and add people who don't have access yet only as the app's setting allows
	 * (§11.6.3). A screen that is one record gives that record to someone whose row filter hides it.
	 */
	async share(
		p: Principal,
		appRef: string,
		input: ShareInput,
		base: string,
		from: { name: string; email?: string },
	): Promise<{ results: ShareResult[] }> {
		const people = [...new Set(input.people.map((x) => x.trim()).filter(Boolean))];
		if (people.length === 0) throw new ProblemError('validation', 'Add at least one person.');
		if (people.length > 50) throw new ProblemError('validation', 'Share with at most 50 people at a time.');
		const note = input.note?.trim().slice(0, 1000) || undefined;
		const path = safePath(input.path);
		const pending: { mail: Parameters<typeof inviteMail>[0]; result: ShareResult }[] = [];
		const recipients: { result: ShareResult; who: Principal; memberId?: string; email: string }[] = [];
		let appRow: AppDef | undefined;
		const out = await this.db.writeAs(p).run(async (tx) => {
			const { app, snap } = await this.appFor(tx, p, appRef);
			appRow = app;
			const sharer = this.sharerOf(p, app);
			if (input.level && !sharer.levels.some((l) => l.value === input.level)) {
				if (!levelsOf(app).some((l) => l.value === input.level))
					throw new ProblemError('validation', `This app has no level '${input.level}'.`);
				throw new ProblemError('forbidden', "You can't give someone more than you have yourself.");
			}
			await this.checkLimits(tx, p, people.length);
			const members = (
				await tx.selectFrom('members').select(['id', 'user_id', 'role', 'display_name', 'email']).execute()
			).map(
				(m): Member => ({
					id: m.id,
					userId: m.user_id,
					role: m.role as WorkspaceRole,
					displayName: m.display_name,
					email: m.email,
				}),
			);
			const ws = await tx
				.selectFrom('workspaces')
				.select(['slug', 'name'])
				.where('id', '=', p.workspaceId)
				.executeTakeFirstOrThrow();
			// Replies go to the sharer: from their own record, when the caller didn't say (Claude, through MCP).
			if (!from.email && p.memberId) {
				const me = members.find((m) => m.id === p.memberId);
				if (me) from = { name: from.name || me.displayName, email: me.email };
			}
			const ui = evaluateForGuests(snap, app);
			const results: ShareResult[] = [];
			for (const person of people) {
				const member = members.find((m) => m.id === person || m.email.toLowerCase() === person.toLowerCase());
				const email = member ? member.email.toLowerCase() : normaliseEmail(person);
				if (!member && !EMAIL.test(email)) {
					results.push({ person, outcome: 'invalid', reason: `“${person}” isn't an email address.` });
					continue;
				}
				const isMember = Boolean(member && member.role !== 'guest');
				const user = isMember
					? undefined
					: await tx.selectFrom('user').select('id').where('email', '=', email).executeTakeFirst();
				const who: Principal = member
					? {
							workspaceId: p.workspaceId,
							environment: p.environment,
							memberId: member.id,
							workspaceRole: member.role,
							email,
							appRoles: [],
							actor: 'user',
						}
					: {
							workspaceId: p.workspaceId,
							environment: p.environment,
							externalUserId: user?.id ?? `invited:${email}`,
							email,
							appRoles: [],
							actor: 'user',
						};
				const hasAccess = admitted(who, app);
				if (!isMember && !hasAccess && !capAdmits({}, ui.maxAllowed)) {
					results.push({ person, email, outcome: 'blocked', ...blockedWhy(email, ws.name, ui) });
					continue;
				}
				if (!sharer.builder && !hasAccess) {
					const may = sharer.invite === 'everyone' || (sharer.invite === 'teammates' && isMember);
					if (!may) {
						results.push({
							person,
							email,
							outcome: 'blocked',
							reason:
								sharer.invite === 'teammates'
									? `${email} is outside ${ws.name}, and only the people who build ${app.name} can add people from outside.`
									: `${email} doesn't have access to ${app.name}. They can ask for it when they open the link.`,
							suggestions: [],
						});
						continue;
					}
				}
				const asked = input.level ?? (sharer.builder ? undefined : defaultLevel(app));
				const level = pickLevel(app, asked, isMember);
				const existing = await tx
					.selectFrom('app_access')
					.select(['id', 'level'])
					.where('app_id', '=', app.id)
					.where(isMember ? 'member_id' : 'email', '=', isMember ? (member as Member).id : email)
					.executeTakeFirst();
				let outcome: ShareResult['outcome'] = 'added';
				if (existing) {
					// Only builders change someone's level; sharing a screen leaves it as it is.
					outcome = existing.level === level || !sharer.builder ? 'unchanged' : 'updated';
					if (outcome === 'updated')
						await tx.updateTable('app_access').set({ level }).where('id', '=', existing.id).execute();
				} else if (hasAccess && !sharer.builder) {
					// Already in through the app's general access: the screen is sent, nothing is granted.
					outcome = 'unchanged';
				} else {
					await tx
						.insertInto('app_access')
						.values({
							workspace_id: p.workspaceId,
							id: newId('acc'),
							app_id: app.id,
							member_id: isMember ? (member as Member).id : null,
							email: isMember ? null : email,
							level,
							added_by: p.memberId ?? 'system',
							source: JSON.stringify({ path, ...(note ? { note } : {}), ...titleOf(input) }) as never,
						})
						.execute();
				}
				if (outcome !== 'unchanged')
					await audit(tx, p, {
						action: existing ? 'access.change' : 'access.add',
						targetKind: 'app',
						targetId: app.id,
						detail: { person: isMember ? `member:${(member as Member).id}` : email, level },
					});
				const target = `/w/${ws.slug}/a/${app.slug}${path}`;
				const token = randomBytes(24).toString('base64url');
				await tx
					.insertInto('invitations')
					.values({
						workspace_id: p.workspaceId,
						id: newId('inv'),
						app_id: app.id,
						email,
						workspace_role: null,
						level,
						target_path: target,
						note: note ?? null,
						invited_by: p.memberId ?? 'system',
						token_hash: hash(token),
						expires_at: new Date(Date.now() + INVITE_TTL_MS),
					})
					.execute();
				await audit(tx, p, { action: 'invite.send', targetKind: 'app', targetId: app.id, detail: { email } });
				const url = `${base}/invite#t=${token}`;
				const result: ShareResult = {
					person,
					email,
					...(member ? { name: member.displayName } : {}),
					outcome,
					level,
					emailed: false,
					inviteUrl: url,
				};
				results.push(result);
				recipients.push({ result, who, ...(isMember ? { memberId: (member as Member).id } : {}), email });
				const what = input.title?.trim() ? `${app.name} › ${input.title.trim()}` : app.name;
				const userId = member?.userId || user?.id;
				if (!input.silent && userId && member?.id !== p.memberId)
					await notify(tx, [
						{
							workspaceId: p.workspaceId,
							userId,
							kind: 'shared',
							title: `${from.name} shared ${what} with you`,
							...(note ? { body: note } : {}),
							link: target,
						},
					]);
				if (!input.silent)
					pending.push({
						result,
						mail: {
							to: email,
							from,
							what,
							workspace: ws.name,
							...(note ? { note } : {}),
							url,
							alreadyIn: isMember || Boolean(user),
							days: INVITE_TTL_DAYS,
						},
					});
			}
			return results;
		});
		if (input.record && appRow) await this.grantRecord(p, appRow, input, recipients, note, path);
		// Mail goes out after the grants are saved; a failed send leaves the link to copy.
		for (const m of pending) m.result.emailed = await this.sendInvite(p, m.mail);
		return { results: out };
	}

	/**
	 * The shared screen is one record: whoever can't see it gets that record, at `edit` only when asked for, the
	 * sharer can change it, and the recipient is in the workspace (§11.6.3). Where grants are off, the result says so.
	 */
	private async grantRecord(
		p: Principal,
		app: AppDef,
		input: ShareInput,
		recipients: { result: ShareResult; who: Principal; memberId?: string; email: string }[],
		note: string | undefined,
		path: string,
	): Promise<void> {
		const rec = input.record;
		if (!rec || !this.records) return;
		if (!(await this.records.reaches(p, rec.type, rec.id, app.slug, 'read')))
			throw new ProblemError('notFound', "You can't see that record, so you can't share it.");
		const canChange =
			input.recordLevel === 'edit' && (await this.records.reaches(p, rec.type, rec.id, app.slug, 'update'));
		const allowed = await this.db.asMember(p).run(async (tx) => {
			const snap = await this.load(tx, p, { app: app.slug });
			try {
				const rt = snap.requireRecordType(rec.type);
				return recordGrantsAllowed(rt, snap.requireTable(rt.table));
			} catch {
				return false;
			}
		});
		for (const r of recipients) {
			const level = canChange && r.memberId ? 'edit' : 'view';
			// Nothing to give when they already reach it as far as it is shared.
			if (await this.records.reaches(r.who, rec.type, rec.id, app.slug, level === 'edit' ? 'update' : 'read')) continue;
			if (!allowed) {
				r.result.recordHidden = true;
				r.result.reason = `${r.result.name ?? r.email} can't see this record. Ask a builder to change who sees it.`;
				continue;
			}
			await this.db.writeAs(p).run(async (tx) => {
				await tx
					.insertInto('record_grants')
					.values({
						workspace_id: p.workspaceId,
						id: newId('rgr'),
						app_id: app.id,
						member_id: r.memberId ?? null,
						email: r.memberId ? null : r.email,
						record_type: rec.type,
						record_id: rec.id,
						level,
						added_by: p.memberId ?? 'system',
						source: JSON.stringify({ path, ...(note ? { note } : {}), ...titleOf(input) }) as never,
					})
					.onConflict((oc) =>
						oc
							.columns(
								r.memberId
									? ['workspace_id', 'app_id', 'member_id', 'record_type', 'record_id']
									: ['workspace_id', 'app_id', 'email', 'record_type', 'record_id'],
							)
							.where(r.memberId ? 'member_id' : 'email', 'is not', null)
							.doUpdateSet({ level }),
					)
					.execute();
				await audit(tx, p, {
					action: 'record.grant',
					targetKind: rec.type,
					targetId: rec.id,
					detail: { person: r.memberId ? `member:${r.memberId}` : r.email, level, app: app.slug },
				});
			});
			r.result.recordGranted = level;
		}
	}

	/**
	 * What was shared with the person asking, newest first (§11.6.3): apps they were added to and records given to
	 * them, with who shared and their note. Entries removed since are gone from it.
	 */
	async sharedWithMe(p: Principal): Promise<SharedWithMe[]> {
		if (!p.memberId) return [];
		const memberId = p.memberId;
		return this.db.asMember(p).run(async (tx) => {
			const [entries, grants, ws] = await Promise.all([
				tx
					.selectFrom('app_access')
					.select(['app_id', 'level', 'added_by', 'source', 'created_at'])
					.where('member_id', '=', memberId)
					.where('added_by', '!=', memberId)
					.orderBy('created_at', 'desc')
					.limit(50)
					.execute(),
				tx
					.selectFrom('record_grants')
					.select(['app_id', 'level', 'added_by', 'source', 'created_at'])
					.where('member_id', '=', memberId)
					.orderBy('created_at', 'desc')
					.limit(50)
					.execute(),
				tx.selectFrom('workspaces').select('slug').where('id', '=', p.workspaceId).executeTakeFirstOrThrow(),
			]);
			const appIds = [...new Set([...entries, ...grants].map((r) => r.app_id))];
			const memberIds = [...new Set([...entries, ...grants].map((r) => r.added_by))];
			const [apps, members] = await Promise.all([
				appIds.length
					? tx
							.selectFrom('definitions')
							.select(['id', 'body'])
							.where('kind', '=', 'app')
							.where('id', 'in', appIds)
							.where('archived_at', 'is', null)
							.execute()
					: [],
				memberIds.length
					? tx.selectFrom('members').select(['id', 'display_name']).where('id', 'in', memberIds).execute()
					: [],
			]);
			const appOf = new Map(
				apps.map((a) => {
					const b = a.body as { slug?: string; name?: string };
					return [a.id, { slug: String(b.slug ?? ''), name: String(b.name ?? '') }];
				}),
			);
			const out: SharedWithMe[] = [];
			const add = (kind: SharedWithMe['kind'], r: (typeof entries)[number]) => {
				const app = appOf.get(r.app_id);
				if (!app?.slug) return;
				const src = (r.source ?? {}) as { path?: string; note?: string; title?: string };
				const from = members.find((m) => m.id === r.added_by)?.display_name;
				out.push({
					kind,
					app,
					path: `/w/${ws.slug}/a/${app.slug}${safePath(src.path)}`,
					...(src.title ? { title: String(src.title) } : {}),
					...(src.note ? { note: String(src.note) } : {}),
					...(from ? { from } : {}),
					level: r.level,
					at: r.created_at,
				});
			};
			for (const r of entries) add('app', r);
			for (const r of grants) add('record', r);
			return out.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 50);
		});
	}

	private async sendInvite(p: Principal, mail: Parameters<typeof inviteMail>[0]): Promise<boolean> {
		if (!this.host.mail) return false;
		try {
			await this.host.mail.send(inviteMail({ ...mail, brand: await this.brandOf(p.workspaceId) }));
			await this.db
				.writeAs(p)
				.run((tx) =>
					tx
						.updateTable('invitations')
						.set({ sent_at: new Date() })
						.where('email', '=', mail.to)
						.where('sent_at', 'is', null)
						.execute(),
				);
			return true;
		} catch {
			return false;
		}
	}

	private async checkLimits(tx: Tx, p: Principal, adding: number): Promise<void> {
		const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
		const count = async (byMe: boolean) => {
			let q = tx
				.selectFrom('invitations')
				.select((eb) => eb.fn.countAll<number>().as('n'))
				.where('created_at', '>', since);
			if (byMe) q = q.where('invited_by', '=', p.memberId ?? 'system');
			return Number((await q.executeTakeFirst())?.n ?? 0);
		};
		if ((await count(true)) + adding > INVITE_LIMITS.perPerson)
			throw new ProblemError(
				'tooManyRequests',
				`You've sent ${INVITE_LIMITS.perPerson} invitations today. Copy the link instead, or try again tomorrow.`,
			);
		if ((await count(false)) + adding > INVITE_LIMITS.perWorkspace)
			throw new ProblemError(
				'tooManyRequests',
				'This workspace has sent its invitations for today. Copy the link instead.',
			);
	}

	/** Change someone's level (builders). */
	async setLevel(p: Principal, appRef: string, entryId: string, level: string): Promise<void> {
		await this.db.writeAs(p).run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			const row = await tx
				.selectFrom('app_access')
				.selectAll()
				.where('id', '=', entryId)
				.where('app_id', '=', app.id)
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', "That person isn't on this app.");
			const next = pickLevel(app, level, Boolean(row.member_id));
			await tx.updateTable('app_access').set({ level: next }).where('id', '=', entryId).execute();
			await audit(tx, p, {
				action: 'access.change',
				targetKind: 'app',
				targetId: app.id,
				detail: { entry: entryId, level: next },
			});
		});
	}

	/**
	 * Remove someone (builders). Access is checked on every request against the list, so it ends at once; their
	 * unused invitations to this app stop working too.
	 */
	async remove(p: Principal, appRef: string, entryId: string): Promise<void> {
		await this.db.writeAs(p).run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			const row = await tx
				.deleteFrom('app_access')
				.where('id', '=', entryId)
				.where('app_id', '=', app.id)
				.returning(['member_id', 'email'])
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', "That person isn't on this app.");
			// Their record grants in this app go with them (§11.6.2).
			await tx
				.deleteFrom('record_grants')
				.where('app_id', '=', app.id)
				.where(row.member_id ? 'member_id' : 'email', '=', (row.member_id ?? row.email) as string)
				.execute();
			let email = row.email;
			if (row.member_id)
				email =
					(
						await tx.selectFrom('members').select('email').where('id', '=', row.member_id).executeTakeFirst()
					)?.email.toLowerCase() ?? null;
			if (email)
				await tx
					.updateTable('invitations')
					.set({ revoked_at: new Date() })
					.where('app_id', '=', app.id)
					.where('email', '=', email)
					.where('accepted_at', 'is', null)
					.where('revoked_at', 'is', null)
					.execute();
			await audit(tx, p, { action: 'access.remove', targetKind: 'app', targetId: app.id, detail: { entry: entryId } });
		});
	}

	/** Take back one record shared on its own (builders). It ends at once, like removing someone. */
	async removeRecordGrant(p: Principal, appRef: string, grantId: string): Promise<void> {
		await this.db.writeAs(p).run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			const row = await tx
				.deleteFrom('record_grants')
				.where('id', '=', grantId)
				.where('app_id', '=', app.id)
				.returning(['record_type', 'record_id', 'member_id', 'email'])
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', "That record isn't shared on its own any more.");
			await audit(tx, p, {
				action: 'record.ungrant',
				targetKind: row.record_type,
				targetId: row.record_id,
				detail: { person: row.member_id ? `member:${row.member_id}` : row.email, app: app.slug },
			});
		});
	}

	/** Who builds this app: its owner, invited co-builders, workspace admins, and pending builder invitations. */
	async builders(p: Principal, appRef: string): Promise<AppBuildersView> {
		return this.db.forWorkspace(p, 'app-builders').run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			const [members, invites] = await Promise.all([
				tx.selectFrom('members').select(['id', 'display_name', 'email', 'role']).orderBy('display_name').execute(),
				tx
					.selectFrom('invitations')
					.select(['id', 'email', 'invited_by', 'sent_at', 'expires_at', 'created_at'])
					.where('app_id', '=', app.id)
					.where('workspace_role', '=', 'builder')
					.where('accepted_at', 'is', null)
					.where('revoked_at', 'is', null)
					.orderBy('created_at', 'desc')
					.execute(),
			]);
			const editorIds = new Set(
				app.editors.flatMap((e) => ('member' in e && typeof e.member === 'string' ? [e.member] : [])),
			);
			const byId = new Map(members.map((m) => [m.id, m]));
			const builders: AppBuilderPerson[] = [];
			const seen = new Set<string>();
			const push = (m: (typeof members)[number], kind: AppBuilderPerson['kind']) => {
				if (seen.has(m.id)) return;
				seen.add(m.id);
				builders.push({
					id: m.id,
					email: m.email,
					name: m.display_name,
					role: m.role as WorkspaceRole,
					kind,
				});
			};
			const owner = byId.get(app.owner);
			if (owner) push(owner, 'owner');
			for (const id of editorIds) {
				const m = byId.get(id);
				if (m && ['owner', 'admin', 'builder'].includes(m.role)) push(m, 'editor');
			}
			for (const m of members) {
				if (m.role === 'owner' || m.role === 'admin') push(m, 'admin');
			}
			const joinedEmails = new Set(builders.map((b) => normaliseEmail(b.email)));
			const seenEmail = new Set<string>();
			const now = Date.now();
			const pending: AppBuilderInvite[] = [];
			for (const inv of invites) {
				const em = normaliseEmail(inv.email);
				if (joinedEmails.has(em) || seenEmail.has(em)) continue;
				seenEmail.add(em);
				pending.push({
					id: inv.id,
					email: inv.email,
					invitedBy: byId.get(inv.invited_by)?.display_name,
					sentAt: inv.sent_at ?? inv.created_at,
					state: new Date(inv.expires_at).getTime() < now ? 'expired' : 'pending',
				});
			}
			return {
				builders,
				pending,
				members: members.map((m) => ({
					id: m.id,
					displayName: m.display_name,
					email: m.email,
					role: m.role as WorkspaceRole,
				})),
				canPromote: p.workspaceRole === 'owner' || p.workspaceRole === 'admin',
			};
		});
	}

	/**
	 * Invite people to collaborate on building this app (`app.editors`): existing workspace builders are added directly;
	 * workspace admins can also promote existing members to builder or invite new people by email.
	 */
	async addBuilders(
		p: Principal,
		appRef: string,
		input: { people: string[]; note?: string },
		base: string,
		from: { name: string; email?: string },
	): Promise<{ results: AppBuilderResult[] }> {
		const people = [...new Set(input.people.map((x) => x.trim()).filter(Boolean))];
		if (people.length === 0) throw new ProblemError('validation', 'Add at least one person.');
		if (people.length > 50) throw new ProblemError('validation', 'Invite at most 50 people at a time.');
		const note = input.note?.trim().slice(0, 1000) || undefined;
		const isWorkspaceAdmin = p.workspaceRole === 'owner' || p.workspaceRole === 'admin';
		const pendingMail: { mail: Parameters<typeof builderInviteMail>[0]; result: AppBuilderResult }[] = [];
		const out = await this.db.writeAs(p).run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			await this.checkLimits(tx, p, people.length);
			const [ws, members, defRow] = await Promise.all([
				tx.selectFrom('workspaces').select(['slug', 'name']).where('id', '=', p.workspaceId).executeTakeFirstOrThrow(),
				tx.selectFrom('members').select(['id', 'user_id', 'display_name', 'email', 'role']).execute(),
				tx
					.selectFrom('definitions')
					.select(['id', 'body', 'revision'])
					.where('id', '=', app.id)
					.where('archived_at', 'is', null)
					.executeTakeFirstOrThrow(),
			]);
			const byId = new Map(members.map((m) => [m.id, m]));
			const byEmail = new Map(members.map((m) => [normaliseEmail(m.email), m]));
			const editorIds = new Set(
				app.editors.flatMap((e) => ('member' in e && typeof e.member === 'string' ? [e.member] : [])),
			);
			const targetPath = `/w/${ws.slug}/build?app=${encodeURIComponent(app.slug)}`;
			const buildUrl = `${base}${targetPath}`;
			const results: AppBuilderResult[] = [];
			let editorsChanged = false;
			const brand = await this.brandOf(p.workspaceId);

			for (const raw of people) {
				const member = byId.get(raw) ?? byEmail.get(normaliseEmail(raw));
				if (member) {
					const already =
						member.id === app.owner ||
						member.role === 'owner' ||
						member.role === 'admin' ||
						(member.role === 'builder' && editorIds.has(member.id));
					if (already) {
						results.push({ person: raw, email: member.email, name: member.display_name, outcome: 'unchanged' });
						continue;
					}
					let promoted = false;
					if (member.role !== 'builder') {
						if (!isWorkspaceAdmin) {
							results.push({
								person: raw,
								email: member.email,
								name: member.display_name,
								outcome: 'blocked',
								reason: `${member.display_name} isn't a builder in ${ws.name} yet. Ask a workspace admin to make them a builder.`,
							});
							continue;
						}
						await tx
							.updateTable('members')
							.set({ role: 'builder' })
							.where('workspace_id', '=', p.workspaceId)
							.where('id', '=', member.id)
							.execute();
						await audit(tx, p, {
							action: 'member.role',
							targetKind: 'member',
							targetId: member.id,
							detail: { from: member.role, to: 'builder', app: app.slug },
						});
						promoted = true;
					}
					editorIds.add(member.id);
					editorsChanged = true;
					if (member.user_id && member.id !== p.memberId) {
						await notify(tx, [
							{
								workspaceId: p.workspaceId,
								userId: member.user_id,
								kind: 'shared',
								title: `${from.name} invited you to build ${app.name}`,
								body: note,
								link: targetPath,
							},
						]);
					}
					const result: AppBuilderResult = {
						person: raw,
						email: member.email,
						name: member.display_name,
						outcome: promoted ? 'promoted' : 'added',
					};
					pendingMail.push({
						result,
						mail: {
							brand,
							to: member.email,
							from,
							app: app.name,
							workspace: ws.name,
							note,
							url: buildUrl,
							alreadyIn: true,
							days: INVITE_TTL_DAYS,
						},
					});
					results.push(result);
					continue;
				}

				const email = normaliseEmail(raw);
				if (!EMAIL.test(email)) {
					results.push({ person: raw, outcome: 'invalid', reason: `“${raw}” isn't an email address.` });
					continue;
				}
				if (!isWorkspaceAdmin) {
					results.push({
						person: raw,
						email,
						outcome: 'blocked',
						reason: 'Only workspace admins can invite new people to build.',
					});
					continue;
				}
				const existingUser = await this.workspaces.userByEmail(email);
				if (existingUser) {
					const newMemId = newId('mem');
					await tx
						.insertInto('members')
						.values({
							id: newMemId,
							workspace_id: p.workspaceId,
							user_id: existingUser.id,
							role: 'builder',
							display_name: existingUser.name || existingUser.email,
							email: existingUser.email,
						})
						.execute();
					editorIds.add(newMemId);
					editorsChanged = true;
					await notify(tx, [
						{
							workspaceId: p.workspaceId,
							userId: existingUser.id,
							kind: 'shared',
							title: `${from.name} invited you to build ${app.name}`,
							body: note,
							link: targetPath,
						},
					]);
					const result: AppBuilderResult = {
						person: raw,
						email: existingUser.email,
						name: existingUser.name,
						outcome: 'added',
					};
					pendingMail.push({
						result,
						mail: {
							brand,
							to: existingUser.email,
							from,
							app: app.name,
							workspace: ws.name,
							note,
							url: buildUrl,
							alreadyIn: true,
							days: INVITE_TTL_DAYS,
						},
					});
					results.push(result);
					continue;
				}

				const token = randomBytes(24).toString('base64url');
				await tx
					.insertInto('invitations')
					.values({
						workspace_id: p.workspaceId,
						id: newId('inv'),
						app_id: app.id,
						email,
						workspace_role: 'builder',
						level: 'builder',
						target_path: targetPath,
						note: note ?? null,
						invited_by: p.memberId ?? 'system',
						token_hash: hash(token),
						expires_at: new Date(Date.now() + INVITE_TTL_MS),
					})
					.execute();
				await audit(tx, p, {
					action: 'invite.send',
					targetKind: 'app',
					targetId: app.id,
					detail: { email, role: 'builder' },
				});
				const inviteUrl = `${base}/invite#t=${token}`;
				const result: AppBuilderResult = {
					person: raw,
					email,
					outcome: 'invited',
					inviteUrl,
				};
				pendingMail.push({
					result,
					mail: {
						brand,
						to: email,
						from,
						app: app.name,
						workspace: ws.name,
						note,
						url: inviteUrl,
						days: INVITE_TTL_DAYS,
					},
				});
				results.push(result);
			}

			if (editorsChanged) {
				const editors = [...editorIds].filter((id) => id !== app.owner).map((member) => ({ member }));
				const nextBody = { ...(defRow.body as Record<string, unknown>), editors };
				await tx
					.updateTable('definitions')
					.set({
						body: JSON.stringify(nextBody) as never,
						editors: JSON.stringify(editors) as never,
						revision: defRow.revision + 1,
						updated_at: new Date(),
					})
					.where('id', '=', defRow.id)
					.execute();
				await audit(tx, p, {
					action: 'app.builders',
					targetKind: 'app',
					targetId: app.id,
					detail: { editors },
				});
			}
			return results;
		});

		for (const item of pendingMail) {
			if (this.host.mail) {
				try {
					await this.host.mail.send(builderInviteMail(item.mail));
					item.result.emailed = true;
				} catch {
					item.result.emailed = false;
				}
			} else {
				item.result.emailed = false;
			}
		}
		return { results: out };
	}

	/** Remove a co-builder from this app, or revoke a pending builder invitation. */
	async removeBuilder(p: Principal, appRef: string, id: string): Promise<void> {
		await this.db.writeAs(p).run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			if (id.startsWith('inv_')) {
				const row = await tx
					.selectFrom('invitations')
					.select(['email'])
					.where('id', '=', id)
					.where('app_id', '=', app.id)
					.where('workspace_role', '=', 'builder')
					.executeTakeFirst();
				if (!row) throw new ProblemError('notFound', 'There is no such builder invitation.');
				await tx
					.updateTable('invitations')
					.set({ revoked_at: new Date() })
					.where('app_id', '=', app.id)
					.where('email', '=', row.email)
					.where('workspace_role', '=', 'builder')
					.where('accepted_at', 'is', null)
					.where('revoked_at', 'is', null)
					.execute();
				await audit(tx, p, {
					action: 'invite.revoke',
					targetKind: 'app',
					targetId: app.id,
					detail: { email: row.email, role: 'builder' },
				});
				return;
			}
			if (id === app.owner) throw new ProblemError('validation', "The app's owner can't be removed from its builders.");
			const editors = app.editors.filter((e) => !('member' in e && e.member === id));
			if (editors.length === app.editors.length)
				throw new ProblemError('notFound', "That person isn't listed as a co-builder on this app.");
			const defRow = await tx
				.selectFrom('definitions')
				.select(['id', 'body', 'revision'])
				.where('id', '=', app.id)
				.where('archived_at', 'is', null)
				.executeTakeFirstOrThrow();
			const nextBody = { ...(defRow.body as Record<string, unknown>), editors };
			await tx
				.updateTable('definitions')
				.set({
					body: JSON.stringify(nextBody) as never,
					editors: JSON.stringify(editors) as never,
					revision: defRow.revision + 1,
					updated_at: new Date(),
				})
				.where('id', '=', defRow.id)
				.execute();
			await audit(tx, p, {
				action: 'app.builders',
				targetKind: 'app',
				targetId: app.id,
				detail: { removed: id, editors },
			});
		});
	}

	/**
	 * Invite someone to the workspace itself (admins, the Members page). Someone with an account is added at once;
	 * someone new gets an invitation and joins when they use it.
	 */
	async inviteMember(
		p: Principal,
		emailIn: string,
		role: WorkspaceRole,
		base: string,
		from: { name: string; email?: string },
	): Promise<{ added?: Member; invited?: { email: string; emailed: boolean; inviteUrl: string } }> {
		const email = normaliseEmail(emailIn);
		if (!EMAIL.test(email)) throw new ProblemError('validation', `“${emailIn}” isn't an email address.`);
		const user = await this.workspaces.userByEmail(email);
		if (user) return { added: await this.workspaces.addMember(p, user, role) };
		if (p.workspaceRole !== 'owner' && p.workspaceRole !== 'admin')
			throw new ProblemError('forbidden', 'Only admins can add people.');
		if (role === 'owner')
			throw new ProblemError('validation', 'Invite them first; make them an owner once they are in.');
		const token = randomBytes(24).toString('base64url');
		const ws = await this.db.writeAs(p).run(async (tx) => {
			await this.checkLimits(tx, p, 1);
			const w = await tx
				.selectFrom('workspaces')
				.select(['slug', 'name'])
				.where('id', '=', p.workspaceId)
				.executeTakeFirstOrThrow();
			await tx
				.insertInto('invitations')
				.values({
					workspace_id: p.workspaceId,
					id: newId('inv'),
					app_id: null,
					email,
					workspace_role: role,
					level: null,
					target_path: `/w/${w.slug}`,
					note: null,
					invited_by: p.memberId ?? 'system',
					token_hash: hash(token),
					expires_at: new Date(Date.now() + INVITE_TTL_MS),
				})
				.execute();
			await audit(tx, p, {
				action: 'invite.send',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { email, role },
			});
			return w;
		});
		const url = `${base}/invite#t=${token}`;
		let emailed = false;
		if (this.host.mail)
			try {
				await this.host.mail.send(
					memberInviteMail({
						to: email,
						from,
						workspace: ws.name,
						url,
						days: INVITE_TTL_DAYS,
						brand: await this.brandOf(p.workspaceId),
					}),
				);
				emailed = true;
			} catch {
				emailed = false;
			}
		return { invited: { email, emailed, inviteUrl: url } };
	}

	/** Invitations to join the workspace that haven't been used yet (§11.6.4), newest first, for the Members page. */
	async memberInvites(p: Principal): Promise<MemberInvite[]> {
		if (p.workspaceRole !== 'owner' && p.workspaceRole !== 'admin')
			throw new ProblemError('forbidden', 'Only admins can view workspace invitations.');
		return this.db.forWorkspace(p, 'member-invites').run(async (tx) => {
			const rows = await tx
				.selectFrom('invitations')
				.select(['id', 'email', 'workspace_role', 'invited_by', 'sent_at', 'expires_at', 'created_at'])
				.where('app_id', 'is', null)
				.where('accepted_at', 'is', null)
				.where('revoked_at', 'is', null)
				.orderBy('created_at', 'desc')
				.execute();
			// One line per address: the newest invitation.
			const seen = new Set<string>();
			const latest = rows.filter((r) => !seen.has(r.email) && seen.add(r.email));
			const members = await tx.selectFrom('members').select(['id', 'email', 'display_name']).execute();
			const joined = new Set(members.map((m) => normaliseEmail(m.email)));
			const now = Date.now();
			return latest
				.filter((r) => !joined.has(r.email))
				.map((r) => ({
					id: r.id,
					email: r.email,
					role: (r.workspace_role ?? 'member') as WorkspaceRole,
					invitedBy: members.find((m) => m.id === r.invited_by)?.display_name,
					sentAt: r.sent_at ?? r.created_at,
					state: new Date(r.expires_at).getTime() < now ? 'expired' : 'pending',
				}));
		});
	}

	/** Take back an invitation to join the workspace (admins): its link stops working. */
	async revokeMemberInvite(p: Principal, id: string): Promise<void> {
		if (p.workspaceRole !== 'owner' && p.workspaceRole !== 'admin')
			throw new ProblemError('forbidden', 'Only admins can take back invitations.');
		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('invitations')
				.select(['email'])
				.where('id', '=', id)
				.where('app_id', 'is', null)
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', 'There is no such invitation.');
			await tx
				.updateTable('invitations')
				.set({ revoked_at: new Date() })
				.where('email', '=', row.email)
				.where('app_id', 'is', null)
				.where('accepted_at', 'is', null)
				.where('revoked_at', 'is', null)
				.execute();
			await audit(tx, p, {
				action: 'invite.revoke',
				targetKind: 'workspace',
				targetId: p.workspaceId,
				detail: { email: row.email },
			});
		});
	}

	/** What an invitation is for, to show before it is used. Says nothing about addresses it wasn't sent to. */
	async inviteInfo(token: string): Promise<InviteInfo> {
		return this.db.systemRead('invite-info').run(async (tx) => {
			const row = await tx
				.selectFrom('invitations')
				.innerJoin('workspaces', 'workspaces.id', 'invitations.workspace_id')
				.select([
					'invitations.workspace_id',
					'invitations.email',
					'invitations.app_id',
					'invitations.invited_by',
					'invitations.expires_at',
					'invitations.accepted_at',
					'invitations.revoked_at',
					'workspaces.name as workspace',
				])
				.where('token_hash', '=', hash(token))
				.executeTakeFirst();
			if (!row || row.revoked_at) return { state: 'unknown' };
			const state = row.accepted_at ? 'used' : row.expires_at <= new Date() ? 'expired' : 'valid';
			if (state !== 'valid') return { state };
			const [app, inviter, user, sso] = await Promise.all([
				row.app_id
					? tx
							.selectFrom('definitions')
							.select('body')
							.where('workspace_id', '=', row.workspace_id)
							.where('id', '=', row.app_id)
							.executeTakeFirst()
					: undefined,
				tx
					.selectFrom('members')
					.select('display_name')
					.where('workspace_id', '=', row.workspace_id)
					.where('id', '=', row.invited_by)
					.executeTakeFirst(),
				tx.selectFrom('user').select('id').where('email', '=', row.email).executeTakeFirst(),
				ssoDomain(tx, row.email),
			]);
			return {
				state,
				email: row.email,
				workspace: row.workspace,
				...(app ? { app: String((app.body as { name?: string }).name ?? '') } : {}),
				...(inviter ? { from: inviter.display_name } : {}),
				hasAccount: Boolean(user),
				sso,
			};
		});
	}

	/**
	 * Use an invitation, signed in as the address it was sent to. Once only. A workspace invitation makes them a
	 * member; an app's was granted when it was sent. Returns where to go.
	 */
	async acceptInvite(token: string, user: { id: string; email: string; name: string }): Promise<{ path: string }> {
		return this.db.systemWrite('invite-accept').run(async (tx) => {
			const row = await tx
				.selectFrom('invitations')
				.selectAll()
				.where('token_hash', '=', hash(token))
				.executeTakeFirst();
			if (!row || row.revoked_at) throw new ProblemError('notFound', 'This invitation link doesn’t work.');
			if (row.accepted_at) {
				if (row.accepted_by === user.id) return { path: row.target_path };
				throw new ProblemError('gone', 'This invitation link was already used.');
			}
			if (row.expires_at <= new Date()) throw new ProblemError('gone', 'This invitation link has expired.');
			if (normaliseEmail(user.email) !== row.email)
				throw new ProblemError(
					'forbidden',
					`This invitation is for ${row.email}, and you're signed in as ${user.email}. Sign in as ${row.email} to open it.`,
				);
			await tx
				.updateTable('invitations')
				.set({ accepted_at: new Date(), accepted_by: user.id })
				.where('workspace_id', '=', row.workspace_id)
				.where('id', '=', row.id)
				.execute();
			if (row.workspace_role) {
				const already = await tx
					.selectFrom('members')
					.select(['id', 'role'])
					.where('workspace_id', '=', row.workspace_id)
					.where('user_id', '=', user.id)
					.executeTakeFirst();
				let memberId = already?.id;
				if (!already) {
					memberId = newId('mem');
					await tx
						.insertInto('members')
						.values({
							id: memberId,
							workspace_id: row.workspace_id,
							user_id: user.id,
							role: row.workspace_role,
							display_name: user.name || user.email,
							email: user.email,
						})
						.execute();
				} else if (row.workspace_role === 'builder' && !['owner', 'admin', 'builder'].includes(already.role)) {
					await tx
						.updateTable('members')
						.set({ role: 'builder' })
						.where('workspace_id', '=', row.workspace_id)
						.where('id', '=', already.id)
						.execute();
				}
				// An app builder invitation also adds them to that app's co-builders list.
				if (memberId && row.app_id && row.level === 'builder') {
					const defRow = await tx
						.selectFrom('definitions')
						.select(['id', 'body', 'revision'])
						.where('workspace_id', '=', row.workspace_id)
						.where('id', '=', row.app_id)
						.where('archived_at', 'is', null)
						.executeTakeFirst();
					if (defRow) {
						const body = defRow.body as { owner?: string; editors?: { member?: string }[] };
						const current = Array.isArray(body.editors) ? body.editors : [];
						if (body.owner !== memberId && !current.some((e) => e.member === memberId)) {
							const editors = [...current, { member: memberId }];
							await tx
								.updateTable('definitions')
								.set({
									body: JSON.stringify({ ...body, editors }) as never,
									editors: JSON.stringify(editors) as never,
									revision: defRow.revision + 1,
									updated_at: new Date(),
								})
								.where('id', '=', defRow.id)
								.execute();
						}
					}
				}
			}
			await tx
				.insertInto('audit_log')
				.values({
					workspace_id: row.workspace_id,
					id: newId('aud'),
					principal: `user:${user.id}`,
					actor: 'user',
					action: 'invite.accept',
					target_kind: row.app_id ? 'app' : 'workspace',
					target_id: row.app_id ?? row.workspace_id,
					environment: null,
					channel: 'ui',
					detail: JSON.stringify({ email: row.email }) as never,
				})
				.execute();
			// Whoever sent it hears they're in.
			const inviter = await tx
				.selectFrom('members')
				.select('user_id')
				.where('workspace_id', '=', row.workspace_id)
				.where('id', '=', row.invited_by)
				.executeTakeFirst();
			if (inviter && inviter.user_id !== user.id) {
				const ws = await tx
					.selectFrom('workspaces')
					.select(['slug', 'name'])
					.where('id', '=', row.workspace_id)
					.executeTakeFirstOrThrow();
				const app = row.app_id
					? await tx
							.selectFrom('definitions')
							.select(['name', 'body'])
							.where('workspace_id', '=', row.workspace_id)
							.where('id', '=', row.app_id)
							.executeTakeFirst()
					: undefined;
				const appName = app ? String((app.body as { name?: string }).name ?? app.name) : undefined;
				await notify(tx, [
					{
						workspaceId: row.workspace_id,
						userId: inviter.user_id,
						kind: 'invite-accepted',
						title: `${user.name || user.email} accepted your invitation to ${appName ?? ws.name}`,
						link: row.app_id ? row.target_path : `/w/${ws.slug}/workspace/members`,
					},
				]);
			}
			return { path: row.target_path };
		});
	}

	/**
	 * "Send me a new link" (§11.6.4), from an expired or used invitation: a fresh one to the same address and only
	 * that address. Answers the same whatever happened, so it says nothing about the address.
	 */
	async resendInvite(token: string, base: string): Promise<void> {
		const fresh = randomBytes(24).toString('base64url');
		const found = await this.db.systemWrite('invite-resend').run(async (tx) => {
			const row = await tx
				.selectFrom('invitations')
				.selectAll()
				.where('token_hash', '=', hash(token))
				.executeTakeFirst();
			if (!row || row.revoked_at) return undefined;
			// Still on the app's list? Someone removed since gets nothing.
			if (row.app_id) {
				const on = await tx
					.selectFrom('app_access')
					.leftJoin('members', 'members.id', 'app_access.member_id')
					.select('app_access.id')
					.where('app_access.workspace_id', '=', row.workspace_id)
					.where('app_access.app_id', '=', row.app_id)
					.where((eb) => eb.or([eb('app_access.email', '=', row.email), eb('members.email', '=', row.email)]))
					.executeTakeFirst();
				if (!on) return undefined;
			}
			const recent = await tx
				.selectFrom('invitations')
				.select((eb) => eb.fn.countAll<number>().as('n'))
				.where('email', '=', row.email)
				.where('created_at', '>', new Date(Date.now() - 60 * 60 * 1000))
				.executeTakeFirst();
			if (Number(recent?.n ?? 0) >= 5) return undefined;
			await tx
				.insertInto('invitations')
				.values({
					workspace_id: row.workspace_id,
					id: newId('inv'),
					app_id: row.app_id,
					email: row.email,
					workspace_role: row.workspace_role,
					level: row.level,
					target_path: row.target_path,
					note: null,
					invited_by: row.invited_by,
					token_hash: hash(fresh),
					expires_at: new Date(Date.now() + INVITE_TTL_MS),
				})
				.execute();
			const ws = await tx
				.selectFrom('workspaces')
				.select('name')
				.where('id', '=', row.workspace_id)
				.executeTakeFirstOrThrow();
			const app = row.app_id
				? await tx
						.selectFrom('definitions')
						.select('body')
						.where('workspace_id', '=', row.workspace_id)
						.where('id', '=', row.app_id)
						.executeTakeFirst()
				: undefined;
			const inviter = await tx
				.selectFrom('members')
				.select(['display_name', 'email'])
				.where('workspace_id', '=', row.workspace_id)
				.where('id', '=', row.invited_by)
				.executeTakeFirst();
			return { row, ws: ws.name, app: app ? String((app.body as { name?: string }).name ?? '') : undefined, inviter };
		});
		if (!found || !this.host.mail) return;
		const url = `${base}/invite#t=${fresh}`;
		const from = {
			name: found.inviter?.display_name ?? found.ws,
			...(found.inviter ? { email: found.inviter.email } : {}),
		};
		const brand = await this.brandOf(found.row.workspace_id);
		await this.host.mail
			.send(
				found.app
					? inviteMail({
							to: found.row.email,
							from,
							what: found.app,
							workspace: found.ws,
							url,
							days: INVITE_TTL_DAYS,
							brand,
						})
					: memberInviteMail({ to: found.row.email, from, workspace: found.ws, url, days: INVITE_TTL_DAYS, brand }),
			)
			.catch(() => undefined);
	}

	// -------------------------------------------------------------------------------------------
	// Requests for access (§11.6.6)
	// -------------------------------------------------------------------------------------------

	/**
	 * What the Request access page may show someone signed in who can't open an app: its name, and whether they
	 * already asked. Only for members of the workspace, or where the app lets people from outside in at all;
	 * anyone else learns nothing (`null`).
	 */
	async requestContext(
		user: { id: string; email: string },
		wsRef: string,
		appRef: string,
	): Promise<{
		app: string;
		workspace: string;
		requested: boolean;
		requestedLevel?: string;
		levels?: LevelOption[];
	} | null> {
		return this.db.systemRead('request-context').run(async (tx) => {
			const found = await this.findRequestable(tx, user, wsRef, appRef);
			if (!found) return null;
			const open = await tx
				.selectFrom('access_requests')
				.select(['id', 'requested_level'])
				.where('workspace_id', '=', found.workspaceId)
				.where('app_id', '=', found.app.id)
				.where('user_id', '=', user.id)
				.where('status', '=', 'open')
				.executeTakeFirst();
			return {
				app: found.app.name,
				workspace: found.workspace,
				requested: Boolean(open),
				...(open?.requested_level ? { requestedLevel: open.requested_level } : {}),
				// Only workspace members learn the app's role/level labels here; outsiders stay behind §11.6.6's wall.
				...(found.isMember ? { levels: levelsOf(found.app) } : {}),
			};
		});
	}

	private async findRequestable(
		tx: Tx,
		user: { id: string; email: string },
		wsRef: string,
		appRef: string,
	): Promise<{ workspaceId: string; workspace: string; slug: string; app: AppDef; isMember: boolean } | null> {
		const ws = await tx
			.selectFrom('workspaces')
			.select(['id', 'name', 'slug'])
			.where((eb) => eb.or([eb('id', '=', wsRef), eb('slug', '=', wsRef)]))
			.executeTakeFirst();
		if (!ws) return null;
		const row = await tx
			.selectFrom('definitions')
			.select('body')
			.where('workspace_id', '=', ws.id)
			.where('kind', '=', 'app')
			.where('archived_at', 'is', null)
			.where((eb) => eb.or([eb('name', '=', appRef), eb('id', '=', appRef)]))
			.executeTakeFirst();
		if (!row) return null;
		const app = row.body as unknown as AppDef;
		const member = await tx
			.selectFrom('members')
			.select('id')
			.where('workspace_id', '=', ws.id)
			.where('user_id', '=', user.id)
			.executeTakeFirst();
		const outsidersWelcome =
			app.audience.kind === 'public' || (app.audience.kind === 'authenticated' && app.audience.external);
		if (!member && !outsidersWelcome) return null;
		return { workspaceId: ws.id, workspace: ws.name, slug: ws.slug, app, isMember: Boolean(member) };
	}

	/** Ask for access (or a higher level of access). The app's owner hears by email; asking again replaces the open request. */
	async requestAccess(
		user: { id: string; email: string; name: string },
		wsRef: string,
		appRef: string,
		input: { path?: string; note?: string; from?: string; level?: string },
		base: string,
	): Promise<void> {
		const note = input.note?.trim().slice(0, 1000) || null;
		const rawLevel = input.level?.trim() || undefined;
		const sent = await this.db.systemWrite('request-access').run(async (tx) => {
			const found = await this.findRequestable(tx, user, wsRef, appRef);
			if (!found) throw new ProblemError('notFound', "This link doesn't open anything you can see.");
			let requestedLevel: string | null = null;
			let requestedLevelLabel: string | undefined;
			if (rawLevel) {
				const allLevels = levelsOf(found.app);
				const matched = allLevels.find((l) => l.value === rawLevel && (found.isMember || l.guests));
				if (!matched) throw new ProblemError('validation', `This app doesn't offer the access level '${rawLevel}'.`);
				requestedLevel = matched.value;
				requestedLevelLabel = matched.label;
			}
			const path = `/w/${found.slug}/a/${found.app.slug}${withoutFrom(safePath(input.path))}`;
			const recent = await tx
				.selectFrom('access_requests')
				.select((eb) => eb.fn.countAll<number>().as('n'))
				.where('user_id', '=', user.id)
				.where('created_at', '>', new Date(Date.now() - 24 * 60 * 60 * 1000))
				.executeTakeFirst();
			if (Number(recent?.n ?? 0) >= 20)
				throw new ProblemError('tooManyRequests', "You've asked for access many times today. Try again tomorrow.");
			const replaced = await tx
				.deleteFrom('access_requests')
				.where('workspace_id', '=', found.workspaceId)
				.where('app_id', '=', found.app.id)
				.where('user_id', '=', user.id)
				.where('status', '=', 'open')
				.returning('id')
				.execute();
			for (const r of replaced) await settle(tx, found.workspaceId, r.id);
			const requestId = newId('req');
			await tx
				.insertInto('access_requests')
				.values({
					workspace_id: found.workspaceId,
					id: requestId,
					app_id: found.app.id,
					user_id: user.id,
					email: normaliseEmail(user.email),
					name: user.name || user.email,
					target_path: path,
					note,
					requested_level: requestedLevel,
				})
				.execute();
			const owner = await tx
				.selectFrom('members')
				.select(['email', 'user_id'])
				.where('workspace_id', '=', found.workspaceId)
				.where('id', '=', found.app.owner)
				.executeTakeFirst();
			// Who copied the link (`?from=`, §11.6.6): they hear of it when they build the app and can answer;
			// otherwise the owner does, and is told who passed the link on.
			const sharer = input.from
				? await tx
						.selectFrom('members')
						.select(['id', 'email', 'user_id', 'role', 'display_name'])
						.where('workspace_id', '=', found.workspaceId)
						.where('id', '=', input.from)
						.executeTakeFirst()
				: undefined;
			const sharerBuilds =
				sharer &&
				isAppBuilder(
					{
						workspaceId: found.workspaceId,
						environment: 'production',
						memberId: sharer.id,
						workspaceRole: sharer.role as WorkspaceRole,
						appRoles: [],
						actor: 'user',
					},
					found.app,
				);
			const to = sharerBuilds ? sharer.email : owner?.email;
			const toUser = sharerBuilds ? sharer.user_id : owner?.user_id;
			const requester = user.name || user.email;
			const title = requestedLevelLabel
				? `${requester} asks for ${requestedLevelLabel} access to ${found.app.name}`
				: sharer && !sharerBuilds
					? `${requester} asks to open ${found.app.name} (${sharer.display_name} passed the link on)`
					: `${requester} asks to open ${found.app.name}`;
			if (toUser)
				await notify(tx, [
					{
						workspaceId: found.workspaceId,
						userId: toUser,
						kind: 'access-request',
						title,
						...(note ? { body: note } : {}),
						link: `/w/${found.slug}/requests/${requestId}`,
						ref: requestId,
					},
				]);
			return to
				? {
						owner: to,
						app: found.app,
						slug: found.slug,
						requestId,
						...(requestedLevelLabel ? { requestedLevelLabel } : {}),
						...(sharer && !sharerBuilds ? { via: sharer.display_name } : {}),
					}
				: undefined;
		});
		if (sent && this.host.mail)
			await this.host.mail
				.send(
					accessRequestMail({
						to: sent.owner,
						requester: { name: user.name || user.email, email: user.email },
						app: sent.app.name,
						...(note ? { note } : {}),
						...(sent.requestedLevelLabel ? { requestedLevelLabel: sent.requestedLevelLabel } : {}),
						...(sent.via ? { via: sent.via } : {}),
						url: `${base}/w/${sent.slug}/requests/${sent.requestId}`,
					}),
				)
				.catch(() => undefined);
	}

	async requests(p: Principal, appRef: string): Promise<AccessRequestView[]> {
		return this.db.forWorkspace(p, 'access-requests').run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			const allLevels = levelsOf(app);
			const rows = await tx
				.selectFrom('access_requests')
				.selectAll()
				.where('app_id', '=', app.id)
				.where('status', '=', 'open')
				.orderBy('created_at', 'desc')
				.execute();
			return rows.map((r) => {
				const lvl = r.requested_level ? allLevels.find((l) => l.value === r.requested_level) : undefined;
				return {
					id: r.id,
					email: r.email,
					name: r.name,
					path: r.target_path,
					...(r.note ? { note: r.note } : {}),
					...(r.requested_level ? { requestedLevel: r.requested_level } : {}),
					...(lvl ? { requestedLevelLabel: lvl.label } : {}),
					createdAt: r.created_at,
				};
			});
		});
	}

	/**
	 * One request for access, for the page the owner's email opens (§11.6.6): who asks, for what, and whether it is
	 * still open. Builders of the app only.
	 */
	async request(p: Principal, requestId: string): Promise<AccessRequestDetail> {
		return this.db.forWorkspace(p, 'access-request').run(async (tx) => {
			const row = await tx.selectFrom('access_requests').selectAll().where('id', '=', requestId).executeTakeFirst();
			if (!row) throw new ProblemError('notFound', 'There is no such request.');
			const { app } = await this.appFor(tx, p, row.app_id);
			this.requireBuilder(p, app);
			const by = row.decided_by
				? await tx.selectFrom('members').select('display_name').where('id', '=', row.decided_by).executeTakeFirst()
				: undefined;
			const allLevels = levelsOf(app);
			const lvl = row.requested_level ? allLevels.find((l) => l.value === row.requested_level) : undefined;
			return {
				id: row.id,
				app: { slug: app.slug, name: app.name },
				email: row.email,
				name: row.name,
				path: row.target_path,
				...(row.note ? { note: row.note } : {}),
				...(row.requested_level ? { requestedLevel: row.requested_level } : {}),
				...(lvl ? { requestedLevelLabel: lvl.label } : {}),
				status: row.status as AccessRequestDetail['status'],
				...(by ? { decidedBy: by.display_name } : {}),
				createdAt: row.created_at,
				levels: allLevels,
			};
		});
	}

	/** Say yes (they go on the list at the level given or requested, and hear by email) or no (builders). */
	async decide(
		p: Principal,
		appRef: string,
		requestId: string,
		decision: { approve: boolean; level?: string },
		base: string,
	): Promise<ShareResult | undefined> {
		const req = await this.db.writeAs(p).run(async (tx) => {
			const { app } = await this.appFor(tx, p, appRef);
			this.requireBuilder(p, app);
			const row = await tx
				.updateTable('access_requests')
				.set({
					status: decision.approve ? 'approved' : 'declined',
					decided_by: p.memberId ?? 'system',
					decided_at: new Date(),
				})
				.where('id', '=', requestId)
				.where('app_id', '=', app.id)
				.where('status', '=', 'open')
				.returningAll()
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', 'That request was already answered.');
			await settle(tx, p.workspaceId, row.id);
			await audit(tx, p, {
				action: decision.approve ? 'access.request.approve' : 'access.request.decline',
				targetKind: 'app',
				targetId: app.id,
				detail: { email: row.email, ...(row.requested_level ? { requestedLevel: row.requested_level } : {}) },
			});
			return { row, app };
		});
		if (!decision.approve) return undefined;
		const me = p.memberId
			? await this.db.forWorkspace(p, 'sharer').run((tx) =>
					tx
						.selectFrom('members')
						.select(['display_name', 'email'])
						.where('id', '=', p.memberId as string)
						.executeTakeFirst(),
				)
			: undefined;
		const allLevels = levelsOf(req.app);
		const chosenLevel =
			decision.level ??
			(req.row.requested_level && allLevels.some((l) => l.value === req.row.requested_level)
				? req.row.requested_level
				: undefined);
		const { results } = await this.share(
			p,
			appRef,
			{ people: [req.row.email], ...(chosenLevel ? { level: chosenLevel } : {}), silent: true },
			base,
			{ name: me?.display_name ?? 'Sharable' },
		);
		const r = results[0];
		const granted = r && (r.outcome === 'added' || r.outcome === 'updated' || r.outcome === 'unchanged');
		const grantedLevelLabel =
			req.row.requested_level && chosenLevel ? allLevels.find((l) => l.value === chosenLevel)?.label : undefined;
		if (granted)
			await this.db.writeAs(p).run((tx) =>
				notify(tx, [
					{
						workspaceId: p.workspaceId,
						userId: req.row.user_id,
						kind: 'request-approved',
						title: grantedLevelLabel
							? `${me?.display_name ?? 'The app’s owner'} gave you ${grantedLevelLabel} access to ${req.app.name}`
							: `${me?.display_name ?? 'The app’s owner'} let you into ${req.app.name}`,
						link: req.row.target_path,
					},
				]),
			);
		if (granted && this.host.mail)
			await this.host.mail
				.send(
					accessGrantedMail({
						to: req.row.email,
						app: req.app.name,
						by: me?.display_name ?? 'The app’s owner',
						...(grantedLevelLabel ? { levelLabel: grantedLevelLabel } : {}),
						url: `${base}${req.row.target_path}`,
						brand: await this.brandOf(p.workspaceId),
					}),
				)
				.catch(() => undefined);
		return r;
	}
}

export interface LevelOption {
	value: string;
	label: string;
	/** Offered to people outside the workspace too. */
	guests: boolean;
}

/** The levels an app offers: its roles, or Can view / Can edit when it has none (guests only view, §12.4). */
export function levelsOf(app: AppDef): LevelOption[] {
	if (app.roles.length > 0) return app.roles.map((r) => ({ value: `role:${r.name}`, label: r.label, guests: true }));
	return [
		{ value: 'view', label: 'Can view', guests: true },
		{ value: 'edit', label: 'Can edit', guests: false },
	];
}

/**
 * The level to give: the one asked for, where the person may hold it (people outside the workspace only view in an
 * app without roles), else the app's default role, else Can view (§11.6.3).
 */
function pickLevel(app: AppDef, asked: string | undefined, isMember: boolean): string {
	const all = levelsOf(app);
	const allowed = all.filter((l) => isMember || l.guests);
	if (asked) {
		if (!all.some((o) => o.value === asked)) throw new ProblemError('validation', `This app has no level '${asked}'.`);
		return allowed.some((o) => o.value === asked) ? asked : (allowed[0]?.value ?? 'view');
	}
	return defaultLevel(app);
}

const nameOf = (name: string | undefined) => (name ? { name } : {});
const titleOf = (i: ShareInput) => (i.title?.trim() ? { title: i.title.trim().slice(0, 200) } : {});

/** The level someone new gets: the app's explicit default role, or Can view when none is marked default (§11.6.3). */
function defaultLevel(app: AppDef): string {
	const def = app.roles.find((r) => r.default);
	return def ? `role:${def.name}` : 'view';
}

/** A path without `from` (who copied the link): it says who sent it, not what the screen shows. */
function withoutFrom(path: string): string {
	const i = path.indexOf('?');
	if (i < 0) return path;
	const q = new URLSearchParams(path.slice(i + 1));
	q.delete('from');
	const rest = q.toString();
	return path.slice(0, i) + (rest ? `?${rest}` : '');
}

/** A path inside an app: starts with `/`, no scheme or host, no way out of the app. */
function safePath(path: string | undefined): string {
	if (!path) return '';
	const p = path.trim();
	if (!p.startsWith('/') || p.startsWith('//') || p.includes('\\') || /[\r\n]/.test(p) || p.includes('/../')) return '';
	return p.slice(0, 2000);
}

function blockedWhy(email: string, workspace: string, ui: AudienceResult): { reason: string; suggestions: string[] } {
	const words: Record<AudienceKind, string> = {
		private: 'only you',
		members: `named people at ${workspace}`,
		workspace: `people at ${workspace}`,
		authenticated: 'signed-in people',
		public: 'anyone',
	};
	const fields = [...new Set(ui.limitedBy.map((l) => l.field))].slice(0, 3);
	return {
		reason: `${email} is outside ${workspace}, and this app shows data only ${words[ui.maxAllowed]} may see${
			fields.length ? ` (${fields.join(', ')})` : ''
		}.`,
		suggestions: ui.suggestions,
	};
}

/** Whether an address signs in through its company's single sign-on (a verified domain). */
async function ssoDomain(tx: Tx, email: string): Promise<boolean> {
	const domain = email.split('@')[1] ?? '';
	const row = await tx
		.selectFrom('workspace_sso')
		.select('domain')
		.where('domain', '=', domain)
		.where('verified_at', 'is not', null)
		.executeTakeFirst();
	return Boolean(row);
}
