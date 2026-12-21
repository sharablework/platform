/**
 * Actions (§9.3 `action` trigger): the functions an app offers as buttons on records, tools for AI and API calls.
 */
import type { ActionInput, AppDef, FlowScreen, FunctionDef } from '@sharablework/metadata';
import type { Snapshot } from '../snapshot.ts';

export interface ActionSummary {
	name: string;
	label: string;
	description?: string;
	recordType?: string;
	bulk: boolean;
	inputs: ActionInput[];
	screens?: FlowScreen[];
	ai?: { expose: boolean; confirm?: boolean };
}

/** Whether a function belongs to the app: listed in its assets, or made in it. */
export function ownsFunction(snap: Snapshot, app: AppDef, name: string): boolean {
	const scope = snap.meta.get(`function:${name}`)?.scope;
	return app.assets.includes(`function:${name}`) || (scope !== undefined && scope === app.id);
}

/** The app's actions. */
export function appActions(snap: Snapshot, app: AppDef): ActionSummary[] {
	return [...snap.functions.values()]
		.filter(
			(f): f is FunctionDef & { trigger: Extract<FunctionDef['trigger'], { kind: 'action' }> } =>
				f.trigger.kind === 'action' && ownsFunction(snap, app, f.name),
		)
		.map((f) => ({
			name: f.name,
			label: f.trigger.label,
			...(f.description ? { description: f.description } : {}),
			...(f.trigger.recordType ? { recordType: f.trigger.recordType } : {}),
			bulk: Boolean(f.trigger.bulk),
			inputs: f.inputs ?? [],
			...(f.screens?.length ? { screens: f.screens } : {}),
			...(f.trigger.ai ? { ai: f.trigger.ai } : {}),
		}));
}
