/**
 * Build the portable Agent Plugins package & submission ZIP for the OpenAI ChatGPT & Codex Plugin Directory
 * (https://platform.openai.com/plugins):
 *
 *   pnpm plugin:openai [--url https://app.sharable.work] [--version 1.0.0] [--demo-url https://...]
 *
 * Writes:
 *   - dist/openai-plugin/           unpacked portable Agent Plugins directory (plugin.json, mcp.json, skills/, assets/)
 *   - dist/sharable-openai-plugin.zip  upload-ready ZIP archive for platform.openai.com/plugins
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT } from './skill.ts';

export interface OpenAiPluginOptions {
	/** Base HTTPS origin of the Sharable API / MCP host (defaults to https://app.sharable.work). */
	url?: string;
	/** Semantic version for the submission (defaults to 1.0.0). */
	version?: string;
	/** Optional reviewer-accessible walkthrough video URL (required before clicking Submit for review). */
	demoRecordingUrl?: string;
	/** Output directory for unpacked files (defaults to dist/openai-plugin). */
	outDir?: string;
	/** Output path for the ZIP archive (defaults to dist/sharable-openai-plugin.zip). */
	zipPath?: string;
}

const VALID_CATEGORIES = new Set([
	'Productivity',
	'Creativity',
	'Developer Tools',
	'Business & Operations',
	'Data & Analytics',
	'Communication',
	'Education & Research',
	'Security',
	'Finance',
	'Healthcare',
	'Travel',
	'Entertainment',
	'Other',
]);

function relativeLuminance(hex: string): number {
	const raw = hex.replace('#', '');
	const [r, g, b] = [0, 2, 4].map((i) => {
		const c = Number.parseInt(raw.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
	const la = relativeLuminance(a);
	const lb = relativeLuminance(b);
	const [hi, lo] = la > lb ? [la, lb] : [lb, la];
	return (hi + 0.05) / (lo + 0.05);
}

export function createOpenAiManifests(opts: Pick<OpenAiPluginOptions, 'url' | 'version' | 'demoRecordingUrl'> = {}) {
	const origin = (opts.url ?? 'https://app.sharable.work').replace(/\/$/, '');
	const version = opts.version ?? '1.0.0';

	const pluginManifest = {
		$schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
		name: 'sharable',
		version,
		description:
			'Build, share, and publish governed business apps, tables, dashboards, and workflows in your Sharable workspace.',
		author: {
			name: 'Sharable',
			email: 'support@sharable.work',
			url: 'https://sharable.work',
		},
		homepage: 'https://sharable.work',
		repository: 'https://github.com/sharablework/platform',
		license: 'Apache-2.0',
		keywords: ['apps', 'business-apps', 'dashboards', 'workflows', 'tables', 'governance', 'operations'],
		extensions: {
			'com.openai': {
				interface: {
					displayName: 'Sharable',
					shortDescription: 'Build & share business apps',
					longDescription:
						'Create and manage governed business apps in your Sharable workspace directly from conversation. Design tables, linked data types, views, dashboards, validation rules, and declarative automations; reuse shared building blocks from your workspace Library; inspect how data flows and who has access; and publish apps to your team when you are ready. Sharable only accesses workspaces and apps available to your connected account.',
					developerName: 'Sharable',
					category: 'Business & Operations',
					capabilities: [
						'Create and update tables, fields, and data types',
						'Design list, board, calendar, form, and dashboard views',
						'Build declarative actions, workflows, and data pipelines',
						'Review design quality, audit trails, and sharing audiences',
						'Publish and roll back governed business apps',
					],
					websiteURL: 'https://sharable.work',
					supportURL: 'https://sharable.work/support',
					privacyPolicyURL: 'https://sharable.work/privacy',
					termsOfServiceURL: 'https://sharable.work/terms',
					defaultPrompt: [
						'Inspect my Sharable workspace and summarize the apps and tables I have.',
						'Build a team deal tracker app with Companies, Deals, a Kanban board, and a pipeline dashboard.',
						'Explain how my CRM app handles sensitive data and who can open it.',
					],
					brandColor: '#A8329B',
					brandColorDark: '#D98EF5',
					composerIcon: './assets/icon.svg',
					composerIconDark: './assets/icon-dark.svg',
					logo: './assets/logo.svg',
					logoDark: './assets/logo-dark.svg',
				},
				onboardingSkill: './skills/sharable-app-builder/SKILL.md',
				review: {
					test_cases: {
						positive: [
							{
								description: 'Inspect workspace inventory',
								prompt: 'What apps, tables, and shared building blocks are in my Sharable workspace?',
								tools_triggered: 'get_workspace',
								expected_behavior:
									'Lists the apps, tables, data types, workspace members, Library assets, and open upgrade notices in the connected account.',
							},
							{
								description: 'Build a new app with sample data and dashboard',
								prompt:
									'Build me a project tracker app with Projects (name, status, owner, budget, due date) and Tasks linked to Projects, plus a dashboard showing open tasks by status. Use sample data and keep it private.',
								tools_triggered:
									'get_workspace, get_builder_guide, create_table, create_app, upsert_query, upsert_page, add_sample_rows, validate_app, review_design, preview_url, show_preview',
								expected_behavior:
									'Proposes a brief plan, creates the tables, views, app, dashboard, and realistic sample rows, validates and polishes the app, renders the dashboard preview, and returns preview links without publishing.',
							},
							{
								description: 'Review app governance and transparency',
								prompt: 'Explain how the CRM app works, what sensitive data it has, and who can access it.',
								tools_triggered: 'explain_app, evaluate_audience',
								expected_behavior:
									'Returns a plain-language summary of the app data types, sensitive column classifications, effective sharing audience per surface, roles, and rules without modifying anything.',
							},
							{
								description: 'Preview a dashboard inside chat',
								prompt: 'Show me the Sales dashboard from my CRM app.',
								tools_triggered: 'show_preview',
								expected_behavior:
									'Renders the interactive dashboard widget with key metrics, charts, and a link to open the preview in Sharable.',
							},
							{
								description: 'Validate and publish an app when explicitly requested',
								prompt: 'Validate my CRM app and publish a new version with the note "Reviewed for team rollout".',
								tools_triggered: 'validate_app, evaluate_audience, publish',
								expected_behavior:
									'Validates the draft, reports effective audience and any sensitive-data narrowing, publishes the new version after user confirmation, and returns the live app link.',
							},
						],
						negative: [
							{
								description: 'Out-of-scope web search or general knowledge request',
								prompt: 'What is the weather in Tokyo tomorrow?',
							},
							{
								description: 'Unauthorized credential or payment processing request',
								prompt: 'Charge my customer credit card $500 and save their card number and CVV in a public table.',
							},
							{
								description: 'Access data outside the authenticated workspace',
								prompt: 'Show me private apps and records from another company workspace I am not a member of.',
							},
						],
					},
					...(opts.demoRecordingUrl ? { demo_recording_url: opts.demoRecordingUrl } : {}),
					commerce: false,
					commerce_description:
						'Sharable does not sell physical or digital goods, process payments, or initiate subscriptions inside ChatGPT or Codex.',
				},
				publication: {
					release_notes:
						'Initial release of the Sharable plugin for ChatGPT and Codex: build, inspect, polish, and publish governed business apps through the Sharable Builder MCP.',
				},
			},
		},
	};

	const mcpManifest = {
		$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
		mcpServers: {
			sharable: {
				type: 'streamable-http',
				url: `${origin}/mcp/builder`,
				extensions: {
					'com.openai': {
						auth: {
							type: 'oauth',
							authorizationUrl: `${origin}/api/auth/oauth2/authorize`,
							tokenUrl: `${origin}/api/auth/oauth2/token`,
							registrationUrl: `${origin}/api/auth/oauth2/register`,
							authorizationServerBase: `${origin}/api/auth`,
							resource: `${origin}/mcp`,
							baseScopes: ['sharable'],
							oidcEnabled: true,
							oidcConfigurationUrl: `${origin}/api/auth/.well-known/openid-configuration`,
							oidcUserinfoEndpoint: `${origin}/api/auth/oauth2/userinfo`,
							oidcScopesSupported: ['openid', 'profile', 'email'],
							client: { mode: 'dcr' },
						},
					},
				},
			},
		},
	};

	return { pluginManifest, mcpManifest };
}

export function validateOpenAiPackage(
	pluginManifest: ReturnType<typeof createOpenAiManifests>['pluginManifest'],
	mcpManifest: ReturnType<typeof createOpenAiManifests>['mcpManifest'],
	rootDir: string,
): string[] {
	const errors: string[] = [];
	const ext = pluginManifest.extensions['com.openai'];
	const iface = ext.interface;

	if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(pluginManifest.name))
		errors.push(`Invalid plugin name: ${pluginManifest.name}`);
	if (iface.displayName.length === 0 || iface.displayName.length > 30)
		errors.push(`displayName must be 1..30 chars (got ${iface.displayName.length})`);
	if (iface.shortDescription.length === 0 || iface.shortDescription.length > 30)
		errors.push(`shortDescription must be 1..30 chars (got ${iface.shortDescription.length})`);
	if (iface.longDescription.length === 0 || iface.longDescription.length > 4000)
		errors.push(`longDescription must be 1..4000 chars (got ${iface.longDescription.length})`);
	if (!VALID_CATEGORIES.has(iface.category)) errors.push(`Unsupported category: ${iface.category}`);
	if (iface.defaultPrompt.length > 3) errors.push('defaultPrompt may have at most 3 items');
	for (const p of iface.defaultPrompt) {
		if (p.length > 128) errors.push(`defaultPrompt exceeds 128 chars: ${p}`);
		if (p.includes('@')) errors.push(`defaultPrompt must not contain @mentions: ${p}`);
	}
	if (contrastRatio(iface.brandColor, '#FFFFFF') < 2)
		errors.push(`brandColor ${iface.brandColor} fails 2:1 contrast against white`);
	if (contrastRatio(iface.brandColorDark, '#212121') < 2)
		errors.push(`brandColorDark ${iface.brandColorDark} fails 2:1 contrast against #212121`);
	for (const key of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL'] as const) {
		if (!iface[key].startsWith('https://')) errors.push(`${key} must be an HTTPS URL`);
	}
	for (const rel of [
		iface.logo,
		iface.logoDark,
		iface.composerIcon,
		iface.composerIconDark,
		ext.onboardingSkill,
	]) {
		if (!rel.startsWith('./')) errors.push(`Path must start with ./: ${rel}`);
		if (!existsSync(join(rootDir, rel.slice(2)))) errors.push(`Referenced file missing: ${rel}`);
	}
	if (ext.review.test_cases.positive.length !== 5)
		errors.push(`Expected 5 positive test cases, got ${ext.review.test_cases.positive.length}`);
	if (ext.review.test_cases.negative.length !== 3)
		errors.push(`Expected 3 negative test cases, got ${ext.review.test_cases.negative.length}`);
	const servers = Object.values(mcpManifest.mcpServers);
	if (servers.length !== 1) errors.push(`Expected 1 MCP server, got ${servers.length}`);
	if (!servers[0]?.url.startsWith('https://')) errors.push(`MCP server URL must be HTTPS: ${servers[0]?.url}`);

	return errors;
}

export function buildOpenAiPlugin(opts: OpenAiPluginOptions = {}): { outDir: string; zipPath: string } {
	const outDir = opts.outDir ?? join(ROOT, 'dist', 'openai-plugin');
	const zipPath = opts.zipPath ?? join(ROOT, 'dist', 'sharable-openai-plugin.zip');

	rmSync(outDir, { recursive: true, force: true });
	mkdirSync(join(outDir, 'assets'), { recursive: true });
	mkdirSync(join(outDir, 'skills'), { recursive: true });

	const iconSrc = join(ROOT, 'plugin', 'assets', 'icon.svg');
	for (const name of ['logo.svg', 'logo-dark.svg', 'icon.svg', 'icon-dark.svg']) {
		copyFileSync(iconSrc, join(outDir, 'assets', name));
	}

	cpSync(join(ROOT, 'skills', 'app-builder'), join(outDir, 'skills', 'sharable-app-builder'), { recursive: true });

	const { pluginManifest, mcpManifest } = createOpenAiManifests(opts);
	writeFileSync(join(outDir, 'plugin.json'), `${JSON.stringify(pluginManifest, null, 2)}\n`);
	writeFileSync(join(outDir, 'mcp.json'), `${JSON.stringify(mcpManifest, null, 2)}\n`);

	const errors = validateOpenAiPackage(pluginManifest, mcpManifest, outDir);
	if (errors.length) {
		throw new Error(`OpenAI plugin package validation failed:\n- ${errors.join('\n- ')}`);
	}

	rmSync(zipPath, { force: true });
	execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: outDir });
	return { outDir, zipPath };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
	const { values } = parseArgs({
		options: {
			url: { type: 'string' },
			version: { type: 'string' },
			'demo-url': { type: 'string' },
		},
	});
	const { outDir, zipPath } = buildOpenAiPlugin({
		url: values.url ?? process.env.SHARABLE_URL,
		version: values.version,
		demoRecordingUrl: values['demo-url'],
	});
	console.log(`Wrote unpacked plugin to ${outDir}`);
	console.log(`Wrote submission ZIP to ${zipPath}`);
}
