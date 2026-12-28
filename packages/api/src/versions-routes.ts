/**
 * Admin API for versions and shared assets (§8, §14.1): publish, validate, versions, rollback, packages, the
 * Library, the impact preview and upgrade notices. Mounted under `/api/admin/v1/w/:ws`.
 */
import { type Core, transparencyMarkdown } from '@sharablework/core';
import type { Origin } from '@sharablework/metadata';
import { ProblemError } from '@sharablework/metadata';
import type { Context, Hono } from 'hono';
import { type Env, jsonBody } from './context.ts';

function origin(c: Context): Origin {
	const o = c.req.header('sharable-origin');
	return o === 'builder-mcp' || o === 'assistant' || o === 'cli' || o === 'github' ? o : 'studio';
}

export function versionRoutes(admin: Hono<Env>, core: Core): void {
	admin.post('/apps/:app/publish', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.versions.publish(c.get('principal'), c.req.param('app'), {
				note: typeof body.note === 'string' ? body.note : undefined,
				origin: origin(c),
				host: c.req.header('sharable-host'),
				model: c.req.header('sharable-model'),
			}),
			201,
		);
	});
	admin.post('/apps/:app/validate', async (c) =>
		c.json(await core.versions.validateDraft(c.get('principal'), c.req.param('app'))),
	);
	admin.get('/apps/:app/versions', async (c) =>
		c.json({ items: await core.versions.versions(c.get('principal'), c.req.param('app')) }),
	);
	admin.post('/apps/:app/rollback', async (c) => {
		const body = await jsonBody(c);
		const n = Number(body.number);
		if (!Number.isInteger(n)) throw new ProblemError('badRequest', "Send the version 'number' to roll back to.");
		return c.json(await core.versions.rollback(c.get('principal'), c.req.param('app'), n));
	});
	admin.get('/apps/:app/package', async (c) => {
		const v = c.req.query('version');
		return c.json(
			await core.packages.export(c.get('principal'), c.req.param('app'), { version: v ? Number(v) : undefined }),
		);
	});
	// Automations (§9.3): the list in words, run now, recent runs.
	admin.get('/apps/:app/functions', async (c) =>
		c.json({ items: await core.functions.list(c.get('principal'), c.req.param('app')) }),
	);
	admin.post('/apps/:app/functions/:name/run', async (c) => {
		const body = await jsonBody(c).catch(() => ({}) as Record<string, unknown>);
		return c.json(
			await core.functions.run(c.get('principal'), c.req.param('app'), c.req.param('name'), {
				live: body.live === true,
			}),
		);
	});
	// App contract versions (§14.3): the contract served now, the previous one and its sunset; extending it.
	admin.get('/apps/:app/contracts', async (c) =>
		c.json(await core.versions.contracts(c.get('principal'), c.req.param('app'))),
	);
	admin.post('/apps/:app/contracts/extend', async (c) => {
		const body = await jsonBody(c);
		const until = new Date(String(body.until ?? ''));
		if (Number.isNaN(until.getTime())) throw new ProblemError('validation', "Give 'until' as a date, like 2027-06-30.");
		return c.json(await core.versions.extendContract(c.get('principal'), c.req.param('app'), until));
	});
	admin.get('/apps/:app/functions/:name/runs', async (c) =>
		c.json({ items: await core.functions.runs(c.get('principal'), c.req.param('app'), c.req.param('name')) }),
	);
	admin.delete('/apps/:app/functions/:name', async (c) =>
		c.json(
			await core.functions.remove(c.get('principal'), c.req.param('app'), c.req.param('name'), { origin: origin(c) }),
		),
	);
	admin.get('/apps/:app/types', async (c) =>
		c.text(await core.functions.types(c.get('principal'), c.req.param('app')), 200, {
			'content-type': 'text/plain; charset=utf-8',
		}),
	);
	// "How this app works" (§12.8): the live version by default, `?version=draft` or a number.
	admin.get('/apps/:app/explain', async (c) => {
		const v = c.req.query('version');
		const version = v === 'draft' ? 'draft' : v ? Number(v) : undefined;
		if (typeof version === 'number' && !Number.isInteger(version))
			throw new ProblemError('badRequest', "'version' is a version number or 'draft'.");
		const report = await core.packages.explain(c.get('principal'), c.req.param('app'), { version });
		return c.req.query('format') === 'markdown'
			? c.text(transparencyMarkdown(report), 200, { 'content-type': 'text/markdown; charset=utf-8' })
			: c.json(report);
	});
	admin.post('/apps/:app/package', async (c) => {
		const body = await jsonBody(c);
		if (!body.files || typeof body.files !== 'object')
			throw new ProblemError('badRequest', 'Send the package as { files: { path: content } }.');
		return c.json(
			await core.packages.import(c.get('principal'), c.req.param('app'), body.files as Record<string, string>, {
				origin: origin(c) === 'studio' ? 'cli' : origin(c),
				host: c.req.header('sharable-host'),
			}),
		);
	});
	admin.post('/apps/:app/assets', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.definitions.attachToApp(c.get('principal'), c.req.param('app'), String(body.asset ?? ''), {
				origin: origin(c),
			}),
		);
	});
	admin.post('/apps/:app/uses', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.versions.useAsset(c.get('principal'), c.req.param('app'), String(body.asset ?? ''), {
				range: typeof body.range === 'string' ? body.range : undefined,
				scaffold: body.scaffold !== false,
				origin: origin(c),
			}),
		);
	});

	admin.get('/assets', async (c) =>
		c.json({
			items: await core.versions.listAssets(c.get('principal'), {
				includeDeprecated: c.req.query('includeDeprecated') === 'true',
			}),
		}),
	);
	admin.get('/assets/:asset', async (c) =>
		c.json(await core.versions.getAsset(c.get('principal'), c.req.param('asset'))),
	);
	admin.post('/assets/:asset/share', async (c) => {
		let mode: 'output' | 'flow' | 'full' | undefined;
		const raw = await c.req.text();
		if (raw.trim()) {
			let body: Record<string, unknown>;
			try {
				body = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				throw new ProblemError('validation', 'Request body must be valid JSON.');
			}
			if (body.mode !== undefined) {
				if (body.mode !== 'output' && body.mode !== 'flow' && body.mode !== 'full') {
					throw new ProblemError(
						'validation',
						`'${String(body.mode)}' is not a valid sharing mode. Use 'output', 'flow', or 'full'.`,
					);
				}
				mode = body.mode;
			}
		}
		return c.json(
			await core.versions.shareAsset(c.get('principal'), c.req.param('asset'), { origin: origin(c), mode }),
			201,
		);
	});
	admin.get('/assets/:asset/unshare-plan', async (c) => {
		const rawMode = c.req.query('mode');
		let mode: 'private' | 'output' | 'flow' | undefined;
		if (rawMode !== undefined && rawMode !== '') {
			if (rawMode !== 'private' && rawMode !== 'output' && rawMode !== 'flow') {
				throw new ProblemError(
					'validation',
					`'${rawMode}' is not a valid unshare mode. Use 'private', 'output', or 'flow'.`,
				);
			}
			mode = rawMode;
		}
		const targetApp = c.req.query('targetApp')?.trim() || undefined;
		return c.json(
			await core.versions.unsharePlan(c.get('principal'), c.req.param('asset'), {
				...(targetApp ? { targetApp } : {}),
				...(mode ? { mode } : {}),
			}),
		);
	});
	admin.post('/assets/:asset/unshare', async (c) => {
		let mode: 'private' | 'output' | 'flow' | undefined;
		let targetApp: string | undefined;
		const raw = await c.req.text();
		if (raw.trim()) {
			let body: Record<string, unknown>;
			try {
				body = JSON.parse(raw) as Record<string, unknown>;
			} catch {
				throw new ProblemError('validation', 'Request body must be valid JSON.');
			}
			if (body.mode !== undefined) {
				if (body.mode !== 'private' && body.mode !== 'output' && body.mode !== 'flow') {
					throw new ProblemError(
						'validation',
						`'${String(body.mode)}' is not a valid unshare mode. Use 'private', 'output', or 'flow'.`,
					);
				}
				mode = body.mode;
			}
			if (typeof body.targetApp === 'string' && body.targetApp.trim()) {
				targetApp = body.targetApp.trim();
			}
		}
		return c.json(
			await core.versions.unshareAsset(c.get('principal'), c.req.param('asset'), {
				origin: origin(c),
				host: c.req.header('sharable-host'),
				model: c.req.header('sharable-model'),
				...(targetApp ? { targetApp } : {}),
				...(mode ? { mode } : {}),
			}),
		);
	});
	admin.get('/assets/:asset/preview', async (c) =>
		c.json(await core.versions.previewAssetChange(c.get('principal'), c.req.param('asset'))),
	);
	admin.post('/assets/:asset/publish', async (c) => {
		const body = await jsonBody(c);
		const level = body.level === 'patch' || body.level === 'minor' || body.level === 'major' ? body.level : undefined;
		return c.json(
			await core.versions.publishAsset(c.get('principal'), c.req.param('asset'), { level, origin: origin(c) }),
			201,
		);
	});

	// Forks, change requests and deprecation (§8.7).
	const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
	admin.post('/assets/:asset/fork', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.collaboration.fork(c.get('principal'), c.req.param('asset'), {
				name: text(body.name),
				label: text(body.label),
				origin: origin(c),
			}),
			201,
		);
	});
	admin.get('/assets/:asset/change-requests', async (c) =>
		c.json({
			items: await core.collaboration.listChangeRequests(
				c.get('principal'),
				c.req.param('asset'),
				c.req.query('status') ?? 'open',
			),
		}),
	);
	admin.post('/assets/:asset/change-requests', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.collaboration.requestChange(c.get('principal'), c.req.param('asset'), {
				message: String(body.message ?? ''),
				definition:
					body.definition && typeof body.definition === 'object'
						? (body.definition as Record<string, unknown>)
						: undefined,
				patch: Array.isArray(body.patch) ? (body.patch as never) : undefined,
			}),
			201,
		);
	});
	admin.get('/change-requests', async (c) =>
		c.json({
			items: await core.collaboration.listChangeRequests(
				c.get('principal'),
				undefined,
				c.req.query('status') ?? 'open',
			),
		}),
	);
	admin.post('/change-requests/:id/accept', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.collaboration.acceptChangeRequest(c.get('principal'), c.req.param('id'), {
				note: text(body.note),
				origin: origin(c),
			}),
		);
	});
	admin.post('/change-requests/:id/decline', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.collaboration.declineChangeRequest(c.get('principal'), c.req.param('id'), { note: text(body.note) }),
		);
	});
	admin.post('/assets/:asset/rebase', async (c) =>
		c.json(await core.collaboration.rebase(c.get('principal'), c.req.param('asset'), { origin: origin(c) })),
	);
	admin.put('/assets/:asset/people', async (c) => {
		const body = await jsonBody(c);
		const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : undefined);
		return c.json(
			await core.collaboration.setPeople(c.get('principal'), c.req.param('asset'), {
				owner: text(body.owner),
				editors: ids(body.editors),
			}),
		);
	});
	admin.post('/assets/:asset/deprecate', async (c) => {
		const body = await jsonBody(c);
		return c.json(
			await core.collaboration.deprecate(c.get('principal'), c.req.param('asset'), {
				replacement: text(body.replacement),
				note: text(body.note),
			}),
		);
	});

	admin.get('/upgrades', async (c) =>
		c.json({
			items: await core.versions.listUpgrades(c.get('principal'), c.req.query('app'), c.req.query('status') ?? 'open'),
		}),
	);
	admin.get('/upgrades/:id/plan', async (c) => {
		const { definitions: _d, ...plan } = await core.versions.planUpgrade(c.get('principal'), c.req.param('id'));
		return c.json(plan);
	});
	admin.post('/upgrades/:id/apply', async (c) => {
		const { definitions: _d, ...plan } = await core.versions.applyUpgrade(c.get('principal'), c.req.param('id'), {
			origin: origin(c),
		});
		return c.json(plan);
	});
	admin.post('/upgrades/:id/dismiss', async (c) => {
		await core.versions.dismissNotice(c.get('principal'), c.req.param('id'));
		return c.body(null, 204);
	});
}
