/**
 * Workspace Groups / Teams (Phase 12a):
 *
 * First-class teams managed in Workspace Admin or synced automatically via SCIM 2.0 (`/api/scim/v2/Groups`).
 * Each member's group slugs load onto `Principal.groups` so row filters like
 * `{ field: 'team', op: 'in', value: { context: 'currentUserGroups' } }` work across UI, Data API, and MCP.
 */
import type { Db, Tx } from '@sharablework/database';
import { isAdmin, newId, type Principal, ProblemError, toApiName } from '@sharablework/metadata';
import { audit } from './audit.ts';
import { ScimError } from './identity.ts';

export interface WorkspaceGroup {
	id: string;
	name: string;
	displayName: string;
	externalId: string | null;
	members: { id: string; displayName: string; email: string }[];
	createdAt: string;
}

const SCIM_GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const SCIM_LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

function requireAdmin(p: Principal): void {
	if (!isAdmin(p)) throw new ProblemError('forbidden', 'Only workspace owners and admins can manage groups.');
}

export class GroupsService {
	constructor(private readonly db: Db) {}

	/** List all groups in the workspace with their members. */
	async list(p: Principal): Promise<WorkspaceGroup[]> {
		return this.db.forWorkspace(p, 'list-groups').run((tx) => this.loadAll(tx, p.workspaceId));
	}

	async create(
		p: Principal,
		input: { name?: string; displayName: string; memberIds?: string[] },
	): Promise<WorkspaceGroup> {
		requireAdmin(p);
		const displayName = input.displayName.trim();
		if (!displayName) throw new ProblemError('validation', 'Group display name is required.');
		const name = toApiName(input.name?.trim() || displayName);
		return this.db.writeAs(p).run(async (tx) => {
			const taken = await tx
				.selectFrom('workspace_groups')
				.select('id')
				.where('workspace_id', '=', p.workspaceId)
				.where('name', '=', name)
				.executeTakeFirst();
			if (taken) throw new ProblemError('conflict', `A group named '${name}' already exists.`);
			const id = newId('grp');
			await tx
				.insertInto('workspace_groups')
				.values({
					workspace_id: p.workspaceId,
					id,
					name,
					display_name: displayName,
					external_id: null,
				})
				.execute();
			if (input.memberIds?.length) {
				await this.replaceMembersTx(tx, p.workspaceId, id, input.memberIds);
			}
			await audit(tx, p, {
				action: 'group.create',
				targetKind: 'group',
				targetId: id,
				detail: { name, displayName },
			});
			return (await this.loadOne(tx, p.workspaceId, id)) as WorkspaceGroup;
		});
	}

	async update(p: Principal, groupId: string, input: { displayName?: string; name?: string }): Promise<WorkspaceGroup> {
		requireAdmin(p);
		return this.db.writeAs(p).run(async (tx) => {
			const existing = await tx
				.selectFrom('workspace_groups')
				.selectAll()
				.where('workspace_id', '=', p.workspaceId)
				.where('id', '=', groupId)
				.executeTakeFirst();
			if (!existing) throw new ProblemError('notFound', `There is no group '${groupId}'.`);
			const displayName = input.displayName?.trim() || existing.display_name;
			const name = input.name?.trim() ? toApiName(input.name.trim()) : existing.name;
			await tx
				.updateTable('workspace_groups')
				.set({ name, display_name: displayName, updated_at: new Date() })
				.where('workspace_id', '=', p.workspaceId)
				.where('id', '=', groupId)
				.execute();
			await audit(tx, p, {
				action: 'group.update',
				targetKind: 'group',
				targetId: groupId,
				detail: { name, displayName },
			});
			return (await this.loadOne(tx, p.workspaceId, groupId)) as WorkspaceGroup;
		});
	}

	async setMembers(p: Principal, groupId: string, memberIds: string[]): Promise<WorkspaceGroup> {
		requireAdmin(p);
		return this.db.writeAs(p).run(async (tx) => {
			const existing = await tx
				.selectFrom('workspace_groups')
				.select('id')
				.where('workspace_id', '=', p.workspaceId)
				.where('id', '=', groupId)
				.executeTakeFirst();
			if (!existing) throw new ProblemError('notFound', `There is no group '${groupId}'.`);
			await this.replaceMembersTx(tx, p.workspaceId, groupId, memberIds);
			await audit(tx, p, {
				action: 'group.members',
				targetKind: 'group',
				targetId: groupId,
				detail: { count: memberIds.length },
			});
			return (await this.loadOne(tx, p.workspaceId, groupId)) as WorkspaceGroup;
		});
	}

	async remove(p: Principal, groupId: string): Promise<void> {
		requireAdmin(p);
		await this.db.writeAs(p).run(async (tx) => {
			const res = await tx
				.deleteFrom('workspace_groups')
				.where('workspace_id', '=', p.workspaceId)
				.where('id', '=', groupId)
				.executeTakeFirst();
			if (!res.numDeletedRows) throw new ProblemError('notFound', `There is no group '${groupId}'.`);
			await audit(tx, p, { action: 'group.delete', targetKind: 'group', targetId: groupId });
		});
	}

	// ---------------------------------------------------------------------------------------------
	// SCIM 2.0 /Groups provisioning (RFC 7643 / 7644)
	// ---------------------------------------------------------------------------------------------

	async listScimGroups(workspaceId: string, base: string, opts: { filter?: string } = {}) {
		const groups = await this.db.systemRead('scim-groups').run((tx) => this.loadAll(tx, workspaceId));
		let filtered = groups;
		const match = /^displayName\s+eq\s+"([^"]+)"$/i.exec(opts.filter?.trim() ?? '');
		if (match) {
			const target = match[1].toLowerCase();
			filtered = groups.filter((g) => g.displayName.toLowerCase() === target || g.name === target);
		}
		return {
			schemas: [SCIM_LIST_SCHEMA],
			totalResults: filtered.length,
			startIndex: 1,
			itemsPerPage: filtered.length,
			Resources: filtered.map((g) => this.toScimResource(g, base)),
		};
	}

	async getScimGroup(workspaceId: string, base: string, id: string) {
		const group = await this.db.systemRead('scim-group').run((tx) => this.loadOne(tx, workspaceId, id));
		if (!group) throw new ScimError(404, `Group '${id}' not found.`);
		return this.toScimResource(group, base);
	}

	async createScimGroup(workspaceId: string, base: string, body: Record<string, unknown>) {
		const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
		if (!displayName) throw new ScimError(400, 'displayName is required.', 'invalidValue');
		const name = toApiName(displayName);
		const externalId = typeof body.externalId === 'string' ? body.externalId.trim() : null;
		const rawMembers = Array.isArray(body.members) ? (body.members as { value?: string }[]) : [];

		const group = await this.db.systemWrite('scim-group-create').run(async (tx) => {
			const taken = await tx
				.selectFrom('workspace_groups')
				.select('id')
				.where('workspace_id', '=', workspaceId)
				.where('name', '=', name)
				.executeTakeFirst();
			if (taken) throw new ScimError(409, `Group '${displayName}' already exists.`, 'uniqueness');
			const id = newId('grp');
			await tx
				.insertInto('workspace_groups')
				.values({ workspace_id: workspaceId, id, name, display_name: displayName, external_id: externalId })
				.execute();
			const resolved = await this.resolveScimMemberIds(tx, workspaceId, rawMembers);
			if (resolved.length) await this.replaceMembersTx(tx, workspaceId, id, resolved);
			return (await this.loadOne(tx, workspaceId, id)) as WorkspaceGroup;
		});
		return this.toScimResource(group, base);
	}

	async replaceScimGroup(workspaceId: string, base: string, id: string, body: Record<string, unknown>) {
		const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
		if (!displayName) throw new ScimError(400, 'displayName is required.', 'invalidValue');
		const externalId = typeof body.externalId === 'string' ? body.externalId.trim() : null;
		const rawMembers = Array.isArray(body.members) ? (body.members as { value?: string }[]) : [];

		const group = await this.db.systemWrite('scim-group-replace').run(async (tx) => {
			const existing = await tx
				.selectFrom('workspace_groups')
				.select('id')
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', id)
				.executeTakeFirst();
			if (!existing) throw new ScimError(404, `Group '${id}' not found.`);
			await tx
				.updateTable('workspace_groups')
				.set({
					name: toApiName(displayName),
					display_name: displayName,
					external_id: externalId,
					updated_at: new Date(),
				})
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', id)
				.execute();
			const resolved = await this.resolveScimMemberIds(tx, workspaceId, rawMembers);
			await this.replaceMembersTx(tx, workspaceId, id, resolved);
			return (await this.loadOne(tx, workspaceId, id)) as WorkspaceGroup;
		});
		return this.toScimResource(group, base);
	}

	async patchScimGroup(workspaceId: string, base: string, id: string, body: Record<string, unknown>) {
		const ops = Array.isArray(body.Operations)
			? (body.Operations as { op?: string; path?: string; value?: unknown }[])
			: [];
		const group = await this.db.systemWrite('scim-group-patch').run(async (tx) => {
			const current = await this.loadOne(tx, workspaceId, id);
			if (!current) throw new ScimError(404, `Group '${id}' not found.`);
			const memberSet = new Set(current.members.map((m) => m.id));
			let displayName = current.displayName;
			for (const op of ops) {
				const verb = String(op.op ?? '').toLowerCase();
				const path = String(op.path ?? '').toLowerCase();
				if (path === 'displayname' && typeof op.value === 'string' && op.value.trim()) {
					displayName = op.value.trim();
				} else if (path === 'members' || path.startsWith('members[')) {
					const items = Array.isArray(op.value)
						? (op.value as { value?: string }[])
						: op.value && typeof op.value === 'object'
							? [op.value as { value?: string }]
							: [];
					const matchRemove = /value\s+eq\s+"([^"]+)"/i.exec(op.path ?? '');
					if (verb === 'remove' && matchRemove) {
						const ids = await this.resolveScimMemberIds(tx, workspaceId, [{ value: matchRemove[1] }]);
						for (const mid of ids) memberSet.delete(mid);
					} else if (verb === 'remove') {
						const ids = await this.resolveScimMemberIds(tx, workspaceId, items);
						for (const mid of ids) memberSet.delete(mid);
					} else if (verb === 'add') {
						const ids = await this.resolveScimMemberIds(tx, workspaceId, items);
						for (const mid of ids) memberSet.add(mid);
					} else if (verb === 'replace') {
						memberSet.clear();
						const ids = await this.resolveScimMemberIds(tx, workspaceId, items);
						for (const mid of ids) memberSet.add(mid);
					}
				}
			}
			if (displayName !== current.displayName) {
				await tx
					.updateTable('workspace_groups')
					.set({ name: toApiName(displayName), display_name: displayName, updated_at: new Date() })
					.where('workspace_id', '=', workspaceId)
					.where('id', '=', id)
					.execute();
			}
			await this.replaceMembersTx(tx, workspaceId, id, [...memberSet]);
			return (await this.loadOne(tx, workspaceId, id)) as WorkspaceGroup;
		});
		return this.toScimResource(group, base);
	}

	async deleteScimGroup(workspaceId: string, id: string): Promise<void> {
		const deleted = await this.db
			.systemWrite('scim-group-delete')
			.run((tx) =>
				tx
					.deleteFrom('workspace_groups')
					.where('workspace_id', '=', workspaceId)
					.where('id', '=', id)
					.executeTakeFirst(),
			);
		if (!deleted.numDeletedRows) throw new ScimError(404, `Group '${id}' not found.`);
	}

	// ---------------------------------------------------------------------------------------------
	// Helpers
	// ---------------------------------------------------------------------------------------------

	private toScimResource(g: WorkspaceGroup, base: string) {
		return {
			schemas: [SCIM_GROUP_SCHEMA],
			id: g.id,
			...(g.externalId ? { externalId: g.externalId } : {}),
			displayName: g.displayName,
			members: g.members.map((m) => ({ value: m.id, display: m.displayName })),
			meta: { resourceType: 'Group', location: `${base}/Groups/${g.id}`, created: g.createdAt },
		};
	}

	private async resolveScimMemberIds(tx: Tx, workspaceId: string, raw: { value?: string }[]): Promise<string[]> {
		const vals = raw.map((x) => (typeof x.value === 'string' ? x.value.trim() : '')).filter(Boolean);
		if (!vals.length) return [];
		// Support both direct `members.id` and `scim_users.id` (mapping via email → members.id).
		const direct = await tx
			.selectFrom('members')
			.select('id')
			.where('workspace_id', '=', workspaceId)
			.where('id', 'in', vals)
			.execute();
		const out = new Set(direct.map((m) => m.id));
		const scimRows = await tx
			.selectFrom('scim_users')
			.select(['id', 'member_id', 'user_name'])
			.where('workspace_id', '=', workspaceId)
			.where('id', 'in', vals)
			.execute();
		if (scimRows.length) {
			const emails: string[] = [];
			for (const s of scimRows) {
				if (s.member_id) out.add(s.member_id);
				else emails.push(s.user_name.toLowerCase());
			}
			if (emails.length) {
				const byEmail = await tx
					.selectFrom('members')
					.select(['id', 'email'])
					.where('workspace_id', '=', workspaceId)
					.execute();
				for (const m of byEmail) if (emails.includes(m.email.toLowerCase())) out.add(m.id);
			}
		}
		return [...out];
	}

	private async replaceMembersTx(tx: Tx, workspaceId: string, groupId: string, memberIds: string[]) {
		await tx
			.deleteFrom('workspace_group_members')
			.where('workspace_id', '=', workspaceId)
			.where('group_id', '=', groupId)
			.execute();
		const unique = [...new Set(memberIds.filter(Boolean))];
		if (!unique.length) return;
		const valid = await tx
			.selectFrom('members')
			.select('id')
			.where('workspace_id', '=', workspaceId)
			.where('id', 'in', unique)
			.execute();
		if (!valid.length) return;
		await tx
			.insertInto('workspace_group_members')
			.values(valid.map((m) => ({ workspace_id: workspaceId, group_id: groupId, member_id: m.id })))
			.execute();
	}

	private async loadAll(tx: Tx, workspaceId: string): Promise<WorkspaceGroup[]> {
		const groups = await tx
			.selectFrom('workspace_groups')
			.selectAll()
			.where('workspace_id', '=', workspaceId)
			.orderBy('display_name', 'asc')
			.execute();
		if (!groups.length) return [];
		const memberships = await tx
			.selectFrom('workspace_group_members')
			.innerJoin('members', 'members.id', 'workspace_group_members.member_id')
			.select(['workspace_group_members.group_id', 'members.id', 'members.display_name', 'members.email'])
			.where('workspace_group_members.workspace_id', '=', workspaceId)
			.execute();
		const byGroup = new Map<string, WorkspaceGroup['members']>();
		for (const m of memberships) {
			const list = byGroup.get(m.group_id) ?? [];
			list.push({ id: m.id, displayName: m.display_name, email: m.email });
			byGroup.set(m.group_id, list);
		}
		return groups.map((g) => ({
			id: g.id,
			name: g.name,
			displayName: g.display_name,
			externalId: g.external_id,
			members: byGroup.get(g.id) ?? [],
			createdAt: g.created_at.toISOString(),
		}));
	}

	private async loadOne(tx: Tx, workspaceId: string, id: string): Promise<WorkspaceGroup | undefined> {
		const all = await this.loadAll(tx, workspaceId);
		return all.find((g) => g.id === id);
	}
}
