/** The App Runtime model (resolved on the server) and helpers over it. */

import type {
	ActionInput,
	AppTheme,
	AudienceKind,
	FlowScreen,
	NavItem,
	PageDef,
	ResolvedRecordType,
	ResolvedView,
	WorkspaceBrand,
} from '@sharablework/metadata';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from './client.ts';

export interface AppRuntime {
	app: {
		id: string;
		slug: string;
		name: string;
		description?: string;
		icon?: string;
		theme?: AppTheme;
		home?: string;
		navigation: NavItem[];
	};
	/** Effective UI audience of this app (`public`, `authenticated`, `workspace`, `members`, `private`). */
	audience?: AudienceKind;
	canBuild: boolean;
	canDelete?: boolean;
	roles: string[];
	recordTypes: Record<string, ResolvedRecordType>;
	views: Record<string, ResolvedView>;
	pages: Record<string, PageDef>;
	members: { id: string; displayName: string }[];
	/** The workspace's brand: what the app's theme falls back to (§7.10). */
	brand?: WorkspaceBrand;
	timeZone: string;
	/** Whose data this is: `production`, or a sandbox (previews). */
	environment?: string;
	/** UI components its pages and detail views place: scripts for sandboxed frames (§9.4). */
	components?: Record<
		string,
		{
			code: string;
			hash: string;
			slots: string[];
			capabilities: { data?: Record<string, string[]>; actions?: string[] };
		}
	>;
	/** Render functions the app's fields use: scripts a worker runs (§9.4). */
	renderers?: Record<string, { appliesTo: string[]; code: string; hash: string }>;
	/** Actions: buttons on records (by data type) and on their own — single-modal or multi-step Screen Flows. */
	actions?: {
		name: string;
		label: string;
		description?: string;
		recordType?: string;
		bulk: boolean;
		inputs: ActionInput[];
		screens?: FlowScreen[];
		runAs?: 'app' | 'invoker';
		capabilities?: { data?: Record<string, ('read' | 'create' | 'update' | 'delete')[]> };
	}[];
	currentMember?: string;
	appRoles?: { name: string; label: string }[];
	previewAs?: string;
	previewAsBuilder?: boolean;
	/** Forms on pages shared on their own (public forms), by form view: what the form may write. */
	forms?: Record<string, { recordType: ResolvedRecordType; view: ResolvedView; page: string }>;
	/** Someone outside the workspace (a guest, or not signed in). */
	visitor?: boolean;
	/** Someone signed in, member or guest: they have a bell (§11.6.7). */
	signedIn?: boolean;
	/** Show the Free-tier "Built with Sharable · Remix" badge on published cloud Free apps. */
	showBadge?: boolean;
	/** End-user (`perUser`) connectors used by this app (Gmail, Meet, per-user Salesforce, etc.). */
	userConnections?: {
		connectors: string[];
		unconnected: string[];
		preview?: boolean;
		page?: string;
	};
}

/** `previewAs` (builders, preview only): `role:<name>` or `member:<id>`. */
export function useAppRuntime(ws: string, app: string, preview = false, previewAs?: string, enabled = true) {
	const as = preview ? previewAs : undefined;
	return useQuery({
		queryKey: [preview ? `preview:${ws}:${app}` : `app:${ws}:${app}`, '_runtime', as ?? null],
		queryFn: ({ signal }) =>
			api.get<AppRuntime>(`/api/w/${ws}/apps/${app}/${preview ? 'preview/v1' : 'v1'}/_runtime`, {
				signal,
				headers: as ? { 'sharable-preview-as': as } : {},
			}),
		enabled,
		placeholderData: keepPreviousData,
	});
}

/** The record type an app uses for a reference target table (for pickers and links). */
export function recordTypeForTable(rt: AppRuntime, table: string): ResolvedRecordType | undefined {
	const all = Object.values(rt.recordTypes).filter((r) => r.table.name === table);
	return all.find((r) => r.name === table) ?? all.find((r) => !r.scope) ?? all[0];
}

/** A view of a given kind for a record type, preferring the scaffolded `<rt>_<kind>`. */
export function viewFor(
	rt: AppRuntime,
	recordType: string,
	kind: 'list' | 'detail' | 'form',
): ResolvedView | undefined {
	return (
		rt.views[`${recordType}_${kind}`] ??
		Object.values(rt.views).find((v) => v.view.kind === kind && v.recordType.name === recordType)
	);
}

/** The builders' model of every data type in the workspace (Studio). */
export function useStudioRuntime(ws: string) {
	return useQuery({
		queryKey: [`draft:${ws}`, '_runtime'],
		queryFn: ({ signal }) => api.get<AppRuntime>(`/api/admin/v1/w/${ws}/_runtime`, { signal }),
	});
}
