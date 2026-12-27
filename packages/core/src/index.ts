/**
 * Core domain services. Entry points (API, MCP, jobs) build a Principal and call these; nothing else touches the
 * database directly (§11.3).
 */

import type { Db } from '@sharablework/database';
import { type Host, systemClock } from '@sharablework/platform';
import { AdminRequestsService } from './admin-requests.ts';
import { ApiKeysService } from './api-keys.ts';
import { AppDeleteService } from './app-delete.ts';
import { ApprovalsService } from './approvals.ts';
import { AppsService } from './apps.ts';
import { CatalogService } from './catalog.ts';
import { CollaborationService } from './collaboration.ts';
import { appRealtimeTopic, CommentsService } from './comments.ts';
import { ConnectionsService } from './connections.ts';
import { DataMapService } from './datamap.ts';
import { DefinitionsService } from './definitions.ts';
import { EnvironmentsService } from './environments.ts';
import { EventsService } from './events.ts';
import { ExportsService } from './exports.ts';
import { HooksService } from './functions/hooks.ts';
import { type FunctionsOptions, FunctionsService } from './functions/service.ts';
import { type GitHubAppConfig, GitHubClient } from './github/client.ts';
import { GitSyncService } from './github/sync.ts';
import { GroupsService } from './groups.ts';
import { IdentityService } from './identity.ts';
import { ImportsService } from './imports.ts';
import { LinksService } from './links.ts';
import { MessageTemplatesService } from './message-templates.ts';
import { MonitorService } from './monitor.ts';
import { NotificationsService } from './notifications.ts';
import { OrganisationsService } from './organisations.ts';
import { PackagesService } from './packages.ts';
import { PageFilesService } from './page-files.ts';
import { PipelinesService } from './pipelines/service.ts';
import { PrivacyService } from './privacy.ts';
import { ProposalsService } from './proposals.ts';
import { RecordFilesService } from './record-files.ts';
import { RecordsService } from './records/service.ts';
import { SecretsService } from './secrets.ts';
import { SessionFeedbackService } from './session-feedback.ts';
import { SharesService } from './shares.ts';
import { attachPeople, SharingService } from './sharing.ts';
import { SitesService } from './sites.ts';
import { StreamsService } from './streams.ts';
import { TelemetryService, type TelemetryServiceOptions } from './telemetry.ts';
import { TrailsService } from './trails/service.ts';
import { TrailStore } from './trails/store.ts';
import { AUTO_UPDATE_JOB, VersionsService } from './versions.ts';
import { WorkspacesService } from './workspaces.ts';

export * from './admin-requests.ts';
export * from './api-keys.ts';
export * from './app-delete.ts';
export * from './apps.ts';
export * from './audit.ts';
export * from './collaboration.ts';
export * from './contract.ts';
export * from './datamap.ts';
export * from './definitions.ts';
export * from './design-review.ts';
export * from './environments.ts';
export * from './events.ts';
export * from './exports.ts';
export * from './functions/actions.ts';
export * from './functions/build.ts';
export * from './functions/hooks.ts';
export * from './functions/service.ts';
export * from './github/client.ts';
export * from './github/fake.ts';
export * from './github/sync.ts';
export * from './governance.ts';
export * from './graph.ts';
export * from './identity.ts';
export * from './imports.ts';
export * from './links.ts';
export * from './machine.ts';
export * from './monitor.ts';
export * from './notifications.ts';
export * from './organisations.ts';
export * from './packages.ts';
export * from './page-files.ts';
export * from './pipelines/service.ts';
export * from './privacy.ts';
export * from './proposals.ts';
export * from './rebind.ts';
export * from './record-files.ts';
export { accessFor, admitted, appRecordTypes, isAppBuilder, rolesOf } from './records/access.ts';
export * from './records/service.ts';
export * from './secrets.ts';
export * from './session-feedback.ts';
export * from './shares.ts';
export * from './sharing.ts';
export * from './sharing-mail.ts';
export * from './sites.ts';
export * from './snapshot.ts';
export * from './streams.ts';
export * from './telemetry.ts';
export * from './trails/service.ts';
export * from './trails/store.ts';
export * from './trails/trail.ts';
export * from './versions.ts';
export * from './workspaces.ts';

export interface Core {
	db: Db;
	/** Record trails (§12.9): where they are written, and reading them. */
	trails: TrailStore;
	trailReader: TrailsService;
	shares: SharesService;
	apiKeys: ApiKeysService;
	events: EventsService;
	exports: ExportsService;
	privacy: PrivacyService;
	/** Privacy-preserving structural telemetry preferences, hashing & envelope emission (ADR 0002). */
	telemetry: TelemetryService;
	monitor: MonitorService;
	identity: IdentityService;
	/** Workspace Groups / Teams & SCIM 2.0 `/Groups` provisioning (Phase 12a). */
	groups: GroupsService;
	organisations: OrganisationsService;
	sites: SitesService;
	host: Host;
	workspaces: WorkspacesService;
	definitions: DefinitionsService;
	records: RecordsService;
	apps: AppsService;
	/** Preflight dependency analysis and permanent app deletion. */
	appDelete: AppDeleteService;
	versions: VersionsService;
	/** Forks, change requests and deprecation of shared assets (§8.7). */
	collaboration: CollaborationService;
	packages: PackagesService;
	/** AI data writes the person confirms (§10.4). */
	proposals: ProposalsService;
	/** Human-in-the-loop record lifecycle approvals (Phase 10c). */
	approvals: ApprovalsService;
	links: LinksService;
	/** Sharing with people: access lists, invitations, requests for access (§11.6). */
	sharing: SharingService;
	/** Built-in record comments & `@mentions` (Phase 11a). */
	comments: CommentsService;
	notifications: NotificationsService;
	imports: ImportsService;
	/** Sign-ins to connectors, and whose credential each call uses (§4.4, §11.4). */
	connections: ConnectionsService;
	/** Browse a connection's objects and install them as live tables (§4.3). */
	catalog: CatalogService;
	/** An app's code: check, run, schedule (§9.3). */
	functions: FunctionsService;
	/** Where sensitive data is shown, and the activity log (§12.6). */
	dataMap: DataMapService;
	/** Declarative email, Slack, and printable document templates (Phase 11c). */
	messageTemplates: MessageTemplatesService;
	/** Writing apps' packages to GitHub on publish (§8.6). */
	github: GitSyncService;
	/** Images on pages (§7.3). */
	pageFiles: PageFilesService;
	/** Governed file attachments for `file` fields on records. */
	recordFiles: RecordFilesService;
	/** Synced tables: streams, runs and the mirror (§13.1). */
	streams: StreamsService;
	/** Production and sandboxes: where previews run, masked samples (§8.5). */
	environments: EnvironmentsService;
	/** Pipelines: tables made from other tables in declared steps (§13.3). */
	pipelines: PipelinesService;
	/** Asking an admin to approve a system before people can connect it (§10.9). */
	adminRequests: AdminRequestsService;
	/** Secrets for code, and the egress proxy (§9.3). */
	secrets: SecretsService;
	/** Opt-in session feedback submissions for platform review and triage. */
	sessionFeedback: SessionFeedbackService;
}

export interface CoreOptions {
	/** Domains the platform answers on itself, which customers can't claim for their sites. */
	reservedDomains?: string[];
	/** How functions reach the data API, and the key their data tokens are signed with. */
	functions?: FunctionsOptions;
	/** The Sharable GitHub App, when this server has one. */
	github?: GitHubAppConfig;
	/** Instance identity and HMAC salt for privacy-preserving platform telemetry (ADR 0002). */
	telemetry?: TelemetryServiceOptions;
}

export { appRealtimeTopic, CommentsService, type RecordComment, userRealtimeTopic } from './comments.ts';
export { asProblem, type ConnectionCall, type ConnectionSummary } from './connections.ts';

export function createCore(db: Db, host: Host, opts: CoreOptions = {}): Core {
	const clock = host.clock ?? systemClock;
	const definitions = new DefinitionsService(db);
	const versions = new VersionsService(db, definitions, host.jobs);
	host.jobs.handle(AUTO_UPDATE_JOB, async (payload) => {
		await versions.runAutoUpdate(payload as { workspaceId: string; appId: string });
	});
	const load = (
		tx: Parameters<VersionsService['snapshotFor']>[0],
		p: Parameters<VersionsService['snapshotFor']>[1],
		opts: { app?: string; draft?: boolean; contract?: number },
	) =>
		versions.snapshotFor(tx, p, opts).then(async (snap) => {
			// Every app's access list (§11.6.2), live, beside its definition.
			await attachPeople(tx, snap);
			return snap;
		});
	const connections = new ConnectionsService(db, host);
	const streams = new StreamsService(db, host, definitions, connections);
	const records = new RecordsService(db, () => clock.now(), load, connections);
	// Record trails (§12.9): every data plane call's steps, written after the response.
	const trails = new TrailStore(db, host);
	records.trails = trails;
	const privacy = new PrivacyService(db, host);
	trails.beforePrune = () => privacy.keepHeldTrails();
	const pipelines = new PipelinesService(db, host, definitions);
	const proposals = new ProposalsService(db, records);
	// A confirmed action (§10.4) runs like any other use of it, as the person, on the published app.
	proposals.runAction = (p, app, name, a) => functions.runAction(p, app, name, { ...a, draft: false });
	records.onTableChanged = (ws, env, table) => pipelines.sourceChanged(ws, env, table);
	streams.onTableChanged = (ws, env, table) => pipelines.sourceChanged(ws, env, table);
	const packages = new PackagesService(db, definitions, versions);
	packages.savePipeline = (p, name, input, o) => pipelines.save(p, name, input, o);
	const collaboration = new CollaborationService(db, definitions, versions);
	collaboration.savePipeline = (p, name, input, o) => pipelines.save(p, name, input, o);
	const fnConfig =
		opts.functions ??
		(() => {
			if (process.env.NODE_ENV === 'production' || process.env.SHARABLE_HOST === 'cloud')
				throw new Error('Functions signing secret must be configured in production.');
			return { apiUrl: () => 'http://localhost:4000', secret: 'sharable-local-function-tokens' };
		})();
	const functions = new FunctionsService(db, host, records, versions, fnConfig);
	const recordFiles = new RecordFilesService(db, host.blobs, records);
	const secrets = new SecretsService(db, host, definitions);
	secrets.onChange = (ws) => connections.forget(ws);
	functions.secrets = secrets;
	functions.recordFiles = recordFiles;
	functions.definitions = definitions;
	connections.secrets = secrets;
	connections.code = functions;
	pipelines.functions = functions;
	// Hooks (§9.3): before a write, inside it; after it, for every change, including a sync's.
	const hooks = new HooksService(db, host, functions);
	records.hooks = hooks;
	const shares = new SharesService(db, records, connections);
	connections.shares = shares;
	const workspaces = new WorkspacesService(db);
	// Outbound events (§13.4): record changes of every origin, publishes and finished runs.
	const events = new EventsService(db, host, records, workspaces, functions);
	records.onChanges = (ws, env, _table, ids) => events.changed(ws, env, ids);
	records.onRealtime = async (workspaceId, appSlug, data) => {
		await host.realtime?.publish({
			topic: appRealtimeTopic(workspaceId, appSlug),
			type: 'record.changed',
			data,
			at: clock.now().toISOString(),
		});
	};
	versions.setAfterPublish((p, app, result) =>
		events.published(p, app, { number: result.version.number, note: result.note }),
	);
	functions.onRunFinished = (ws, app, run) => events.runFinished(ws, app, run);
	streams.onChanges = async (ws, env, table, ids) => {
		await hooks.changed(ws, env, table, ids);
		await events.changed(ws, env, ids);
	};
	definitions.onChange = (ws, kind) => {
		if (kind === 'recordType') hooks.forget(ws);
		if (kind === 'connector') connections.forget(ws);
		if (kind === 'function') events.forget(ws);
	};
	const telemetry = new TelemetryService(db, host, {
		...opts.telemetry,
		trailsDropped: () => trails.dropped,
	});
	connections.onConnectStart = (ws) => telemetry.observeConnectorStart(ws);
	const appDelete = new AppDeleteService(db, host, {
		evictVersions: (ids) => versions.evictVersions(ids),
		onDeleted: (ws) => {
			hooks.forget(ws);
			events.forget(ws);
			pipelines.forget(ws);
			connections.forget(ws);
		},
	});
	const apps = new AppsService(db, records, load);
	const sessionFeedback = new SessionFeedbackService(db, host.blobs, apps, definitions);
	return {
		db,
		host,
		trails,
		trailReader: new TrailsService(db, records, () => clock.now()),
		workspaces,
		apiKeys: new ApiKeysService(db, workspaces),
		events,
		exports: new ExportsService(db, host, records, workspaces),
		privacy,
		telemetry,
		monitor: new MonitorService(db, host, connections),
		identity: new IdentityService(db),
		groups: new GroupsService(db),
		organisations: new OrganisationsService(db, host, versions),
		sites: new SitesService(db, host, opts.reservedDomains ?? []),
		definitions,
		records,
		apps,
		sessionFeedback,
		appDelete,
		versions,
		collaboration,
		packages,
		proposals,
		approvals: new ApprovalsService(db, records),
		links: new LinksService(db),
		sharing: new SharingService(db, host, workspaces, load, records),
		comments: new CommentsService(db, host, records),
		notifications: new NotificationsService(db),
		imports: new ImportsService(db, host.blobs, definitions, records),
		connections,
		catalog: new CatalogService(connections, definitions, streams, db, host),
		streams,
		environments: new EnvironmentsService(db, definitions, versions),
		pipelines,
		adminRequests: new AdminRequestsService(db, connections),
		secrets,
		functions,
		shares,
		dataMap: new DataMapService(db, versions),
		messageTemplates: new MessageTemplatesService(db, host, records),
		pageFiles: new PageFilesService(db, host.blobs),
		recordFiles,
		github: new GitSyncService(
			db,
			host.jobs,
			versions,
			packages,
			opts.github ? new GitHubClient(opts.github) : undefined,
		),
	};
}
