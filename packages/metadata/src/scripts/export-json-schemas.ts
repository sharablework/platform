/** `pnpm schemas`: writes the published JSON Schemas to packages/metadata/schemas/. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { definitionJsonSchemas } from '../json-schema.ts';

const out = join(import.meta.dirname, '..', '..', 'schemas');
mkdirSync(out, { recursive: true });
for (const [name, schema] of Object.entries(definitionJsonSchemas())) {
	writeFileSync(join(out, name), `${JSON.stringify(schema, null, '\t')}\n`);
	console.log(`wrote schemas/${name}`);
}
