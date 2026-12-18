/**
 * "Describe it": a calculated field from a sentence (design mode). The model writes a CEL formula over one record of
 * the table; it is type-checked before anything is returned, retried once with the error if it doesn't check, and
 * returned with a plain sentence describing it. Nothing is saved here: the maker adds the field if it looks right.
 */
import { check } from '@sharablework/expressions';
import {
	celSchemaFor,
	celTypeFor,
	type FieldType,
	type Principal,
	ProblemError,
	type TableDef,
} from '@sharablework/metadata';
import type { ModelsPort } from '@sharablework/platform';

const RESULT_TYPES: FieldType[] = ['number', 'currency', 'percent', 'text', 'date', 'boolean'];

export interface FormulaSuggestion {
	formula: string;
	type: FieldType;
	label: string;
	description: string;
}

function system(table: TableDef): string {
	const fields = table.fields
		.filter((f) => f.type !== 'json' && f.type !== 'file')
		.map(
			(f) =>
				`- ${f.name} (${f.label}): ${f.type}${f.options ? `, one of ${f.options.map((o) => JSON.stringify(o.value)).join(', ')}` : ''}`,
		)
		.join('\n');
	return [
		`You write formulas for a calculated field of the table "${table.pluralLabel}". A formula is a CEL expression over one record.`,
		'Fields (use the names, not the labels):',
		fields,
		'Rules:',
		'- Numbers, money and percents are doubles: write 1.0, not 1. Dates are timestamps. Choices are strings; multiple choice is a list of strings.',
		'- Functions: today(), now(), daysBetween(a, b) (whole days from a to b, an int: wrap in double() for a number), isEmpty(x), round(x, digits), size(x), string(x), double(x), x.contains(s), x.startsWith(s), and the ternary c ? a : b (both branches the same type).',
		'- Never use null in a branch. An empty field makes the formula fail, which shows as empty; write isEmpty(x) ? 0.0 : x where an empty number should count as 0.',
		'Reply with JSON only, no other text:',
		'{"formula": "...", "type": "number|currency|percent|text|date|boolean", "label": "a short field name", "description": "one plain sentence a non-technical person understands, no formula syntax"}',
	].join('\n');
}

function parse(text: string): Partial<FormulaSuggestion> {
	const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
	try {
		return JSON.parse(json) as Partial<FormulaSuggestion>;
	} catch {
		return {};
	}
}

export async function suggestFormula(
	models: ModelsPort | undefined,
	p: Principal,
	table: TableDef,
	request: string,
): Promise<FormulaSuggestion> {
	if (!models)
		throw new ProblemError(
			'unavailable',
			"This server has no AI model connected, so describe it isn't available. Use a template instead.",
		);
	const ask = request.trim();
	if (!ask) throw new ProblemError('validation', 'Say what the field should work out.');
	const schema = celSchemaFor(table.fields);
	const messages: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: ask }];
	let problem = 'The reply could not be read.';
	for (let attempt = 0; attempt < 2; attempt++) {
		const r = await models.generate({
			system: system(table),
			messages,
			maxTokens: 600,
			workspaceId: p.workspaceId,
			purpose: 'formula',
		});
		const s = parse(r.text);
		const type = RESULT_TYPES.includes(s.type as FieldType) ? (s.type as FieldType) : undefined;
		if (s.formula && type) {
			const checked = check(s.formula, schema, celTypeFor({ type }));
			if (checked.valid)
				return {
					formula: s.formula,
					type,
					label: s.label?.trim() || 'Calculated',
					description: s.description?.trim() || 'Calculated from other fields.',
				};
			problem = checked.error?.message ?? 'The formula does not check.';
		}
		messages.push(
			{ role: 'assistant', content: r.text },
			{ role: 'user', content: `That doesn't work: ${problem} Reply with corrected JSON only.` },
		);
	}
	throw new ProblemError(
		'validation',
		"The AI couldn't write a working calculation for that. Try saying it differently, or use a template.",
	);
}
