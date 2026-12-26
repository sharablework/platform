/**
 * Pure unit & conformance tests for Designer labels, capability maps, and non-destructive editor helpers.
 */
import { type ActionInput, CHART_KINDS, FIELD_TYPES, LIST_MODES, PAGE_BLOCK_KINDS } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { cleanInput } from '../studio/ScreenFlowEditor.tsx';
import { FIELD_TYPE_LABELS, MODE_LABELS } from '../words.ts';
import {
	DESIGNER_CHART_CAPABILITIES,
	DESIGNER_LIST_MODE_CAPABILITIES,
	DESIGNER_NEW_FIELD_CAPABILITIES,
	DESIGNER_PAGE_BLOCK_CAPABILITIES,
	updateBoardGroupField,
} from './capabilities.ts';

describe('Designer labels & capability exhaustiveness', () => {
	it('provides plain-English labels for all 18 FieldTypes and all 6 ListModes', () => {
		for (const ft of FIELD_TYPES) {
			expect(FIELD_TYPE_LABELS[ft], `missing FIELD_TYPE_LABELS.${ft}`).toBeTruthy();
		}
		for (const mode of LIST_MODES) {
			expect(MODE_LABELS[mode], `missing MODE_LABELS.${mode}`).toBeTruthy();
		}
	});

	it('declares Designer capability maps for every canonical variant', () => {
		expect(Object.keys(DESIGNER_PAGE_BLOCK_CAPABILITIES).sort()).toEqual([...PAGE_BLOCK_KINDS].sort());
		expect(Object.keys(DESIGNER_CHART_CAPABILITIES).sort()).toEqual([...CHART_KINDS].sort());
		expect(Object.keys(DESIGNER_LIST_MODE_CAPABILITIES).sort()).toEqual([...LIST_MODES].sort());
		expect(Object.keys(DESIGNER_NEW_FIELD_CAPABILITIES).sort()).toEqual([...FIELD_TYPES].sort());
	});
});

describe('non-destructive Designer & Studio save helpers', () => {
	it('updateBoardGroupField preserves sibling board settings (aggregate and wipLimits)', () => {
		const updated = updateBoardGroupField(
			{
				groupField: 'stage',
				aggregate: { field: 'amount', fn: 'sum' },
				wipLimits: { 'In Progress': 4 },
			},
			'region',
		);
		expect(updated).toEqual({
			groupField: 'region',
			aggregate: { field: 'amount', fn: 'sum' },
			wipLimits: { 'In Progress': 4 },
		});
	});

	it('ScreenFlowEditor cleanInput preserves all 11 FieldConstraints keys without silent stripping', () => {
		const input: ActionInput = {
			name: 'photo_upload',
			label: 'Receipt photo',
			type: 'file',
			constraints: {
				currencyCode: 'usd',
				scale: 2,
				min: 0,
				max: 100,
				maxLength: 200,
				pattern: '^[A-Z]+$',
				allowCustom: true,
				jsonSchema: { type: 'object' },
				maxSize: 10_000_000,
				accept: ['image/*'],
				capture: 'environment',
			},
		};
		const cleaned = cleanInput(input);
		expect(cleaned.constraints).toEqual({
			currencyCode: 'USD',
			scale: 2,
			min: 0,
			max: 100,
			maxLength: 200,
			pattern: '^[A-Z]+$',
			allowCustom: true,
			jsonSchema: { type: 'object' },
			maxSize: 10_000_000,
			accept: ['image/*'],
			capture: 'environment',
		});
	});
});
