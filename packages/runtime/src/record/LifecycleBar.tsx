/**
 * Record Lifecycle Stage Path & Approval Banner (Phase 10c runtime UI):
 *
 * Renders the state machine's progression bar (`StagePath`), lets people trigger permitted direct transitions or
 * request approval for gated transitions, and shows an inline `Alert` banner for pending approvals so approvers can
 * Approve/Reject (and requesters can Cancel) directly on the record.
 */
import {
	allowedTransitionsFrom,
	type LifecycleDef,
	type LifecycleTransition,
	type ResolvedRecordType,
} from '@sharablework/metadata';
import { ApiError, api, type RecordRow } from '@sharablework/renderer';
import {
	Alert,
	Button,
	Dialog,
	DialogContent,
	DialogFooter,
	Field,
	notify,
	StagePath,
	type StageStep,
	Textarea,
} from '@sharablework/ui';
import { IconCheck, IconShieldCheck, IconX } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useOpenAccessRequest } from '../actions/access-request-ctx.tsx';
import { useRuntimeEnv } from '../env.tsx';
import { optionColor } from '../fields/FieldValue.tsx';
import { useRecordEditor } from '../mutations.ts';
import { canEditRecord, effectiveBuilder, fieldReadOnlyReason } from '../permissions.ts';
import { relativeTime } from '../util.ts';

interface ApprovalItem {
	id: string;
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
}

function isEmptyVal(v: unknown): boolean {
	return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

export function LifecycleBar({
	rt,
	row,
	lifecycle,
}: {
	rt: ResolvedRecordType;
	row: RecordRow;
	lifecycle: LifecycleDef;
}) {
	const env = useRuntimeEnv();
	const openAccessRequest = useOpenAccessRequest();
	const qc = useQueryClient();
	const editor = useRecordEditor(rt);
	const [requesting, setRequesting] = useState<LifecycleTransition | null>(null);
	const [deciding, setDeciding] = useState<{ item: ApprovalItem; decision: 'approve' | 'reject' } | null>(null);
	const [note, setNote] = useState('');

	const stateField = rt.fields.find((f) => f.name === lifecycle.field);
	const currentState = typeof row[lifecycle.field] === 'string' ? (row[lifecycle.field] as string) : '';
	const headers = env.source.as ? { 'sharable-preview-as': env.source.as } : undefined;
	const approvalsKey = ['approvals', env.source.key, rt.name, row.id, env.source.as ?? null];

	const approvalsQuery = useQuery({
		queryKey: approvalsKey,
		queryFn: () =>
			api.get<{ items: ApprovalItem[] }>(
				`${env.source.base}/_approvals?status=pending&recordType=${encodeURIComponent(rt.name)}&recordId=${encodeURIComponent(row.id)}`,
				{ headers },
			),
		enabled: !env.runtime.visitor,
	});

	const pendingApprovals = approvalsQuery.data?.items ?? [];
	const pendingByTarget = new Map(pendingApprovals.map((a) => [a.toState, a]));

	const refreshAll = async () => {
		await qc.invalidateQueries({ queryKey: [env.source.key] });
		await qc.invalidateQueries({ queryKey: approvalsKey });
	};

	const requestMutation = useMutation({
		mutationFn: ({ to, requestNote }: { to: string; requestNote: string }) =>
			api.post<ApprovalItem>(
				`${env.source.base}/${rt.name}/${row.id}/_approvals`,
				{ to, ...(requestNote.trim() ? { note: requestNote.trim() } : {}) },
				{ headers },
			),
		onSuccess: (created) => {
			notify(`Approval requested for ${created.toState}`, { tone: 'success' });
			setRequesting(null);
			setNote('');
			void refreshAll();
		},
		onError: (e: unknown) => {
			const msg =
				e instanceof ApiError ? e.errors[0]?.message || e.message : e instanceof Error ? e.message : String(e);
			notify("Couldn't request approval", { tone: 'danger', description: msg });
		},
	});

	const decideMutation = useMutation({
		mutationFn: ({
			id,
			decision,
			decisionNote,
		}: {
			id: string;
			decision: 'approve' | 'reject';
			decisionNote: string;
		}) =>
			api.post(
				`${env.source.base}/_approvals/${id}/${decision}`,
				decisionNote.trim() ? { note: decisionNote.trim() } : {},
				{ headers },
			),
		onSuccess: (_data, vars) => {
			notify(vars.decision === 'approve' ? 'Approved' : 'Rejected', { tone: 'success' });
			setDeciding(null);
			setNote('');
			void refreshAll();
		},
		onError: (e: unknown) => {
			const msg =
				e instanceof ApiError ? e.errors[0]?.message || e.message : e instanceof Error ? e.message : String(e);
			notify("Couldn't record decision", { tone: 'danger', description: msg });
		},
	});

	const cancelMutation = useMutation({
		mutationFn: (id: string) => api.post(`${env.source.base}/_approvals/${id}/cancel`, {}, { headers }),
		onSuccess: () => {
			notify('Approval request cancelled');
			void refreshAll();
		},
		onError: (e: unknown) => {
			notify("Couldn't cancel request", { tone: 'danger', description: e instanceof Error ? e.message : String(e) });
		},
	});

	const allowed = useMemo(
		() => (currentState ? allowedTransitionsFrom(lifecycle, currentState) : []),
		[lifecycle, currentState],
	);
	const allowedByTarget = new Map(allowed.map((t) => [t.to, t]));

	const fieldLabel = (name: string) => rt.fields.find((f) => f.name === name)?.label ?? name;
	const memberName = (id: string) => env.runtime.members.find((m) => m.id === id)?.displayName ?? 'Someone';

	const isEffectiveBuilder = effectiveBuilder(env.runtime);
	const canRequestApproval = !env.runtime.visitor && Boolean(env.runtime.currentMember);
	const stateFieldLocked = stateField ? fieldReadOnlyReason(rt, stateField, { id: row.id }) : undefined;
	const canEditState = canEditRecord(rt, row.id) && !stateFieldLocked;

	// Build ordered stage list from the field's options (falling back to states named in transitions).
	const stages = useMemo(() => {
		if (stateField?.options?.length) {
			return stateField.options.map((o) => ({
				value: o.value,
				label: o.label,
				color: optionColor(stateField, o.label, o.color),
			}));
		}
		const seen = new Set<string>();
		const list: { value: string; label: string; color?: string }[] = [];
		const add = (v?: string) => {
			if (!v || seen.has(v)) return;
			seen.add(v);
			list.push({ value: v, label: v });
		};
		add(lifecycle.initial);
		for (const t of lifecycle.transitions) {
			for (const f of Array.isArray(t.from) ? t.from : [t.from]) add(f);
			add(t.to);
		}
		return list;
	}, [stateField, lifecycle]);

	const currentIdx = stages.findIndex((s) => s.value === currentState);

	const steps: StageStep[] = stages.map((stage, i) => {
		if (stage.value === currentState) {
			return {
				id: stage.value,
				label: stage.label,
				color: stage.color,
				status: 'current',
				hint: lifecycle.terminal?.includes(stage.value) ? 'Final stage' : 'Current stage',
			};
		}
		const pending = pendingByTarget.get(stage.value);
		if (pending) {
			return {
				id: stage.value,
				label: stage.label,
				color: stage.color,
				status: 'pending',
				requiresApproval: true,
				hint: `Approval requested by ${memberName(pending.requestedBy)}`,
			};
		}
		const tr = allowedByTarget.get(stage.value);
		if (tr) {
			const roleAllowed =
				!tr.roles?.length || isEffectiveBuilder || tr.roles.some((r) => env.runtime.roles.includes(r));
			const missing = (tr.requireFields ?? []).filter((f) => isEmptyVal(row[f])).map(fieldLabel);
			const permitted = tr.approval ? canRequestApproval : canEditState;
			const canTrigger = Boolean(permitted && roleAllowed && missing.length === 0);
			const actionTitle = tr.label || (tr.approval ? `Request ${stage.label}` : `Move to ${stage.label}`);
			let hint = actionTitle;
			if (!roleAllowed) hint = `Only ${tr.roles?.join(', ')} can move here`;
			else if (tr.approval && !canRequestApproval) hint = 'Sign in as a workspace member to request approval';
			else if (!tr.approval && !canEditState) hint = stateFieldLocked ?? 'You can see this record but not change it';
			else if (missing.length) hint = `Fill in ${missing.join(', ')} first`;
			else if (tr.approval) hint = `${actionTitle} (requires approval)`;

			return {
				id: stage.value,
				label: stage.label,
				color: stage.color,
				status: canTrigger ? 'available' : 'locked',
				requiresApproval: Boolean(tr.approval),
				hint,
				disabled: !canTrigger,
				onSelect: canTrigger
					? () => {
							if (tr.approval) {
								setNote('');
								setRequesting(tr);
							} else {
								void editor.save(row, { [lifecycle.field]: tr.to }, undefined, {
									undoable: true,
									label: `Moved to ${stage.label}`,
								});
							}
						}
					: undefined,
			};
		}
		const completed = currentIdx >= 0 && i < currentIdx && !lifecycle.terminal?.includes(stage.value);
		return {
			id: stage.value,
			label: stage.label,
			color: stage.color,
			status: completed ? 'completed' : 'locked',
		};
	});

	const canDecide = (a: ApprovalItem) =>
		isEffectiveBuilder ||
		(Boolean(env.runtime.currentMember) && a.approverMemberId === env.runtime.currentMember) ||
		a.approverRoles.some((r) => env.runtime.roles.includes(r));

	const canCancel = (a: ApprovalItem) =>
		isEffectiveBuilder || (Boolean(env.runtime.currentMember) && a.requestedBy === env.runtime.currentMember);

	const hasAvailableStep = steps.some((s) => s.status === 'available');
	const blockedByAccess =
		!hasAvailableStep &&
		allowed.some((tr) => {
			const roleAllowed =
				!tr.roles?.length || isEffectiveBuilder || tr.roles.some((r) => env.runtime.roles.includes(r));
			return !roleAllowed || (!tr.approval && !canEditState);
		});

	return (
		<div className="flex flex-col gap-3">
			<div className="rounded-ui border border-line bg-surface px-4 py-3 shadow-ui">
				<div className="mb-2 flex items-center justify-between gap-2">
					<span className="text-xs font-medium text-muted">{stateField?.label ?? 'Stage'}</span>
					{hasAvailableStep ? (
						<span className="text-xs text-muted">
							{steps.some((s) => s.status === 'available' && s.requiresApproval)
								? 'Click a dashed stage to move or request approval'
								: 'Click a dashed stage to advance'}
						</span>
					) : blockedByAccess && openAccessRequest ? (
						<Button
							type="button"
							variant="link"
							size="sm"
							className="text-xs"
							onClick={() =>
								openAccessRequest({
									reason:
										stateFieldLocked ?? `Your current access doesn't allow advancing ${stateField?.label ?? 'stage'}.`,
									actionLabel: `Advance ${stateField?.label ?? 'stage'}`,
								})
							}
						>
							Request access to advance
						</Button>
					) : null}
				</div>
				<StagePath steps={steps} label={`${stateField?.label ?? 'Stage'} progression`} />
			</div>

			{pendingApprovals.map((a) => (
				<Alert
					key={a.id}
					tone="warning"
					icon={<IconShieldCheck className="size-4 shrink-0" />}
					title={`Approval pending: ${a.fromState} → ${a.toState}`}
					description={
						<span>
							Requested by {memberName(a.requestedBy)} · {relativeTime(a.requestedAt)}
							{a.note ? ` — “${a.note}”` : ''}
						</span>
					}
					actions={
						<>
							{canDecide(a) && (
								<>
									<Button
										type="button"
										variant="primary"
										size="sm"
										onClick={() => {
											setNote('');
											setDeciding({ item: a, decision: 'approve' });
										}}
									>
										<IconCheck className="size-3.5" />
										Approve
									</Button>
									<Button
										type="button"
										variant="danger"
										size="sm"
										onClick={() => {
											setNote('');
											setDeciding({ item: a, decision: 'reject' });
										}}
									>
										<IconX className="size-3.5" />
										Reject
									</Button>
								</>
							)}
							{canCancel(a) && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									loading={cancelMutation.isPending}
									onClick={() => cancelMutation.mutate(a.id)}
								>
									Cancel
								</Button>
							)}
						</>
					}
				/>
			))}

			<Dialog open={Boolean(requesting)} onOpenChange={(o) => !o && setRequesting(null)}>
				{requesting && (
					<DialogContent
						title={requesting.label || `Request approval for ${requesting.to}`}
						description={
							requesting.approval?.instructions ??
							`This moves the record from ${currentState} to ${requesting.to} once approved.`
						}
						size="sm"
					>
						<form
							className="flex flex-col gap-4"
							onSubmit={(e) => {
								e.preventDefault();
								requestMutation.mutate({ to: requesting.to, requestNote: note });
							}}
						>
							<Field label="Note for approver" description="Optional context">
								{({ id, describedBy }) => (
									<Textarea
										id={id}
										aria-describedby={describedBy}
										rows={3}
										value={note}
										onChange={(e) => setNote(e.target.value)}
										placeholder="Add context for the reviewer…"
									/>
								)}
							</Field>
							<DialogFooter>
								<Button type="button" variant="ghost" onClick={() => setRequesting(null)}>
									Cancel
								</Button>
								<Button type="submit" variant="primary" loading={requestMutation.isPending}>
									Send for approval
								</Button>
							</DialogFooter>
						</form>
					</DialogContent>
				)}
			</Dialog>

			<Dialog open={Boolean(deciding)} onOpenChange={(o) => !o && setDeciding(null)}>
				{deciding && (
					<DialogContent
						title={
							deciding.decision === 'approve'
								? `Approve move to ${deciding.item.toState}`
								: `Reject move to ${deciding.item.toState}`
						}
						description={
							deciding.decision === 'reject' && deciding.item.onRejectState
								? `Rejecting will move this record to ${deciding.item.onRejectState}.`
								: undefined
						}
						size="sm"
					>
						<form
							className="flex flex-col gap-4"
							onSubmit={(e) => {
								e.preventDefault();
								decideMutation.mutate({
									id: deciding.item.id,
									decision: deciding.decision,
									decisionNote: note,
								});
							}}
						>
							<Field label="Decision note" description="Optional">
								{({ id, describedBy }) => (
									<Textarea
										id={id}
										aria-describedby={describedBy}
										rows={3}
										value={note}
										onChange={(e) => setNote(e.target.value)}
										placeholder={deciding.decision === 'approve' ? 'Looks good…' : 'Explain what needs changes…'}
									/>
								)}
							</Field>
							<DialogFooter>
								<Button type="button" variant="ghost" onClick={() => setDeciding(null)}>
									Cancel
								</Button>
								<Button
									type="submit"
									variant={deciding.decision === 'approve' ? 'primary' : 'danger'}
									loading={decideMutation.isPending}
								>
									{deciding.decision === 'approve' ? 'Approve' : 'Reject'}
								</Button>
							</DialogFooter>
						</form>
					</DialogContent>
				)}
			</Dialog>
		</div>
	);
}
