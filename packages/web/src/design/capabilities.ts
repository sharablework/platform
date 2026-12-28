/**
 * Pure Designer capability declarations & helpers (ADR 0004).
 *
 * Kept free of React/Mantine imports so both Designer components and cross-layer conformance unit tests
 * can import and verify them in Node.
 */
import type { CapabilityMap, ChartKind, FieldType, ListMode, ListViewDef, PageBlockKind } from '@sharablework/metadata';

/** Declared Floor 1 Designer support across all 15 canonical PageBlockKind variants. */
export const DESIGNER_PAGE_BLOCK_CAPABILITIES: CapabilityMap<PageBlockKind> = {
	view: 'full',
	form: {
		level: 'degraded',
		reason: 'Block settings panel currently edits heading only; new blocks are added via AI assistant.',
	},
	metric: 'full',
	chart: 'full',
	table: 'full',
	pivot: { level: 'unsupported', reason: 'Configured via AI assistant or Builder MCP; not yet in Floor 1 picker.' },
	embed: { level: 'unsupported', reason: 'Configured via AI assistant or Builder MCP; not yet in Floor 1 picker.' },
	markdown: 'full',
	image: 'full',
	callout: { level: 'unsupported', reason: 'Configured via AI assistant or Builder MCP; not yet in Floor 1 picker.' },
	actions: { level: 'unsupported', reason: 'Configured via AI assistant or Builder MCP; not yet in Floor 1 picker.' },
	detail: { level: 'unsupported', reason: 'Configured via AI assistant or Builder MCP; not yet in Floor 1 picker.' },
	component: { level: 'unsupported', reason: 'Custom UI components are authored via AI assistant or Builder MCP.' },
	connections: 'full',
	tabs: { level: 'unsupported', reason: 'Tab containers are authored via AI assistant or Builder MCP.' },
	accordion: { level: 'unsupported', reason: 'Accordion containers are authored via AI assistant or Builder MCP.' },
};

/** Declared Floor 1 Designer chart picker support across all 10 canonical ChartKind variants. */
export const DESIGNER_CHART_CAPABILITIES: CapabilityMap<ChartKind> = {
	bar: 'full',
	horizontalBar: 'full',
	stackedBar: 'full',
	line: 'full',
	area: 'full',
	pie: 'full',
	donut: 'full',
	scatter: {
		level: 'unsupported',
		reason: 'Scatter plots require numeric X axes and are configured via AI assistant.',
	},
	combo: 'full',
	funnel: 'full',
};

/** Declared Floor 1 Designer list-mode picker support across all 6 canonical ListMode variants. */
export const DESIGNER_LIST_MODE_CAPABILITIES: CapabilityMap<ListMode> = {
	table: 'full',
	cards: 'full',
	board: 'full',
	calendar: 'full',
	timeline: { level: 'unsupported', reason: 'Timeline mode is configured via AI assistant or Builder MCP.' },
	tree: { level: 'unsupported', reason: 'Tree mode is configured via AI assistant or Builder MCP.' },
	feed: 'full',
};

/** Declared Floor 1 Designer NewFieldModal support across all 18 canonical FieldType variants. */
export const DESIGNER_NEW_FIELD_CAPABILITIES: CapabilityMap<FieldType> = {
	text: 'full',
	longText: 'full',
	richText: { level: 'unsupported', reason: 'Added via Table editor or AI assistant; omitted from quick modal.' },
	email: 'full',
	phone: 'full',
	url: 'full',
	number: 'full',
	currency: 'full',
	percent: 'full',
	date: 'full',
	datetime: 'full',
	time: { level: 'unsupported', reason: 'Added via Table editor or AI assistant; omitted from quick modal.' },
	boolean: 'full',
	select: 'full',
	multiSelect: 'full',
	reference: 'full',
	json: { level: 'unsupported', reason: 'Advanced technical field type; added via AI assistant or Builder MCP.' },
	file: { level: 'unsupported', reason: 'Added via Table editor or AI assistant; omitted from quick modal.' },
};

/** Update a board's `groupField` while preserving sibling settings (`aggregate`, `wipLimits`). */
export function updateBoardGroupField(
	board: ListViewDef['board'],
	groupField: string,
): NonNullable<ListViewDef['board']> {
	return { ...board, groupField };
}
