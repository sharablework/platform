/** JSON Schema export of every definition (spec §5): editors, the CLI, the build and AI agents validate the same thing. */
import { z } from 'zod';
import { PolicySet } from './data-rules.ts';
import { DefinitionSchemas } from './definitions.ts';
import { Filter } from './filter.ts';
import { TelemetryEnvelope } from './telemetry.ts';

export const SCHEMA_BASE_URL = 'https://schemas.sharable.work/v1';

const FILE_NAMES: Record<string, string> = {
	table: 'table',
	recordType: 'record-type',
	view: 'view',
	query: 'query',
	page: 'page',
	function: 'function',
	component: 'component',
	pipeline: 'pipeline',
	connector: 'connector',
	app: 'app',
};

export function schemaUrl(kind: keyof typeof DefinitionSchemas): string {
	return `${SCHEMA_BASE_URL}/${FILE_NAMES[kind]}.json`;
}

/** Every published JSON Schema, keyed by file name. */
export function definitionJsonSchemas(): Record<string, object> {
	const out: Record<string, object> = {};
	for (const [kind, schema] of Object.entries(DefinitionSchemas)) {
		out[`${FILE_NAMES[kind]}.json`] = {
			...z.toJSONSchema(schema as z.ZodType, { unrepresentable: 'any', io: 'input' }),
			$id: `${SCHEMA_BASE_URL}/${FILE_NAMES[kind]}.json`,
		};
	}
	out['policies.json'] = {
		...z.toJSONSchema(PolicySet, { unrepresentable: 'any', io: 'input' }),
		$id: `${SCHEMA_BASE_URL}/policies.json`,
	};
	out['filter.json'] = {
		...z.toJSONSchema(Filter, { unrepresentable: 'any', io: 'input' }),
		$id: `${SCHEMA_BASE_URL}/filter.json`,
	};
	out['telemetry.json'] = {
		...z.toJSONSchema(TelemetryEnvelope, { unrepresentable: 'any', io: 'input' }),
		$id: `${SCHEMA_BASE_URL}/telemetry.json`,
	};
	return out;
}
