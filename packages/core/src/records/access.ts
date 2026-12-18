/**
 * Effective access of one principal to one record type (§11.2): the intersection of the record type's operations,
 * the table's capabilities (both applied by `resolveRecordType`), and the app roles the principal holds. Policies
 * (Phase 3) and connector permissions (Phase 4) add to this. Audience says who can reach the app at all (§12.4);
 * Phase 1 evaluates `private`, `members` and `workspace`.
 */
import {
	type AppDef,
	AUDIENCE_ORDER,
	type Audience,
	type AudienceKind,
	andFilters,
	type CrudFlags,
	canBuild,
	type EffectiveAccess,
	type Filter,
	FULL_ACCESS,
	isAdmin,
	type Principal,
	ProblemError,
	type RecordTypeDef,
	type TableDef,
} from '@sharablework/metadata';

/** Builders of the app: owner, editors, and workspace owners and admins. */
export function isAppBuilder(p: Principal, app: AppDef): boolean {
	if (isAdmin(p)) return true;
	if (!canBuild(p) || !p.memberId) return false;
	return app.owner === p.memberId || app.editors.some((e) => 'member' in e && e.member === p.memberId);
}

/**
 * One person on an app's access list (§11.6.2): a workspace member, or someone outside it by email, with a level:
 * `view`, `edit` or `role:<name>`.
 */
export interface AccessEntry {
	id: string;
	memberId?: string | null;
	email?: string | null;
	level: string;
}

/**
 * The access list of each app definition, attached as a request loads it. The list is live workspace data, the same
 * for every request at a moment, so definitions shared between requests (cached published versions) can carry it.
 * `cap` is the widest audience the app's data allows on its UI (§12.4): someone on the list gets in only where the
 * data rules would let their kind of person in.
 */
const PEOPLE = new WeakMap<AppDef, { entries: AccessEntry[]; cap: () => AudienceKind }>();

export function setPeople(app: AppDef, entries: AccessEntry[], cap: () => AudienceKind): void {
	PEOPLE.set(app, { entries, cap });
}

export function peopleOf(app: AppDef): { entries: AccessEntry[]; cap: () => AudienceKind } | undefined {
	return PEOPLE.get(app);
}

/** The principal's entry on the app's access list, if any: by member, or by email for someone outside. */
export function grantOf(p: Principal, app: AppDef): AccessEntry | undefined {
	const people = PEOPLE.get(app);
	if (!people) return undefined;
	if (p.memberId) return people.entries.find((e) => e.memberId === p.memberId);
	const email = p.externalUserId ? p.email?.trim().toLowerCase() : undefined;
	return email ? people.entries.find((e) => e.email === email) : undefined;
}

const rank = (k: AudienceKind) => AUDIENCE_ORDER.indexOf(k);

/** Whether the data rules let this kind of person in: members always (§12.4's floor), others behind sign-in. */
export function capAdmits(p: Pick<Principal, 'memberId'>, cap: AudienceKind): boolean {
	return p.memberId ? true : rank(cap) >= rank('authenticated');
}

/**
 * Whether the app's access list counts for a check against `own`, a page's or a surface's own audience (§11.6.2):
 * the list names the app's people, so it counts for the app itself, for an audience of "only the people added", and
 * for any other audience of its own only when that is open at least as widely as the app. A page or a data API kept
 * to its owner, or to fewer people than the app, stays that way.
 */
export function listCounts(app: AppDef, own?: Audience): boolean {
	if (!own) return true;
	if (own.kind === 'private') return false;
	if (own.kind === 'members') return true;
	return rank(own.kind) >= rank(app.audience.kind);
}

/**
 * Whether the principal may reach the app at all, given the audience a surface actually reaches (the requested one
 * narrowed by its data, §12.4). Builders always reach their own app. `list`: whether the access list counts here
 * (`listCounts`).
 */
export function admitted(p: Principal, app: AppDef, audience: Audience = app.audience, list = true): boolean {
	if (isAppBuilder(p, app)) return true;
	// Someone on the access list (§11.6.2), where the data allows their kind of person.
	if (list && (p.memberId || p.externalUserId)) {
		const g = grantOf(p, app);
		const people = PEOPLE.get(app);
		if (g && people && capAdmits(p, people.cap())) return true;
	}
	const a = audience;
	switch (a.kind) {
		case 'private':
			return p.memberId === app.owner;
		case 'members':
			// The people added come in through the access list above.
			return p.memberId === app.owner;
		case 'workspace':
			return Boolean(p.memberId) && p.workspaceRole !== 'guest';
		case 'authenticated':
			// Every member, and people outside the workspace invited by email or email domain (§12.4).
			if (p.memberId) return true;
			return Boolean(a.external && p.externalUserId && invited(p.email, a));
		case 'public':
			return true;
	}
}

/** Whether an email is in one of an audience's guest domains. */
export function invited(email: string | undefined, a: Audience): boolean {
	if (!email || a.kind !== 'authenticated') return false;
	const e = email.trim().toLowerCase();
	const domain = e.split('@')[1] ?? '';
	return Boolean(a.guests?.domains?.some((d) => domain === d.toLowerCase() || domain.endsWith(`.${d.toLowerCase()}`)));
}

/** Not signed in: ask for a sign-in. Signed in but not admitted: the app doesn't exist for them. */
export function notAdmitted(p: Principal, app: AppDef): ProblemError {
	return p.actor === 'public' && !p.memberId && !p.externalUserId
		? new ProblemError('unauthorized', 'Sign in to continue.')
		: new ProblemError('notFound', `There is no app '${app.slug}'.`);
}

/** Someone outside the workspace: an invited guest, or an anonymous visitor. */
export function isVisitor(p: Principal): boolean {
	return !p.memberId && (Boolean(p.externalUserId) || p.actor === 'public');
}

/** What visitors may do in an app without roles: see, never change (decided 2026-12-13). */
const SEE_ONLY: EffectiveAccess = { operations: { create: false, read: true, update: false, delete: false } };

/** The app roles a principal holds. */
export function rolesOf(p: Principal, app: AppDef): string[] {
	if (p.previewAs) return p.previewAs.roles.filter((n) => app.roles.some((r) => r.name === n));
	const granted = grantOf(p, app)?.level;
	return app.roles.filter((r) => r.default || granted === `role:${r.name}`).map((r) => r.name);
}

/** Record types an app exposes: its own assets plus the shared ones it uses. */
export function appRecordTypes(app: AppDef): Set<string> {
	// Asset references are `kind:name`; a bare name is a data type.
	const names = [...app.assets, ...app.uses.map((u) => u.asset)]
		.filter((a) => !a.includes(':') || a.startsWith('recordType:'))
		.map((a) => a.replace(/^recordType:/, ''));
	return new Set(names);
}

export function accessFor(
	p: Principal,
	recordType: string,
	app?: AppDef,
	audience?: Audience,
	list = true,
): EffectiveAccess {
	if (!p.apiKey) return accessOf(p, recordType, app, audience, list);
	// A data API key reaches its own app only, and only reads when it is read-only.
	if (!app || app.id !== p.apiKey.app) throw new ProblemError('forbidden', 'This key is for another app.');
	const a = accessOf(p, recordType, app, audience, list);
	return p.apiKey.readOnly
		? { ...a, operations: { create: false, read: a.operations.read, update: false, delete: false } }
		: a;
}

function accessOf(p: Principal, recordType: string, app?: AppDef, audience?: Audience, list = true): EffectiveAccess {
	if (p.share) {
		// Another workspace, through a table share (§13.4): only the shared data type, and changes only if allowed.
		if (app || p.share.recordType !== recordType)
			throw new ProblemError('notFound', `There is no data type '${recordType}' here.`);
		const c = p.share.canChange;
		return { operations: { create: c, read: true, update: c, delete: c } };
	}
	if (!app) {
		// Outside an app (Studio data grid, admin API): builders work on the data directly.
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can open tables directly.');
		return FULL_ACCESS;
	}
	if (!admitted(p, app, audience, list)) throw notAdmitted(p, app);
	if (!appRecordTypes(app).has(recordType))
		throw new ProblemError('notFound', `This app has no data type '${recordType}'.`);
	// A builder previewing as someone gets that person's or role's access, never more than their own.
	const builder = p.previewAs ? Boolean(p.previewAs.builder) : isAppBuilder(p, app);
	if (builder) return FULL_ACCESS;
	// Without roles: people outside the workspace only see (decided 2026-12-13); members shared "Can view" only see.
	if (app.roles.length === 0) return isVisitor(p) || grantOf(p, app)?.level === 'view' ? SEE_ONLY : FULL_ACCESS;
	const held = new Set(rolesOf(p, app));
	const perms = app.roles
		.filter((r) => held.has(r.name))
		.flatMap((r) => r.permissions.filter((x) => x.recordType === recordType));
	if (perms.length === 0) return { operations: { create: false, read: false, update: false, delete: false } };
	// Union across the roles a person holds: an operation allowed by any role is allowed; a field hidden by every
	// role is hidden; rows visible through any role are visible.
	const ops = (k: keyof CrudFlags) => perms.some((x) => x.operations[k]);
	const intersect = (lists: (string[] | undefined)[]) => {
		const [first, ...rest] = lists.map((l) => new Set(l ?? []));
		return [...first].filter((x) => rest.every((s) => s.has(x)));
	};
	const filters = perms.map((x) => x.rowFilter);
	const rowFilter: Filter | undefined = filters.some((f) => f === undefined) ? undefined : { or: filters as Filter[] };
	return {
		operations: { create: ops('create'), read: ops('read'), update: ops('update'), delete: ops('delete') },
		rowFilter: filters.length === 1 ? filters[0] : rowFilter,
		hiddenFields: intersect(perms.map((x) => x.hiddenFields)),
		readOnlyFields: intersect(perms.map((x) => x.readOnlyFields)),
	};
}

export { andFilters };

/** Records shared one by one with the person making a request (§11.6.3), by record type, for one app. */
export interface RecordGrants {
	app: string;
	byType: Map<string, { view: string[]; edit: string[] }>;
}

/** Set per request, on the principal object: grants are someone's own, never carried on shared definitions. */
const GRANTS = new WeakMap<Principal, RecordGrants>();

export function setRecordGrants(p: Principal, grants: RecordGrants): void {
	GRANTS.set(p, grants);
}

/** Whether sharing a hidden record of this type gives it (§11.6.3): as set, else off when it shows restricted data. */
export function recordGrantsAllowed(rt: RecordTypeDef, table: TableDef): boolean {
	if (rt.allowRecordGrants !== undefined) return rt.allowRecordGrants;
	const inType = new Set(rt.fields.map((f) => f.field));
	return !table.fields.some(
		(f) => (inType.has(f.id) || inType.has(f.name)) && f.classification?.level === 'restricted',
	);
}

/**
 * Widen one person's access to a record type by the records shared with them: they see the granted records beside
 * their row filter, and change the ones granted at `edit` (never delete). People outside the workspace only see.
 */
export function withRecordGrants(
	p: Principal,
	app: AppDef,
	rt: RecordTypeDef,
	table: TableDef,
	access: EffectiveAccess,
): EffectiveAccess {
	if (p.previewAs || p.apiKey || p.share) return access;
	const g = GRANTS.get(p);
	const mine = g && g.app === app.id ? g.byType.get(rt.name) : undefined;
	if (!mine || !recordGrantsAllowed(rt, table)) return access;
	const update = isVisitor(p) ? [] : mine.edit;
	const read = [...new Set([...mine.view, ...mine.edit])];
	const ops = access.operations;
	return {
		...access,
		operations: { ...ops, read: ops.read || read.length > 0, update: ops.update || update.length > 0 },
		granted: { read, update, baseRead: ops.read, baseUpdate: ops.update },
	};
}

/**
 * The filter an operation reaches records by where rows can't be asked for by id in the same query (live tables,
 * §5.3): one record shared with the person (`id`) is reached by the scope alone; otherwise the role's row filter,
 * or nothing (`null`) when the role reaches only the records shared one by one. Live lists never add shared records:
 * the vendor can't be asked for "these ids too" cheaply (decided 2026-12-14).
 */
export function reachFilter(
	access: EffectiveAccess,
	scope: Filter | undefined,
	op: 'read' | 'update' | 'delete',
	id?: string,
): Filter | undefined | null {
	const g = access.granted;
	if (!g) return andFilters(scope, access.rowFilter);
	const ids = op === 'read' ? g.read : op === 'update' ? g.update : [];
	if (id && ids.includes(id)) return andFilters(scope, undefined);
	const base = op === 'read' ? g.baseRead : op === 'update' ? g.baseUpdate : true;
	return base ? andFilters(scope, access.rowFilter) : null;
}

/** The fields a filter reads: on a record seen only through a grant, these (its ownership) stay as they are. */
export function filterFields(f: Filter | undefined, out = new Set<string>()): Set<string> {
	if (!f) return out;
	if ('and' in f) for (const x of f.and) filterFields(x, out);
	else if ('or' in f) for (const x of f.or) filterFields(x, out);
	else if ('not' in f) filterFields(f.not, out);
	else out.add(f.field);
	return out;
}
