/**
 * Record Approvals (Phase 10c): human-in-the-loop approval requests for lifecycle state transitions on customer
 * records (e.g. expenses, PTO, deal discounts — strictly for record data, never for app publishing per §1.3 #3).
 *
 * Approving a request executes the transition through `RecordsService.update()` so every validation, formula, hook,
 * audit entry, history entry, outbound event, and record trail runs through the One Data Plane.
 */
import type { Db } from '@sharablework/database';
import { evaluateIn, isEmptyValue } from '@sharablework/expressions';
import { type AppDef, celVars, findTransition, newId, ProblemError, validationProblem } from '@sharablework/metadata';
import { audit } from './audit.ts';
import { effectiveAudience } from './governance.ts';
import { notify, settle } from './notifications.ts';
import { admitted, isAppBuilder, listCounts } from './records/access.ts';
import type { RecordOutput, RecordPrincipal, RecordsService } from './records/service.ts';

export interface RecordApprovalSummary {
	id: string;
	appId: string;
	recordType: string;
	recordId: string;
	field: string;
	fromState: string;
	toState: string;
	onRejectState: string | null;
	status: 'pending' | 'approved' | 'rejected' | 'cancelled';
	requestedBy: string;
	requestedAt: string;
	note: string | null;
	approverMemberId: string | null;
	approverRoles: string[];
	decidedBy: string | null;
	decidedAt: string | null;
	decisionNote: string | null;
}

function idOf(v: unknown): string | undefined {
	if (typeof v === 'string' && v.trim()) return v.trim();
	if (v && typeof v === 'object' && 'id' in v && typeof (v as { id: unknown }).id === 'string') {
		return (v as { id: string }).id;
	}
	return undefined;
}

function toSummary(row: {
	id: string;
	app_id: string;
	record_type: string;
	record_id: string;
	field_name: string;
	from_state: string;
	to_state: string;
	on_reject_state: string | null;
	status: 'pending' | 'approved' | 'rejected' | 'cancelled';
	requested_by: string;
	requested_at: Date;
	note: string | null;
	approver_member_id: string | null;
	approver_roles: string[];
	decided_by: string | null;
	decided_at: Date | null;
	decision_note: string | null;
}): RecordApprovalSummary {
	return {
		id: row.id,
		appId: row.app_id,
		recordType: row.record_type,
		recordId: row.record_id,
		field: row.field_name,
		fromState: row.from_state,
		toState: row.to_state,
		onRejectState: row.on_reject_state,
		status: row.status,
		requestedBy: row.requested_by,
		requestedAt: row.requested_at.toISOString(),
		note: row.note,
		approverMemberId: row.approver_member_id,
		approverRoles: row.approver_roles ?? [],
		decidedBy: row.decided_by,
		decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
		decisionNote: row.decision_note,
	};
}

export class ApprovalsService {
	constructor(
		private readonly db: Db,
		private readonly records: RecordsService,
	) {}

	private async loadApp(p: RecordPrincipal, appRef: string, draft: boolean) {
		return this.db.asMember(p).run(async (tx) => {
			const snap = await (await this.records.snapshot(tx, p, { app: appRef, draft })).withPolicies(tx, p.workspaceId);
			const app = snap.requireApp(appRef);
			if (draft && !isAppBuilder(p, app))
				throw new ProblemError('forbidden', 'Only builders of this app can use preview approvals.');
			const surface = p.apiKey ? 'api' : 'ui';
			if (!admitted(p, app, effectiveAudience(snap, app, surface), listCounts(app))) {
				if (!p.memberId && !p.externalUserId) throw new ProblemError('unauthorized', 'Sign in to continue.');
				throw new ProblemError('forbidden', 'This app is not shared with you.');
			}
			const ws = await tx.selectFrom('workspaces').select('slug').where('id', '=', p.workspaceId).executeTakeFirst();
			return { snap, app, wsSlug: ws?.slug ?? p.workspaceId };
		});
	}

	/** Request approval for a lifecycle transition (`currentState → to`). */
	async request(
		p: RecordPrincipal,
		appRef: string,
		recordTypeName: string,
		recordId: string,
		input: { to: string; note?: string; draft?: boolean },
	): Promise<RecordApprovalSummary> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can request approval.');
		const draft = Boolean(input.draft);
		const { snap, app, wsSlug } = await this.loadApp(p, appRef, draft);
		const rt = snap.recordType(recordTypeName);
		if (!rt) throw new ProblemError('notFound', `There is no data type '${recordTypeName}'.`);
		const table = snap.table(rt.table);
		if (!table) throw new ProblemError('notFound', `There is no table '${rt.table}'.`);
		const lifecycle = rt.lifecycle;
		if (!lifecycle) throw new ProblemError('validation', `'${rt.pluralLabel}' has no lifecycle configured.`);

		// Read the record as the requester (enforces read access & row filter).
		const record = await this.records.get(p, recordTypeName, recordId, { app: appRef, draft, channel: 'ui' });
		const currentState = typeof record[lifecycle.field] === 'string' ? (record[lifecycle.field] as string) : undefined;
		if (!currentState) {
			throw new ProblemError('validation', `This record has no current '${lifecycle.field}' state.`);
		}
		const transition = findTransition(lifecycle, currentState, input.to);
		if (!transition) {
			throw new ProblemError('validation', `Can't move from '${currentState}' to '${input.to}'.`);
		}
		if (!transition.approval) {
			throw new ProblemError('validation', `Moving to '${input.to}' does not require approval; update it directly.`);
		}

		// Pre-check required fields and CEL `when` before creating an approval request.
		const errors: { path: string; code: string; message: string }[] = [];
		const byName = new Map(table.fields.map((f) => [f.name, f]));
		for (const rf of transition.requireFields ?? []) {
			if (isEmptyValue(record[rf])) {
				errors.push({
					path: rf,
					code: 'required',
					message: `'${byName.get(rf)?.label ?? rf}' is required before requesting '${input.to}'.`,
				});
			}
		}
		if (transition.when) {
			const vars = celVars(table.fields, record, p.timeZone ?? 'UTC');
			if (!evaluateIn('validation', transition.when, vars, { now: new Date(), timeZone: p.timeZone ?? 'UTC' })) {
				errors.push({
					path: lifecycle.field,
					code: 'lifecycle',
					message: transition.message ?? `This record isn't ready to move to '${input.to}'.`,
				});
			}
		}
		if (errors.length) throw validationProblem(errors);

		const approverMemberId = transition.approval.approverField
			? (idOf(record[transition.approval.approverField]) ?? null)
			: null;
		const approverRoles = transition.approval.roles ?? [];

		const created = await this.db.writeAs(p).run(async (tx) => {
			// Guard against duplicate pending approvals for the same record + target state.
			const existing = await tx
				.selectFrom('record_approvals')
				.select('id')
				.where('app_id', '=', app.id)
				.where('record_type', '=', recordTypeName)
				.where('record_id', '=', recordId)
				.where('to_state', '=', input.to)
				.where('status', '=', 'pending')
				.executeTakeFirst();
			if (existing) {
				throw new ProblemError('conflict', `Approval to move this record to '${input.to}' is already pending.`);
			}

			const id = newId('apr');
			const row = await tx
				.insertInto('record_approvals')
				.values({
					workspace_id: p.workspaceId,
					environment: p.environment,
					id,
					app_id: app.id,
					record_type: recordTypeName,
					record_id: recordId,
					field_name: lifecycle.field,
					from_state: currentState,
					to_state: input.to,
					on_reject_state: transition.approval?.onReject ?? null,
					status: 'pending',
					requested_by: p.memberId!,
					note: input.note?.trim() || null,
					approver_member_id: approverMemberId,
					approver_roles: JSON.stringify(approverRoles) as never,
					decided_by: null,
					decided_at: null,
					decision_note: null,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			// Notify eligible approvers in the workspace bell.
			const recipientUserIds = await this.approverUserIds(tx, p.workspaceId, app, approverMemberId, approverRoles);
			const link = `/w/${wsSlug}/${draft ? 'p' : 'a'}/${app.slug}`;
			if (recipientUserIds.length) {
				await notify(
					tx,
					recipientUserIds.map((userId) => ({
						workspaceId: p.workspaceId,
						userId,
						kind: 'approval-request' as const,
						title: `Approval requested: ${rt.label} → ${input.to}`,
						...(input.note?.trim() ? { body: input.note.trim() } : {}),
						link,
						ref: `approval:${id}`,
					})),
				);
			}

			await audit(tx, p, {
				action: 'approval.request',
				targetKind: 'record',
				targetId: recordId,
				detail: { approval: id, recordType: recordTypeName, from: currentState, to: input.to },
			});
			return row;
		});

		return toSummary(created);
	}

	/** List approval requests for an app (filtered by status, record, or requester). */
	async list(
		p: RecordPrincipal,
		appRef: string,
		opts: { status?: string; recordType?: string; recordId?: string; draft?: boolean } = {},
	): Promise<RecordApprovalSummary[]> {
		const draft = Boolean(opts.draft);
		const { app } = await this.loadApp(p, appRef, draft);
		const rows = await this.db.asMember(p).run((tx) => {
			let q = tx
				.selectFrom('record_approvals')
				.selectAll()
				.where('app_id', '=', app.id)
				.orderBy('requested_at', 'desc')
				.limit(100);
			if (opts.status) q = q.where('status', '=', opts.status as 'pending');
			if (opts.recordType) q = q.where('record_type', '=', opts.recordType);
			if (opts.recordId) q = q.where('record_id', '=', opts.recordId);
			return q.execute();
		});
		const elevated = p.workspaceRole === 'owner' || p.workspaceRole === 'admin' || isAppBuilder(p, app);
		const callerRoles = p.previewAs?.roles ?? p.appRoles ?? [];
		return rows
			.filter(
				(r) =>
					elevated ||
					r.requested_by === p.memberId ||
					r.approver_member_id === p.memberId ||
					(r.approver_roles ?? []).some((role) => callerRoles.includes(role)),
			)
			.map(toSummary);
	}

	/** Approve or reject a pending approval request, transitioning the record through the One Data Plane. */
	async decide(
		p: RecordPrincipal,
		appRef: string,
		approvalId: string,
		input: { decision: 'approve' | 'reject'; note?: string; draft?: boolean },
	): Promise<{ approval: RecordApprovalSummary; record?: RecordOutput }> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can decide approval requests.');
		const draft = Boolean(input.draft);
		const { app, wsSlug } = await this.loadApp(p, appRef, draft);

		const row = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('record_approvals')
					.selectAll()
					.where('app_id', '=', app.id)
					.where('id', '=', approvalId)
					.executeTakeFirst(),
			);
		if (!row) throw new ProblemError('notFound', `There is no approval request '${approvalId}'.`);
		if (row.status !== 'pending') {
			throw new ProblemError('conflict', `This approval request is already ${row.status}.`);
		}

		// Verify caller is an eligible approver.
		const isApprover = await this.canApprove(p, app, row.approver_member_id, row.approver_roles ?? []);
		if (!isApprover) {
			throw new ProblemError('forbidden', 'You are not an eligible approver for this request.');
		}

		// Perform the record state transition through RecordsService first (atomic check of current state & rules).
		let updatedRecord: RecordOutput | undefined;
		if (input.decision === 'approve') {
			updatedRecord = await this.records.update(
				p,
				row.record_type,
				row.record_id,
				{ [row.field_name]: row.to_state },
				{
					app: appRef,
					draft,
					channel: 'ui',
					approvedTransition: { id: row.id, kind: 'approve', to: row.to_state },
				},
			);
		} else if (row.on_reject_state) {
			updatedRecord = await this.records.update(
				p,
				row.record_type,
				row.record_id,
				{ [row.field_name]: row.on_reject_state },
				{
					app: appRef,
					draft,
					channel: 'ui',
					approvedTransition: { id: row.id, kind: 'reject', to: row.on_reject_state },
				},
			);
		}

		const nextStatus = input.decision === 'approve' ? 'approved' : 'rejected';
		const decided = await this.db.writeAs(p).run(async (tx) => {
			const updated = await tx
				.updateTable('record_approvals')
				.set({
					status: nextStatus,
					decided_by: p.memberId!,
					decided_at: new Date(),
					decision_note: input.note?.trim() || null,
				})
				.where('id', '=', row.id)
				.where('status', '=', 'pending')
				.returningAll()
				.executeTakeFirst();
			if (!updated) throw new ProblemError('conflict', 'Someone else already decided this approval request.');

			await settle(tx, p.workspaceId, `approval:${row.id}`);
			const requester = await tx
				.selectFrom('members')
				.select('user_id')
				.where('workspace_id', '=', p.workspaceId)
				.where('id', '=', row.requested_by)
				.executeTakeFirst();
			if (requester?.user_id) {
				const link = `/w/${wsSlug}/${draft ? 'p' : 'a'}/${app.slug}`;
				await notify(tx, [
					{
						workspaceId: p.workspaceId,
						userId: requester.user_id,
						kind: 'approval-decided',
						title: `${input.decision === 'approve' ? 'Approved' : 'Rejected'}: move to ${row.to_state}`,
						...(input.note?.trim() ? { body: input.note.trim() } : {}),
						link,
						ref: `approval-decided:${row.id}`,
					},
				]);
			}

			await audit(tx, p, {
				action: `approval.${input.decision}`,
				targetKind: 'record',
				targetId: row.record_id,
				detail: { approval: row.id, recordType: row.record_type, to: row.to_state, decision: nextStatus },
			});
			return updated;
		});

		return { approval: toSummary(decided), ...(updatedRecord ? { record: updatedRecord } : {}) };
	}

	/** Cancel a pending approval request (requester or app builder). */
	async cancel(
		p: RecordPrincipal,
		appRef: string,
		approvalId: string,
		opts: { draft?: boolean } = {},
	): Promise<RecordApprovalSummary> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Only workspace members can cancel approval requests.');
		const { app } = await this.loadApp(p, appRef, Boolean(opts.draft));
		const cancelled = await this.db.writeAs(p).run(async (tx) => {
			const row = await tx
				.selectFrom('record_approvals')
				.selectAll()
				.where('app_id', '=', app.id)
				.where('id', '=', approvalId)
				.executeTakeFirst();
			if (!row) throw new ProblemError('notFound', `There is no approval request '${approvalId}'.`);
			if (row.status !== 'pending')
				throw new ProblemError('conflict', `This approval request is already ${row.status}.`);
			const canCancel =
				row.requested_by === p.memberId ||
				p.workspaceRole === 'owner' ||
				p.workspaceRole === 'admin' ||
				isAppBuilder(p, app);
			if (!canCancel) throw new ProblemError('forbidden', 'Only the requester or a builder can cancel this request.');
			const updated = await tx
				.updateTable('record_approvals')
				.set({ status: 'cancelled', decided_by: p.memberId!, decided_at: new Date() })
				.where('id', '=', row.id)
				.where('status', '=', 'pending')
				.returningAll()
				.executeTakeFirstOrThrow();
			await settle(tx, p.workspaceId, `approval:${row.id}`);
			return updated;
		});
		return toSummary(cancelled);
	}

	private async canApprove(
		p: RecordPrincipal,
		app: AppDef,
		approverMemberId: string | null,
		approverRoles: string[],
	): Promise<boolean> {
		const effectiveMemberId = p.previewAs ? p.previewAs.memberId : p.memberId;
		const elevated = p.previewAs
			? Boolean(p.previewAs.builder)
			: p.workspaceRole === 'owner' || p.workspaceRole === 'admin';
		if (elevated) return true;
		if (approverMemberId && effectiveMemberId === approverMemberId) return true;
		if (approverRoles.length) {
			const callerRoles = p.previewAs?.roles ?? p.appRoles ?? [];
			if (approverRoles.some((r) => callerRoles.includes(r))) return true;
			if (!p.previewAs && p.memberId) {
				// Also check app_access roles stored live for this member (`level = 'role:<name>'`).
				const accessRow = await this.db
					.asMember(p)
					.run((tx) =>
						tx
							.selectFrom('app_access')
							.select('level')
							.where('app_id', '=', app.id)
							.where('member_id', '=', p.memberId!)
							.executeTakeFirst(),
					);
				const roleName = accessRow?.level?.startsWith('role:') ? accessRow.level.slice(5) : undefined;
				if (roleName && approverRoles.includes(roleName)) return true;
			}
		}
		if (!approverMemberId && !approverRoles.length) {
			return p.previewAs ? Boolean(p.previewAs.builder) : isAppBuilder(p, app);
		}
		return false;
	}

	private async approverUserIds(
		tx: Parameters<Parameters<Db['writeAs']>[0] extends never ? never : () => never> extends never
			? import('@sharablework/database').Tx
			: import('@sharablework/database').Tx,
		workspaceId: string,
		app: AppDef,
		approverMemberId: string | null,
		approverRoles: string[],
	): Promise<string[]> {
		const ids = new Set<string>();
		if (approverMemberId) {
			const m = await tx
				.selectFrom('members')
				.select('user_id')
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', approverMemberId)
				.executeTakeFirst();
			if (m?.user_id) ids.add(m.user_id);
		}
		if (approverRoles.length) {
			const roleLevels = approverRoles.map((r) => `role:${r}`);
			const roleRows = await tx
				.selectFrom('app_access')
				.innerJoin('members', 'members.id', 'app_access.member_id')
				.select('members.user_id')
				.where('app_access.workspace_id', '=', workspaceId)
				.where('app_access.app_id', '=', app.id)
				.where('app_access.level', 'in', roleLevels)
				.execute();
			for (const r of roleRows) if (r.user_id) ids.add(r.user_id);
		}
		if (!ids.size) {
			const owner = await tx
				.selectFrom('members')
				.select('user_id')
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', app.owner)
				.executeTakeFirst();
			if (owner?.user_id) ids.add(owner.user_id);
		}
		return [...ids];
	}
}
