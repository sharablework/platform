import type { ResolvedField, ResolvedRecordType } from '@sharablework/metadata';
import type { AppRuntime } from '@sharablework/renderer';
import { describe, expect, it } from 'vitest';
import { chooseDefaultRequestLevel, upgradeLevelOptions } from './actions/RequestAccessDialog.tsx';
import {
	actionDisabledReason,
	canDeleteComment,
	canEditRecord,
	canExportRecords,
	canPostComment,
	createFieldDisabledReason,
	effectiveBuilder,
	fieldReadOnlyReason,
	isViewOnlyRecordType,
} from './permissions.ts';

const makeField = (name: string, overrides: Partial<ResolvedField> = {}): ResolvedField =>
	({
		name,
		label: name,
		type: 'text',
		createable: true,
		updateable: true,
		readOnly: false,
		computed: false,
		constraints: {},
		...overrides,
	}) as unknown as ResolvedField;

const makeRt = (
	name: string,
	ops: Partial<{ create: boolean; read: boolean; update: boolean; delete: boolean }>,
	editableRecords?: ResolvedRecordType['editableRecords'],
): ResolvedRecordType =>
	({
		name,
		label: name.charAt(0).toUpperCase() + name.slice(1),
		pluralLabel: `${name.charAt(0).toUpperCase() + name.slice(1)}s`,
		operations: { create: false, read: true, update: false, delete: false, ...ops },
		...(editableRecords ? { editableRecords } : {}),
	}) as unknown as ResolvedRecordType;

const makeRuntime = (
	recordTypes: Record<string, ResolvedRecordType>,
	overrides: Partial<AppRuntime> = {},
): Pick<AppRuntime, 'recordTypes' | 'visitor' | 'currentMember' | 'canBuild' | 'previewAs' | 'previewAsBuilder'> => ({
	recordTypes,
	currentMember: 'mem_1',
	canBuild: false,
	...overrides,
});

describe('UI widget permission helpers', () => {
	describe('effectiveBuilder', () => {
		it('respects previewAs so builders previewing a read-only role do not keep elevated UI controls', () => {
			expect(effectiveBuilder({ canBuild: true })).toBe(true);
			expect(effectiveBuilder({ canBuild: false })).toBe(false);
			expect(effectiveBuilder({ canBuild: true, previewAs: 'Viewer' })).toBe(false);
			expect(effectiveBuilder({ canBuild: true, previewAs: 'Alice', previewAsBuilder: true })).toBe(true);
		});
	});

	describe('canEditRecord & isViewOnlyRecordType', () => {
		it('distinguishes view-only, broad update, and single-record edit grants', () => {
			const viewOnly = makeRt('deal', { read: true });
			expect(canEditRecord(viewOnly, 'd1')).toBe(false);
			expect(isViewOnlyRecordType(viewOnly)).toBe(true);

			const shared = makeRt('deal', { read: true }, { ids: ['d1'], lockedFields: ['owner'] });
			expect(canEditRecord(shared, 'd1')).toBe(true);
			expect(canEditRecord(shared, 'd2')).toBe(false);
			expect(isViewOnlyRecordType(shared)).toBe(false);

			const createOnly = makeRt('deal', { create: true, read: true });
			expect(canEditRecord(createOnly, 'd1')).toBe(false);
			expect(isViewOnlyRecordType(createOnly)).toBe(false);
		});
	});

	describe('fieldReadOnlyReason & createFieldDisabledReason', () => {
		it('allows file and json inline editing on detail pages while keeping them locked in grid cells', () => {
			const editable = makeRt('deal', { update: true });
			const fileField = makeField('attachment', { type: 'file' });
			const jsonField = makeField('meta', { type: 'json' });
			expect(fieldReadOnlyReason(editable, fileField, { id: 'd1', inGrid: true })).toMatch(/Open the record/);
			expect(fieldReadOnlyReason(editable, jsonField, { id: 'd1', inGrid: true })).toMatch(/Open the record/);
			expect(fieldReadOnlyReason(editable, fileField, { id: 'd1' })).toBeUndefined();
			expect(fieldReadOnlyReason(editable, jsonField, { id: 'd1' })).toBeUndefined();
		});

		it('locks archived records and create-only fields on update', () => {
			const editable = makeRt('deal', { update: true });
			expect(fieldReadOnlyReason(editable, makeField('title'), { id: 'd1', archived: true })).toMatch(/Restore/);
			expect(fieldReadOnlyReason(editable, makeField('code', { updateable: false }), { id: 'd1' })).toMatch(
				/can't be changed/,
			);
		});

		it('allows inline creation for create-only roles when the field is createable', () => {
			const createOnly = makeRt('deal', { create: true, read: true, update: false });
			expect(createFieldDisabledReason(createOnly, makeField('title'))).toBeUndefined();
			expect(createFieldDisabledReason(createOnly, makeField('total', { computed: true }))).toMatch(/automatically/);
			expect(createFieldDisabledReason(createOnly, makeField('id_code', { createable: false }))).toMatch(
				/can't be set/,
			);

			const viewOnly = makeRt('deal', { create: false, read: true });
			expect(createFieldDisabledReason(viewOnly, makeField('title'))).toMatch(/permission to add/);
		});
	});

	describe('actionDisabledReason', () => {
		it('disables invoker actions when the user lacks the required data operation', () => {
			const viewOnlyRt = makeRuntime({
				deal: makeRt('deal', { read: true, update: false, create: false, delete: false }),
			});
			expect(
				actionDisabledReason({ recordType: 'deal', capabilities: { data: { deal: ['read', 'update'] } } }, viewOnlyRt, {
					id: 'd1',
				}),
			).toMatch(/permission to change deals/);
			expect(actionDisabledReason({ capabilities: { data: { deal: ['create'] } } }, viewOnlyRt)).toMatch(
				/permission to add deals/,
			);
			expect(
				actionDisabledReason({ recordType: 'deal', capabilities: { data: { deal: ['delete'] } } }, viewOnlyRt, {
					id: 'd1',
				}),
			).toMatch(/permission to delete deals/);
		});

		it('enables invoker update actions on records granted via single-record edit share', () => {
			const rt = makeRuntime({
				deal: makeRt('deal', { read: true, update: false }, { ids: ['d1'], lockedFields: ['owner'] }),
			});
			const action = {
				recordType: 'deal',
				capabilities: { data: { deal: ['read', 'update'] as ('read' | 'update')[] } },
			};
			expect(actionDisabledReason(action, rt, { id: 'd1' })).toBeUndefined();
			expect(actionDisabledReason(action, rt, { id: 'd2' })).toMatch(/permission to change deals/);
			expect(actionDisabledReason(action, rt, { ids: ['d1'] })).toBeUndefined();
			expect(actionDisabledReason(action, rt, { ids: ['d1', 'd2'] })).toMatch(/permission to change deals/);
		});

		it('disables actions for visitors and allows runAs: app actions for members with read access', () => {
			const visitorRt = makeRuntime(
				{ deal: makeRt('deal', { read: true }) },
				{ visitor: true, currentMember: undefined },
			);
			expect(
				actionDisabledReason({ recordType: 'deal', capabilities: { data: { deal: ['update'] } } }, visitorRt),
			).toMatch(/workspace member/);

			const memberReadOnly = makeRuntime({ deal: makeRt('deal', { read: true, update: false }) });
			expect(
				actionDisabledReason(
					{ recordType: 'deal', runAs: 'app', capabilities: { data: { deal: ['read', 'update'] } } },
					memberReadOnly,
					{ id: 'd1' },
				),
			).toBeUndefined();
		});
	});

	describe('comments & export permissions', () => {
		it('restricts comment posting and exports to workspace members', () => {
			const member = makeRuntime({});
			const visitor = makeRuntime({}, { visitor: true, currentMember: undefined });
			expect(canPostComment(member)).toBe(true);
			expect(canPostComment(visitor)).toBe(false);
			expect(canExportRecords(member)).toBe(true);
			expect(canExportRecords(visitor)).toBe(false);
		});

		it('allows deleting comments only for the author or an effective builder', () => {
			const member = makeRuntime({}, { currentMember: 'mem_1', canBuild: false });
			expect(canDeleteComment('mem_1', member)).toBe(true);
			expect(canDeleteComment('mem_2', member)).toBe(false);

			const builder = makeRuntime({}, { currentMember: 'mem_1', canBuild: true });
			expect(canDeleteComment('mem_2', builder)).toBe(true);

			const previewingViewer = makeRuntime({}, { currentMember: 'mem_1', canBuild: true, previewAs: 'Viewer' });
			expect(canDeleteComment('mem_2', previewingViewer)).toBe(false);
			expect(canDeleteComment('mem_1', previewingViewer)).toBe(true);
		});
	});

	describe('request higher access level selection', () => {
		it('suggests Can edit for simple view/edit apps and filters out Can view', () => {
			const simple = [
				{ value: 'view', label: 'Can view', guests: true },
				{ value: 'edit', label: 'Can edit', guests: false },
			];
			expect(upgradeLevelOptions(simple, [])).toEqual([{ value: 'edit', label: 'Can edit', guests: false }]);
			expect(chooseDefaultRequestLevel(simple, [])).toBe('edit');
		});

		it('filters out already-held roles and suggests the first unheld role for role-based apps', () => {
			const roles = [
				{ value: 'role:viewer', label: 'Viewer', guests: true },
				{ value: 'role:editor', label: 'Editor', guests: true },
				{ value: 'role:manager', label: 'Manager', guests: true },
			];
			expect(upgradeLevelOptions(roles, ['viewer'])).toEqual([
				{ value: 'role:editor', label: 'Editor', guests: true },
				{ value: 'role:manager', label: 'Manager', guests: true },
			]);
			expect(chooseDefaultRequestLevel(roles, ['viewer'])).toBe('role:editor');
		});
	});
});
