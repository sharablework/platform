/**
 * The contract test kit (§4.5, §4.8): every connector passes the same suite, against a sandbox account or a recorded
 * fake, before it ships. A connector that passes works with the catalog wizard, live tables, summaries and MCP.
 */
import {
	ApiName,
	type FieldDef,
	FieldType,
	newId,
	RESERVED_FIELD_NAMES,
	suggestClassification,
	type TableDef,
	toApiName,
	validateTable,
} from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { type CallContext, CONTRACT_VERSION, type Connector, ConnectorError, pages } from './index.ts';

export interface ContractSetup {
	connector: Connector;
	/** A call context with a working credential (and a fake `fetch`, for a recorded vendor). */
	context: () => CallContext | Promise<CallContext>;
	/** An object with at least three records to read. */
	object: string;
	/** A native field on that object that can be filtered with `eq`, and a value some records have. */
	filterField?: { name: string; value: unknown };
}

export function runContractSuite(setup: ContractSetup): void {
	const c = setup.connector;
	describe(`${c.manifest.name} connector contract`, () => {
		it('has a valid manifest', () => {
			expect(c.manifest.name).toMatch(/^[a-z][a-z0-9-]*$/);
			expect(c.manifest.contractVersion).toBe(CONTRACT_VERSION);
			expect(c.manifest.capabilities.catalog).toBe(true);
			if (c.manifest.capabilities.query) expect(c.records.query).toBeTypeOf('function');
			if (c.manifest.capabilities.aggregate) expect(c.records.aggregate).toBeTypeOf('function');
			if (c.manifest.auth.kind === 'oauth2') expect(c.auth).toBeDefined();
			if (c.manifest.brand?.iconUrl) {
				expect(c.manifest.brand.iconUrl).toMatch(/^(https:\/\/|data:image\/)/);
			}
			if (c.manifest.connectOptions?.length) {
				const fieldNames = new Set<string>();
				for (const field of c.manifest.connectOptions) {
					expect(field.name).toMatch(/^[a-z][a-zA-Z0-9_]*$/);
					expect(fieldNames.has(field.name), `duplicate connectOption ${field.name}`).toBe(false);
					fieldNames.add(field.name);
					if (field.kind === 'select') {
						expect(field.options.length, `${field.name} options`).toBeGreaterThan(0);
					}
				}
				for (const field of c.manifest.connectOptions) {
					if (field.kind === 'domain' && field.when) {
						for (const rule of field.when) {
							expect(fieldNames.has(rule.field), `${field.name}.when references unknown ${rule.field}`).toBe(true);
						}
					}
				}
				if (c.manifest.auth.kind === 'oauth2') {
					expect(Boolean(c.auth?.resolveOptions || c.auth?.site)).toBe(true);
				} else if (c.manifest.auth.kind === 'apiKey') {
					expect(Boolean(c.resolveKeyOptions || c.keySite)).toBe(true);
				}
			}
		});

		it('lists objects, then describes one in the uniform model', async () => {
			const ctx = await setup.context();
			const list = await c.catalog(ctx, {});
			expect(list.objects.map((o) => o.name)).toContain(setup.object);
			const [obj] = (await c.catalog(ctx, { object: setup.object })).objects;
			expect(obj?.fields?.length).toBeGreaterThan(0);
			const names = new Set<string>();
			for (const f of obj?.fields ?? []) {
				expect(ApiName.safeParse(f.name).success, `field name ${f.name}`).toBe(true);
				expect(RESERVED_FIELD_NAMES.includes(f.name), `reserved field name ${f.name}`).toBe(false);
				expect(FieldType.safeParse(f.type).success, `${f.name} type ${f.type}`).toBe(true);
				expect(f.source.nativeName, f.name).toBeTruthy();
				expect(names.has(f.name), `duplicate ${f.name}`).toBe(false);
				names.add(f.name);
				if (f.type === 'select' || f.type === 'multiSelect')
					expect(Boolean(f.options?.length || f.constraints?.allowCustom), `${f.name} options`).toBe(true);
				if (f.type === 'reference') expect(f.reference?.targets.length, `${f.name} targets`).toBeGreaterThan(0);
			}
			// Every described object must pass Sharable's table validator once unlinked references degrade to text.
			const table: TableDef = {
				id: newId('tbl'),
				name: toApiName(obj.label || obj.name),
				label: obj.label,
				pluralLabel: obj.pluralLabel ?? `${obj.label}s`,
				storage: 'live',
				connection: { connection: c.manifest.name, object: obj.name },
				capabilities: obj.capabilities,
				fields: (obj.fields ?? []).map((f): FieldDef => {
					const base = {
						...f,
						id: newId('fld'),
						classification: f.classification ?? suggestClassification(f.name, f.type),
					};
					if (base.type !== 'reference') return base as FieldDef;
					const { reference: _r, ...rest } = base;
					return { ...rest, type: 'text' } as FieldDef;
				}),
			};
			expect(validateTable(table), 'catalog object must pass validateTable').toEqual([]);
		});

		it.runIf(c.manifest.capabilities.query)('reads in pages, and every record has an id', async () => {
			const ctx = await setup.context();
			const fields = await nativeFields(c, ctx, setup.object);
			const seen = new Set<string>();
			let calls = 0;
			for await (const items of pages((cursor) =>
				// biome-ignore lint/style/noNonNullAssertion: checked by runIf
				c.records.query!(ctx, { object: setup.object, fields, pageSize: 2, cursor }),
			)) {
				calls++;
				expect(items.length).toBeLessThanOrEqual(2);
				for (const r of items) {
					expect(r.id).toBeTruthy();
					expect(seen.has(r.id), `record ${r.id} came twice`).toBe(false);
					seen.add(r.id);
				}
				if (calls > 50) break;
			}
			expect(seen.size).toBeGreaterThanOrEqual(3);
			expect(calls).toBeGreaterThanOrEqual(2);
		});

		it.runIf(c.manifest.capabilities.query)('refuses a filter on a field it does not have', async () => {
			const ctx = await setup.context();
			const fields = await nativeFields(c, ctx, setup.object);
			const run = () =>
				// biome-ignore lint/style/noNonNullAssertion: checked by runIf
				c.records.query!(ctx, {
					object: setup.object,
					fields,
					pageSize: 5,
					filter: { field: 'NoSuchField__zz', op: 'eq', value: 'x' },
				});
			await expect(run()).rejects.toBeInstanceOf(ConnectorError);
		});

		it.runIf(c.manifest.capabilities.query && Boolean(setup.filterField))('filters what it reads', async () => {
			const ctx = await setup.context();
			const fields = await nativeFields(c, ctx, setup.object);
			const ff = setup.filterField as { name: string; value: unknown };
			// biome-ignore lint/style/noNonNullAssertion: checked by runIf
			const page = await c.records.query!(ctx, {
				object: setup.object,
				fields,
				pageSize: 50,
				filter: { field: ff.name, op: 'eq', value: ff.value as string },
			});
			expect(page.items.length).toBeGreaterThan(0);
			for (const r of page.items) {
				const v = r.values[ff.name];
				expect(v && typeof v === 'object' && 'id' in v ? (v as { id: unknown }).id : v).toEqual(ff.value);
			}
		});

		it.runIf(c.manifest.capabilities.changes === 'cursor')(
			'syncs: a full read in pages, then nothing new from the last cursor',
			async () => {
				const ctx = await setup.context();
				const fields = await nativeFields(c, ctx, setup.object);
				const changes = c.records.changes as NonNullable<typeof c.records.changes>;
				const seen = new Set<string>();
				let cursor: string | undefined;
				for (let i = 0; i < 1000; i++) {
					const page = await changes(ctx, { object: setup.object, fields, pageSize: 2, cursor });
					expect(page.items.length).toBeLessThanOrEqual(2);
					expect(page.expired).toBeFalsy();
					for (const r of page.items) {
						expect(seen.has(r.id), `${r.id} twice in one full read`).toBe(false);
						seen.add(r.id);
					}
					cursor = page.cursor;
					if (!page.hasMore) break;
				}
				expect(seen.size).toBeGreaterThanOrEqual(3);
				const again = await changes(ctx, { object: setup.object, fields, pageSize: 2, cursor });
				expect(again.items).toEqual([]);
				expect(again.hasMore).toBe(false);
			},
		);

		it.runIf(c.manifest.capabilities.aggregate)('counts without groups, and with one', async () => {
			const ctx = await setup.context();
			// biome-ignore lint/style/noNonNullAssertion: checked by runIf
			const all = await c.records.aggregate!(ctx, {
				object: setup.object,
				groupBy: [],
				measures: [{ name: 'n', fn: 'count' }],
			});
			expect(all).toHaveLength(1);
			expect(typeof all[0].n).toBe('number');
			if (setup.filterField) {
				// biome-ignore lint/style/noNonNullAssertion: checked by runIf
				const grouped = await c.records.aggregate!(ctx, {
					object: setup.object,
					groupBy: [{ field: setup.filterField.name }],
					measures: [{ name: 'n', fn: 'count' }],
				});
				const total = grouped.reduce((s, r) => s + Number(r.n), 0);
				expect(total).toBe(all[0].n);
			}
		});
	});
}

async function nativeFields(c: Connector, ctx: CallContext, object: string): Promise<string[]> {
	const [obj] = (await c.catalog(ctx, { object })).objects;
	return (obj?.fields ?? []).map((f) => f.source.nativeName);
}
