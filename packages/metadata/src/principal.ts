/** The identity behind every request (spec §11.3). Built only at entry points. */

export const WORKSPACE_ROLES = ['owner', 'admin', 'builder', 'member', 'guest'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export type Channel = 'ui' | 'api' | 'mcp' | 'ai' | 'function' | 'pipeline' | 'export' | 'share';
export type Origin = 'studio' | 'builder-mcp' | 'assistant' | 'cli' | 'github' | 'system' | 'sync';

export interface Principal {
	memberId?: string;
	externalUserId?: string;
	/** A signed-in person outside the workspace: their email, which app invitations are matched on (§12.4). */
	email?: string;
	workspaceId: string;
	environment: string;
	workspaceRole?: WorkspaceRole;
	/** Workspace group/team names this member belongs to (Phase 12a, synced via Admin or SCIM 2.0). */
	groups?: string[];
	appRoles: string[];
	actor: 'user' | 'automation' | 'function' | 'public';
	onBehalfOf?: string;
	functionId?: string;
	/** The app version whose lock the request uses (§8.9). Phase 1 serves the draft. */
	versionId?: string;
	/** Display name, for history and audit readability. */
	displayName?: string;
	/**
	 * A builder looking at their app's preview as someone else ("Preview as"). Resolved on the server from the app's
	 * draft, never taken from the request: it only narrows what the builder sees and may do. Changes made while
	 * previewing are still the builder's own.
	 */
	previewAs?: PreviewAs;
	/**
	 * Reading or changing a table another workspace shared (§13.4): set by core on a principal of the owner
	 * workspace, never from a request. It may do what the share allows, through the shared data type only.
	 */
	share?: TableShareGrant;
	/** Calling with a data API key (§14.2): only its app's data API, and only reads when it is read-only. */
	apiKey?: { id: string; app: string; readOnly: boolean };
}

export interface TableShareGrant {
	id: string;
	recordType: string;
	canChange: boolean;
	/** The workspace reading it, and who there. */
	from: { workspaceId: string; memberId?: string };
}

export interface PreviewAs {
	/** Who is being previewed, in words: a role's label or a member's name. */
	label: string;
	/** Set when previewing as a person: "the current user" in filters and defaults is them. */
	memberId?: string;
	/** The app roles in effect. */
	roles: string[];
	/** The person previewed builds the app too, so they see everything. */
	builder?: boolean;
}

/** Roles that may change definitions (§11.1). */
export function canBuild(p: Principal): boolean {
	return p.workspaceRole === 'owner' || p.workspaceRole === 'admin' || p.workspaceRole === 'builder';
}

export function isAdmin(p: Principal): boolean {
	return p.workspaceRole === 'owner' || p.workspaceRole === 'admin';
}

/** A stable string for audit and history: who did it. */
export function principalRef(p: Principal): string {
	if (p.functionId) return `function:${p.functionId}`;
	if (p.share) return `share:${p.share.id}`;
	if (p.memberId) return `member:${p.memberId}`;
	if (p.externalUserId) return `external:${p.externalUserId}`;
	return p.actor === 'public' ? 'public' : 'system';
}
