import type { ResolvedField, ResolvedRecordType } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { readOnlyReason } from './Grid.tsx';

const field = (name: string) =>
	({ name, label: name, type: 'text', updateable: true, constraints: {} }) as unknown as ResolvedField;
const rt = (update: boolean, editableRecords?: ResolvedRecordType['editableRecords']) =>
	({
		operations: { create: false, read: true, update, delete: false },
		...(editableRecords ? { editableRecords } : {}),
	}) as unknown as ResolvedRecordType;

describe('what can be changed where (§11.6.3)', () => {
	it('lets someone change the one record shared to change, and not who it belongs to', () => {
		const shared = rt(false, { ids: ['d1'], lockedFields: ['owner'] });
		expect(readOnlyReason(shared, field('title'), 'd1')).toBeUndefined();
		expect(readOnlyReason(shared, field('owner'), 'd1')).toMatch(/belongs to/);
		expect(readOnlyReason(shared, field('title'), 'd2')).toMatch(/not change/);
		expect(readOnlyReason(shared, field('title'))).toMatch(/not change/);
	});

	it('leaves everyone else as before', () => {
		expect(readOnlyReason(rt(true), field('owner'), 'd1')).toBeUndefined();
		expect(readOnlyReason(rt(false), field('title'), 'd1')).toMatch(/not change/);
	});
});
