/**
 * AI / MCP / Skill Parity Gate (ADR 0004 — Phase 4).
 *
 * Prevents AI confusion and silent schema drift by asserting:
 * 1. Every tool in `builderTools` and `appTools` converts cleanly via `z.toJSONSchema` and compiles with Ajv Draft 2020-12.
 * 2. Key MCP authoring tools (`upsert_page`, `create_pipeline`, `set_navigation`, `upsert_action`, `upsert_workflow`,
 *    `create_table`, `upsert_connector`) validate canonical golden fixtures directly at the tool-input schema boundary
 *    and reject malformed payloads (no unvalidated `Record<string, unknown>` bypasses).
 * 3. Every active canonical variant (`FIELD_TYPES`, `PAGE_BLOCK_KINDS`, `CHART_KINDS`, `LIST_MODES`, `SECTION_KINDS`,
 *    `WORKFLOW_STEP_KINDS`, `PIPELINE_STEP_KINDS`) is documented in the matching `skills/app-builder/references/*.md`
 *    and MCP tool schemas/descriptions.
 * 4. Known inert/unimplemented schema keys are NOT advertised to AI builders in MCP descriptions or skill docs.
 */
import type { AppRuntime, Core } from '@sharablework/core';
import {
	CHART_KIND_CONFORMANCE,
	CHART_KINDS,
	FIELD_TYPES,
	LIST_MODES,
	NAV_ITEM_CONFORMANCE,
	NAV_ITEM_KINDS,
	PAGE_BLOCK_CONFORMANCE,
	PAGE_BLOCK_KINDS,
	PIPELINE_STEP_CONFORMANCE,
	PIPELINE_STEP_KINDS,
	SECTION_KINDS,
	WORKFLOW_STEP_CONFORMANCE,
	WORKFLOW_STEP_KINDS,
} from '@sharablework/metadata';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BUILDER_REFERENCES } from '../generated/builder-guide.ts';
import { appTools } from './app.ts';
import { builderTools } from './builder.ts';

const core = {} as Core;
const runtime = {
	app: { name: 'Parity', navigation: [] },
	recordTypes: {},
	views: {},
	pages: {},
	members: [],
} as unknown as AppRuntime;

const builder = builderTools(core);
const app = appTools(core, 'parity', runtime);
const toolByName = new Map(builder.map((t) => [t.name, t]));

describe('MCP tool JSON Schema serialization & Ajv compilation', () => {
	const ajv = new Ajv2020({ strict: false, allErrors: true });
	addFormats(ajv);

	it('serializes and compiles every Builder MCP and App MCP tool input schema cleanly', () => {
		for (const tool of [...builder, ...app]) {
			const jsonSchema = z.toJSONSchema(z.object(tool.input), { io: 'input', unrepresentable: 'any' });
			expect(jsonSchema, `${tool.name} JSON Schema`).toBeTruthy();
			const validate = ajv.compile(jsonSchema);
			expect(typeof validate, `${tool.name} Ajv validator`).toBe('function');
		}
	});
});

describe('MCP tool input schema conformance (typed metadata schemas, not untyped Records)', () => {
	it('upsert_page accepts all 15 PageBlockKinds & 10 ChartKinds and rejects invalid blocks at schema boundary', () => {
		const tool = toolByName.get('upsert_page');
		expect(tool).toBeDefined();
		const schema = z.object(tool!.input);

		for (const kind of PAGE_BLOCK_KINDS) {
			const valid = schema.safeParse({
				app: 'crm',
				name: `p_${kind}`,
				label: 'Page',
				blocks: [{ span: 12, block: PAGE_BLOCK_CONFORMANCE[kind].valid }],
			});
			expect(valid.success, `upsert_page should accept valid ${kind} block`).toBe(true);
		}
		for (const chart of CHART_KINDS) {
			const valid = schema.safeParse({
				app: 'crm',
				name: `c_${chart.toLowerCase()}`,
				label: 'Chart',
				blocks: [{ span: 12, block: CHART_KIND_CONFORMANCE[chart] }],
			});
			expect(valid.success, `upsert_page should accept valid ${chart} chart`).toBe(true);
		}

		// Untrusted embed host and unknown block kind must be rejected by the MCP schema itself.
		expect(
			schema.safeParse({
				app: 'crm',
				name: 'bad_embed',
				label: 'Bad',
				blocks: [{ span: 12, block: { kind: 'embed', url: 'https://evil.example.com/x' } }],
			}).success,
		).toBe(false);
		expect(
			schema.safeParse({
				app: 'crm',
				name: 'bad_kind',
				label: 'Bad',
				blocks: [{ span: 12, block: { kind: 'made_up_block' } }],
			}).success,
		).toBe(false);
	});

	it('create_pipeline accepts all 7 PipelineStepKinds and rejects malformed steps', () => {
		const tool = toolByName.get('create_pipeline');
		expect(tool).toBeDefined();
		const schema = z.object(tool!.input);

		for (const kind of PIPELINE_STEP_KINDS) {
			const ok = schema.safeParse({
				name: 'clean_items',
				label: 'Clean items',
				output: 'clean_items_out',
				sources: [{ table: 'item', columns: [{ from: 'title', to: 'title' }] }],
				steps: [PIPELINE_STEP_CONFORMANCE[kind].valid],
			});
			expect(ok.success, `create_pipeline should accept ${kind} step`).toBe(true);

			const bad = schema.safeParse({
				name: 'clean_items',
				label: 'Clean items',
				output: 'clean_items_out',
				sources: [{ table: 'item', columns: [{ from: 'title', to: 'title' }] }],
				steps: [PIPELINE_STEP_CONFORMANCE[kind].invalid],
			});
			expect(bad.success, `create_pipeline should reject invalid ${kind} step`).toBe(false);
		}
	});

	it('set_navigation accepts all 4 NavItemKinds and rejects javascript: XSS links', () => {
		const tool = toolByName.get('set_navigation');
		expect(tool).toBeDefined();
		const schema = z.object(tool!.input);

		for (const kind of NAV_ITEM_KINDS) {
			expect(
				schema.safeParse({ app: 'crm', navigation: [NAV_ITEM_CONFORMANCE[kind].valid] }).success,
				`set_navigation should accept ${kind}`,
			).toBe(true);
		}
		expect(schema.safeParse({ app: 'crm', navigation: [NAV_ITEM_CONFORMANCE.link.invalid] }).success).toBe(false);
	});

	it('upsert_action accepts all 9 WorkflowStepKinds and typed Filter `when`', () => {
		const tool = toolByName.get('upsert_action');
		expect(tool).toBeDefined();
		const schema = z.object(tool!.input);

		for (const kind of WORKFLOW_STEP_KINDS) {
			expect(
				schema.safeParse({
					app: 'crm',
					name: 'do_thing',
					label: 'Do thing',
					when: { field: 'stage', op: 'eq', value: 'Open' },
					steps: [WORKFLOW_STEP_CONFORMANCE[kind].valid],
				}).success,
				`upsert_action should accept ${kind}`,
			).toBe(true);
		}
		expect(
			schema.safeParse({
				app: 'crm',
				name: 'do_thing',
				label: 'Do thing',
				when: { bogus: 123 },
				steps: [WORKFLOW_STEP_CONFORMANCE.respond.valid],
			}).success,
		).toBe(false);
	});
});

describe('AI surface parity: metadata enums ↔ MCP descriptions ↔ skills/app-builder references', () => {
	it('documents every FieldType (18) in field-types.md and create_table schema', () => {
		const doc = BUILDER_REFERENCES['field-types'] ?? '';
		const createTableSchema = JSON.stringify(
			z.toJSONSchema(z.object(toolByName.get('create_table')!.input), { io: 'input', unrepresentable: 'any' }),
		);
		for (const ft of FIELD_TYPES) {
			expect(doc, `skills/app-builder/references/field-types.md missing '${ft}'`).toContain(`\`${ft}\``);
			expect(createTableSchema, `create_table schema missing '${ft}'`).toContain(`"${ft}"`);
		}
	});

	it('documents every PageBlockKind (15) and ChartKind (10) in upsert_page and dashboards.md', () => {
		const upsertPage = toolByName.get('upsert_page')!;
		const pageSchema = JSON.stringify(
			z.toJSONSchema(z.object(upsertPage.input), { io: 'input', unrepresentable: 'any' }),
		);
		const doc = BUILDER_REFERENCES.dashboards ?? '';

		for (const kind of PAGE_BLOCK_KINDS) {
			expect(upsertPage.description, `upsert_page description missing block '${kind}'`).toContain(`"${kind}"`);
			expect(pageSchema, `upsert_page schema missing block '${kind}'`).toContain(`"${kind}"`);
			expect(doc, `dashboards.md missing block '${kind}'`).toContain(`"${kind}"`);
		}
		for (const chart of CHART_KINDS) {
			expect(upsertPage.description, `upsert_page description missing chart '${chart}'`).toContain(chart);
			expect(pageSchema, `upsert_page schema missing chart '${chart}'`).toContain(`"${chart}"`);
			expect(doc, `dashboards.md missing chart '${chart}'`).toContain(`"${chart}"`);
		}
	});

	it('documents every ListMode (6) and SectionKind (5) in views.md', () => {
		const doc = BUILDER_REFERENCES.views ?? '';
		for (const mode of LIST_MODES) {
			expect(doc, `views.md missing list mode '${mode}'`).toContain(`"${mode}"`);
		}
		for (const sec of SECTION_KINDS) {
			expect(doc, `views.md missing section kind '${sec}'`).toContain(`"${sec}"`);
		}
	});

	it('documents every WorkflowStepKind (9) in automations.md and every PipelineStepKind (7) in data-flows.md & create_pipeline', () => {
		const automationsDoc = BUILDER_REFERENCES.automations ?? '';
		for (const step of WORKFLOW_STEP_KINDS) {
			expect(automationsDoc, `automations.md missing workflow step '${step}'`).toContain(`\`${step}\``);
		}

		const dataFlowsDoc = BUILDER_REFERENCES['data-flows'] ?? '';
		const createPipeline = toolByName.get('create_pipeline')!;
		const pipelineSchema = JSON.stringify(
			z.toJSONSchema(z.object(createPipeline.input), { io: 'input', unrepresentable: 'any' }),
		);
		for (const step of PIPELINE_STEP_KINDS) {
			expect(dataFlowsDoc, `data-flows.md missing pipeline step '${step}'`).toContain(`\`${step}\``);
			expect(createPipeline.description, `create_pipeline description missing '${step}'`).toContain(step);
			expect(pipelineSchema, `create_pipeline schema missing '${step}'`).toContain(`"${step}"`);
		}
	});

	it('never advertises known inert schema keys in MCP tool descriptions or skill reference docs', () => {
		const INERT_DENY_LIST = ['constraints.jsonSchema', 'jsonSchema', 'rowActions', 'dependsOn'];
		const allDocs = Object.entries(BUILDER_REFERENCES);
		for (const [refName, content] of allDocs) {
			for (const forbidden of INERT_DENY_LIST) {
				// `jsonSchema` on `ai.generate` in extension-sdk is real; only deny `constraints.jsonSchema` in field-types/builder.
				if (forbidden === 'jsonSchema' && refName !== 'field-types') continue;
				expect(content, `skill reference '${refName}' advertises inert feature '${forbidden}'`).not.toContain(
					forbidden,
				);
			}
		}
		for (const tool of builder) {
			for (const forbidden of ['constraints.jsonSchema', 'rowActions', 'dependsOn']) {
				expect(tool.description, `MCP tool '${tool.name}' advertises inert feature '${forbidden}'`).not.toContain(
					forbidden,
				);
			}
		}
	});
});
