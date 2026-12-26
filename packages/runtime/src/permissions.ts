/**
 * Centralized UI permission helpers for App Runtime widgets: decides when a button, field, stage transition,
 * comment control, export, or action should be disabled — and gives a plain-words reason to show the user.
 */
import type { ResolvedField, ResolvedRecordType } from '@sharablework/metadata';
import type { AppRuntime } from '@sharablework/renderer';

export type RuntimeAction = NonNullable<AppRuntime['actions']>[number];

/** Whether the effective viewer (respecting "Preview as") has builder privileges on this app. */
export function effectiveBuilder(runtime: Pick<AppRuntime, 'canBuild' | 'previewAs' | 'previewAsBuilder'>): boolean {
	if (runtime.previewAs) return Boolean(runtime.previewAsBuilder);
	return Boolean(runtime.canBuild);
}

/** Whether the user can change a record (broad update permission, or a single-record edit grant). */
export function canEditRecord(rt: ResolvedRecordType, id?: string): boolean {
	return rt.operations.update || Boolean(id && rt.editableRecords?.ids.includes(id));
}

/** Whether the user has strictly view-only access across this entire record type (no create/update/delete/grants). */
export function isViewOnlyRecordType(rt: ResolvedRecordType): boolean {
	return !rt.operations.create && !rt.operations.update && !rt.operations.delete && !rt.editableRecords?.ids.length;
}

/**
 * Why a field can't be changed on a record, in words; `undefined` when it can.
 * Set `inGrid: true` for spreadsheet cells where `file`/`json` fields open on the record page instead.
 */
export function fieldReadOnlyReason(
	rt: ResolvedRecordType,
	f: ResolvedField,
	opts: { id?: string; inGrid?: boolean; archived?: boolean } = {},
): string | undefined {
	if (f.mask) return "Hidden by your organisation's data rules";
	if (f.formula || f.computed) return 'Worked out automatically';
	if (f.unavailable) return `${f.unavailable}: it can't be set here`;
	if (opts.archived) return 'Restore it to change it';
	const shared = Boolean(opts.id && rt.editableRecords?.ids.includes(opts.id));
	if (!rt.operations.update && !shared) return 'You can see these but not change them';
	if (shared && !rt.operations.update && rt.editableRecords?.lockedFields.includes(f.name))
		return 'Shared with you: who it belongs to stays as it is';
	if (f.readOnly || !f.updateable) return "This can't be changed here";
	if (opts.inGrid && (f.type === 'json' || f.type === 'file')) return 'Open the record to change this';
	return undefined;
}

/** Why a field can't be filled when quick-creating a new record inline; `undefined` when it can. */
export function createFieldDisabledReason(rt: ResolvedRecordType, f: ResolvedField): string | undefined {
	if (!rt.operations.create) return `You don't have permission to add ${rt.pluralLabel.toLowerCase()}`;
	if (f.mask) return "Hidden by your organisation's data rules";
	if (f.formula || f.computed) return 'Worked out automatically';
	if (f.unavailable) return `${f.unavailable}: it can't be set here`;
	if (f.readOnly || !f.createable) return "This can't be set here";
	return undefined;
}

/**
 * Why the user can't run an app action right now, in words; `undefined` when they can.
 * For `runAs: 'invoker'` (the default), every declared/derived data capability must be allowed for this user.
 */
export function actionDisabledReason(
	action: Pick<RuntimeAction, 'recordType' | 'runAs' | 'capabilities'>,
	runtime: Pick<AppRuntime, 'recordTypes' | 'visitor' | 'currentMember'>,
	opts: { id?: string; ids?: string[] } = {},
): string | undefined {
	const invoker = (action.runAs ?? 'invoker') === 'invoker';
	if (runtime.visitor || (invoker && !runtime.currentMember)) {
		return 'Sign in as a workspace member to run this action';
	}
	if (action.recordType) {
		const targetRt = runtime.recordTypes[action.recordType];
		if (!targetRt?.operations.read) return "You don't have access to these records";
	}
	if (!invoker) return undefined;
	const dataCaps = action.capabilities?.data;
	if (!dataCaps) return undefined;
	for (const [rtName, ops] of Object.entries(dataCaps)) {
		const rt = runtime.recordTypes[rtName];
		if (!rt) return "You don't have access to the data this action uses";
		const plural = (rt.pluralLabel ?? rt.label ?? rt.name).toLowerCase();
		for (const op of ops) {
			if (op === 'read' && !rt.operations.read) return `You don't have permission to view ${plural}`;
			if (op === 'create' && !rt.operations.create) return `You don't have permission to add ${plural}`;
			if (op === 'delete' && !rt.operations.delete) return `You don't have permission to delete ${plural}`;
			if (op === 'update' && !rt.operations.update) {
				const sameTarget = rtName === action.recordType;
				const grantedSingle = Boolean(sameTarget && opts.id && rt.editableRecords?.ids.includes(opts.id));
				const grantedBulk = Boolean(
					sameTarget && opts.ids?.length && opts.ids.every((id) => rt.editableRecords?.ids.includes(id)),
				);
				if (!grantedSingle && !grantedBulk) return `You don't have permission to change ${plural}`;
			}
		}
	}
	return undefined;
}

/** Whether the user can post a comment on a record (workspace members only). */
export function canPostComment(runtime: Pick<AppRuntime, 'visitor' | 'currentMember'>): boolean {
	return !runtime.visitor && Boolean(runtime.currentMember);
}

/** Whether the user can delete a specific comment (its author, or an effective builder of the app). */
export function canDeleteComment(
	authorMemberId: string,
	runtime: Pick<AppRuntime, 'visitor' | 'currentMember' | 'canBuild' | 'previewAs' | 'previewAsBuilder'>,
): boolean {
	if (!canPostComment(runtime)) return false;
	return authorMemberId === runtime.currentMember || effectiveBuilder(runtime);
}

/** Whether the user can export records as CSV/Parquet (workspace members only). */
export function canExportRecords(runtime: Pick<AppRuntime, 'visitor' | 'currentMember'>): boolean {
	return !runtime.visitor && Boolean(runtime.currentMember);
}
