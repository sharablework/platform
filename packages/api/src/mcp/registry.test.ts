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
		const studioOnly = new Set(['run_function', 'upsert_connector', 'test_connector']);
		expect(
			builder.every(
				(t) =>
					!t.servers.includes('app') &&
					(studioOnly.has(t.name)
						? t.servers.includes('studio') && !t.servers.includes('builder')
						: t.servers.includes('builder')),
			),
		).toBe(true);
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

	it('marks read-only, destructive, and open-world tools accurately', () => {
		const ro = builder.filter((t) => t.readOnly).map((t) => t.name);
		expect(ro).toEqual(
			expect.arrayContaining([
				'get_profile',
				'get_workspace',
				'get_app',
				'validate_app',
				'preview_asset_change',
				'plan_upgrade',
				'explain_app',
			]),
		);
		expect(ro).not.toContain('publish');
		const destructive = builder.filter((t) => t.destructive).map((t) => t.name);
		expect(destructive).toEqual(
			expect.arrayContaining([
				'delete_app',
				'delete_group',
				'clear_sample_rows',
				'share_table',
				'stop_sharing_table',
				'deprecate_asset',
				'rollback',
				'publish',
				'publish_asset',
				'share_app',
				'set_audience',
				'set_classification',
				'set_theme',
				'install_table',
				'check_table',
				'run_stream',
				'upsert_group',
				'upsert_connector',
				'upsert_function',
				'upsert_component',
				'write_files',
				'upsert_fields',
				'rebind_record_type',
				'run_function',
				'decline_change_request',
			]),
		);
		const openWorld = builder.filter((t) => t.openWorld).map((t) => t.name);
		expect(openWorld).toEqual(
			expect.arrayContaining([
				'connect',
				'upsert_connector',
				'upsert_function',
				'test_connector',
				'browse_catalog',
				'install_table',
				'check_table',
				'run_stream',
				'promote_app',
				'publish',
				'rollback',
				'run_function',
				'share_app',
				'analyze_supabase_migration',
				'migrate_supabase_app',
			]),
		);
		expect(app.find((t) => t.name === 'share')).toMatchObject({ destructive: true, openWorld: true });
		// Every upsert_*, set_*, and delete_* builder tool can overwrite or remove state and must declare destructive: true.
		for (const t of builder) {
			if (/^(upsert_|set_|delete_)/.test(t.name)) {
				expect(t.destructive, t.name).toBe(true);
			}
		}
		const names = builder.map((t) => t.name);
		expect(names).not.toContain('list_templates');
		expect(names).not.toContain('use_template');
	});

	it('meets OpenAI plugin requirements (profile tool, no credential inputs, provider-neutral descriptions)', () => {
		const profile = builder.find((t) => t.name === 'get_profile');
		expect(profile).toBeDefined();
		expect(profile?.readOnly).toBe(true);
		expect(profile?.destructive).toBeFalsy();
		expect(profile?.openWorld).toBeFalsy();
		expect(profile?.meta).toMatchObject({ 'openai/profile': true });
		expect(Object.keys(profile?.input ?? {})).toEqual([]);
		expect(Object.keys(profile?.output ?? {})).toEqual(expect.arrayContaining(['id', 'name', 'email', 'nickname']));

		const forbiddenInputs = new Set(['serviceRoleKey', 'apiKey', 'password', 'clientSecret', 'secretKey']);
		for (const t of [...builder, ...app]) {
			for (const key of Object.keys(t.input)) {
				expect(forbiddenInputs.has(key), `${t.name}.${key}`).toBe(false);
			}
			expect(t.description, t.name).not.toMatch(/\bClaude\b/i);
		}
	});
});
