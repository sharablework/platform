/** What views and fields need from their surroundings: the resolved model, the data source, links and design mode. */
import type { GridLayout, NavItem } from '@sharablework/metadata';
import type { AppRuntime, RecordSource } from '@sharablework/renderer';
import { createContext, useContext } from 'react';
import type { NotificationsAdapter } from './actions/Notifications.tsx';
import type { ShareAdapter } from './actions/Share.tsx';

export interface AccessRequestLevel {
	value: string;
	label: string;
	guests: boolean;
}

export interface AccessRequestContext {
	app: string;
	workspace: string;
	requested: boolean;
	requestedLevel?: string;
	levels?: AccessRequestLevel[];
}

export interface AccessRequestAdapter {
	context(): Promise<AccessRequestContext>;
	send(input: { path?: string; note?: string; level?: string }): Promise<void>;
	/** Builder "Preview as" simulation: lets builders inspect the request dialog without writing to the database. */
	preview?: boolean;
}

export interface RuntimeEnv {
	runtime: AppRuntime;
	source: RecordSource;
	/** Path of a record's full page, by data type. */
	recordPath(recordType: string, id: string): string;
	/** Path to create a record. */
	newPath(recordType: string): string;
	editPath(recordType: string, id: string): string;
	viewPath(view: string): string;
	pagePath(page: string): string;
	/** Design mode (builders, on the preview): what is selected for editing, and how to select something else. */
	design?: {
		target?: DesignTarget;
		/**
		 * Select something to edit, or nothing. With `anchor` (a page's blocks or its title), the host opens the settings
		 * in a popover beside that element; without, in its design panel.
		 */
		select(target: DesignTarget | undefined, anchor?: HTMLElement): void;
		/** Save a page's new layout after a block was dragged or resized on the page (§7.8). */
		savePage?(page: string, layout: GridLayout): Promise<void>;
		/** Save the app's new navigation order after a tab was dragged in the left menu (§7.8). */
		saveNavigation?(navigation: NavItem[]): Promise<void>;
	};
	/** Inspect mode (builders, on the preview): jump from any live component or trail into the 3D building. */
	inspect?: {
		open(ref: string, label: string): void;
		openTrail?(trail: string): void;
	};
	/** Where people go back to: the workspace home (members only). */
	homePath?: string;
	/** Storage key for what each person changes for themselves (column widths and order). */
	prefsKey?: string;
	/** Records open in the peek panel beside lists (the App Runtime); elsewhere links go to the record's page. */
	peek?: boolean;
	/** Where a record trail opens on the app's machine (builders, in the preview): "See why", "See how this was saved". */
	trailHref?: (trail: string) => string;
	/** The app's own address (`/w/acme/a/bookings`, or the preview's). */
	root?: string;
	/** Where links for other people point (§11.6.5): the published app's root, also when seen in the preview. */
	shareRoot?: string;
	/** Share (§11.6.3), where the host offers it: the published app, for someone signed in. */
	share?: ShareAdapter;
	/** Request a higher level of access from inside the app, for signed-in non-builders (or "Preview as"). */
	requestAccess?: AccessRequestAdapter;
	/** The bell (§11.6.7), where the host offers it: someone signed in. */
	notifications?: NotificationsAdapter;
}

/** A part of the app a builder can select in design mode. */
export type DesignTarget =
	| { kind: 'list'; view: string }
	| { kind: 'detail' | 'form'; recordType: string; view?: string }
	| { kind: 'field'; recordType: string; field: string }
	| { kind: 'app' }
	| { kind: 'look' }
	| { kind: 'roles' }
	| { kind: 'page'; page: string }
	| { kind: 'block'; page: string; row: number; cell: number }
	| { kind: 'rules'; recordType: string };

export function sameTarget(a: DesignTarget | undefined, b: DesignTarget): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

const Ctx = createContext<RuntimeEnv | null>(null);
export const RuntimeProvider = Ctx.Provider;

/** The app around this, if there is one. */
export function useOptionalRuntimeEnv(): RuntimeEnv | undefined {
	return useContext(Ctx) ?? undefined;
}

export function useRuntimeEnv(): RuntimeEnv {
	const v = useContext(Ctx);
	if (!v) throw new Error('RuntimeProvider missing');
	return v;
}

export function makeEnv(runtime: AppRuntime, source: RecordSource, root: string): RuntimeEnv {
	return {
		runtime,
		source,
		root,
		recordPath: (rt, id) => `${root}/r/${rt}/${id}`,
		newPath: (rt) => `${root}/r/${rt}/new`,
		editPath: (rt, id) => `${root}/r/${rt}/${id}/edit`,
		viewPath: (v) => `${root}/v/${v}`,
		pagePath: (p) => `${root}/pg/${p}`,
		prefsKey: `sharable:${source.key}`,
	};
}
