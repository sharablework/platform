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
	FIELD_TYPE_CONFORMANCE,
	FIELD_TYPES,
	LIST_MODE_CONFORMANCE,
	LIST_MODES,
	PAGE_BLOCK_CONFORMANCE,
	PAGE_BLOCK_KINDS,
	VALUE_SOURCE_CONFORMANCE,
	VALUE_SOURCE_KINDS,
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
	it('has golden conformance fixtures for every canonical variant in Phase 1 families', () => {
		expect(Object.keys(FIELD_TYPE_CONFORMANCE).sort()).toEqual([...FIELD_TYPES].sort());
		expect(Object.keys(PAGE_BLOCK_CONFORMANCE).sort()).toEqual([...PAGE_BLOCK_KINDS].sort());
		expect(Object.keys(CHART_KIND_CONFORMANCE).sort()).toEqual([...CHART_KINDS].sort());
		expect(Object.keys(LIST_MODE_CONFORMANCE).sort()).toEqual([...LIST_MODES].sort());
		expect(Object.keys(VALUE_SOURCE_CONFORMANCE).sort()).toEqual([...VALUE_SOURCE_KINDS].sort());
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
