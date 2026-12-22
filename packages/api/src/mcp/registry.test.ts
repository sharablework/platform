import type { AppRuntime, Core } from '@sharablework/core';
import { describe, expect, it } from 'vitest';
import { appTools } from './app.ts';
import { builderTools } from './builder.ts';

const core = {} as Core;
const runtime = {
	app: { name: 'X', navigation: [] },
	recordTypes: {},
	views: {},
	pages: {},
	members: [],
} as unknown as AppRuntime;

describe('MCP tool registry', () => {
	const builder = builderTools(core);
	const app = appTools(core, 'x', runtime);

	it('has unique names, a description and an input schema for every tool', () => {
		// Names are unique per server; explain_app is on both (§10.2, §10.5).
		for (const server of [builder, app]) expect(new Set(server.map((t) => t.name)).size).toBe(server.length);
		const all = [...builder, ...app];
		for (const t of all) {
			expect(t.description.length, t.name).toBeGreaterThan(20);
			expect(t.name, t.name).toMatch(/^[a-z][a-z_]*$/);
			expect(typeof t.input).toBe('object');
		}
	});

	it('puts each tool on the right server', () => {
		expect(builder.every((t) => t.servers.includes('builder') && !t.servers.includes('app'))).toBe(true);
		expect(app.every((t) => t.servers.includes('app') && !t.servers.includes('builder'))).toBe(true);
		expect(app.map((t) => t.name)).toEqual([
			'describe_app',
			'list_records',
			'search_records',
			'get_record',
			'show_view',
			'run_query',
			'show_page',
			'explain_app',
			'create_record',
			'update_record',
			'delete_record',
			'share',
			'confirm_proposal',
			'dismiss_proposal',
		]);
	});

	it('keeps the proposal tools for widgets only, never the model (§10.4)', () => {
		const widgetOnly = app.filter((t) => (t.meta?.ui as { visibility?: string[] })?.visibility?.join() === 'app');
		expect(widgetOnly.map((t) => t.name)).toEqual(['confirm_proposal', 'dismiss_proposal']);
		for (const t of widgetOnly) expect(Object.keys(t.input)).toContain('token');
	});

	it('marks read-only and destructive tools', () => {
		const ro = builder.filter((t) => t.readOnly).map((t) => t.name);
		expect(ro).toEqual(
			expect.arrayContaining([
				'get_workspace',
				'get_app',
				'validate_app',
				'preview_asset_change',
				'plan_upgrade',
				'explain_app',
			]),
		);
		expect(ro).not.toContain('publish');
		const names = builder.map((t) => t.name);
		expect(names).not.toContain('list_templates');
		expect(names).not.toContain('use_template');
	});
});
