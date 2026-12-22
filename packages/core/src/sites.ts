/**
 * Customer site domains (§15.2, AppDef `siteDomain`): a public app on the customer's own domain, e.g.
 * book.yogastudio.com. Its builders add the domain; the customer points its CNAME at the edge; the edge gets a
 * certificate and serves the app there. Visitors there aren't signed in, so only apps anyone may open get a domain.
 */
import type { Db } from '@sharablework/database';
import { type AppDef, type Principal, ProblemError } from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from './audit.ts';
import { effectiveAudience } from './governance.ts';
import { isAppBuilder } from './records/access.ts';
import { Snapshot } from './snapshot.ts';

export const SITES_CHECK_JOB = 'sites.check';

export interface SiteDomain {
	domain: string;
	state: 'pending' | 'active' | 'failed';
	/** The DNS record the customer adds. */
	dns: { type: 'CNAME'; name: string; value: string };
	detail?: string;
	createdAt: string;
}

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export class SitesService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
		/** Domains the platform itself answers on, which no customer may claim. */
		private readonly reserved: string[] = [],
	) {
		host.jobs.handle(SITES_CHECK_JOB, async () => {
			await this.checkPending();
		});
	}

	async start(): Promise<void> {
		if (this.host.domains) await this.host.jobs.schedule(SITES_CHECK_JOB, '*/5 * * * *');
	}

	private port() {
		if (!this.host.domains)
			throw new ProblemError(
				'unavailable',
				'This Sharable server isn’t set up for custom domains yet. Ask whoever runs it.',
			);
		return this.host.domains;
	}

	private async app(p: Principal, appRef: string): Promise<AppDef> {
		const app = await this.db.asMember(p).run(async (tx) => (await Snapshot.load(tx)).requireApp(appRef));
		if (!isAppBuilder(p, app) || p.apiKey)
			throw new ProblemError('forbidden', "Only the app's builders give it a domain.");
		return app;
	}

	async list(p: Principal, appRef: string): Promise<SiteDomain[]> {
		const app = await this.app(p, appRef);
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx.selectFrom('site_domains').selectAll().where('app_id', '=', app.id).orderBy('created_at').execute(),
			);
		// Pending ones are checked again whenever someone looks.
		for (const r of rows.filter((x) => x.state === 'pending')) Object.assign(r, await this.check(r.domain, r.ref));
		return rows.map(view);
	}

	async add(p: Principal, appRef: string, input: string): Promise<SiteDomain> {
		const { app, effective } = await this.db.asMember(p).run(async (tx) => {
			const snap = await (await Snapshot.load(tx)).withPolicies(tx, p.workspaceId);
			const found = snap.requireApp(appRef);
			if (!isAppBuilder(p, found))
				throw new ProblemError('forbidden', 'Only this app’s builders can manage its domains.');
			return { app: found, effective: effectiveAudience(snap, found, 'ui') };
		});
		const domain = input
			.trim()
			.toLowerCase()
			.replace(/^https?:\/\//, '')
			.replace(/\/.*$/, '')
			.replace(/\.$/, '');
		if (!DOMAIN.test(domain)) throw new ProblemError('validation', `'${input}' isn't a domain, like book.example.com.`);
		if (this.reserved.some((r) => domain === r || domain.endsWith(`.${r}`)))
			throw new ProblemError('validation', `${domain} belongs to Sharable itself.`);
		if (effective.kind !== 'public')
			throw new ProblemError(
				'validation',
				'Only apps anyone can open get their own domain: people there aren’t signed in. Share the app with anyone first.',
			);
		const taken = await this.db
			.systemRead('site-domain-taken')
			.run((tx) =>
				tx.selectFrom('site_domains').select('workspace_id').where('domain', '=', domain).executeTakeFirst(),
			);
		if (taken) throw new ProblemError('conflict', `${domain} is already in use.`);
		const edge = await this.port().attach(domain);
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.insertInto('site_domains')
				.values({
					domain,
					workspace_id: p.workspaceId,
					app_id: app.id,
					ref: edge.ref,
					target: edge.target,
					created_by: p.memberId ?? 'unknown',
				})
				.execute();
			await audit(tx, p, { action: 'site.domain.add', targetKind: 'app', targetId: app.id, detail: { domain } });
		});
		const state = await this.check(domain, edge.ref);
		return view({ domain, target: edge.target, created_at: new Date(), ...state });
	}

	async remove(p: Principal, appRef: string, domain: string): Promise<void> {
		const app = await this.app(p, appRef);
		const row = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('site_domains')
					.selectAll()
					.where('domain', '=', domain)
					.where('app_id', '=', app.id)
					.executeTakeFirst(),
			);
		if (!row) throw new ProblemError('notFound', `${domain} isn't one of this app's domains.`);
		await this.port().detach(row.ref);
		await this.db.writeAs(p).run(async (tx) => {
			await tx.deleteFrom('site_domains').where('domain', '=', domain).execute();
			await audit(tx, p, { action: 'site.domain.remove', targetKind: 'app', targetId: app.id, detail: { domain } });
		});
	}

	/** Ask the edge, and keep its answer. */
	private async check(domain: string, ref: string): Promise<{ state: SiteDomain['state']; detail: string | null }> {
		const s = await this.port()
			.status(ref)
			.catch((e) => ({ state: 'pending' as const, detail: `Couldn't check: ${(e as Error).message}` }));
		await this.db.systemWrite('site-domain-check').run((tx) =>
			tx
				.updateTable('site_domains')
				.set({ state: s.state, detail: s.detail ?? null, checked_at: new Date() })
				.where('domain', '=', domain)
				.execute(),
		);
		return { state: s.state, detail: s.detail ?? null };
	}

	/** Every five minutes: domains still waiting for their CNAME and certificate. */
	async checkPending(): Promise<void> {
		if (!this.host.domains) return;
		const rows = await this.db.systemRead('site-domains-pending').run((tx) =>
			tx
				.selectFrom('site_domains')
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.workspace_id', '=', 'site_domains.workspace_id')
						.onRef('definitions.id', '=', 'site_domains.app_id'),
				)
				.select(['site_domains.domain', 'site_domains.ref'])
				.where('site_domains.state', '=', 'pending')
				.where('definitions.archived_at', 'is', null)
				.execute(),
		);
		for (const r of rows) await this.check(r.domain, r.ref);
	}

	/** Which app a domain serves (open to everyone: the web app asks before it knows anything). */
	async resolve(host: string): Promise<{ workspace: string; app: string } | undefined> {
		const domain = host.trim().toLowerCase().replace(/:\d+$/, '');
		const found = await this.db.systemRead('site-resolve').run((tx) =>
			tx
				.selectFrom('site_domains')
				.innerJoin('workspaces', 'workspaces.id', 'site_domains.workspace_id')
				.innerJoin('definitions', (j) =>
					j
						.onRef('definitions.workspace_id', '=', 'site_domains.workspace_id')
						.onRef('definitions.id', '=', 'site_domains.app_id'),
				)
				.select(['site_domains.workspace_id', 'workspaces.slug', 'definitions.body', 'definitions.archived_at'])
				.where('site_domains.domain', '=', domain)
				.where('site_domains.state', '=', 'active')
				.executeTakeFirst(),
		);
		if (!found || found.archived_at) return undefined;
		const slug = String((found.body as { slug?: string }).slug ?? '');
		const isPublic = await this.db
			.forWorkspace({ workspaceId: found.workspace_id, environment: 'production' }, 'site-resolve-audience')
			.run(async (tx) => {
				const snap = await (await Snapshot.load(tx)).withPolicies(tx, found.workspace_id);
				const app = [...snap.apps.values()].find((a) => a.slug === slug);
				return Boolean(app && effectiveAudience(snap, app, 'ui').kind === 'public');
			});
		return isPublic ? { workspace: found.slug, app: slug } : undefined;
	}
}

function view(r: {
	domain: string;
	target: string;
	state: SiteDomain['state'];
	detail: string | null;
	created_at: Date;
}): SiteDomain {
	return {
		domain: r.domain,
		state: r.state,
		dns: { type: 'CNAME', name: r.domain, value: r.target },
		...(r.detail ? { detail: r.detail } : {}),
		createdAt: r.created_at.toISOString(),
	};
}
