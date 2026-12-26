/**
 * Tier 0 cross-layer capability matrix gate (ADR 0004).
 *
 * Verifies in milliseconds (zero Docker) that every consumer layer declares an exhaustive,
 * well-formed `CapabilityMap` covering 100% of the canonical atomic block tuples in
 * `@sharablework/metadata`, and that every non-`full` entry carries an explicit reason.
 */
import { MCP_PAGE_BLOCK_CAPABILITIES } from '@sharablework/api';
import { VALUE_SOURCE_CAPABILITIES } from '@sharablework/core';
import {
	type CapabilityMap,
	CHART_KIND_CONFORMANCE,
	CHART_KINDS,
	capabilityLevel,
	capabilityReason,
	conformanceDefinitions,
	DEFINITION_KINDS,
	FIELD_TYPE_CONFORMANCE,
	FIELD_TYPES,
	FUNCTION_TRIGGER_CONFORMANCE,
	FUNCTION_TRIGGER_KINDS,
	LIST_MODE_CONFORMANCE,
	LIST_MODES,
	MESSAGE_TEMPLATE_CONFORMANCE,
	MESSAGE_TEMPLATE_KINDS,
	NAV_ITEM_CONFORMANCE,
	NAV_ITEM_KINDS,
	PAGE_ACTION_TARGET_CONFORMANCE,
	PAGE_ACTION_TARGET_KINDS,
	PAGE_BLOCK_CONFORMANCE,
	PAGE_BLOCK_KINDS,
	PIPELINE_STEP_CONFORMANCE,
	PIPELINE_STEP_KINDS,
	REST_AUTH_CONFORMANCE,
	REST_AUTH_KINDS,
	REST_PAGINATION_CONFORMANCE,
	REST_PAGINATION_STYLES,
	SECTION_CONFORMANCE,
	SECTION_KINDS,
	VALUE_SOURCE_CONFORMANCE,
	VALUE_SOURCE_KINDS,
	WORKFLOW_STEP_CONFORMANCE,
	WORKFLOW_STEP_KINDS,
} from '@sharablework/metadata';
import { SLACK_CHART_CAPABILITIES, SLACK_PAGE_BLOCK_CAPABILITIES } from '@sharablework/slack';
import { describe, expect, it } from 'vitest';
import {
	DESIGNER_CHART_CAPABILITIES,
	DESIGNER_LIST_MODE_CAPABILITIES,
	DESIGNER_NEW_FIELD_CAPABILITIES,
	DESIGNER_PAGE_BLOCK_CAPABILITIES,
} from '../../web/src/design/capabilities.ts';

function assertCapabilityMap<K extends string>(name: string, canonical: readonly K[], map: CapabilityMap<K>): void {
	const actualKeys = Object.keys(map).sort();
	const expectedKeys = [...canonical].sort();
	expect(actualKeys, `${name} keys must match canonical metadata tuple`).toEqual(expectedKeys);

	for (const k of canonical) {
		const entry = map[k];
		const level = capabilityLevel(entry);
		expect(['full', 'degraded', 'unsupported']).toContain(level);
		if (level !== 'full') {
			const reason = capabilityReason(entry);
			expect(reason && reason.trim().length >= 10, `${name}.${k} (${level}) must explain why`).toBe(true);
		}
	}
}

describe('Tier 0 atomic block capability matrix & fixture registry', () => {
	it('has golden conformance fixtures for every canonical variant across all registered families', () => {
		expect(Object.keys(FIELD_TYPE_CONFORMANCE).sort()).toEqual([...FIELD_TYPES].sort());
		expect(Object.keys(PAGE_BLOCK_CONFORMANCE).sort()).toEqual([...PAGE_BLOCK_KINDS].sort());
		expect(Object.keys(CHART_KIND_CONFORMANCE).sort()).toEqual([...CHART_KINDS].sort());
		expect(Object.keys(LIST_MODE_CONFORMANCE).sort()).toEqual([...LIST_MODES].sort());
		expect(Object.keys(VALUE_SOURCE_CONFORMANCE).sort()).toEqual([...VALUE_SOURCE_KINDS].sort());
		expect(Object.keys(WORKFLOW_STEP_CONFORMANCE).sort()).toEqual([...WORKFLOW_STEP_KINDS].sort());
		expect(Object.keys(PIPELINE_STEP_CONFORMANCE).sort()).toEqual([...PIPELINE_STEP_KINDS].sort());
		expect(Object.keys(FUNCTION_TRIGGER_CONFORMANCE).sort()).toEqual([...FUNCTION_TRIGGER_KINDS].sort());
		expect(Object.keys(SECTION_CONFORMANCE).sort()).toEqual([...SECTION_KINDS].sort());
		expect(Object.keys(NAV_ITEM_CONFORMANCE).sort()).toEqual([...NAV_ITEM_KINDS].sort());
		expect(Object.keys(PAGE_ACTION_TARGET_CONFORMANCE).sort()).toEqual([...PAGE_ACTION_TARGET_KINDS].sort());
		expect(Object.keys(MESSAGE_TEMPLATE_CONFORMANCE).sort()).toEqual([...MESSAGE_TEMPLATE_KINDS].sort());
		expect(Object.keys(REST_AUTH_CONFORMANCE).sort()).toEqual([...REST_AUTH_KINDS].sort());
		expect(Object.keys(REST_PAGINATION_CONFORMANCE).sort()).toEqual([...REST_PAGINATION_STYLES].sort());
		expect(Object.keys(conformanceDefinitions()).sort()).toEqual([...DEFINITION_KINDS].sort());
	});

	it('enforces exhaustive PageBlockKind capability maps across MCP, Slack, and Designer', () => {
		assertCapabilityMap('MCP_PAGE_BLOCK_CAPABILITIES', PAGE_BLOCK_KINDS, MCP_PAGE_BLOCK_CAPABILITIES);
		assertCapabilityMap('SLACK_PAGE_BLOCK_CAPABILITIES', PAGE_BLOCK_KINDS, SLACK_PAGE_BLOCK_CAPABILITIES);
		assertCapabilityMap('DESIGNER_PAGE_BLOCK_CAPABILITIES', PAGE_BLOCK_KINDS, DESIGNER_PAGE_BLOCK_CAPABILITIES);
	});

	it('enforces exhaustive ChartKind capability maps across Slack and Designer', () => {
		assertCapabilityMap('SLACK_CHART_CAPABILITIES', CHART_KINDS, SLACK_CHART_CAPABILITIES);
		assertCapabilityMap('DESIGNER_CHART_CAPABILITIES', CHART_KINDS, DESIGNER_CHART_CAPABILITIES);
	});

	it('enforces exhaustive ListMode, FieldType, and ValueSourceKind capability maps', () => {
		assertCapabilityMap('DESIGNER_LIST_MODE_CAPABILITIES', LIST_MODES, DESIGNER_LIST_MODE_CAPABILITIES);
		assertCapabilityMap('DESIGNER_NEW_FIELD_CAPABILITIES', FIELD_TYPES, DESIGNER_NEW_FIELD_CAPABILITIES);
		assertCapabilityMap('VALUE_SOURCE_CAPABILITIES', VALUE_SOURCE_KINDS, VALUE_SOURCE_CAPABILITIES);
	});
});
