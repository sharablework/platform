import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateTypesFromLocalPackage, generateTypesFromOpenApi, runTypegen } from './typegen.ts';

describe('sharable typegen', () => {
	it('generates typed record, query, action, and function interfaces plus createAppClient from OpenAPI 3.1', () => {
		const result = generateTypesFromOpenApi({
			openapi: '3.1.0',
			info: { title: 'Acme CRM' },
			servers: [{ url: 'https://api.sharable.work/api/w/acme/apps/sales-crm/v1' }],
			paths: {
				'/deal': { get: {}, post: {} },
				'/_queries/pipeline_by_stage': { get: {} },
				'/_actions/send_quote': { post: {} },
				'/fn/sync_erp': { post: {} },
			},
			components: {
				schemas: {
					Deal: {
						type: 'object',
						required: ['id', 'version', 'title', 'stage'],
						properties: {
							id: { type: 'string' },
							version: { type: 'integer' },
							title: { type: 'string' },
							amount: { type: ['number', 'null'] },
							stage: { type: 'string', enum: ['lead', 'qualified', 'won'] },
						},
					},
					DealCreate: {
						type: 'object',
						required: ['title'],
						properties: {
							title: { type: 'string' },
							amount: { type: ['number', 'null'] },
							stage: { type: 'string', enum: ['lead', 'qualified', 'won'] },
						},
					},
					DealUpdate: {
						type: 'object',
						properties: {
							title: { type: 'string' },
							amount: { type: ['number', 'null'] },
							stage: { type: 'string', enum: ['lead', 'qualified', 'won'] },
						},
					},
					PipelineByStageQueryRow: {
						type: 'object',
						properties: {
							stage: { type: ['string', 'null'] },
							total: { type: ['number', 'null'] },
						},
					},
					SendQuoteActionInput: {
						type: 'object',
						required: ['recipient'],
						properties: {
							recipient: { type: 'string' },
							discount: { type: 'number' },
						},
					},
				},
			},
		});

		expect(result.recordTypes).toEqual(['deal']);
		expect(result.queries).toEqual(['pipeline_by_stage']);
		expect(result.actions).toEqual(['send_quote']);
		expect(result.functions).toEqual(['sync_erp']);
		expect(result.code).toContain('export interface Deal {');
		expect(result.code).toContain('stage: "lead" | "qualified" | "won";');
		expect(result.code).toContain('amount?: number | null;');
		expect(result.code).toContain('export interface PipelineByStageQueryRow {');
		expect(result.code).toContain('export interface SendQuoteActionInput {');
		expect(result.code).toContain('export interface SharableAppSchema {');
		expect(result.code).toContain('export function createAppClient(');
		expect(result.code).toContain('SHARABLE_WORKSPACE = "acme"');
		expect(result.code).toContain('SHARABLE_APP = "sales-crm"');
	});

	it('generates client types from a local sharable.yaml package folder and writes --out file', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'sharable-typegen-'));
		try {
			await mkdir(join(dir, 'tables'), { recursive: true });
			await mkdir(join(dir, 'record-types'), { recursive: true });
			await mkdir(join(dir, 'queries'), { recursive: true });
			await writeFile(
				join(dir, 'sharable.yaml'),
				`slug: acme-crm\nname: Acme CRM\napi:\n  enabled: true\n  oauthClientId: spa_abc123\n`,
			);
			await writeFile(
				join(dir, 'tables', 'customers.yaml'),
				[
					'name: customers',
					'fields:',
					'  - name: company',
					'    type: text',
					'    required: true',
					'  - name: arr',
					'    type: currency',
					'  - name: tier',
					'    type: select',
					'    options: [starter, pro, enterprise]',
				].join('\n'),
			);
			await writeFile(join(dir, 'record-types', 'customers.yaml'), 'name: customers\ntable: customers\n');
			await writeFile(join(dir, 'queries', 'arr_by_tier.yaml'), 'name: arr_by_tier\n');

			const generated = await generateTypesFromLocalPackage(dir, { workspace: 'acme' });
			expect(generated.recordTypes).toEqual(['customers']);
			expect(generated.queries).toEqual(['arr_by_tier']);
			expect(generated.code).toContain('export interface Customers {');
			expect(generated.code).toContain('SHARABLE_OAUTH_CLIENT_ID = "spa_abc123"');

			const outPath = join(dir, 'src', 'sharable.types.ts');
			const written = await runTypegen({ dir, out: outPath, workspace: 'acme' });
			expect(written.outPath).toBe(outPath);
			const disk = await readFile(outPath, 'utf8');
			expect(disk).toContain('createAppClient');
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
