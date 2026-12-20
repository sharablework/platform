import type { CatalogField, CatalogObject } from '@sharablework/connector-sdk';
import {
	defaultCapabilities,
	type FieldDef,
	newId,
	RESERVED_FIELD_NAMES,
	suggestClassification,
	type TableDef,
	validateTable,
} from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { sanitizeCatalogObject } from './catalog.ts';

const field = (overrides: Partial<CatalogField> & Pick<CatalogField, 'name' | 'label' | 'type'>): CatalogField => ({
	required: false,
	createable: true,
	updateable: true,
	capabilities: defaultCapabilities(overrides.type),
	source: { connector: 'salesforce', nativeName: overrides.name, nativeType: overrides.type },
	...overrides,
});

describe('sanitizeCatalogObject', () => {
	it('de-collides Salesforce CreatedBy (created_by) and all other reserved field names', () => {
		const obj: CatalogObject = {
			name: 'Opportunity',
			label: 'Opportunity',
			pluralLabel: 'Opportunities',
			capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
			fields: [
				field({
					name: 'salesforce_id',
					label: 'Record ID',
					type: 'text',
					role: 'key',
					source: { connector: 'salesforce', nativeName: 'Id', nativeType: 'id' },
				}),
				field({
					name: 'name',
					label: 'Name',
					type: 'text',
					role: 'title',
					source: { connector: 'salesforce', nativeName: 'Name', nativeType: 'string' },
				}),
				// Exact real-world Salesforce failure: CreatedById with relationshipName 'CreatedBy' → 'created_by'
				field({
					name: 'created_by',
					label: 'Created By ID',
					type: 'reference',
					reference: { targets: ['User'], cardinality: 'one' },
					source: { connector: 'salesforce', nativeName: 'CreatedById', nativeType: 'reference' },
				}),
				// Custom field colliding directly with reserved names
				field({
					name: 'version',
					label: 'Version',
					type: 'number',
					source: { connector: 'salesforce', nativeName: 'Version__c', nativeType: 'double' },
				}),
				// Vendor column literally named the same as a reserved field
				field({
					name: 'updated_at',
					label: 'Updated At',
					type: 'datetime',
					source: { connector: 'postgres', nativeName: 'updated_at', nativeType: 'timestamptz' },
				}),
				field({
					name: 'sample',
					label: 'Sample',
					type: 'boolean',
					source: { connector: 'postgres', nativeName: 'sample', nativeType: 'bool' },
				}),
			],
		};

		const clean = sanitizeCatalogObject(obj);
		const byNative = Object.fromEntries((clean.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(byNative.CreatedById.name).toBe('created_by_id');
		expect(byNative.Version__c.name).toBe('version_c');
		expect(byNative.updated_at.name).toBe('updated_at_field');
		expect(byNative.sample.name).toBe('sample_field');
		for (const f of clean.fields ?? []) {
			expect(RESERVED_FIELD_NAMES).not.toContain(f.name);
		}
	});

	it('handles empty/duplicate picklists, invalid numeric constraints, and 63-char name collisions', () => {
		const long63 = 'a'.repeat(63);
		const obj: CatalogObject = {
			name: 'Opportunity',
			label: 'Opportunity',
			pluralLabel: 'Opportunities',
			capabilities: { create: true, update: true, delete: true, query: true, aggregate: true },
			fields: [
				field({ name: 'empty_picklist', label: 'Empty Picklist', type: 'select' }),
				field({ name: 'empty_multi', label: 'Empty Multi', type: 'multiSelect', options: [] }),
				field({
					name: 'messy_picklist',
					label: 'Messy Picklist',
					type: 'select',
					options: [
						{ value: '', label: 'Blank' },
						{ value: 'Open', label: 'Open' },
						{ value: 'Open', label: 'Open duplicate' },
						{ value: 'Closed', label: '' },
					],
				}),
				field({
					name: 'bad_constraints',
					label: 'Bad Constraints',
					type: 'number',
					constraints: { scale: 18, maxLength: 0 },
				}),
				field({
					name: long63,
					label: 'Long 1',
					type: 'text',
					source: { connector: 'salesforce', nativeName: 'Long1__c', nativeType: 'string' },
				}),
				field({
					name: long63,
					label: 'Long 2',
					type: 'text',
					source: { connector: 'salesforce', nativeName: 'Long2__c', nativeType: 'string' },
				}),
			],
		};

		const clean = sanitizeCatalogObject(obj);
		const byName = Object.fromEntries((clean.fields ?? []).map((f) => [f.source.nativeName, f]));
		expect(byName.empty_picklist.constraints?.allowCustom).toBe(true);
		expect(byName.empty_multi.constraints?.allowCustom).toBe(true);
		expect(byName.messy_picklist.options).toEqual([
			{ value: 'Open', label: 'Open' },
			{ value: 'Closed', label: 'Closed' },
		]);
		expect(byName.bad_constraints.constraints).toEqual({ scale: 10 });
		expect(byName.Long1__c.name.length).toBeLessThanOrEqual(63);
		expect(byName.Long2__c.name.length).toBeLessThanOrEqual(63);
		expect(byName.Long1__c.name).not.toBe(byName.Long2__c.name);

		const table: TableDef = {
			id: newId('tbl'),
			name: 'opportunity',
			label: 'Opportunity',
			pluralLabel: 'Opportunities',
			storage: 'live',
			connection: { connection: 'salesforce', object: 'Opportunity' },
			capabilities: obj.capabilities,
			fields: (clean.fields ?? []).map(
				(f): FieldDef => ({
					...f,
					id: newId('fld'),
					classification: f.classification ?? suggestClassification(f.name, f.type),
				}),
			),
		};
		expect(validateTable(table)).toEqual([]);
	});
});
