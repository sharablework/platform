/**
 * Visual step builder for Declarative Workflows & Actions (Floor 2 Engine Room).
 *
 * Designed for non-technical builders:
 * - Read-first visual flow spine (`WHEN → IF → DO`) with collapsed 1-line summary cards; click any step to edit.
 * - Side-by-side `IF` branch fork (`✓ Yes — Then do` | `✕ No — Otherwise`) so branching is immediately visible.
 * - Single smart value input with a `{+}` token menu (replacing the 5-button mode bar on every field).
 * - 80/20 progressive disclosure: rare/technical options (`Save result as`, `Specific record ID`, `Sort`, `Max records`,
 *   `Body & link`, raw `Formula`) stay tucked under `+ More options` chips unless already configured.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Collapse,
	Group,
	Menu,
	MultiSelect,
	NumberInput,
	Paper,
	SegmentedControl,
	Select,
	SimpleGrid,
	Stack,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import {
	type ActionInput,
	type AiOutputField,
	deriveWorkflowCapabilities,
	describeCondition,
	type Filter,
	type FlowScreen,
	type FunctionDef,
	MEMBER_TARGET,
	type ResolvedField,
	type ResolvedRecordType,
	type StepValue,
	type TableDef,
	type WorkflowStep,
	workflowNeedsAi,
} from '@sharablework/metadata';
import {
	IconAlertCircle,
	IconArrowDown,
	IconArrowUp,
	IconBell,
	IconBolt,
	IconCheck,
	IconChevronDown,
	IconChevronRight,
	IconClick,
	IconClock,
	IconCode,
	IconEdit,
	IconForms,
	IconGitBranch,
	IconMessage,
	IconPlus,
	IconRepeat,
	IconSearch,
	IconSparkles,
	IconTrash,
	IconVariable,
	IconWebhook,
	IconX,
} from '@tabler/icons-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ConditionBuilder } from '../design/ConditionBuilder.tsx';
import { FlowConnector, MoreOptionsRow } from '../design/Floor2ConfigShell.tsx';
import { cleanScreen, newScreen, ScreenStepInlineEditor } from './ScreenFlowEditor.tsx';

export type UnifiedWorkflowItem = { kind: 'screen'; screen: FlowScreen } | { kind: 'step'; step: WorkflowStep };

export interface WorkflowStepEditorProps {
	fn: FunctionDef;
	tables?: TableDef[];
	recordTypes: Record<string, ResolvedRecordType>;
	saving: boolean;
	error?: string;
	onSave: (patch: {
		steps: WorkflowStep[];
		inputs?: ActionInput[] | null;
		screens?: FlowScreen[] | null;
		capabilities: FunctionDef['capabilities'];
		when?: Filter | null;
		trigger?: FunctionDef['trigger'];
	}) => void;
}

type StepKind = WorkflowStep['step'];
type ValueMode = 'literal' | 'ref' | 'context' | 'template' | 'cel';

interface PriorStepInfo {
	id: string;
	kind: 'find' | 'record' | 'ai';
	recordType?: string;
	outputFields?: string[];
}

interface StepContext {
	recordTypes: Record<string, ResolvedRecordType>;
	primaryRecordType?: ResolvedRecordType;
	loopRecordType?: ResolvedRecordType;
	actionInputs: ActionInput[];
	priorSteps: PriorStepInfo[];
	isBulk: boolean;
	depth: number;
}

const MAX_NESTING_DEPTH = 4;

const STEP_META: Record<StepKind, { label: string; color: string; icon: ReactNode }> = {
	updateRecord: { label: 'Update a record', color: 'blue', icon: <IconEdit size={14} /> },
	createRecord: { label: 'Create a record', color: 'teal', icon: <IconPlus size={14} /> },
	deleteRecord: { label: 'Delete a record', color: 'red', icon: <IconTrash size={14} /> },
	findRecords: { label: 'Find records', color: 'indigo', icon: <IconSearch size={14} /> },
	ai: { label: 'Ask AI', color: 'pink', icon: <IconSparkles size={14} /> },
	if: { label: 'If condition matches', color: 'grape', icon: <IconGitBranch size={14} /> },
	forEach: { label: 'For each item', color: 'violet', icon: <IconRepeat size={14} /> },
	sendNotification: { label: 'Send a notification', color: 'orange', icon: <IconBell size={14} /> },
	respond: { label: 'Show a message', color: 'cyan', icon: <IconMessage size={14} /> },
};

const CONTEXT_LABELS: Record<'currentUser' | 'today' | 'now', string> = {
	currentUser: 'Current user',
	today: "Today's date",
	now: 'Current date & time',
};

function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
	const target = index + delta;
	if (target < 0 || target >= list.length) return list;
	const next = [...list];
	const [item] = next.splice(index, 1);
	next.splice(target, 0, item);
	return next;
}

function readRef(v: StepValue | undefined): string {
	return v && typeof v === 'object' && !Array.isArray(v) && 'ref' in v && typeof v.ref === 'string' ? v.ref : '';
}

function readContext(v: StepValue | undefined): 'currentUser' | 'today' | 'now' {
	if (v && typeof v === 'object' && !Array.isArray(v) && 'context' in v) {
		if (v.context === 'currentUser' || v.context === 'today' || v.context === 'now') return v.context;
	}
	return 'currentUser';
}

function readTemplate(v: StepValue | undefined): string {
	return v && typeof v === 'object' && !Array.isArray(v) && 'template' in v && typeof v.template === 'string'
		? v.template
		: '';
}

function readCel(v: StepValue | undefined): string {
	return v && typeof v === 'object' && !Array.isArray(v) && 'cel' in v && typeof v.cel === 'string' ? v.cel : '';
}

function getValueMode(v: StepValue | undefined): ValueMode {
	if (v && typeof v === 'object' && !Array.isArray(v)) {
		if ('context' in v && typeof v.context === 'string') return 'context';
		if ('ref' in v && typeof v.ref === 'string') return 'ref';
		if ('template' in v && typeof v.template === 'string') return 'template';
		if ('cel' in v && typeof v.cel === 'string') return 'cel';
	}
	return 'literal';
}

function writableFields(rt: ResolvedRecordType | undefined): ResolvedField[] {
	return (rt?.fields ?? []).filter((f) => !f.computed && !f.formula && !f.lookup && !f.rollup);
}

function defaultLiteralForField(f: ResolvedField | undefined): StepValue {
	if (!f) return '';
	if (f.type === 'boolean') return true;
	if (f.type === 'select' && f.options?.length) return f.options[0].value;
	if (f.type === 'multiSelect') return [];
	if (f.type === 'number' || f.type === 'currency' || f.type === 'percent') return 0;
	return '';
}

function triggerRecordTypeNames(fn: FunctionDef): string[] {
	if (fn.trigger.kind === 'action' && fn.trigger.recordType) return [fn.trigger.recordType];
	if (fn.trigger.kind === 'event' && fn.trigger.recordTypes?.length) return fn.trigger.recordTypes;
	return [];
}

/** True when a step performs no writes and can safely execute mid-flow between two user screens. */
export function isReadOnlyMidFlowStep(step: WorkflowStep): boolean {
	switch (step.step) {
		case 'ai':
		case 'findRecords':
			return true;
		case 'if':
			return (
				step.do.every(isReadOnlyMidFlowStep) && (step.otherwise ? step.otherwise.every(isReadOnlyMidFlowStep) : true)
			);
		case 'forEach':
			return step.steps.every(isReadOnlyMidFlowStep);
		default:
			return false;
	}
}

/**
 * Flatten an action or workflow into ONE chronological vertical sequence of Screen steps and Automated steps,
 * interleaving each screen's mid-flow `screen.steps` directly between screens before the final `fn.steps`.
 */
export function flattenActionWorkflow(fn: FunctionDef): UnifiedWorkflowItem[] {
	const items: UnifiedWorkflowItem[] = [];
	if (fn.trigger.kind === 'action') {
		if (fn.screens?.length) {
			for (const s of fn.screens) {
				const { steps: midSteps, ...screenOnly } = s;
				items.push({ kind: 'screen', screen: screenOnly });
				for (const st of midSteps ?? []) {
					items.push({ kind: 'step', step: st });
				}
			}
		} else if (fn.inputs?.length) {
			items.push({
				kind: 'screen',
				screen: {
					id: 'step_1',
					title: fn.label || 'Ask user',
					...(fn.description ? { description: fn.description } : {}),
					inputs: fn.inputs,
				},
			});
		}
	}
	for (const st of fn.steps ?? []) {
		items.push({ kind: 'step', step: st });
	}
	return items;
}

/**
 * Pack a unified sequence of Screen steps and Automated steps back into `FunctionDef`'s `screens` / `inputs` / `steps`
 * payload, attaching steps between screens to `screen.steps` and validating placement rules.
 */
export function packActionWorkflow(
	items: UnifiedWorkflowItem[],
	fn: FunctionDef,
): {
	inputs: ActionInput[] | null;
	screens: FlowScreen[] | null;
	steps: WorkflowStep[];
	allSteps: WorkflowStep[];
	placementErrors: Map<number, string>;
} {
	const placementErrors = new Map<number, string>();
	const screenIndices: number[] = [];
	items.forEach((item, i) => {
		if (item.kind === 'screen') screenIndices.push(i);
	});

	if (screenIndices.length === 0) {
		const finalSteps = items
			.filter((x): x is Extract<UnifiedWorkflowItem, { kind: 'step' }> => x.kind === 'step')
			.map((x) => cleanStep(x.step));
		return { inputs: null, screens: null, steps: finalSteps, allSteps: finalSteps, placementErrors };
	}

	const firstScreenIdx = screenIndices[0];
	const lastScreenIdx = screenIndices[screenIndices.length - 1];

	items.forEach((item, i) => {
		if (item.kind !== 'step') return;
		if (i < firstScreenIdx) {
			placementErrors.set(i, 'Move this step below a screen — screens open first when the button is clicked.');
		} else if (i < lastScreenIdx && !isReadOnlyMidFlowStep(item.step)) {
			placementErrors.set(
				i,
				'Only read-only steps (Ask AI, Find records, If) can run between screens — move this below the last screen so it runs on submit.',
			);
		}
	});

	const packedScreens: FlowScreen[] = [];
	for (let sIdx = 0; sIdx < screenIndices.length; sIdx++) {
		const start = screenIndices[sIdx];
		const end = sIdx + 1 < screenIndices.length ? screenIndices[sIdx + 1] : lastScreenIdx + 1;
		const screenItem = items[start] as Extract<UnifiedWorkflowItem, { kind: 'screen' }>;
		const midSteps: WorkflowStep[] = [];
		for (let j = start + 1; j < end; j++) {
			const cur = items[j];
			if (cur.kind === 'step') midSteps.push(cleanStep(cur.step));
		}
		const cleaned = cleanScreen({
			...screenItem.screen,
			steps: midSteps.length ? midSteps : undefined,
		});
		packedScreens.push(cleaned);
	}

	const finalSteps: WorkflowStep[] = [];
	for (let j = lastScreenIdx + 1; j < items.length; j++) {
		const cur = items[j];
		if (cur.kind === 'step') finalSteps.push(cleanStep(cur.step));
	}

	const allSteps: WorkflowStep[] = [...packedScreens.flatMap((s) => s.steps ?? []), ...finalSteps];

	// Preserve single-dialog `fn.inputs` representation when the action originally used `inputs` and has no screen-only extras.
	const hadSimpleInputsOnly = !fn.screens?.length && Boolean(fn.inputs?.length);
	if (hadSimpleInputsOnly && packedScreens.length === 1) {
		const only = packedScreens[0];
		const isPlainDialog =
			!only.banner &&
			!only.nextLabel &&
			!only.branches?.length &&
			!only.next &&
			!only.steps?.length &&
			only.title === (fn.label || 'Ask user') &&
			(only.description ?? '') === (fn.description ?? '');
		if (isPlainDialog) {
			return { inputs: only.inputs, screens: null, steps: finalSteps, allSteps, placementErrors };
		}
	}

	return { inputs: null, screens: packedScreens, steps: finalSteps, allSteps, placementErrors };
}

/** Short plain-English preview of a StepValue for collapsed summary cards. */
function previewStepValue(v: StepValue | undefined, ctx: StepContext, field?: ResolvedField): string {
	const mode = getValueMode(v);
	if (mode === 'context') return CONTEXT_LABELS[readContext(v)];
	if (mode === 'ref') {
		const r = readRef(v);
		if (r.startsWith('record.')) {
			const name = r.slice(7);
			const f = ctx.primaryRecordType?.fields.find((x) => x.name === name);
			return f ? `${ctx.primaryRecordType?.label}'s ${f.label}` : r;
		}
		if (r.startsWith('input.')) {
			const name = r.slice(6);
			const inp = ctx.actionInputs.find((x) => x.name === name);
			return inp ? `Answer: ${inp.label}` : r;
		}
		if (r.startsWith('item.')) {
			const name = r.slice(5);
			const f = ctx.loopRecordType?.fields.find((x) => x.name === name);
			return f ? `Item's ${f.label}` : r;
		}
		return r;
	}
	if (mode === 'template') return `“${readTemplate(v) || '…'}”`;
	if (mode === 'cel') return `fx ${readCel(v)}`;
	if (typeof v === 'boolean') return v ? 'Yes' : 'No';
	if (field?.type === 'select' && typeof v === 'string') {
		return field.options?.find((o) => o.value === v)?.label ?? v;
	}
	if (Array.isArray(v)) return v.join(', ') || 'None';
	if (v === '' || v === undefined || v === null) return 'empty';
	return String(v);
}

/** Readable 1-line summary for a collapsed StepCard. */
function summarizeStep(step: WorkflowStep, ctx: StepContext): string {
	const rtLabel = (name: string) => ctx.recordTypes[name]?.label ?? name.replace(/_/g, ' ');
	switch (step.step) {
		case 'updateRecord':
		case 'createRecord': {
			const rt = ctx.recordTypes[step.recordType];
			const pairs = Object.entries(step.values)
				.slice(0, 3)
				.map(([k, val]) => {
					const f = rt?.fields.find((x) => x.name === k);
					return `${f?.label ?? k} → ${previewStepValue(val, ctx, f)}`;
				});
			const more = Object.keys(step.values).length > 3 ? ` +${Object.keys(step.values).length - 3} more` : '';
			const verb = step.step === 'updateRecord' ? 'Update' : 'Create';
			return `${verb} ${rtLabel(step.recordType)}${pairs.length ? ` · ${pairs.join(', ')}${more}` : ''}`;
		}
		case 'deleteRecord':
			return `Delete ${rtLabel(step.recordType)}`;
		case 'findRecords': {
			const rt = ctx.recordTypes[step.recordType];
			const cond = step.filter && rt ? describeCondition(step.filter, rt.fields) : 'all matching';
			return `Find ${rt?.pluralLabel ?? rtLabel(step.recordType)} (${cond})`;
		}
		case 'ai': {
			const fields = Object.keys(step.output ?? {});
			const attCount = step.attachments?.length ?? 0;
			const attText = attCount ? ` · ${attCount} file${attCount === 1 ? '' : 's'}` : '';
			return fields.length
				? `Extract ${fields.join(', ')}${attText}`
				: `${previewStepValue(step.prompt, ctx)}${attText}`;
		}
		case 'forEach':
			return `Repeat ${step.steps.length} ${step.steps.length === 1 ? 'step' : 'steps'} over ${previewStepValue(step.over, ctx)}`;
		case 'if': {
			const subj = ctx.loopRecordType ?? ctx.primaryRecordType;
			const cond = step.when && subj ? describeCondition(step.when, subj.fields) : step.cel || 'condition';
			return `If ${cond}`;
		}
		case 'sendNotification':
			return `Notify ${previewStepValue(step.to, ctx)} · ${previewStepValue(step.title, ctx)}`;
		case 'respond':
			return `Show ${previewStepValue(step.message, ctx)}`;
	}
}

function makeStarterStep(kind: StepKind, ctx: StepContext): WorkflowStep {
	const defaultRt = ctx.loopRecordType ?? ctx.primaryRecordType ?? Object.values(ctx.recordTypes)[0];
	const rtName = defaultRt?.name ?? '';
	const firstField = writableFields(defaultRt)[0];
	const initialValues: Record<string, StepValue> = firstField
		? { [firstField.name]: defaultLiteralForField(firstField) }
		: { title: '' };

	switch (kind) {
		case 'updateRecord':
			return { step: 'updateRecord', recordType: rtName, values: initialValues };
		case 'createRecord':
			return { step: 'createRecord', recordType: rtName, values: initialValues };
		case 'deleteRecord':
			return { step: 'deleteRecord', recordType: rtName };
		case 'findRecords': {
			const taken = new Set(ctx.priorSteps.map((s) => s.id));
			let n = 1;
			while (taken.has(`found_${n}`)) n++;
			return { step: 'findRecords', id: `found_${n}`, recordType: rtName, limit: 100 };
		}
		case 'ai': {
			const taken = new Set(ctx.priorSteps.map((s) => s.id));
			let n = 1;
			while (taken.has(`ai_${n}`)) n++;
			const fileField = defaultRt?.fields.find((f) => f.type === 'file');
			return {
				step: 'ai',
				id: `ai_${n}`,
				prompt: 'Analyze the attached file and summarize the key details.',
				...(fileField ? { attachments: [{ ref: `record.${fileField.name}` }] } : {}),
			};
		}
		case 'forEach': {
			const lastFind = [...ctx.priorSteps].reverse().find((s) => s.kind === 'find');
			const over: StepValue = lastFind ? { ref: `steps.${lastFind.id}.items` } : { ref: 'records' };
			return {
				step: 'forEach',
				over,
				steps: [{ step: 'updateRecord', recordType: lastFind?.recordType ?? rtName, values: initialValues }],
			};
		}
		case 'if': {
			const condRt = ctx.loopRecordType ?? ctx.primaryRecordType;
			const condField = condRt?.fields.find((f) => f.type === 'select' || f.type === 'boolean') ?? condRt?.fields[0];
			const when: Filter | undefined = condField
				? {
						field: condField.name,
						op: condField.type === 'boolean' || condField.options?.length ? 'eq' : 'isNotEmpty',
						...(condField.type === 'boolean'
							? { value: true }
							: condField.options?.length
								? { value: condField.options[0].value }
								: {}),
					}
				: undefined;
			return {
				step: 'if',
				...(when ? { when } : { cel: 'true' }),
				do: [{ step: 'respond', message: 'Condition matched.' }],
			};
		}
		case 'sendNotification':
			return {
				step: 'sendNotification',
				to: { context: 'currentUser' },
				title: { template: 'Update on {{ record.title }}' },
			};
		case 'respond':
			return {
				step: 'respond',
				message: 'Done!',
			};
	}
}

/** Strip empty optional properties so strict Zod schemas accept every step cleanly. */
function cleanStep(s: WorkflowStep): WorkflowStep {
	switch (s.step) {
		case 'updateRecord': {
			const out: WorkflowStep = {
				step: 'updateRecord',
				recordType: s.recordType,
				values: s.values,
			};
			if (s.id?.trim()) out.id = s.id.trim();
			if (s.recordId !== undefined) out.recordId = s.recordId;
			return out;
		}
		case 'createRecord': {
			const out: WorkflowStep = {
				step: 'createRecord',
				recordType: s.recordType,
				values: s.values,
			};
			if (s.id?.trim()) out.id = s.id.trim();
			return out;
		}
		case 'deleteRecord': {
			const out: WorkflowStep = {
				step: 'deleteRecord',
				recordType: s.recordType,
			};
			if (s.id?.trim()) out.id = s.id.trim();
			if (s.recordId !== undefined) out.recordId = s.recordId;
			return out;
		}
		case 'findRecords': {
			const out: WorkflowStep = {
				step: 'findRecords',
				id: s.id.trim(),
				recordType: s.recordType,
			};
			if (s.filter) out.filter = s.filter;
			if (s.sort?.length) out.sort = s.sort;
			if (typeof s.limit === 'number') out.limit = s.limit;
			return out;
		}
		case 'ai': {
			const out: WorkflowStep = {
				step: 'ai',
				id: s.id.trim() || 'ai_1',
				prompt: s.prompt,
			};
			if (s.system !== undefined && s.system !== '') out.system = s.system;
			if (s.attachments?.length) out.attachments = s.attachments;
			if (s.output && Object.keys(s.output).length > 0) out.output = s.output;
			if (typeof s.maxTokens === 'number') out.maxTokens = s.maxTokens;
			return out;
		}
		case 'forEach':
			return {
				step: 'forEach',
				over: s.over,
				steps: s.steps.map(cleanStep),
			};
		case 'if': {
			const out: WorkflowStep = {
				step: 'if',
				...(s.when ? { when: s.when } : {}),
				...(s.cel?.trim() ? { cel: s.cel.trim() } : {}),
				do: s.do.map(cleanStep),
			};
			if (s.otherwise?.length) out.otherwise = s.otherwise.map(cleanStep);
			return out;
		}
		case 'sendNotification': {
			const out: WorkflowStep = {
				step: 'sendNotification',
				to: s.to,
				title: s.title,
			};
			if (s.body !== undefined && s.body !== '') out.body = s.body;
			if (s.path !== undefined && s.path !== '') out.path = s.path;
			return out;
		}
		case 'respond': {
			const out: WorkflowStep = {
				step: 'respond',
				message: s.message,
			};
			if (s.data && Object.keys(s.data).length > 0) out.data = s.data;
			return out;
		}
	}
}

function articleFor(word: string): string {
	return /^[aeiou]/i.test(word.trim()) ? 'an' : 'a';
}

function triggerHeadline(
	fn: FunctionDef,
	primaryRt?: ResolvedRecordType,
): {
	badge: string;
	color: string;
	icon: ReactNode;
	text: string;
} {
	if (fn.trigger.kind === 'event') {
		const events = fn.trigger.events.map((e) =>
			e === 'record.created' ? 'added' : e === 'record.updated' ? 'changed' : e === 'record.deleted' ? 'deleted' : e,
		);
		const noun = primaryRt ? primaryRt.label.toLowerCase() : 'record';
		const what = `${articleFor(noun)} ${noun}`;
		return {
			badge: 'WHEN',
			color: 'cyan',
			icon: <IconBolt size={14} />,
			text: `${what.charAt(0).toUpperCase()}${what.slice(1)} is ${events.join(' or ')}`,
		};
	}
	if (fn.trigger.kind === 'action') {
		return {
			badge: 'WHEN CLICKED',
			color: 'sharable',
			icon: <IconClick size={14} />,
			text: primaryRt
				? `Someone clicks “${fn.label}” on ${articleFor(primaryRt.label)} ${primaryRt.label}`
				: `Someone clicks “${fn.label}”`,
		};
	}
	if (fn.trigger.kind === 'schedule') {
		return {
			badge: 'ON SCHEDULE',
			color: 'cyan',
			icon: <IconClock size={14} />,
			text: `Runs automatically (${fn.trigger.cron})`,
		};
	}
	return {
		badge: 'WHEN CALLED',
		color: 'indigo',
		icon: <IconWebhook size={14} />,
		text: 'An external system calls this web endpoint',
	};
}

function summarizeScreen(screen: FlowScreen): string {
	const count = screen.inputs.length;
	if (count === 0) {
		return screen.nextLabel ? `No questions · Next: “${screen.nextLabel}”` : 'No questions (confirmation screen)';
	}
	const preview = screen.inputs
		.slice(0, 3)
		.map((inp) => `${inp.label || inp.name}${inp.required ? ' *' : ''}`)
		.join(', ');
	const more = count > 3 ? ` +${count - 3} more` : '';
	const nextPart = screen.nextLabel ? ` · Button: “${screen.nextLabel}”` : '';
	return `${count} ${count === 1 ? 'question' : 'questions'} (${preview}${more})${nextPart}`;
}

export function WorkflowStepEditor({ fn, tables = [], recordTypes, saving, error, onSave }: WorkflowStepEditorProps) {
	const [items, setItems] = useState<UnifiedWorkflowItem[]>(() => flattenActionWorkflow(fn));
	const [when, setWhen] = useState<Filter | undefined>(() => fn.when);
	const [changedFields, setChangedFields] = useState<string[]>(() =>
		fn.trigger.kind === 'event' ? (fn.trigger.changedFields ?? []) : [],
	);
	const [triggerEditOpen, setTriggerEditOpen] = useState(false);

	const fnSignature = useMemo(
		() =>
			JSON.stringify({
				steps: fn.steps ?? [],
				inputs: fn.inputs ?? null,
				screens: fn.screens ?? null,
				when: fn.when ?? null,
				changedFields: fn.trigger.kind === 'event' ? (fn.trigger.changedFields ?? []) : [],
			}),
		[fn.steps, fn.inputs, fn.screens, fn.when, fn.trigger],
	);

	useEffect(() => {
		setItems(flattenActionWorkflow(fn));
		setWhen(fn.when);
		setChangedFields(fn.trigger.kind === 'event' ? (fn.trigger.changedFields ?? []) : []);
	}, [fnSignature]);

	const isAction = fn.trigger.kind === 'action';
	const triggerRts = useMemo(() => triggerRecordTypeNames(fn), [fn]);
	const primaryRt = triggerRts.length === 1 ? recordTypes[triggerRts[0]] : undefined;
	const isBulk = fn.trigger.kind === 'action' && Boolean(fn.trigger.bulk);

	const packed = useMemo(() => packActionWorkflow(items, fn), [items, fn]);
	const savedPacked = useMemo(() => packActionWorkflow(flattenActionWorkflow(fn), fn), [fn]);
	const derivedCaps = useMemo(
		() => deriveWorkflowCapabilities(packed.allSteps, triggerRts),
		[packed.allSteps, triggerRts],
	);
	const needsAi = useMemo(() => workflowNeedsAi(packed.allSteps), [packed.allSteps]);

	const savedChangedFields = fn.trigger.kind === 'event' ? (fn.trigger.changedFields ?? []) : [];
	const dirty =
		JSON.stringify({
			steps: packed.steps,
			inputs: packed.inputs,
			screens: packed.screens,
			when: when ?? null,
			changedFields,
		}) !==
		JSON.stringify({
			steps: savedPacked.steps,
			inputs: savedPacked.inputs,
			screens: savedPacked.screens,
			when: fn.when ?? null,
			changedFields: savedChangedFields,
		});

	const hasPlacementErrors = packed.placementErrors.size > 0;
	const canSave = dirty && !hasPlacementErrors && packed.steps.length > 0;

	const handleSave = () => {
		const nextTrigger: FunctionDef['trigger'] | undefined =
			fn.trigger.kind === 'event'
				? (() => {
						const { changedFields: _old, ...rest } = fn.trigger;
						return changedFields.length ? { ...rest, changedFields } : rest;
					})()
				: undefined;

		onSave({
			steps: packed.steps,
			...(isAction ? { inputs: packed.inputs, screens: packed.screens } : {}),
			capabilities: { ...fn.capabilities, data: derivedCaps, ...(needsAi ? { ai: true } : {}) },
			when: when ?? null,
			...(nextTrigger ? { trigger: nextTrigger } : {}),
		});
	};

	const resetDraft = () => {
		setItems(flattenActionWorkflow(fn));
		setWhen(fn.when);
		setChangedFields(savedChangedFields);
	};

	const hasRecordUpdatedEvent = fn.trigger.kind === 'event' && fn.trigger.events.includes('record.updated');
	const trig = triggerHeadline(fn, primaryRt);
	const canEditTriggerFilters = Boolean(primaryRt && (fn.trigger.kind === 'event' || fn.trigger.kind === 'action'));
	const changedFieldLabels = changedFields.map((name) => primaryRt?.fields.find((f) => f.name === name)?.label ?? name);

	return (
		<Stack gap="sm">
			{/* Single Unified Visual Flow Spine: Trigger → Screens & Automated Steps */}
			<div>
				<Paper
					withBorder
					radius="md"
					p="sm"
					style={{
						borderLeft: `4px solid var(--mantine-color-${trig.color}-6)`,
						background: 'var(--mantine-color-body)',
					}}
				>
					<Stack gap="xs">
						<Group justify="space-between" align="center" wrap="wrap" gap="xs">
							<Group gap="xs" wrap="wrap" align="center">
								<Badge size="sm" variant="light" color={trig.color} leftSection={trig.icon}>
									{trig.badge}
								</Badge>
								<Text size="sm" fw={600}>
									{trig.text}
								</Text>
							</Group>
							{canEditTriggerFilters && (
								<Button
									size="compact-xs"
									variant="subtle"
									color={when || changedFields.length ? trig.color : 'gray'}
									rightSection={triggerEditOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
									onClick={() => setTriggerEditOpen((o) => !o)}
								>
									{triggerEditOpen ? 'Done' : when || changedFields.length ? 'Edit filter' : '+ Only run when…'}
								</Button>
							)}
						</Group>

						{/* Active trigger filter pills shown cleanly when collapsed */}
						{!triggerEditOpen && (changedFieldLabels.length > 0 || (when && primaryRt)) && (
							<Group gap={6} wrap="wrap">
								{changedFieldLabels.length > 0 && (
									<Badge size="xs" variant="light" color="gray">
										Only if {changedFieldLabels.join(' or ')} changes
									</Badge>
								)}
								{when && primaryRt && (
									<Badge size="xs" variant="light" color="grape">
										Matches: {describeCondition(when, primaryRt.fields)}
									</Badge>
								)}
							</Group>
						)}

						{canEditTriggerFilters && primaryRt && (
							<Collapse expanded={triggerEditOpen}>
								<Stack gap="xs" pt="xs" style={{ borderTop: '1px dashed var(--mantine-color-default-border)' }}>
									{hasRecordUpdatedEvent && (
										<MultiSelect
											size="xs"
											label="Only when one of these fields changes"
											placeholder="Any field changes"
											searchable
											data={primaryRt.fields.map((f) => ({ value: f.name, label: f.label }))}
											value={changedFields}
											onChange={setChangedFields}
										/>
									)}
									<div>
										<Text size="xs" fw={500} mb={4}>
											Only when the {primaryRt.label.toLowerCase()} matches
										</Text>
										<ConditionBuilder
											fields={primaryRt.fields}
											value={when}
											onChange={setWhen}
											allowCurrentUser
											emptyText={`Runs on every matching ${primaryRt.label.toLowerCase()}.`}
											addLabel="Add condition"
										/>
									</div>
								</Stack>
							</Collapse>
						)}
					</Stack>
				</Paper>
				<FlowConnector />

				<UnifiedStepListEditor
					items={items}
					tables={tables}
					recordTypes={recordTypes}
					primaryRecordType={primaryRt}
					isAction={isAction}
					isBulk={isBulk}
					placementErrors={packed.placementErrors}
					onChange={setItems}
				/>
			</div>

			{error && (
				<Alert color="red" icon={<IconAlertCircle size={16} />} title="Couldn't save workflow">
					{error}
				</Alert>
			)}

			{(dirty || saving) && (
				<Paper withBorder radius="md" p="xs" bg="var(--mantine-color-default-hover)">
					<Group justify="space-between" align="center" wrap="wrap" gap="xs">
						<Text size="xs" c={hasPlacementErrors || packed.steps.length === 0 ? 'orange' : 'dimmed'}>
							{hasPlacementErrors
								? 'Adjust the highlighted step placement before saving.'
								: packed.steps.length === 0
									? 'Add at least one automated step after the last screen.'
									: 'You have unsaved changes.'}
						</Text>
						<Group gap="xs">
							<Button size="xs" variant="subtle" color="gray" onClick={resetDraft} disabled={saving}>
								Discard
							</Button>
							<Button size="xs" loading={saving} disabled={!canSave} onClick={handleSave}>
								Save workflow
							</Button>
						</Group>
					</Group>
				</Paper>
			)}
		</Stack>
	);
}

/**
 * Top-level unified workflow spine: renders interleaved Screen steps and Automated steps in exact execution order,
 * accumulating inputs and step outputs cleanly top-to-bottom.
 */
function UnifiedStepListEditor({
	items,
	tables,
	recordTypes,
	primaryRecordType,
	isAction,
	isBulk,
	placementErrors,
	onChange,
}: {
	items: UnifiedWorkflowItem[];
	tables: TableDef[];
	recordTypes: Record<string, ResolvedRecordType>;
	primaryRecordType?: ResolvedRecordType;
	isAction: boolean;
	isBulk: boolean;
	placementErrors: Map<number, string>;
	onChange: (next: UnifiedWorkflowItem[]) => void;
}) {
	const [expandedIdx, setExpandedIdx] = useState<number | null>(null);

	const allScreens = useMemo(
		() =>
			items
				.filter((x): x is Extract<UnifiedWorkflowItem, { kind: 'screen' }> => x.kind === 'screen')
				.map((x) => x.screen),
		[items],
	);
	const allInputNames = useMemo(
		() => new Set(allScreens.flatMap((s) => s.inputs.map((inp) => inp.name))),
		[allScreens],
	);
	const totalAutomatedSteps = useMemo(() => items.filter((x) => x.kind === 'step').length, [items]);

	// Accumulate preceding inputs & step outputs in chronological order across both Screens and Automated Steps.
	const runningPriors: PriorStepInfo[][] = [];
	const runningInputs: ActionInput[][] = [];
	const accPriors: PriorStepInfo[] = [];
	const accInputs: ActionInput[] = [];
	for (const item of items) {
		runningPriors.push([...accPriors]);
		runningInputs.push([...accInputs]);
		if (item.kind === 'screen') {
			accInputs.push(...item.screen.inputs);
		} else {
			const s = item.step;
			if (s.step === 'findRecords' && s.id) {
				accPriors.push({ id: s.id, kind: 'find', recordType: s.recordType });
			} else if (s.step === 'ai' && s.id) {
				accPriors.push({ id: s.id, kind: 'ai', outputFields: Object.keys(s.output ?? {}) });
			} else if ((s.step === 'createRecord' || s.step === 'updateRecord') && s.id) {
				accPriors.push({ id: s.id, kind: 'record', recordType: s.recordType });
			}
		}
	}

	const addScreen = () => {
		const takenIds = new Set(allScreens.map((s) => s.id));
		const fresh = newScreen(takenIds, allScreens.length);
		const nextIdx = items.length;
		onChange([...items, { kind: 'screen', screen: fresh }]);
		setExpandedIdx(nextIdx);
	};

	const addAutomatedStep = (kind: StepKind) => {
		const stepCtx: StepContext = {
			recordTypes,
			primaryRecordType,
			actionInputs: accInputs,
			priorSteps: accPriors,
			isBulk,
			depth: 0,
		};
		const nextIdx = items.length;
		onChange([...items, { kind: 'step', step: makeStarterStep(kind, stepCtx) }]);
		setExpandedIdx(nextIdx);
	};

	let screenCounter = 0;

	return (
		<Stack gap={0}>
			{items.map((item, i) => {
				const placementWarning = placementErrors.get(i);
				if (item.kind === 'screen') {
					const sIdx = screenCounter++;
					const screen = item.screen;
					const priorStepRefs = runningPriors[i].flatMap((p) => {
						if (p.kind === 'ai') {
							return p.outputFields?.length
								? p.outputFields.map((f) => ({ label: `${p.id}.${f}`, ref: `steps.${p.id}.${f}` }))
								: [{ label: `${p.id}.text`, ref: `steps.${p.id}.text` }];
						}
						return [];
					});
					const expanded = expandedIdx === i;
					const branchCount = screen.branches?.length ?? 0;

					return (
						<div key={`screen-${i}-${screen.id}`}>
							{i > 0 && <FlowConnector />}
							<Paper
								withBorder
								p="sm"
								radius="md"
								style={{
									borderColor: expanded
										? 'color-mix(in srgb, var(--mantine-color-violet-6) 45%, var(--mantine-color-default-border))'
										: undefined,
									background: 'var(--mantine-color-body)',
								}}
							>
								<Stack gap="xs">
									<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
										<UnstyledButton
											onClick={() => setExpandedIdx((cur) => (cur === i ? null : i))}
											style={{ flex: 1, minWidth: 0 }}
										>
											<Group gap="xs" wrap="nowrap" align="center">
												{expanded ? (
													<IconChevronDown size={14} color="var(--mantine-color-dimmed)" style={{ flexShrink: 0 }} />
												) : (
													<IconChevronRight size={14} color="var(--mantine-color-dimmed)" style={{ flexShrink: 0 }} />
												)}
												<Badge
													size="xs"
													variant="light"
													color="violet"
													leftSection={<IconForms size={13} />}
													style={{ flexShrink: 0 }}
												>
													{i + 1}. Screen
												</Badge>
												<Text size="xs" fw={600} style={{ flexShrink: 0 }}>
													{screen.title}
												</Text>
												{!expanded && (
													<Text size="xs" c="dimmed" truncate>
														· {summarizeScreen(screen)}
													</Text>
												)}
												{branchCount > 0 && (
													<Badge
														size="xs"
														variant="light"
														color="grape"
														leftSection={<IconGitBranch size={10} />}
														style={{ flexShrink: 0 }}
													>
														{branchCount} {branchCount === 1 ? 'branch' : 'branches'}
													</Badge>
												)}
											</Group>
										</UnstyledButton>
										<StepActions
											index={i}
											total={items.length}
											canDelete
											onMove={(delta) => {
												onChange(moveItem(items, i, delta));
												setExpandedIdx((cur) => (cur === i ? i + delta : cur));
											}}
											onRemove={() => {
												onChange(items.filter((_, idx) => idx !== i));
												setExpandedIdx(null);
											}}
										/>
									</Group>

									<Collapse expanded={expanded}>
										<div style={{ borderTop: '1px solid var(--mantine-color-default-border)', paddingTop: 10 }}>
											<ScreenStepInlineEditor
												screen={screen}
												screenIndex={sIdx}
												totalScreens={allScreens.length}
												otherScreens={allScreens.filter((s) => s.id !== screen.id)}
												inputsSoFar={[...runningInputs[i], ...screen.inputs]}
												priorInputs={runningInputs[i]}
												priorStepRefs={priorStepRefs}
												allInputNames={allInputNames}
												primaryRecordType={primaryRecordType}
												tables={tables}
												onChange={(nextScreen) =>
													onChange(items.map((x, idx) => (idx === i ? { kind: 'screen', screen: nextScreen } : x)))
												}
											/>
										</div>
									</Collapse>
								</Stack>
							</Paper>
						</div>
					);
				}

				const step = item.step;
				const stepCtx: StepContext = {
					recordTypes,
					primaryRecordType,
					actionInputs: runningInputs[i],
					priorSteps: runningPriors[i],
					isBulk,
					depth: 0,
				};
				const canDeleteStep = totalAutomatedSteps > 1;

				return (
					<div key={`step-${i}-${step.step}`}>
						{i > 0 && <FlowConnector />}
						<Stack gap={4}>
							{step.step === 'if' ? (
								<IfForkCard
									step={step}
									index={i}
									total={items.length}
									ctx={stepCtx}
									canDelete={canDeleteStep}
									onChange={(next) => onChange(items.map((x, idx) => (idx === i ? { kind: 'step', step: next } : x)))}
									onMove={(delta) => {
										onChange(moveItem(items, i, delta));
										setExpandedIdx(null);
									}}
									onRemove={() => {
										onChange(items.filter((_, idx) => idx !== i));
										setExpandedIdx(null);
									}}
								/>
							) : (
								<StepCard
									step={step}
									index={i}
									total={items.length}
									ctx={stepCtx}
									expanded={expandedIdx === i || step.step === 'forEach'}
									onToggleExpand={() => setExpandedIdx((cur) => (cur === i ? null : i))}
									canDelete={canDeleteStep}
									onChange={(next) => onChange(items.map((x, idx) => (idx === i ? { kind: 'step', step: next } : x)))}
									onMove={(delta) => {
										onChange(moveItem(items, i, delta));
										setExpandedIdx((cur) => (cur === i ? i + delta : cur));
									}}
									onRemove={() => {
										onChange(items.filter((_, idx) => idx !== i));
										setExpandedIdx(null);
									}}
								/>
							)}
							{placementWarning && (
								<Alert color="orange" variant="light" p="xs" icon={<IconAlertCircle size={14} />}>
									<Text size="xs">{placementWarning}</Text>
								</Alert>
							)}
						</Stack>
					</div>
				);
			})}

			<Group justify="center" mt={items.length > 0 ? 10 : 0}>
				<Menu shadow="md" width={250} withinPortal>
					<Menu.Target>
						<Button size="xs" variant="light" radius="xl" leftSection={<IconPlus size={14} />}>
							Add step
						</Button>
					</Menu.Target>
					<Menu.Dropdown>
						{isAction && (
							<>
								<Menu.Label>User interaction</Menu.Label>
								<Menu.Item leftSection={<IconForms size={14} />} onClick={addScreen}>
									Show a screen (ask user)
								</Menu.Item>
								<Menu.Divider />
							</>
						)}

						<Menu.Label>Records</Menu.Label>
						<Menu.Item leftSection={<IconEdit size={14} />} onClick={() => addAutomatedStep('updateRecord')}>
							Update a record
						</Menu.Item>
						<Menu.Item leftSection={<IconPlus size={14} />} onClick={() => addAutomatedStep('createRecord')}>
							Create a record
						</Menu.Item>
						<Menu.Item leftSection={<IconSearch size={14} />} onClick={() => addAutomatedStep('findRecords')}>
							Find records
						</Menu.Item>
						<Menu.Item leftSection={<IconTrash size={14} />} onClick={() => addAutomatedStep('deleteRecord')}>
							Delete a record
						</Menu.Item>

						<Menu.Divider />
						<Menu.Label>Flow control</Menu.Label>
						<Menu.Item leftSection={<IconGitBranch size={14} />} onClick={() => addAutomatedStep('if')}>
							If / Otherwise branch
						</Menu.Item>
						<Menu.Item leftSection={<IconRepeat size={14} />} onClick={() => addAutomatedStep('forEach')}>
							For each item (loop)
						</Menu.Item>

						<Menu.Divider />
						<Menu.Label>AI</Menu.Label>
						<Menu.Item leftSection={<IconSparkles size={14} />} onClick={() => addAutomatedStep('ai')}>
							Ask AI (text, photo or PDF)
						</Menu.Item>

						<Menu.Divider />
						<Menu.Label>People &amp; feedback</Menu.Label>
						<Menu.Item leftSection={<IconBell size={14} />} onClick={() => addAutomatedStep('sendNotification')}>
							Send a notification
						</Menu.Item>
						<Menu.Item leftSection={<IconMessage size={14} />} onClick={() => addAutomatedStep('respond')}>
							Show a message
						</Menu.Item>
					</Menu.Dropdown>
				</Menu>
			</Group>
		</Stack>
	);
}

/** Recursive list of steps with read-first visual cards, vertical connectors, reorder, delete, and "+ Add step" menu. */
function StepListEditor({
	steps,
	ctx,
	onChange,
	allowEmpty,
	showConnectors = false,
}: {
	steps: WorkflowStep[];
	ctx: StepContext;
	onChange: (next: WorkflowStep[]) => void;
	allowEmpty: boolean;
	showConnectors?: boolean;
}) {
	const canNest = ctx.depth < MAX_NESTING_DEPTH;
	const [expandedIdx, setExpandedIdx] = useState<number | null>(null);

	// Accumulate preceding step ids so each step knows about earlier findRecords / createRecord / updateRecord steps.
	const runningPriors: PriorStepInfo[][] = [];
	const acc: PriorStepInfo[] = [...ctx.priorSteps];
	for (const s of steps) {
		runningPriors.push([...acc]);
		if (s.step === 'findRecords' && s.id) {
			acc.push({ id: s.id, kind: 'find', recordType: s.recordType });
		} else if (s.step === 'ai' && s.id) {
			acc.push({ id: s.id, kind: 'ai', outputFields: Object.keys(s.output ?? {}) });
		} else if ((s.step === 'createRecord' || s.step === 'updateRecord') && s.id) {
			acc.push({ id: s.id, kind: 'record', recordType: s.recordType });
		}
	}

	const addStep = (kind: StepKind) => {
		const stepCtx: StepContext = { ...ctx, priorSteps: acc };
		const nextIdx = steps.length;
		onChange([...steps, makeStarterStep(kind, stepCtx)]);
		setExpandedIdx(nextIdx);
	};

	return (
		<Stack gap={0}>
			{steps.map((step, i) => (
				<div key={`${i}-${step.step}`}>
					{i > 0 && (showConnectors ? <FlowConnector /> : <div style={{ height: 8 }} />)}
					{step.step === 'if' ? (
						<IfForkCard
							step={step}
							index={i}
							total={steps.length}
							ctx={{ ...ctx, priorSteps: runningPriors[i] }}
							canDelete={allowEmpty || steps.length > 1}
							onChange={(next) => onChange(steps.map((x, idx) => (idx === i ? next : x)))}
							onMove={(delta) => {
								onChange(moveItem(steps, i, delta));
								setExpandedIdx(null);
							}}
							onRemove={() => {
								onChange(steps.filter((_, idx) => idx !== i));
								setExpandedIdx(null);
							}}
						/>
					) : (
						<StepCard
							step={step}
							index={i}
							total={steps.length}
							ctx={{ ...ctx, priorSteps: runningPriors[i] }}
							expanded={expandedIdx === i || step.step === 'forEach'}
							onToggleExpand={() => setExpandedIdx((cur) => (cur === i ? null : i))}
							canDelete={allowEmpty || steps.length > 1}
							onChange={(next) => onChange(steps.map((x, idx) => (idx === i ? next : x)))}
							onMove={(delta) => {
								onChange(moveItem(steps, i, delta));
								setExpandedIdx((cur) => (cur === i ? i + delta : cur));
							}}
							onRemove={() => {
								onChange(steps.filter((_, idx) => idx !== i));
								setExpandedIdx(null);
							}}
						/>
					)}
				</div>
			))}

			<Group justify={showConnectors ? 'center' : 'flex-start'} mt={steps.length > 0 ? 10 : 0}>
				<Menu shadow="md" width={235} withinPortal>
					<Menu.Target>
						<Button size="xs" variant="light" radius="xl" leftSection={<IconPlus size={14} />}>
							Add step
						</Button>
					</Menu.Target>
					<Menu.Dropdown>
						<Menu.Label>Records</Menu.Label>
						<Menu.Item leftSection={<IconEdit size={14} />} onClick={() => addStep('updateRecord')}>
							Update a record
						</Menu.Item>
						<Menu.Item leftSection={<IconPlus size={14} />} onClick={() => addStep('createRecord')}>
							Create a record
						</Menu.Item>
						<Menu.Item leftSection={<IconSearch size={14} />} onClick={() => addStep('findRecords')}>
							Find records
						</Menu.Item>
						<Menu.Item leftSection={<IconTrash size={14} />} onClick={() => addStep('deleteRecord')}>
							Delete a record
						</Menu.Item>

						{canNest && (
							<>
								<Menu.Divider />
								<Menu.Label>Flow control</Menu.Label>
								<Menu.Item leftSection={<IconGitBranch size={14} />} onClick={() => addStep('if')}>
									If / Otherwise branch
								</Menu.Item>
								<Menu.Item leftSection={<IconRepeat size={14} />} onClick={() => addStep('forEach')}>
									For each item (loop)
								</Menu.Item>
							</>
						)}

						<Menu.Divider />
						<Menu.Label>AI</Menu.Label>
						<Menu.Item leftSection={<IconSparkles size={14} />} onClick={() => addStep('ai')}>
							Ask AI (text, photo or PDF)
						</Menu.Item>

						<Menu.Divider />
						<Menu.Label>People &amp; feedback</Menu.Label>
						<Menu.Item leftSection={<IconBell size={14} />} onClick={() => addStep('sendNotification')}>
							Send a notification
						</Menu.Item>
						<Menu.Item leftSection={<IconMessage size={14} />} onClick={() => addStep('respond')}>
							Show a message
						</Menu.Item>
					</Menu.Dropdown>
				</Menu>
			</Group>
		</Stack>
	);
}

/**
 * Visual Side-by-Side `IF` Fork Card:
 * Shows the condition clearly at the top and splits `✓ Yes — Then do` and `✕ No — Otherwise` into two columns.
 */
function IfForkCard({
	step,
	index,
	total,
	ctx,
	canDelete,
	onChange,
	onMove,
	onRemove,
}: {
	step: Extract<WorkflowStep, { step: 'if' }>;
	index: number;
	total: number;
	ctx: StepContext;
	canDelete: boolean;
	onChange: (next: WorkflowStep) => void;
	onMove: (delta: -1 | 1) => void;
	onRemove: () => void;
}) {
	const subjectRt = ctx.loopRecordType ?? ctx.primaryRecordType;
	const useCel = Boolean(step.cel && !step.when) || !subjectRt;
	const [condOpen, setCondOpen] = useState(false);
	const hasOtherwise = Boolean(step.otherwise && step.otherwise.length > 0);

	const conditionSummary =
		!useCel && step.when && subjectRt
			? describeCondition(step.when, subjectRt.fields)
			: step.cel?.trim() || 'Click to set condition';

	return (
		<Paper
			withBorder
			radius="md"
			p="sm"
			style={{
				background: 'color-mix(in srgb, var(--mantine-color-grape-6) 5%, var(--mantine-color-body))',
				borderColor: 'color-mix(in srgb, var(--mantine-color-grape-6) 28%, var(--mantine-color-default-border))',
			}}
		>
			<Stack gap="sm">
				{/* Condition Header */}
				<Group justify="space-between" align="center" wrap="wrap" gap="xs">
					<UnstyledButton onClick={() => setCondOpen((o) => !o)} style={{ flex: 1, minWidth: 180 }}>
						<Group gap="xs" wrap="wrap" align="center">
							<Badge size="sm" variant="light" color="grape" leftSection={<IconGitBranch size={13} />}>
								{index + 1}. IF
							</Badge>
							<Text size="sm" fw={600}>
								{conditionSummary}
							</Text>
							<Text size="xs" c="dimmed">
								{condOpen ? '▾' : '· Edit condition'}
							</Text>
						</Group>
					</UnstyledButton>
					<StepActions index={index} total={total} canDelete={canDelete} onMove={onMove} onRemove={onRemove} />
				</Group>

				<Collapse expanded={condOpen}>
					<Paper withBorder radius="sm" p="xs" bg="var(--mantine-color-body)">
						<Stack gap="xs">
							{useCel ? (
								<TextInput
									size="xs"
									label="Condition formula"
									placeholder="e.g. steps.open_tasks.count > 0 || input.escalate == true"
									value={step.cel ?? ''}
									onChange={(e) => onChange({ ...step, when: undefined, cel: e.currentTarget.value })}
								/>
							) : (
								<ConditionBuilder
									fields={subjectRt.fields}
									value={step.when}
									onChange={(when) => onChange({ ...step, cel: undefined, when })}
									allowCurrentUser
									emptyText={`Add conditions on the ${subjectRt.label.toLowerCase()}.`}
									addLabel="Add condition"
								/>
							)}
							{subjectRt && (
								<Group justify="flex-end">
									<Button
										size="compact-xs"
										variant="subtle"
										color="gray"
										leftSection={<IconCode size={12} />}
										onClick={() => {
											if (useCel) onChange({ ...step, cel: undefined, when: step.when });
											else onChange({ ...step, when: undefined, cel: step.cel || 'true' });
										}}
									>
										{useCel ? 'Switch to simple conditions' : 'Advanced: use formula'}
									</Button>
								</Group>
							)}
						</Stack>
					</Paper>
				</Collapse>

				{/* Side-by-Side Visual Fork */}
				<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
					<Paper
						withBorder
						radius="md"
						p="xs"
						bg="var(--mantine-color-body)"
						style={{ borderTop: '3px solid var(--mantine-color-teal-6)' }}
					>
						<Group gap={6} mb="xs">
							<IconCheck size={14} color="var(--mantine-color-teal-6)" />
							<Text size="xs" fw={700} tt="uppercase" c="teal">
								Yes — Then do
							</Text>
						</Group>
						<StepListEditor
							steps={step.do}
							ctx={{ ...ctx, depth: ctx.depth + 1 }}
							onChange={(nextDo) => onChange({ ...step, do: nextDo })}
							allowEmpty={false}
						/>
					</Paper>

					<Paper
						withBorder
						radius="md"
						p="xs"
						bg="var(--mantine-color-body)"
						style={{ borderTop: '3px solid var(--mantine-color-gray-5)' }}
					>
						<Group justify="space-between" align="center" mb="xs">
							<Group gap={6}>
								<IconX size={14} color="var(--mantine-color-dimmed)" />
								<Text size="xs" fw={700} tt="uppercase" c="dimmed">
									No — Otherwise
								</Text>
							</Group>
							{hasOtherwise && (
								<Button
									size="compact-xs"
									variant="subtle"
									color="gray"
									onClick={() => onChange({ ...step, otherwise: undefined })}
								>
									Clear
								</Button>
							)}
						</Group>
						{hasOtherwise ? (
							<StepListEditor
								steps={step.otherwise ?? []}
								ctx={{ ...ctx, depth: ctx.depth + 1 }}
								onChange={(nextElse) => onChange({ ...step, otherwise: nextElse.length ? nextElse : undefined })}
								allowEmpty
							/>
						) : (
							<Stack gap="xs" align="flex-start" py={4}>
								<Text size="xs" c="dimmed">
									Do nothing and continue.
								</Text>
								<Button
									size="compact-xs"
									variant="light"
									color="gray"
									radius="xl"
									leftSection={<IconPlus size={12} />}
									onClick={() =>
										onChange({
											...step,
											otherwise: [makeStarterStep('respond', { ...ctx, depth: ctx.depth + 1 })],
										})
									}
								>
									Add “Otherwise” step
								</Button>
							</Stack>
						)}
					</Paper>
				</SimpleGrid>
			</Stack>
		</Paper>
	);
}

function StepActions({
	index,
	total,
	canDelete,
	onMove,
	onRemove,
}: {
	index: number;
	total: number;
	canDelete: boolean;
	onMove: (delta: -1 | 1) => void;
	onRemove: () => void;
}) {
	return (
		<Group gap={2} wrap="nowrap">
			<Tooltip label="Move up">
				<ActionIcon
					size="xs"
					variant="subtle"
					color="gray"
					disabled={index === 0}
					onClick={(e) => {
						e.stopPropagation();
						onMove(-1);
					}}
				>
					<IconArrowUp size={13} />
				</ActionIcon>
			</Tooltip>
			<Tooltip label="Move down">
				<ActionIcon
					size="xs"
					variant="subtle"
					color="gray"
					disabled={index === total - 1}
					onClick={(e) => {
						e.stopPropagation();
						onMove(1);
					}}
				>
					<IconArrowDown size={13} />
				</ActionIcon>
			</Tooltip>
			<Tooltip label="Delete step">
				<ActionIcon
					size="xs"
					variant="subtle"
					color="red"
					disabled={!canDelete}
					onClick={(e) => {
						e.stopPropagation();
						onRemove();
					}}
					aria-label="Delete step"
				>
					<IconTrash size={13} />
				</ActionIcon>
			</Tooltip>
		</Group>
	);
}

/** Single read-first WorkflowStep card: collapsed 1-line summary by default, click to expand. */
function StepCard({
	step,
	index,
	total,
	ctx,
	expanded,
	onToggleExpand,
	canDelete,
	onChange,
	onMove,
	onRemove,
}: {
	step: WorkflowStep;
	index: number;
	total: number;
	ctx: StepContext;
	expanded: boolean;
	onToggleExpand: () => void;
	canDelete: boolean;
	onChange: (next: WorkflowStep) => void;
	onMove: (delta: -1 | 1) => void;
	onRemove: () => void;
}) {
	const meta = STEP_META[step.step];
	const recordTypeOptions = useMemo(
		() =>
			Object.values(ctx.recordTypes).map((rt) => ({
				value: rt.name,
				label: rt.pluralLabel,
			})),
		[ctx.recordTypes],
	);

	const summary = summarizeStep(step, ctx);

	return (
		<Paper
			withBorder
			p="sm"
			radius="md"
			style={{
				borderColor: expanded
					? `color-mix(in srgb, var(--mantine-color-${meta.color}-6) 45%, var(--mantine-color-default-border))`
					: undefined,
				background: 'var(--mantine-color-body)',
			}}
		>
			<Stack gap="xs">
				<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
					<UnstyledButton onClick={onToggleExpand} style={{ flex: 1, minWidth: 0 }}>
						<Group gap="xs" wrap="nowrap" align="center">
							{expanded ? (
								<IconChevronDown size={14} color="var(--mantine-color-dimmed)" style={{ flexShrink: 0 }} />
							) : (
								<IconChevronRight size={14} color="var(--mantine-color-dimmed)" style={{ flexShrink: 0 }} />
							)}
							<Badge size="xs" variant="light" color={meta.color} leftSection={meta.icon} style={{ flexShrink: 0 }}>
								{index + 1}. {meta.label}
							</Badge>
							{!expanded && (
								<Text size="xs" c="dimmed" truncate>
									{summary}
								</Text>
							)}
							{'id' in step && step.id && (
								<Badge size="xs" variant="outline" color="gray" style={{ flexShrink: 0 }}>
									as {step.id}
								</Badge>
							)}
						</Group>
					</UnstyledButton>
					<StepActions index={index} total={total} canDelete={canDelete} onMove={onMove} onRemove={onRemove} />
				</Group>

				<Collapse expanded={expanded}>
					<Stack gap="xs" pt="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
						{step.step === 'updateRecord' && (
							<RecordMutationStepForm
								kind="updateRecord"
								recordType={step.recordType}
								recordId={step.recordId}
								stepId={step.id}
								values={step.values}
								recordTypeOptions={recordTypeOptions}
								ctx={ctx}
								onChange={(patch) => onChange({ ...step, ...patch })}
							/>
						)}

						{step.step === 'createRecord' && (
							<RecordMutationStepForm
								kind="createRecord"
								recordType={step.recordType}
								stepId={step.id}
								values={step.values}
								recordTypeOptions={recordTypeOptions}
								ctx={ctx}
								onChange={(patch) => onChange({ ...step, ...patch })}
							/>
						)}

						{step.step === 'deleteRecord' && (
							<DeleteRecordStepForm step={step} recordTypeOptions={recordTypeOptions} ctx={ctx} onChange={onChange} />
						)}

						{step.step === 'findRecords' && (
							<FindRecordsStepForm step={step} recordTypeOptions={recordTypeOptions} ctx={ctx} onChange={onChange} />
						)}

						{step.step === 'ai' && <AiStepForm step={step} ctx={ctx} onChange={onChange} />}

						{step.step === 'forEach' && <ForEachStepForm step={step} ctx={ctx} onChange={onChange} />}

						{step.step === 'sendNotification' && <SendNotificationStepForm step={step} ctx={ctx} onChange={onChange} />}

						{step.step === 'respond' && (
							<Stack gap={4}>
								<Text size="xs" fw={500}>
									Confirmation message shown to the user
								</Text>
								<StepValuePicker
									value={step.message}
									onChange={(message) => onChange({ ...step, message })}
									ctx={ctx}
									placeholder="e.g. Updated {{ record.title }}."
								/>
							</Stack>
						)}
					</Stack>
				</Collapse>
			</Stack>
		</Paper>
	);
}

/** Form for `updateRecord` and `createRecord` with progressive disclosure for step ID & custom record ID. */
function RecordMutationStepForm({
	kind,
	recordType,
	recordId,
	stepId,
	values,
	recordTypeOptions,
	ctx,
	onChange,
}: {
	kind: 'updateRecord' | 'createRecord';
	recordType: string;
	recordId?: StepValue;
	stepId?: string;
	values: Record<string, StepValue>;
	recordTypeOptions: { value: string; label: string }[];
	ctx: StepContext;
	onChange: (patch: {
		recordType?: string;
		recordId?: StepValue;
		id?: string;
		values?: Record<string, StepValue>;
	}) => void;
}) {
	const rt = ctx.recordTypes[recordType];
	const fields = useMemo(() => writableFields(rt), [rt]);
	const fieldByName = useMemo(() => new Map(fields.map((f) => [f.name, f])), [fields]);
	const entries = Object.entries(values);
	const customRecordId = recordId !== undefined;

	const [showTargetId, setShowTargetId] = useState(customRecordId);
	const [showStepId, setShowStepId] = useState(Boolean(stepId));

	const setEntries = (next: [string, StepValue][]) => {
		onChange({ values: Object.fromEntries(next) });
	};

	const unusedField = fields.find((f) => !(f.name in values));

	return (
		<Stack gap="xs">
			<Select
				size="xs"
				label={kind === 'createRecord' ? 'Create a new record in' : 'Update record in'}
				searchable
				allowDeselect={false}
				data={recordTypeOptions}
				value={recordType || null}
				onChange={(val) => {
					if (!val) return;
					const nextRt = ctx.recordTypes[val];
					const first = writableFields(nextRt)[0];
					onChange({
						recordType: val,
						values: first ? { [first.name]: defaultLiteralForField(first) } : {},
					});
				}}
			/>

			<Stack gap={6}>
				<Text size="xs" fw={500}>
					Fields to set
				</Text>
				{entries.map(([fieldName, val], idx) => {
					const fieldDef = fieldByName.get(fieldName);
					const fieldOptions = fields
						.filter((f) => f.name === fieldName || !(f.name in values))
						.map((f) => ({ value: f.name, label: f.label }));
					if (fieldName && !fieldOptions.some((o) => o.value === fieldName)) {
						fieldOptions.unshift({ value: fieldName, label: fieldName });
					}
					return (
						<Group key={`${idx}-${fieldName}`} gap="xs" align="flex-start" wrap="wrap">
							<Select
								size="xs"
								style={{ width: 170, flexShrink: 0 }}
								searchable
								allowDeselect={false}
								data={fieldOptions}
								value={fieldName}
								onChange={(nextName) => {
									if (!nextName) return;
									const nextDef = fieldByName.get(nextName);
									const nextEntries: [string, StepValue][] = entries.map(([k, v], i) =>
										i === idx ? [nextName, defaultLiteralForField(nextDef)] : [k, v],
									);
									setEntries(nextEntries);
								}}
								aria-label="Field to set"
							/>
							<div style={{ flex: 1, minWidth: 200 }}>
								<StepValuePicker
									value={val}
									field={fieldDef}
									ctx={ctx}
									onChange={(nextVal) => setEntries(entries.map(([k, v], i) => (i === idx ? [k, nextVal] : [k, v])))}
								/>
							</div>
							<ActionIcon
								size="sm"
								variant="subtle"
								color="gray"
								mt={2}
								disabled={entries.length <= 1}
								onClick={() => setEntries(entries.filter((_, i) => i !== idx))}
								aria-label="Remove field"
							>
								<IconTrash size={13} />
							</ActionIcon>
						</Group>
					);
				})}
				<Group>
					<Button
						size="compact-xs"
						variant="subtle"
						leftSection={<IconPlus size={13} />}
						disabled={!unusedField}
						onClick={() => {
							if (!unusedField) return;
							setEntries([...entries, [unusedField.name, defaultLiteralForField(unusedField)]]);
						}}
					>
						Set another field
					</Button>
				</Group>
			</Stack>

			<MoreOptionsRow
				items={[
					...(kind === 'updateRecord'
						? [
								{
									key: 'target',
									label: customRecordId ? 'Specific record ID' : 'Target a different record',
									active: customRecordId,
									open: showTargetId,
									onToggle: () => setShowTargetId((o) => !o),
								},
							]
						: []),
					{
						key: 'stepId',
						label: stepId ? `Saved as "${stepId}"` : 'Reuse result in later steps',
						active: Boolean(stepId),
						open: showStepId,
						onToggle: () => setShowStepId((o) => !o),
					},
				]}
			/>

			{kind === 'updateRecord' && (
				<Collapse expanded={showTargetId}>
					<Paper withBorder p="xs" radius="sm" bg="var(--mantine-color-default-hover)">
						<Stack gap="xs">
							<Group justify="space-between" align="center" wrap="wrap">
								<Text size="xs" fw={500}>
									Which record to update
								</Text>
								<SegmentedControl
									size="xs"
									value={customRecordId ? 'custom' : 'current'}
									onChange={(m) =>
										onChange({
											recordId: m === 'current' ? undefined : { ref: 'record.id' },
										})
									}
									data={[
										{ value: 'current', label: ctx.loopRecordType ? 'Current loop item' : 'Current record' },
										{ value: 'custom', label: 'Specific record ID' },
									]}
								/>
							</Group>
							{customRecordId && (
								<StepValuePicker
									value={recordId ?? { ref: 'record.id' }}
									onChange={(v) => onChange({ recordId: v })}
									ctx={ctx}
									placeholder="Record ID"
								/>
							)}
						</Stack>
					</Paper>
				</Collapse>
			)}

			<Collapse expanded={showStepId}>
				<TextInput
					size="xs"
					label="Name this result for later steps"
					placeholder={kind === 'createRecord' ? 'e.g. new_task' : 'e.g. updated_deal'}
					value={stepId ?? ''}
					onChange={(e) => onChange({ id: e.currentTarget.value || undefined })}
				/>
			</Collapse>
		</Stack>
	);
}

/** Form for `deleteRecord` with progressive disclosure for custom record ID. */
function DeleteRecordStepForm({
	step,
	recordTypeOptions,
	ctx,
	onChange,
}: {
	step: Extract<WorkflowStep, { step: 'deleteRecord' }>;
	recordTypeOptions: { value: string; label: string }[];
	ctx: StepContext;
	onChange: (next: WorkflowStep) => void;
}) {
	const customRecordId = step.recordId !== undefined;
	const [showTarget, setShowTarget] = useState(customRecordId);

	return (
		<Stack gap="xs">
			<Select
				size="xs"
				label="Record type to delete"
				searchable
				allowDeselect={false}
				data={recordTypeOptions}
				value={step.recordType || null}
				onChange={(val) => {
					if (val) onChange({ ...step, recordType: val });
				}}
			/>
			<MoreOptionsRow
				items={[
					{
						key: 'target',
						label: customRecordId ? 'Specific record ID' : 'Target a specific record ID',
						active: customRecordId,
						open: showTarget,
						onToggle: () => setShowTarget((o) => !o),
					},
				]}
			/>
			<Collapse expanded={showTarget}>
				<Stack gap="xs">
					<SegmentedControl
						size="xs"
						value={customRecordId ? 'custom' : 'current'}
						onChange={(m) =>
							onChange({
								...step,
								recordId: m === 'current' ? undefined : { ref: 'record.id' },
							})
						}
						data={[
							{ value: 'current', label: ctx.loopRecordType ? 'Current loop item' : 'Current record' },
							{ value: 'custom', label: 'Specific record ID' },
						]}
					/>
					{customRecordId && (
						<StepValuePicker
							value={step.recordId ?? { ref: 'record.id' }}
							onChange={(recordId) => onChange({ ...step, recordId })}
							ctx={ctx}
							placeholder="Record ID"
						/>
					)}
				</Stack>
			</Collapse>
		</Stack>
	);
}

/** Form for `findRecords` with progressive disclosure for sort, max limit, and step id. */
function FindRecordsStepForm({
	step,
	recordTypeOptions,
	ctx,
	onChange,
}: {
	step: Extract<WorkflowStep, { step: 'findRecords' }>;
	recordTypeOptions: { value: string; label: string }[];
	ctx: StepContext;
	onChange: (next: WorkflowStep) => void;
}) {
	const rt = ctx.recordTypes[step.recordType];
	const sortableFields = useMemo(
		() => (rt?.fields ?? []).filter((f) => f.capabilities.sort).map((f) => ({ value: f.name, label: f.label })),
		[rt],
	);
	const firstSort = step.sort?.[0];
	const [showSortLimit, setShowSortLimit] = useState(Boolean(firstSort || (step.limit && step.limit !== 100)));
	const [showStepId, setShowStepId] = useState(false);

	return (
		<Stack gap="xs">
			<Select
				size="xs"
				label="Find records in"
				searchable
				allowDeselect={false}
				data={recordTypeOptions}
				value={step.recordType || null}
				onChange={(val) => {
					if (val) onChange({ ...step, recordType: val, filter: undefined, sort: undefined });
				}}
			/>

			{rt && (
				<div>
					<Text size="xs" fw={500} mb={4}>
						Only include {rt.pluralLabel.toLowerCase()} matching
					</Text>
					<ConditionBuilder
						fields={rt.fields}
						value={step.filter}
						onChange={(filter) => onChange({ ...step, filter })}
						allowCurrentUser
						emptyText={`Matches all ${rt.pluralLabel.toLowerCase()}.`}
						addLabel="Add filter"
					/>
				</div>
			)}

			<MoreOptionsRow
				items={[
					{
						key: 'sort',
						label: firstSort ? `Sorted · max ${step.limit ?? 100}` : 'Sort order & max records',
						active: Boolean(firstSort || (step.limit && step.limit !== 100)),
						open: showSortLimit,
						onToggle: () => setShowSortLimit((o) => !o),
					},
					{
						key: 'id',
						label: `Result name: ${step.id}`,
						active: false,
						open: showStepId,
						onToggle: () => setShowStepId((o) => !o),
					},
				]}
			/>

			<Collapse expanded={showSortLimit}>
				<Group grow align="flex-end" gap="xs">
					<Select
						size="xs"
						label="Sort by"
						placeholder="Default order"
						clearable
						searchable
						data={sortableFields}
						value={firstSort?.field ?? null}
						onChange={(field) =>
							onChange({
								...step,
								sort: field ? [{ field, direction: firstSort?.direction ?? 'asc' }] : undefined,
							})
						}
					/>
					{firstSort && (
						<SegmentedControl
							size="xs"
							value={firstSort.direction}
							onChange={(dir) =>
								onChange({
									...step,
									sort: [{ field: firstSort.field, direction: dir as 'asc' | 'desc' }],
								})
							}
							data={[
								{ value: 'asc', label: 'A → Z' },
								{ value: 'desc', label: 'Z → A' },
							]}
						/>
					)}
					<NumberInput
						size="xs"
						label="Max records"
						min={1}
						max={200}
						value={step.limit ?? 100}
						onChange={(n) => onChange({ ...step, limit: typeof n === 'number' ? n : 100 })}
					/>
				</Group>
			</Collapse>

			<Collapse expanded={showStepId}>
				<TextInput
					size="xs"
					label="Result name (used in later steps)"
					placeholder="e.g. open_tasks"
					value={step.id}
					onChange={(e) => onChange({ ...step, id: e.currentTarget.value })}
				/>
			</Collapse>
		</Stack>
	);
}

const AI_OUTPUT_TYPE_OPTIONS: { value: AiOutputField['type']; label: string }[] = [
	{ value: 'text', label: 'Short text' },
	{ value: 'longText', label: 'Long text' },
	{ value: 'richText', label: 'Rich text / Markdown' },
	{ value: 'number', label: 'Number' },
	{ value: 'boolean', label: 'Yes / No' },
	{ value: 'date', label: 'Date (YYYY-MM-DD)' },
	{ value: 'select', label: 'Single choice' },
	{ value: 'multiSelect', label: 'Multiple choices' },
];

/** Form for `ai`: prompt, optional image/PDF attachments, structured output fields, and advanced system/token options. */
function AiStepForm({
	step,
	ctx,
	onChange,
}: {
	step: Extract<WorkflowStep, { step: 'ai' }>;
	ctx: StepContext;
	onChange: (next: WorkflowStep) => void;
}) {
	const [showAdvanced, setShowAdvanced] = useState(Boolean(step.system || step.maxTokens));
	const outputEntries = Object.entries(step.output ?? {});
	const attachments = step.attachments ?? [];

	const updateOutput = (entries: [string, AiOutputField][]) => {
		const next: Record<string, AiOutputField> = {};
		for (const [k, v] of entries) {
			if (k) next[k] = v;
		}
		onChange({ ...step, output: Object.keys(next).length ? next : undefined });
	};

	const addOutputField = () => {
		let n = outputEntries.length + 1;
		while (step.output?.[`field_${n}`]) n++;
		updateOutput([...outputEntries, [`field_${n}`, { type: 'text', description: '' }]]);
	};

	return (
		<Stack gap="xs">
			<TextInput
				size="xs"
				label="Save result as"
				placeholder="e.g. extracted"
				value={step.id}
				onChange={(e) => onChange({ ...step, id: e.currentTarget.value })}
			/>

			<Stack gap={4}>
				<Text size="xs" fw={500}>
					Prompt
				</Text>
				<StepValuePicker
					value={step.prompt}
					onChange={(prompt) => onChange({ ...step, prompt })}
					ctx={ctx}
					placeholder="e.g. Extract vendor, total, date and category from this receipt."
				/>
			</Stack>

			<Stack gap={4}>
				<Group justify="space-between" align="center">
					<Text size="xs" fw={500}>
						Image / PDF attachments (up to 4)
					</Text>
					{attachments.length < 4 && (
						<Button
							size="compact-xs"
							variant="subtle"
							leftSection={<IconPlus size={12} />}
							onClick={() => {
								const fileField = ctx.primaryRecordType?.fields.find((f) => f.type === 'file');
								const nextVal: StepValue = fileField ? { ref: `record.${fileField.name}` } : { ref: 'record.photo' };
								onChange({ ...step, attachments: [...attachments, nextVal] });
							}}
						>
							Add file
						</Button>
					)}
				</Group>
				{attachments.map((att, idx) => (
					<Group key={idx} gap="xs" align="center" wrap="nowrap">
						<div style={{ flex: 1, minWidth: 0 }}>
							<StepValuePicker
								value={att}
								onChange={(val) => onChange({ ...step, attachments: attachments.map((a, i) => (i === idx ? val : a)) })}
								ctx={ctx}
								placeholder="Pick a file field (e.g. record.photo)"
							/>
						</div>
						<ActionIcon
							size="xs"
							variant="subtle"
							color="red"
							aria-label="Remove attachment"
							onClick={() => {
								const next = attachments.filter((_, i) => i !== idx);
								onChange({ ...step, attachments: next.length ? next : undefined });
							}}
						>
							<IconX size={13} />
						</ActionIcon>
					</Group>
				))}
			</Stack>

			<Stack gap={4}>
				<Group justify="space-between" align="center">
					<Text size="xs" fw={500}>
						Structured output fields (optional)
					</Text>
					<Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={12} />} onClick={addOutputField}>
						Add field
					</Button>
				</Group>
				{outputEntries.map(([name, spec], idx) => (
					<Paper key={idx} withBorder radius="sm" p="xs">
						<Stack gap={6}>
							<Group gap="xs" wrap="nowrap" align="flex-end">
								<TextInput
									size="xs"
									label="Field name"
									value={name}
									style={{ flex: 1 }}
									onChange={(e) => {
										const nextName = e.currentTarget.value.replace(/[^a-z0-9_]/g, '_');
										updateOutput(outputEntries.map(([k, v], i) => (i === idx ? [nextName, v] : [k, v])));
									}}
								/>
								<Select
									size="xs"
									label="Type"
									data={AI_OUTPUT_TYPE_OPTIONS}
									value={spec.type}
									w={165}
									onChange={(v) => {
										if (!v) return;
										const nextSpec: AiOutputField = { ...spec, type: v as AiOutputField['type'] };
										updateOutput(outputEntries.map(([k, val], i) => (i === idx ? [k, nextSpec] : [k, val])));
									}}
								/>
								<ActionIcon
									size="sm"
									variant="subtle"
									color="red"
									aria-label="Remove output field"
									onClick={() => updateOutput(outputEntries.filter((_, i) => i !== idx))}
								>
									<IconX size={14} />
								</ActionIcon>
							</Group>
							<TextInput
								size="xs"
								placeholder="What should AI put here? (optional description)"
								value={spec.description ?? ''}
								onChange={(e) => {
									const desc = e.currentTarget.value;
									const nextSpec: AiOutputField = {
										...spec,
										...(desc ? { description: desc } : { description: undefined }),
									};
									updateOutput(outputEntries.map(([k, val], i) => (i === idx ? [k, nextSpec] : [k, val])));
								}}
							/>
						</Stack>
					</Paper>
				))}
			</Stack>

			<MoreOptionsRow
				items={[
					{
						key: 'advanced',
						label: 'System prompt & max tokens',
						active: Boolean(step.system || step.maxTokens),
						open: showAdvanced,
						onToggle: () => setShowAdvanced((s) => !s),
					},
				]}
			/>

			<Collapse expanded={showAdvanced}>
				<Stack gap="xs">
					<Stack gap={4}>
						<Text size="xs" fw={500}>
							System instructions
						</Text>
						<StepValuePicker
							value={step.system ?? ''}
							onChange={(val) => onChange({ ...step, system: val === '' ? undefined : val })}
							ctx={ctx}
							placeholder="Optional role or formatting rules"
						/>
					</Stack>
					<NumberInput
						size="xs"
						label="Max output tokens"
						min={64}
						max={4096}
						value={step.maxTokens ?? 2048}
						onChange={(n) => onChange({ ...step, maxTokens: typeof n === 'number' ? n : undefined })}
					/>
				</Stack>
			</Collapse>
		</Stack>
	);
}

/** Form for `forEach` (recursive). */
function ForEachStepForm({
	step,
	ctx,
	onChange,
}: {
	step: Extract<WorkflowStep, { step: 'forEach' }>;
	ctx: StepContext;
	onChange: (next: WorkflowStep) => void;
}) {
	const quickSources = useMemo(() => {
		const list: { value: string; label: string; recordType?: string }[] = [];
		if (ctx.isBulk) {
			list.push({
				value: 'records',
				label: `Selected ${ctx.primaryRecordType?.pluralLabel ?? 'records'} (bulk action)`,
				recordType: ctx.primaryRecordType?.name,
			});
		}
		for (const p of ctx.priorSteps) {
			if (p.kind === 'find') {
				const rtLabel = p.recordType ? (ctx.recordTypes[p.recordType]?.pluralLabel ?? p.recordType) : 'records';
				list.push({
					value: `steps.${p.id}.items`,
					label: `Results from "${p.id}" (${rtLabel})`,
					recordType: p.recordType,
				});
			}
		}
		return list;
	}, [ctx.isBulk, ctx.primaryRecordType, ctx.priorSteps, ctx.recordTypes]);

	const currentRef =
		step.over && typeof step.over === 'object' && !Array.isArray(step.over) && 'ref' in step.over
			? step.over.ref
			: undefined;
	const matchedQuick = quickSources.find((q) => q.value === currentRef);
	const loopRt = matchedQuick?.recordType ? ctx.recordTypes[matchedQuick.recordType] : ctx.primaryRecordType;

	const selectData = [
		...quickSources.map((q) => ({ value: q.value, label: q.label })),
		{ value: '__custom__', label: 'Custom list…' },
	];

	return (
		<Stack gap="xs">
			<Select
				size="xs"
				label="Repeat for each item in"
				allowDeselect={false}
				data={selectData}
				value={matchedQuick ? matchedQuick.value : '__custom__'}
				onChange={(val) => {
					if (!val || val === '__custom__') return;
					onChange({ ...step, over: { ref: val } });
				}}
			/>
			{!matchedQuick && (
				<StepValuePicker
					value={step.over}
					onChange={(over) => onChange({ ...step, over })}
					ctx={ctx}
					placeholder="e.g. steps.open_tasks.items"
				/>
			)}

			<div
				style={{
					borderLeft: '3px solid var(--mantine-color-violet-5)',
					paddingLeft: 12,
					marginTop: 4,
				}}
			>
				<Text size="xs" fw={600} c="dimmed" mb={6}>
					For each item, do:
				</Text>
				<StepListEditor
					steps={step.steps}
					ctx={{ ...ctx, loopRecordType: loopRt, depth: ctx.depth + 1 }}
					onChange={(nextSteps) => onChange({ ...step, steps: nextSteps })}
					allowEmpty={false}
				/>
			</div>
		</Stack>
	);
}

/** Form for `sendNotification` with smart recipient quick-picks & `+ More options` disclosure. */
function SendNotificationStepForm({
	step,
	ctx,
	onChange,
}: {
	step: Extract<WorkflowStep, { step: 'sendNotification' }>;
	ctx: StepContext;
	onChange: (next: WorkflowStep) => void;
}) {
	const [bodyOpen, setBodyOpen] = useState(Boolean(step.body !== undefined));
	const [linkOpen, setLinkOpen] = useState(Boolean(step.path !== undefined));

	const recipientOptions = useMemo(() => {
		const opts: { value: string; label: string; stepValue: StepValue }[] = [
			{ value: 'ctx:currentUser', label: 'Current user', stepValue: { context: 'currentUser' } },
		];
		for (const f of ctx.primaryRecordType?.fields ?? []) {
			if (f.type === 'reference' && f.reference?.targets.includes(MEMBER_TARGET)) {
				opts.push({
					value: `ref:record.${f.name}`,
					label: `${ctx.primaryRecordType?.label ?? 'Record'}'s ${f.label}`,
					stepValue: { ref: `record.${f.name}` },
				});
			}
		}
		for (const f of ctx.loopRecordType?.fields ?? []) {
			if (f.type === 'reference' && f.reference?.targets.includes(MEMBER_TARGET)) {
				opts.push({
					value: `ref:item.${f.name}`,
					label: `Current item's ${f.label}`,
					stepValue: { ref: `item.${f.name}` },
				});
			}
		}
		for (const inp of ctx.actionInputs) {
			if (inp.type === 'reference' && inp.reference?.targets.includes(MEMBER_TARGET)) {
				opts.push({
					value: `ref:input.${inp.name}`,
					label: `Answer: ${inp.label}`,
					stepValue: { ref: `input.${inp.name}` },
				});
			}
		}
		return opts;
	}, [ctx.primaryRecordType, ctx.loopRecordType, ctx.actionInputs]);

	const matchedRecipient = recipientOptions.find((o) => JSON.stringify(o.stepValue) === JSON.stringify(step.to));

	return (
		<Stack gap="xs">
			<Select
				size="xs"
				label="Send to"
				allowDeselect={false}
				data={[
					...recipientOptions.map((o) => ({ value: o.value, label: o.label })),
					{ value: '__custom__', label: 'Custom person…' },
				]}
				value={matchedRecipient ? matchedRecipient.value : '__custom__'}
				onChange={(val) => {
					const found = recipientOptions.find((o) => o.value === val);
					if (found) onChange({ ...step, to: found.stepValue });
				}}
			/>
			{!matchedRecipient && (
				<StepValuePicker
					value={step.to}
					onChange={(to) => onChange({ ...step, to })}
					ctx={ctx}
					placeholder="Member ID"
				/>
			)}

			<div>
				<Text size="xs" fw={500} mb={4}>
					Headline
				</Text>
				<StepValuePicker
					value={step.title}
					onChange={(title) => onChange({ ...step, title })}
					ctx={ctx}
					placeholder="e.g. {{ record.title }} needs your review"
				/>
			</div>

			<MoreOptionsRow
				items={[
					{
						key: 'body',
						label: 'Message body',
						active: Boolean(step.body),
						open: bodyOpen,
						onToggle: () => setBodyOpen((o) => !o),
					},
					{
						key: 'link',
						label: 'Link destination',
						active: Boolean(step.path),
						open: linkOpen,
						onToggle: () => setLinkOpen((o) => !o),
					},
				]}
			/>

			<Collapse expanded={bodyOpen}>
				<Stack gap={4}>
					<Text size="xs" fw={500}>
						Message body
					</Text>
					<StepValuePicker
						value={step.body ?? ''}
						onChange={(body) => onChange({ ...step, body: body === '' ? undefined : body })}
						ctx={ctx}
						placeholder="Optional details shown inside the notification"
					/>
				</Stack>
			</Collapse>

			<Collapse expanded={linkOpen}>
				<Stack gap={4}>
					<Text size="xs" fw={500}>
						Open-in-app link (defaults to this app)
					</Text>
					<StepValuePicker
						value={step.path ?? ''}
						onChange={(path) => onChange({ ...step, path: path === '' ? undefined : path })}
						ctx={ctx}
						placeholder="Defaults to this app"
					/>
				</Stack>
			</Collapse>
		</Stack>
	);
}

/**
 * Smart Single-Control `StepValue` picker:
 * Replaces the 5-button SegmentedControl with one clean input + a `{+}` dynamic token menu.
 */
function StepValuePicker({
	value,
	field,
	ctx,
	placeholder,
	onChange,
}: {
	value: StepValue;
	field?: ResolvedField;
	ctx: StepContext;
	placeholder?: string;
	onChange: (next: StepValue) => void;
}) {
	const mode = getValueMode(value);

	const refGroups = useMemo(() => {
		const groups: { group: string; items: { value: string; label: string }[] }[] = [];
		if (ctx.primaryRecordType) {
			groups.push({
				group: `Triggering ${ctx.primaryRecordType.label}`,
				items: [
					...ctx.primaryRecordType.fields.slice(0, 12).map((f) => ({
						value: `record.${f.name}`,
						label: `${ctx.primaryRecordType?.label}'s ${f.label}`,
					})),
					{ value: 'record.id', label: `${ctx.primaryRecordType.label} ID` },
				],
			});
		}
		if (ctx.loopRecordType) {
			groups.push({
				group: `Current loop item (${ctx.loopRecordType.label})`,
				items: [
					...ctx.loopRecordType.fields.slice(0, 10).map((f) => ({
						value: `item.${f.name}`,
						label: `Item's ${f.label}`,
					})),
					{ value: 'item.id', label: 'Item ID' },
				],
			});
		}
		if (ctx.actionInputs.length > 0) {
			groups.push({
				group: 'Action answers',
				items: ctx.actionInputs.map((inp) => ({
					value: `input.${inp.name}`,
					label: `Answer: ${inp.label}`,
				})),
			});
		}
		if (ctx.priorSteps.length > 0) {
			const stepItems: { value: string; label: string }[] = [];
			for (const p of ctx.priorSteps) {
				if (p.kind === 'find') {
					stepItems.push(
						{ value: `steps.${p.id}.count`, label: `${p.id}: count` },
						{ value: `steps.${p.id}.first.id`, label: `${p.id}: first record ID` },
						{ value: `steps.${p.id}.items`, label: `${p.id}: all items` },
					);
				} else if (p.kind === 'ai') {
					for (const f of p.outputFields ?? []) {
						stepItems.push({ value: `steps.${p.id}.${f}`, label: `${p.id}: ${f}` });
					}
					stepItems.push({ value: `steps.${p.id}.text`, label: `${p.id}: raw text` });
				} else {
					stepItems.push({ value: `steps.${p.id}.id`, label: `${p.id}: record ID` });
				}
			}
			groups.push({ group: 'Earlier steps', items: stepItems });
		}
		return groups;
	}, [ctx.primaryRecordType, ctx.loopRecordType, ctx.actionInputs, ctx.priorSteps]);

	const labelForRef = (path: string) => {
		for (const g of refGroups) {
			const hit = g.items.find((i) => i.value === path);
			if (hit) return hit.label;
		}
		return path;
	};

	const templateTokens = useMemo(() => {
		const out: { label: string; expr: string }[] = [];
		for (const f of (ctx.primaryRecordType?.fields ?? []).slice(0, 4)) {
			out.push({ label: f.label, expr: `{{ record.${f.name} }}` });
		}
		for (const inp of ctx.actionInputs.slice(0, 4)) {
			out.push({ label: inp.label, expr: `{{ input.${inp.name} }}` });
		}
		return out;
	}, [ctx.primaryRecordType, ctx.actionInputs]);

	const tokenMenu = (
		<Menu shadow="md" width={250} withinPortal position="bottom-end">
			<Menu.Target>
				<Tooltip label="Use a dynamic value (record field, person, date, or formula)">
					<ActionIcon
						size="sm"
						variant={mode === 'literal' ? 'light' : 'filled'}
						color={mode === 'literal' ? 'grape' : 'sharable'}
						aria-label="Insert dynamic value"
					>
						<IconVariable size={14} />
					</ActionIcon>
				</Tooltip>
			</Menu.Target>
			<Menu.Dropdown style={{ maxHeight: 320, overflowY: 'auto' }}>
				{mode !== 'literal' && (
					<>
						<Menu.Item onClick={() => onChange(defaultLiteralForField(field))}>Type a fixed value instead</Menu.Item>
						<Menu.Divider />
					</>
				)}
				<Menu.Label>Context</Menu.Label>
				<Menu.Item onClick={() => onChange({ context: 'currentUser' })}>Current user</Menu.Item>
				<Menu.Item onClick={() => onChange({ context: 'today' })}>Today's date</Menu.Item>
				<Menu.Item onClick={() => onChange({ context: 'now' })}>Current date &amp; time</Menu.Item>

				{refGroups.map((g) => (
					<div key={g.group}>
						<Menu.Divider />
						<Menu.Label>{g.group}</Menu.Label>
						{g.items.map((item) => (
							<Menu.Item
								key={item.value}
								onClick={() => {
									if (mode === 'template') {
										onChange({ template: `${readTemplate(value)}{{ ${item.value} }}` });
									} else {
										onChange({ ref: item.value });
									}
								}}
							>
								{item.label}
							</Menu.Item>
						))}
					</div>
				))}

				<Menu.Divider />
				<Menu.Label>Advanced</Menu.Label>
				<Menu.Item
					onClick={() =>
						onChange({
							template: mode === 'template' ? readTemplate(value) : typeof value === 'string' ? value : '',
						})
					}
				>
					Mix text &amp; fields (Template)
				</Menu.Item>
				<Menu.Item leftSection={<IconCode size={13} />} onClick={() => onChange({ cel: readCel(value) })}>
					Custom formula (CEL)
				</Menu.Item>
			</Menu.Dropdown>
		</Menu>
	);

	if (mode === 'ref' || mode === 'context') {
		const pillText = mode === 'context' ? CONTEXT_LABELS[readContext(value)] : labelForRef(readRef(value));
		return (
			<Group gap={6} wrap="nowrap" align="center">
				<Paper
					withBorder
					px={8}
					py={4}
					radius="sm"
					style={{
						flex: 1,
						minWidth: 0,
						background: 'color-mix(in srgb, var(--mantine-color-grape-6) 8%, var(--mantine-color-body))',
						borderColor: 'color-mix(in srgb, var(--mantine-color-grape-6) 28%, var(--mantine-color-default-border))',
					}}
				>
					<Group justify="space-between" align="center" wrap="nowrap" gap={6}>
						<Text size="xs" fw={600} truncate>
							{pillText}
						</Text>
						<ActionIcon
							size="xs"
							variant="subtle"
							color="gray"
							onClick={() => onChange(defaultLiteralForField(field))}
							aria-label="Clear dynamic value"
						>
							<IconX size={12} />
						</ActionIcon>
					</Group>
				</Paper>
				{tokenMenu}
			</Group>
		);
	}

	if (mode === 'template') {
		return (
			<Stack gap={4}>
				<Group gap={6} wrap="nowrap" align="center">
					<TextInput
						size="xs"
						style={{ flex: 1 }}
						placeholder={placeholder ?? 'e.g. Follow up on {{ record.title }}'}
						value={readTemplate(value)}
						onChange={(e) => onChange({ template: e.currentTarget.value })}
						aria-label="Text template"
					/>
					{tokenMenu}
				</Group>
				{templateTokens.length > 0 && (
					<Group gap={4} wrap="wrap">
						<Text size="xs" c="dimmed">
							Insert:
						</Text>
						{templateTokens.map((t) => (
							<Button
								key={t.expr}
								size="compact-xs"
								variant="default"
								radius="xl"
								onClick={() => onChange({ template: `${readTemplate(value)}${t.expr}` })}
							>
								+ {t.label}
							</Button>
						))}
					</Group>
				)}
			</Stack>
		);
	}

	if (mode === 'cel') {
		return (
			<Group gap={6} wrap="nowrap" align="center">
				<TextInput
					size="xs"
					style={{ flex: 1 }}
					leftSection={
						<Badge size="xs" variant="light" color="grape">
							fx
						</Badge>
					}
					leftSectionWidth={34}
					placeholder="e.g. record.amount * 0.1"
					value={readCel(value)}
					onChange={(e) => onChange({ cel: e.currentTarget.value })}
					aria-label="Formula expression"
				/>
				{tokenMenu}
			</Group>
		);
	}

	// Literal mode: clean native input + {+} button
	return (
		<Group gap={6} wrap="nowrap" align="center">
			<div style={{ flex: 1, minWidth: 0 }}>
				<LiteralInput value={value} field={field} placeholder={placeholder} onChange={onChange} />
			</div>
			{tokenMenu}
		</Group>
	);
}

/** Type-aware literal input when a target field's metadata is known. */
function LiteralInput({
	value,
	field,
	placeholder,
	onChange,
}: {
	value: StepValue;
	field?: ResolvedField;
	placeholder?: string;
	onChange: (next: StepValue) => void;
}) {
	if (field?.type === 'boolean') {
		return (
			<SegmentedControl
				size="xs"
				value={value === false ? 'no' : 'yes'}
				onChange={(v) => onChange(v === 'yes')}
				data={[
					{ value: 'yes', label: 'Yes' },
					{ value: 'no', label: 'No' },
				]}
			/>
		);
	}
	if (field?.type === 'select' && field.options?.length) {
		return (
			<Select
				size="xs"
				searchable
				allowDeselect={false}
				data={field.options.map((o) => ({ value: o.value, label: o.label }))}
				value={typeof value === 'string' ? value : null}
				onChange={(v) => onChange(v ?? '')}
				aria-label="Value"
			/>
		);
	}
	if (field?.type === 'multiSelect' && field.options?.length) {
		return (
			<MultiSelect
				size="xs"
				searchable
				data={field.options.map((o) => ({ value: o.value, label: o.label }))}
				value={Array.isArray(value) ? value.map(String) : []}
				onChange={(v) => onChange(v)}
				aria-label="Values"
			/>
		);
	}
	if (field && (field.type === 'number' || field.type === 'currency' || field.type === 'percent')) {
		return (
			<NumberInput
				size="xs"
				value={typeof value === 'number' ? value : 0}
				onChange={(n) => onChange(typeof n === 'number' ? n : 0)}
				aria-label="Number value"
			/>
		);
	}
	return (
		<TextInput
			size="xs"
			placeholder={placeholder ?? 'Type a value…'}
			value={typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)}
			onChange={(e) => onChange(e.currentTarget.value)}
			aria-label="Fixed value"
		/>
	);
}
