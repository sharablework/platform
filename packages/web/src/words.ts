/**
 * Product words (makers never see code, YAML, formulas' syntax or version numbers): one place for the names the
 * UI uses for platform concepts, so Studio, the runtime and the assistant speak the same language.
 */
import type { FieldType, ListMode, TotalFn } from '@sharablework/metadata';

export const WORDS = {
	table: { one: 'Table', many: 'Tables' },
	recordType: { one: 'Data type', many: 'Data types' },
	view: { one: 'View', many: 'Views' },
	query: { one: 'Summary', many: 'Summaries' },
	app: { one: 'App', many: 'Apps' },
	field: { one: 'Field', many: 'Fields' },
	record: { one: 'Record', many: 'Records' },
	formula: { one: 'Calculated field', many: 'Calculated fields' },
	workspace: { one: 'Workspace', many: 'Workspaces' },
} as const;

/** Field types as makers see them, in the order the field picker offers them. */
export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
	text: 'Short text',
	longText: 'Long text',
	richText: 'Formatted text',
	number: 'Number',
	currency: 'Money',
	percent: 'Percent',
	date: 'Date',
	datetime: 'Date and time',
	time: 'Time',
	boolean: 'Yes / no',
	select: 'Choice',
	multiSelect: 'Multiple choice',
	email: 'Email',
	phone: 'Phone',
	url: 'Link',
	reference: 'Link to another table',
	json: 'JSON',
	file: 'File',
};

export const MODE_LABELS: Record<ListMode, string> = {
	table: 'Table',
	cards: 'Cards',
	board: 'Board',
	calendar: 'Calendar',
	timeline: 'Timeline',
	tree: 'Tree',
	feed: 'Activity feed',
};

/** Words for list totals. */
export const TOTAL_WORDS: Record<TotalFn, string> = { sum: 'Total', avg: 'Average', min: 'Lowest', max: 'Highest' };
