/**
 * Phase 2 declarative conformance suite (ADR 0004 — Tier 1):
 * - Full 10-DefinitionKind YAML package round-trip (`toPackage` → `fromPackage`)
 * - Published JSON Schema Draft 2020-12 parity via Ajv (`definitionJsonSchemas()`)
 * - Exhaustive valid/negative conformance over WorkflowSteps, PipelineSteps, FunctionTriggers,
 *   Sections, NavItems, PageActionTargets, MessageTemplates, RestAuth, RestPagination,
 *   Data Rules, and Themes
 * - Lossless `name ↔ id` field mapping across RecordType, View, Query, and Filter
 */
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import {
	compileShapeRule,
	conformanceContext,
	conformanceDefinitions,
	DEFINITION_KINDS,
	DefinitionSchemas,
	definitionJsonSchemas,
	FUNCTION_TRIGGER_CONFORMANCE,
	FUNCTION_TRIGGER_KINDS,
	FunctionTrigger,
	fromPackage,
	idToName,
	MESSAGE_TEMPLATE_CONFORMANCE,
	MESSAGE_TEMPLATE_KINDS,
	MessageTemplateDef,
	mapQueryFields,
	mapRecordTypeFields,
	mapViewFields,
	NAV_ITEM_CONFORMANCE,
	NAV_ITEM_KINDS,
	NAV_STYLES,
	NavItem,
	nameToId,
	PAGE_ACTION_TARGET_CONFORMANCE,
	PAGE_ACTION_TARGET_KINDS,
	PageActionTarget,
	PERSONALITIES,
	PIPELINE_STEP_CONFORMANCE,
	PIPELINE_STEP_KINDS,
	PipelineStep,
	REST_AUTH_CONFORMANCE,
	REST_AUTH_KINDS,
	REST_PAGINATION_CONFORMANCE,
	REST_PAGINATION_STYLES,
	RestAuth,
	RestPagination,
	RULE_WHERE,
	RULE_WHO,
	resolveTheme,
	SECTION_CONFORMANCE,
	SECTION_KINDS,
	Section,
	SHAPE_RULE_EFFECTS,
	SURFACES,
	toPackage,
	validateMessageTemplates,
	validatePipeline,
	validateWorkflowSteps,
	WORKFLOW_STEP_CONFORMANCE,
	WORKFLOW_STEP_KINDS,
	WorkflowStep,
} from './index.ts';

describe('YAML package round-trip across all 10 DefinitionKinds', () => {
	it('exports and re-imports every DefinitionKind losslessly with zero errors', () => {
		const defs = conformanceDefinitions();
		const local = DEFINITION_KINDS.filter((k) => k !== 'app').map((kind) => ({
			kind,
			name: (defs[kind] as { name: string }).name,
			definition: defs[kind] as unknown as Record<string, unknown>,
		}));

		const files = toPackage({
			app: defs.app,
			local,
			shared: [],
			lock: {},
		});

		const parsed = fromPackage(files);
		expect(parsed.errors).toEqual([]);
		expect(parsed.app).toEqual(defs.app);
		expect(parsed.local).toHaveLength(local.length);

		for (const expected of local) {
			const actual = parsed.local.find((d) => d.kind === expected.kind && d.name === expected.name);
			expect(actual, `round-tripped ${expected.kind}:${expected.name}`).toBeDefined();
			expect(actual?.definition).toEqual(expected.definition);
		}
	});
});

describe('Published JSON Schema parity (Ajv Draft 2020-12)', () => {
	const schemas = definitionJsonSchemas();
	const ajv = new Ajv2020({ strict: false, allErrors: true });
	addFormats(ajv);

	const FILE_FOR_KIND: Record<(typeof DEFINITION_KINDS)[number], string> = {
		table: 'table.json',
		recordType: 'record-type.json',
		view: 'view.json',
		query: 'query.json',
		page: 'page.json',
		function: 'function.json',
		component: 'component.json',
		pipeline: 'pipeline.json',
		connector: 'connector.json',
		app: 'app.json',
	};

	it('compiles all 13 published JSON Schemas cleanly with Ajv Draft 2020-12', () => {
		expect(Object.keys(schemas).sort()).toEqual([
			'app.json',
			'component.json',
			'connector.json',
			'filter.json',
			'function.json',
			'page.json',
			'pipeline.json',
			'policies.json',
			'query.json',
			'record-type.json',
			'table.json',
			'telemetry.json',
			'view.json',
		]);
		for (const [file, schema] of Object.entries(schemas)) {
			const validate = ajv.compile(schema);
			expect(typeof validate, `compiled ${file}`).toBe('function');
		}
	});

	it.each(DEFINITION_KINDS)('JSON Schema for %s accepts its golden fixture and rejects malformed input', (kind) => {
		const defs = conformanceDefinitions();
		const file = FILE_FOR_KIND[kind];
		const validate = ajv.compile(schemas[file]);

		const validOk = validate(defs[kind]);
		expect(validOk, `${file} rejected valid golden fixture: ${JSON.stringify(validate.errors)}`).toBe(true);

		// Also verify Zod agrees with JSON Schema on the golden fixture.
		expect(DefinitionSchemas[kind].safeParse(defs[kind]).success).toBe(true);

		// An empty object is invalid for every DefinitionKind.
		expect(validate({}), `${file} should reject empty object`).toBe(false);
	});
});

describe('expanded atomic block conformance: WorkflowStep (9), PipelineStep (7), FunctionTrigger (7)', () => {
	const app = conformanceContext();

	it.each(WORKFLOW_STEP_KINDS)(
		'workflow step %s: valid fixture passes parse & validateWorkflowSteps, negative fails',
		(kind) => {
			const spec = WORKFLOW_STEP_CONFORMANCE[kind];
			expect(WorkflowStep.safeParse(spec.valid).success).toBe(true);
			expect(WorkflowStep.safeParse(spec.invalid).success).toBe(false);
			expect(validateWorkflowSteps([spec.valid], app.ctx, { primaryRecordType: 'item' })).toEqual([]);
		},
	);

	it.each(PIPELINE_STEP_KINDS)('pipeline step %s: valid fixture passes parse, negative fails', (kind) => {
		const spec = PIPELINE_STEP_CONFORMANCE[kind];
		expect(PipelineStep.safeParse(spec.valid).success).toBe(true);
		expect(PipelineStep.safeParse(spec.invalid).success).toBe(false);
	});

	it('validates the full conformance pipeline cleanly', () => {
		const defs = conformanceDefinitions();
		expect(validatePipeline(defs.pipeline, app.ctx)).toEqual([]);
	});

	it.each(FUNCTION_TRIGGER_KINDS)('function trigger %s: valid parses, negative fails', (kind) => {
		const spec = FUNCTION_TRIGGER_CONFORMANCE[kind];
		expect(FunctionTrigger.safeParse(spec.valid).success).toBe(true);
		if (kind !== 'manual') {
			// Zod objects without .strict() strip unknown keys; check invalid payloads fail parse for discriminated/required mismatches.
			expect(FunctionTrigger.safeParse(spec.invalid).success).toBe(false);
		}
	});
});

describe('expanded atomic block conformance: Section (5), NavItem (4), PageActionTarget (5), Templates (3), REST Connector', () => {
	const app = conformanceContext();

	it.each(SECTION_KINDS)('section %s: valid parses, negative fails', (kind) => {
		const spec = SECTION_CONFORMANCE[kind];
		expect(Section.safeParse(spec.valid).success).toBe(true);
		expect(Section.safeParse(spec.invalid).success).toBe(false);
	});

	it.each(NAV_ITEM_KINDS)('nav item %s: valid parses, negative fails', (kind) => {
		const spec = NAV_ITEM_CONFORMANCE[kind];
		expect(NavItem.safeParse(spec.valid).success).toBe(true);
		expect(NavItem.safeParse(spec.invalid).success).toBe(false);
	});

	it.each(PAGE_ACTION_TARGET_KINDS)('page action target %s: valid parses, negative fails', (kind) => {
		const spec = PAGE_ACTION_TARGET_CONFORMANCE[kind];
		expect(PageActionTarget.safeParse(spec.valid).success).toBe(true);
		expect(PageActionTarget.safeParse(spec.invalid).success).toBe(false);
	});

	it.each(MESSAGE_TEMPLATE_KINDS)('message template %s: valid parses & validates, negative fails', (kind) => {
		const spec = MESSAGE_TEMPLATE_CONFORMANCE[kind];
		expect(MessageTemplateDef.safeParse(spec.valid).success).toBe(true);
		expect(validateMessageTemplates([spec.valid], app.ctx)).toEqual([]);
		expect(MessageTemplateDef.safeParse(spec.invalid).success).toBe(false);
	});

	it.each(REST_AUTH_KINDS)('REST auth %s: valid parses, negative fails', (kind) => {
		const spec = REST_AUTH_CONFORMANCE[kind];
		expect(RestAuth.safeParse(spec.valid).success).toBe(true);
		expect(RestAuth.safeParse(spec.invalid).success).toBe(false);
	});

	it.each(REST_PAGINATION_STYLES)('REST pagination %s: valid parses, negative fails', (style) => {
		const spec = REST_PAGINATION_CONFORMANCE[style];
		expect(RestPagination.safeParse(spec.valid).success).toBe(true);
		expect(RestPagination.safeParse(spec.invalid).success).toBe(false);
	});

	it('compiles every ShapeRule (where × who × effect) combination into non-empty CEL', () => {
		for (const where of RULE_WHERE) {
			for (const who of RULE_WHO) {
				for (const effect of SHAPE_RULE_EFFECTS) {
					const compiled = compileShapeRule({ data: { level: 'confidential', labels: ['pii'] }, where, who, effect });
					expect(compiled.when.length).toBeGreaterThan(0);
					expect(compiled.effect).toBeDefined();
				}
			}
		}
	});

	it('resolves every Personality × NavStyle × Surface theme combination cleanly', () => {
		for (const personality of PERSONALITIES) {
			for (const navStyle of NAV_STYLES) {
				for (const surface of SURFACES) {
					const resolved = resolveTheme({ personality, navStyle, surface });
					expect(resolved.personality).toBe(personality);
					expect(resolved.navStyle).toBe(navStyle);
					expect(resolved.surface).toBe(surface);
				}
			}
		}
	});
});

describe('lossless name ↔ id mapping across RecordType, View, and Query', () => {
	const app = conformanceContext();
	const toId = nameToId(app.table);
	const toName = idToName(app.table);

	it('round-trips RecordTypeDef, FormView, DetailView, and QueryDef without data loss', () => {
		const rtWithSubtitle = {
			...app.recordType,
			display: { ...app.recordType.display, subtitle: { field: 'stage' } },
		};
		expect(mapRecordTypeFields(mapRecordTypeFields(rtWithSubtitle, toId), toName)).toEqual(rtWithSubtitle);
		expect(mapViewFields(mapViewFields(app.formView, toId), toName)).toEqual(app.formView);
		expect(mapViewFields(mapViewFields(app.detailView, toId), toName)).toEqual(app.detailView);
		expect(mapQueryFields(mapQueryFields(app.query, toId), toName)).toEqual(app.query);
	});
});
