/**
 * Recursive visual step builder for Declarative Workflows & Actions (Phase 10b, E3).
 *
 * Edits all 8 `WorkflowStep` kinds (`updateRecord`, `createRecord`, `deleteRecord`, `findRecords`,
 * `forEach`, `if` with nested `do` / `otherwise`, `sendNotification`, `respond`), includes a compact
 * 5-mode `StepValue` picker (`literal`, `ref`, `context`, `template`, `cel`), trigger conditions
 * (`when` + `changedFields`), and automatically derives `capabilities.data` via `deriveWorkflowCapabilities`.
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
	Stack,
	Text,
	TextInput,
	Tooltip,
} from '@mantine/core';
import {
	type ActionInput,
	deriveWorkflowCapabilities,
	describeWorkflowSteps,
	type Filter,
	type FunctionDef,
	MEMBER_TARGET,
	type ResolvedField,
	type ResolvedRecordType,
	type StepValue,
	type WorkflowStep,
} from '@sharablework/metadata';
import {
	IconAlertCircle,
	IconArrowDown,
	IconArrowUp,
	IconBell,
	IconChevronDown,
	IconChevronRight,
	IconEdit,
	IconGitBranch,
	IconMessage,
	IconPlus,
	IconRepeat,
	IconSearch,
	IconTrash,
} from '@tabler/icons-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ConditionBuilder } from '../design/ConditionBuilder.tsx';

export interface WorkflowStepEditorProps {
	fn: FunctionDef;
	recordTypes: Record<string, ResolvedRecordType>;
	saving: boolean;
	error?: string;
	onSave: (patch: {
		steps: WorkflowStep[];
		capabilities: FunctionDef['capabilities'];
		when?: Filter | null;
		trigger?: FunctionDef['trigger'];
	}) => void;
}

type StepKind = WorkflowStep['step'];
type ValueMode = 'literal' | 'ref' | 'context' | 'template' | 'cel';

interface PriorStepInfo {
	id: string;
	kind: 'find' | 'record';
	recordType?: string;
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

const OPS_WORDS: Record<string, string> = {
	read: 'reads',
	create: 'adds',
	update: 'changes',
	delete: 'deletes',
};

const STEP_META: Record<StepKind, { label: string; color: string; icon: ReactNode }> = {
	updateRecord: { label: 'Update a record', color: 'blue', icon: <IconEdit size={14} /> },
	createRecord: { label: 'Create a record', color: 'teal', icon: <IconPlus size={14} /> },
	deleteRecord: { label: 'Delete a record', color: 'red', icon: <IconTrash size={14} /> },
	findRecords: { label: 'Find records', color: 'indigo', icon: <IconSearch size={14} /> },
	if: { label: 'If condition matches', color: 'violet', icon: <IconGitBranch size={14} /> },
	forEach: { label: 'For each item', color: 'grape', icon: <IconRepeat size={14} /> },
	sendNotification: { label: 'Send a notification', color: 'orange', icon: <IconBell size={14} /> },
	respond: { label: 'Show a message', color: 'cyan', icon: <IconMessage size={14} /> },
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

function collectActionInputs(fn: FunctionDef): ActionInput[] {
	if (fn.screens?.length) return fn.screens.flatMap((s) => s.inputs);
	return fn.inputs ?? [];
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
		case 'forEach': {
			const lastFind = [...ctx.priorSteps].reverse().find((s) => s.kind === 'find');
			const over: StepValue = lastFind
				? { ref: `steps.${lastFind.id}.items` }
				: ctx.isBulk
					? { ref: 'records' }
					: { ref: 'records' };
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

export function WorkflowStepEditor({ fn, recordTypes, saving, error, onSave }: WorkflowStepEditorProps) {
	const [steps, setSteps] = useState<WorkflowStep[]>(() => fn.steps ?? []);
	const [when, setWhen] = useState<Filter | undefined>(() => fn.when);
	const [changedFields, setChangedFields] = useState<string[]>(() =>
		fn.trigger.kind === 'event' ? (fn.trigger.changedFields ?? []) : [],
	);
	const [actionWhenOpen, setActionWhenOpen] = useState(Boolean(fn.when));

	const fnSignature = useMemo(
		() =>
			JSON.stringify({
				steps: fn.steps ?? [],
				when: fn.when ?? null,
				changedFields: fn.trigger.kind === 'event' ? (fn.trigger.changedFields ?? []) : [],
			}),
		[fn.steps, fn.when, fn.trigger],
	);

	useEffect(() => {
		setSteps(fn.steps ?? []);
		setWhen(fn.when);
		setChangedFields(fn.trigger.kind === 'event' ? (fn.trigger.changedFields ?? []) : []);
		if (fn.when) setActionWhenOpen(true);
	}, [fnSignature]);

	const triggerRts = useMemo(() => triggerRecordTypeNames(fn), [fn]);
	const primaryRt = triggerRts.length === 1 ? recordTypes[triggerRts[0]] : undefined;
	const actionInputs = useMemo(() => collectActionInputs(fn), [fn]);
	const isBulk = fn.trigger.kind === 'action' && Boolean(fn.trigger.bulk);

	const cleanedSteps = useMemo(() => steps.map(cleanStep), [steps]);
	const derivedCaps = useMemo(() => deriveWorkflowCapabilities(cleanedSteps, triggerRts), [cleanedSteps, triggerRts]);

	const labelOf = (name: string) => recordTypes[name]?.label ?? name.replace(/_/g, ' ');
	const summaryLines = useMemo(() => describeWorkflowSteps(cleanedSteps, labelOf), [cleanedSteps, recordTypes]);

	const savedChangedFields = fn.trigger.kind === 'event' ? (fn.trigger.changedFields ?? []) : [];
	const dirty =
		JSON.stringify({ steps: cleanedSteps, when: when ?? null, changedFields }) !==
		JSON.stringify({ steps: fn.steps ?? [], when: fn.when ?? null, changedFields: savedChangedFields });

	const handleSave = () => {
		const nextTrigger: FunctionDef['trigger'] | undefined =
			fn.trigger.kind === 'event'
				? (() => {
						const { changedFields: _old, ...rest } = fn.trigger;
						return changedFields.length ? { ...rest, changedFields } : rest;
					})()
				: undefined;

		onSave({
			steps: cleanedSteps,
			capabilities: { ...fn.capabilities, data: derivedCaps },
			when: when ?? null,
			...(nextTrigger ? { trigger: nextTrigger } : {}),
		});
	};

	const resetDraft = () => {
		setSteps(fn.steps ?? []);
		setWhen(fn.when);
		setChangedFields(savedChangedFields);
	};

	const rootCtx: StepContext = {
		recordTypes,
		primaryRecordType: primaryRt,
		actionInputs,
		priorSteps: [],
		isBulk,
		depth: 0,
	};

	const isEvent = fn.trigger.kind === 'event';
	const hasRecordUpdatedEvent = fn.trigger.kind === 'event' && fn.trigger.events.includes('record.updated');

	return (
		<Stack gap="md">
			{isEvent && primaryRt && (
				<Paper withBorder p="sm">
					<Stack gap="xs">
						<Text size="sm" fw={600}>
							When to run ({primaryRt.pluralLabel})
						</Text>
						{hasRecordUpdatedEvent && (
							<MultiSelect
								size="xs"
								label="Only when one of these fields changes (optional)"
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
								emptyText="Runs on every matching event."
								addLabel="Add trigger condition"
							/>
						</div>
					</Stack>
				</Paper>
			)}

			{!isEvent && primaryRt && (
				<Paper withBorder p="xs">
					<Stack gap="xs">
						<Group justify="space-between" align="center">
							<Button
								size="compact-xs"
								variant="subtle"
								color={when ? 'indigo' : 'gray'}
								leftSection={actionWhenOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
								onClick={() => setActionWhenOpen((o) => !o)}
							>
								Only run when {primaryRt.label.toLowerCase()} matches{when ? ' (active)' : ' (optional)'}
							</Button>
							{when && (
								<Button size="compact-xs" variant="subtle" color="gray" onClick={() => setWhen(undefined)}>
									Clear
								</Button>
							)}
						</Group>
						<Collapse expanded={actionWhenOpen}>
							<ConditionBuilder
								fields={primaryRt.fields}
								value={when}
								onChange={setWhen}
								allowCurrentUser
								emptyText={`Runs on any ${primaryRt.label.toLowerCase()}.`}
								addLabel="Add condition"
							/>
						</Collapse>
					</Stack>
				</Paper>
			)}

			<Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
				<Stack gap={6}>
					<Text size="xs" fw={600} c="dimmed" tt="uppercase">
						What this automation does
					</Text>
					{summaryLines.length > 0 ? (
						<Text size="xs">{summaryLines.map((line, idx) => `${idx + 1}. ${line}`).join(' → ')}</Text>
					) : (
						<Text size="xs" c="dimmed">
							No steps yet. Add a step below.
						</Text>
					)}
					<Group gap={6} wrap="wrap">
						<Text size="xs" c="dimmed">
							Auto-derived data access:
						</Text>
						{Object.keys(derivedCaps).length === 0 ? (
							<Badge size="xs" variant="light" color="gray">
								None
							</Badge>
						) : (
							Object.entries(derivedCaps).map(([rt, ops]) => (
								<Badge key={rt} size="xs" variant="light" color="teal">
									{ops.map((o) => OPS_WORDS[o] ?? o).join(', ')} {labelOf(rt)}
								</Badge>
							))
						)}
					</Group>
				</Stack>
			</Paper>

			<StepListEditor steps={steps} ctx={rootCtx} onChange={setSteps} allowEmpty={false} />

			{error && (
				<Alert color="red" icon={<IconAlertCircle size={16} />} title="Couldn't save steps">
					{error}
				</Alert>
			)}

			<Group justify="space-between" align="center" pt="xs">
				<Text size="xs" c="dimmed">
					{dirty ? 'You have unsaved changes.' : 'All changes saved.'}
				</Text>
				<Group gap="xs">
					{dirty && (
						<Button size="xs" variant="subtle" color="gray" onClick={resetDraft} disabled={saving}>
							Discard changes
						</Button>
					)}
					<Button size="xs" loading={saving} disabled={!dirty || steps.length === 0} onClick={handleSave}>
						Save steps
					</Button>
				</Group>
			</Group>
		</Stack>
	);
}

/** Recursive list of steps with reorder, delete, and "+ Add step" menu. */
function StepListEditor({
	steps,
	ctx,
	onChange,
	allowEmpty,
}: {
	steps: WorkflowStep[];
	ctx: StepContext;
	onChange: (next: WorkflowStep[]) => void;
	allowEmpty: boolean;
}) {
	const canNest = ctx.depth < MAX_NESTING_DEPTH;

	// Accumulate preceding step ids so each step knows about earlier findRecords / createRecord / updateRecord steps.
	const runningPriors: PriorStepInfo[][] = [];
	const acc: PriorStepInfo[] = [...ctx.priorSteps];
	for (const s of steps) {
		runningPriors.push([...acc]);
		if (s.step === 'findRecords' && s.id) {
			acc.push({ id: s.id, kind: 'find', recordType: s.recordType });
		} else if ((s.step === 'createRecord' || s.step === 'updateRecord') && s.id) {
			acc.push({ id: s.id, kind: 'record', recordType: s.recordType });
		}
	}

	const addStep = (kind: StepKind) => {
		const stepCtx: StepContext = { ...ctx, priorSteps: acc };
		onChange([...steps, makeStarterStep(kind, stepCtx)]);
	};

	return (
		<Stack gap="xs">
			{steps.map((step, i) => (
				<StepCard
					key={`${i}-${step.step}`}
					step={step}
					index={i}
					total={steps.length}
					ctx={{ ...ctx, priorSteps: runningPriors[i] }}
					canDelete={allowEmpty || steps.length > 1}
					onChange={(next) => onChange(steps.map((x, idx) => (idx === i ? next : x)))}
					onMove={(delta) => onChange(moveItem(steps, i, delta))}
					onRemove={() => onChange(steps.filter((_, idx) => idx !== i))}
				/>
			))}

			<Group>
				<Menu shadow="md" width={230} withinPortal>
					<Menu.Target>
						<Button size="xs" variant="light" leftSection={<IconPlus size={14} />}>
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
									If condition matches
								</Menu.Item>
								<Menu.Item leftSection={<IconRepeat size={14} />} onClick={() => addStep('forEach')}>
									For each item (loop)
								</Menu.Item>
							</>
						)}

						<Menu.Divider />
						<Menu.Label>People & feedback</Menu.Label>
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

/** Single WorkflowStep card dispatching to the right form for its `step` kind. */
function StepCard({
	step,
	index,
	total,
	ctx,
	canDelete,
	onChange,
	onMove,
	onRemove,
}: {
	step: WorkflowStep;
	index: number;
	total: number;
	ctx: StepContext;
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
				label: `${rt.pluralLabel} (${rt.name})`,
			})),
		[ctx.recordTypes],
	);

	return (
		<Paper withBorder p="sm" radius="md">
			<Stack gap="xs">
				<Group justify="space-between" align="center">
					<Group gap="xs">
						<Badge size="xs" variant="light" color={meta.color} leftSection={meta.icon}>
							{index + 1}. {meta.label}
						</Badge>
						{'id' in step && step.id && (
							<Badge size="xs" variant="outline" color="gray">
								as {step.id}
							</Badge>
						)}
					</Group>
					<Group gap={4}>
						<Tooltip label="Move up">
							<ActionIcon size="xs" variant="subtle" color="gray" disabled={index === 0} onClick={() => onMove(-1)}>
								<IconArrowUp size={13} />
							</ActionIcon>
						</Tooltip>
						<Tooltip label="Move down">
							<ActionIcon
								size="xs"
								variant="subtle"
								color="gray"
								disabled={index === total - 1}
								onClick={() => onMove(1)}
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
								onClick={onRemove}
								aria-label="Delete step"
							>
								<IconTrash size={13} />
							</ActionIcon>
						</Tooltip>
					</Group>
				</Group>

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

				{step.step === 'forEach' && <ForEachStepForm step={step} ctx={ctx} onChange={onChange} />}

				{step.step === 'if' && <IfStepForm step={step} ctx={ctx} onChange={onChange} />}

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
		</Paper>
	);
}

/** Form for `updateRecord` and `createRecord`. */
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

	const setEntries = (next: [string, StepValue][]) => {
		onChange({ values: Object.fromEntries(next) });
	};

	const unusedField = fields.find((f) => !(f.name in values));

	return (
		<Stack gap="xs">
			<Group grow align="flex-start" gap="xs">
				<Select
					size="xs"
					label="Data type"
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
				<TextInput
					size="xs"
					label="Save result as (optional)"
					placeholder={kind === 'createRecord' ? 'e.g. new_task' : 'e.g. updated_deal'}
					value={stepId ?? ''}
					onChange={(e) => onChange({ id: e.currentTarget.value || undefined })}
				/>
			</Group>

			{kind === 'updateRecord' && (
				<Stack gap={4}>
					<Group justify="space-between" align="center">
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
			)}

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
						<Paper key={`${idx}-${fieldName}`} withBorder p="xs" bg="var(--mantine-color-default-hover)">
							<Stack gap={6}>
								<Group justify="space-between" align="center" gap="xs">
									<Select
										size="xs"
										style={{ flex: 1 }}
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
									<ActionIcon
										size="xs"
										variant="subtle"
										color="gray"
										disabled={entries.length <= 1}
										onClick={() => setEntries(entries.filter((_, i) => i !== idx))}
										aria-label="Remove field"
									>
										<IconTrash size={13} />
									</ActionIcon>
								</Group>
								<StepValuePicker
									value={val}
									field={fieldDef}
									ctx={ctx}
									onChange={(nextVal) => setEntries(entries.map(([k, v], i) => (i === idx ? [k, nextVal] : [k, v])))}
								/>
							</Stack>
						</Paper>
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
		</Stack>
	);
}

/** Form for `deleteRecord`. */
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
	return (
		<Stack gap="xs">
			<Select
				size="xs"
				label="Data type"
				searchable
				allowDeselect={false}
				data={recordTypeOptions}
				value={step.recordType || null}
				onChange={(val) => {
					if (val) onChange({ ...step, recordType: val });
				}}
			/>
			<Group justify="space-between" align="center">
				<Text size="xs" fw={500}>
					Which record to delete
				</Text>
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
			</Group>
			{customRecordId && (
				<StepValuePicker
					value={step.recordId ?? { ref: 'record.id' }}
					onChange={(recordId) => onChange({ ...step, recordId })}
					ctx={ctx}
					placeholder="Record ID"
				/>
			)}
		</Stack>
	);
}

/** Form for `findRecords`. */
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

	return (
		<Stack gap="xs">
			<Group grow align="flex-start" gap="xs">
				<TextInput
					size="xs"
					label="Result name (step id)"
					placeholder="e.g. open_tasks"
					value={step.id}
					onChange={(e) => onChange({ ...step, id: e.currentTarget.value })}
				/>
				<Select
					size="xs"
					label="Data type to search"
					searchable
					allowDeselect={false}
					data={recordTypeOptions}
					value={step.recordType || null}
					onChange={(val) => {
						if (val) onChange({ ...step, recordType: val, filter: undefined, sort: undefined });
					}}
				/>
			</Group>

			{rt && (
				<div>
					<Text size="xs" fw={500} mb={4}>
						Filter matching {rt.pluralLabel.toLowerCase()}
					</Text>
					<ConditionBuilder
						fields={rt.fields}
						value={step.filter}
						onChange={(filter) => onChange({ ...step, filter })}
						allowCurrentUser
						emptyText={`Match all ${rt.pluralLabel.toLowerCase()}.`}
						addLabel="Add filter"
					/>
				</div>
			)}

			<Group grow align="flex-end" gap="xs">
				<Select
					size="xs"
					label="Sort by (optional)"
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
							{ value: 'asc', label: 'A → Z / Low → High' },
							{ value: 'desc', label: 'Z → A / High → Low' },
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
		{ value: '__custom__', label: 'Custom list expression…' },
	];

	return (
		<Stack gap="xs">
			<Select
				size="xs"
				label="List to repeat over"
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
					borderLeft: '3px solid var(--mantine-color-grape-5)',
					paddingLeft: 12,
					marginTop: 4,
				}}
			>
				<Text size="xs" fw={600} c="dimmed" mb={6}>
					For each item, do these steps:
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

/** Form for `if` branch with recursive `do` and optional `otherwise` branches. */
function IfStepForm({
	step,
	ctx,
	onChange,
}: {
	step: Extract<WorkflowStep, { step: 'if' }>;
	ctx: StepContext;
	onChange: (next: WorkflowStep) => void;
}) {
	const subjectRt = ctx.loopRecordType ?? ctx.primaryRecordType;
	const useCel = Boolean(step.cel && !step.when) || !subjectRt;
	const hasOtherwise = Boolean(step.otherwise && step.otherwise.length > 0);

	return (
		<Stack gap="xs">
			<Group justify="space-between" align="center">
				<Text size="xs" fw={500}>
					Condition
				</Text>
				{subjectRt && (
					<SegmentedControl
						size="xs"
						value={useCel ? 'cel' : 'when'}
						onChange={(m) => {
							if (m === 'cel') {
								onChange({ ...step, when: undefined, cel: step.cel || 'true' });
							} else {
								onChange({ ...step, cel: undefined, when: step.when });
							}
						}}
						data={[
							{ value: 'when', label: 'Simple conditions' },
							{ value: 'cel', label: 'Formula' },
						]}
					/>
				)}
			</Group>

			{useCel ? (
				<TextInput
					size="xs"
					placeholder="e.g. steps.open_tasks.count > 0 || input.escalate == true"
					value={step.cel ?? ''}
					onChange={(e) => onChange({ ...step, when: undefined, cel: e.currentTarget.value })}
					aria-label="Condition formula"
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

			<div
				style={{
					borderLeft: '3px solid var(--mantine-color-violet-5)',
					paddingLeft: 12,
					marginTop: 4,
				}}
			>
				<Text size="xs" fw={600} c="violet" mb={6}>
					Then do:
				</Text>
				<StepListEditor
					steps={step.do}
					ctx={{ ...ctx, depth: ctx.depth + 1 }}
					onChange={(nextDo) => onChange({ ...step, do: nextDo })}
					allowEmpty={false}
				/>
			</div>

			{hasOtherwise ? (
				<div
					style={{
						borderLeft: '3px solid var(--mantine-color-gray-5)',
						paddingLeft: 12,
						marginTop: 4,
					}}
				>
					<Group justify="space-between" align="center" mb={6}>
						<Text size="xs" fw={600} c="dimmed">
							Otherwise do:
						</Text>
						<Button
							size="compact-xs"
							variant="subtle"
							color="gray"
							onClick={() => onChange({ ...step, otherwise: undefined })}
						>
							Remove Otherwise
						</Button>
					</Group>
					<StepListEditor
						steps={step.otherwise ?? []}
						ctx={{ ...ctx, depth: ctx.depth + 1 }}
						onChange={(nextElse) => onChange({ ...step, otherwise: nextElse.length ? nextElse : undefined })}
						allowEmpty
					/>
				</div>
			) : (
				<Group>
					<Button
						size="compact-xs"
						variant="subtle"
						color="gray"
						leftSection={<IconPlus size={13} />}
						onClick={() =>
							onChange({
								...step,
								otherwise: [makeStarterStep('respond', { ...ctx, depth: ctx.depth + 1 })],
							})
						}
					>
						Add "Otherwise" branch
					</Button>
				</Group>
			)}
		</Stack>
	);
}

/** Form for `sendNotification` with smart recipient quick-picks. */
function SendNotificationStepForm({
	step,
	ctx,
	onChange,
}: {
	step: Extract<WorkflowStep, { step: 'sendNotification' }>;
	ctx: StepContext;
	onChange: (next: WorkflowStep) => void;
}) {
	const [moreOpen, setMoreOpen] = useState(Boolean(step.body !== undefined || step.path !== undefined));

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
					{ value: '__custom__', label: 'Custom person value…' },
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
					Title
				</Text>
				<StepValuePicker
					value={step.title}
					onChange={(title) => onChange({ ...step, title })}
					ctx={ctx}
					placeholder="e.g. {{ record.title }} needs your review"
				/>
			</div>

			<div>
				<Button
					size="compact-xs"
					variant="subtle"
					color="gray"
					leftSection={moreOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
					onClick={() => setMoreOpen((o) => !o)}
				>
					Message body & link (optional)
				</Button>
				<Collapse expanded={moreOpen}>
					<Stack gap="xs" mt="xs">
						<div>
							<Text size="xs" fw={500} mb={4}>
								Body (optional)
							</Text>
							<StepValuePicker
								value={step.body ?? ''}
								onChange={(body) => onChange({ ...step, body: body === '' ? undefined : body })}
								ctx={ctx}
								placeholder="Optional details shown inside the notification"
							/>
						</div>
						<div>
							<Text size="xs" fw={500} mb={4}>
								Link path (optional)
							</Text>
							<StepValuePicker
								value={step.path ?? ''}
								onChange={(path) => onChange({ ...step, path: path === '' ? undefined : path })}
								ctx={ctx}
								placeholder="Defaults to this app"
							/>
						</div>
					</Stack>
				</Collapse>
			</div>
		</Stack>
	);
}

/**
 * Compact 5-mode `StepValue` picker:
 * `Fixed value` | `From record / input` (`{ ref }`) | `Context` (`{ context }`) | `Text template` (`{ template }`) | `Formula` (`{ cel }`).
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
					{ value: 'record.id', label: `${ctx.primaryRecordType.label} ID (record.id)` },
					...ctx.primaryRecordType.fields.map((f) => ({
						value: `record.${f.name}`,
						label: `${f.label} (record.${f.name})`,
					})),
				],
			});
		}
		if (ctx.loopRecordType) {
			groups.push({
				group: `Current loop item (${ctx.loopRecordType.label})`,
				items: [
					{ value: 'item.id', label: `${ctx.loopRecordType.label} ID (item.id)` },
					...ctx.loopRecordType.fields.map((f) => ({
						value: `item.${f.name}`,
						label: `${f.label} (item.${f.name})`,
					})),
				],
			});
		}
		if (ctx.actionInputs.length > 0) {
			groups.push({
				group: 'Action answers',
				items: ctx.actionInputs.map((inp) => ({
					value: `input.${inp.name}`,
					label: `${inp.label} (input.${inp.name})`,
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
				} else {
					stepItems.push({ value: `steps.${p.id}.id`, label: `${p.id}: record ID` });
				}
			}
			groups.push({ group: 'Earlier steps', items: stepItems });
		}
		return groups;
	}, [ctx.primaryRecordType, ctx.loopRecordType, ctx.actionInputs, ctx.priorSteps]);

	const allKnownRefs = useMemo(() => new Set(refGroups.flatMap((g) => g.items.map((i) => i.value))), [refGroups]);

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

	const switchMode = (nextMode: string) => {
		const m = nextMode as ValueMode;
		if (m === mode) return;
		switch (m) {
			case 'literal':
				onChange(defaultLiteralForField(field));
				break;
			case 'ref': {
				const firstRef = refGroups[0]?.items[0]?.value ?? 'record.id';
				onChange({ ref: firstRef });
				break;
			}
			case 'context':
				onChange({
					context: field?.type === 'date' ? 'today' : field?.type === 'datetime' ? 'now' : 'currentUser',
				});
				break;
			case 'template':
				onChange({ template: typeof value === 'string' ? value : '' });
				break;
			case 'cel':
				onChange({ cel: '' });
				break;
		}
	};

	const refValue = mode === 'ref' ? readRef(value) : '';
	const isKnownRef = allKnownRefs.has(refValue);

	return (
		<Stack gap={6}>
			<SegmentedControl
				size="xs"
				value={mode}
				onChange={switchMode}
				data={[
					{ value: 'literal', label: 'Fixed value' },
					{ value: 'ref', label: 'From record / input' },
					{ value: 'context', label: 'Context' },
					{ value: 'template', label: 'Text template' },
					{ value: 'cel', label: 'Formula' },
				]}
			/>

			{mode === 'literal' && <LiteralInput value={value} field={field} placeholder={placeholder} onChange={onChange} />}

			{mode === 'ref' && (
				<Stack gap={4}>
					{refGroups.length > 0 && (
						<Select
							size="xs"
							searchable
							allowDeselect={false}
							placeholder="Choose a field or answer"
							data={[...refGroups, { group: 'Other', items: [{ value: '__custom__', label: 'Type a custom path…' }] }]}
							value={isKnownRef ? refValue : '__custom__'}
							onChange={(v) => {
								if (!v || v === '__custom__') return;
								onChange({ ref: v });
							}}
							aria-label="Reference source"
						/>
					)}
					{(!isKnownRef || refGroups.length === 0) && (
						<TextInput
							size="xs"
							placeholder="e.g. record.company.id or input.reason"
							value={refValue}
							onChange={(e) => onChange({ ref: e.currentTarget.value })}
							aria-label="Custom reference path"
						/>
					)}
				</Stack>
			)}

			{mode === 'context' && (
				<Select
					size="xs"
					allowDeselect={false}
					data={[
						{ value: 'currentUser', label: 'Current user' },
						{ value: 'today', label: "Today's date" },
						{ value: 'now', label: 'Current date & time' },
					]}
					value={readContext(value)}
					onChange={(c) => {
						if (c === 'currentUser' || c === 'today' || c === 'now') onChange({ context: c });
					}}
					aria-label="Context value"
				/>
			)}

			{mode === 'template' && (
				<Stack gap={4}>
					<TextInput
						size="xs"
						placeholder={placeholder ?? 'e.g. Follow up on {{ record.title }}'}
						value={readTemplate(value)}
						onChange={(e) => onChange({ template: e.currentTarget.value })}
						aria-label="Text template"
					/>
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
									onClick={() => onChange({ template: `${readTemplate(value)}${t.expr}` })}
								>
									{t.label}
								</Button>
							))}
						</Group>
					)}
				</Stack>
			)}

			{mode === 'cel' && (
				<TextInput
					size="xs"
					placeholder="e.g. record.amount * 0.1"
					value={readCel(value)}
					onChange={(e) => onChange({ cel: e.currentTarget.value })}
					aria-label="Formula expression"
				/>
			)}
		</Stack>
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
			placeholder={placeholder ?? 'Value'}
			value={typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)}
			onChange={(e) => onChange(e.currentTarget.value)}
			aria-label="Fixed value"
		/>
	);
}
