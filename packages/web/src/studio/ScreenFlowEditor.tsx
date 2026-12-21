/**
 * Visual editor for Action Inputs and Multi-Step Screen Flows (Phase 13, E3).
 *
 * Supports all 18 Sharable `FIELD_TYPES` (including `reference` / `@member`, `multiSelect`, `currency`,
 * `percent`, `datetime`, `time`, `phone`, `richText`, `file`, `json`), per-field `default`, `visibleWhen`,
 * `requiredWhen`, Liquid `banner` templates, and conditional `branches` routing to another screen or `'submit'`.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Collapse,
	Divider,
	Group,
	MultiSelect,
	NumberInput,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	Switch,
	TagsInput,
	Text,
	TextInput,
	Tooltip,
} from '@mantine/core';
import {
	type ActionInput,
	DEFAULT_CLASSIFICATION,
	defaultCapabilities,
	FIELD_TYPES,
	type FieldType,
	type FlowScreen,
	type FunctionDef,
	MEMBER_TARGET,
	type ResolvedField,
	type ResolvedRecordType,
	type ScreenBranch,
	type TableDef,
} from '@sharablework/metadata';
import {
	IconAlertCircle,
	IconArrowDown,
	IconArrowUp,
	IconChevronDown,
	IconChevronRight,
	IconGitBranch,
	IconPlus,
	IconTrash,
} from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { ConditionBuilder } from '../design/ConditionBuilder.tsx';
import { FIELD_TYPE_LABELS } from '../words.ts';

export interface ScreenFlowEditorProps {
	fn: FunctionDef;
	tables: TableDef[];
	recordTypes: Record<string, ResolvedRecordType>;
	saving: boolean;
	error?: string;
	onSave: (patch: { inputs: ActionInput[] | null; screens: FlowScreen[] | null }) => void;
}

type FlowMode = 'none' | 'inputs' | 'screens';

const EXTRA_TYPE_LABELS: Record<string, string> = {
	json: 'Structured data',
	file: 'File',
};

const ALL_FIELD_TYPE_OPTIONS: { value: FieldType; label: string }[] = FIELD_TYPES.map((t) => ({
	value: t,
	label: FIELD_TYPE_LABELS[t] ?? EXTRA_TYPE_LABELS[t] ?? t,
}));

const CURRENCY_CODES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'CHF', 'NZD', 'SGD', 'INR'].map((c) => ({
	value: c,
	label: c,
}));

/** Convert a human label to a valid lower_snake_case ApiName. */
function toApiName(label: string, fallback: string): string {
	const slug = label
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
	if (!slug) return fallback;
	const prefixed = /^[a-z]/.test(slug) ? slug : `f_${slug}`;
	return prefixed.slice(0, 63);
}

/** Generate a unique ApiName against a set of already-used names. */
function uniqueApiName(base: string, taken: Set<string>): string {
	if (!taken.has(base)) return base;
	let n = 2;
	while (taken.has(`${base}_${n}`)) n++;
	return `${base}_${n}`;
}

/** Adapt an `ActionInput` to a `ResolvedField` so `ConditionBuilder` can build filters over collected answers. */
function inputAsConditionField(inp: ActionInput): ResolvedField {
	return {
		id: `inp_${inp.name}`,
		name: inp.name,
		label: inp.label || inp.name,
		type: inp.type,
		required: Boolean(inp.required),
		allowCustom: false,
		createable: true,
		updateable: true,
		readOnly: false,
		computed: false,
		volatile: false,
		classification: DEFAULT_CLASSIFICATION,
		helpText: inp.helpText,
		constraints: inp.constraints ?? {},
		...(inp.options?.length ? { options: inp.options.map((v) => ({ value: v, label: v })) } : {}),
		...(inp.reference ? { reference: inp.reference } : {}),
		capabilities: defaultCapabilities(inp.type),
	};
}

function modeOf(fn: FunctionDef): FlowMode {
	if (fn.screens?.length) return 'screens';
	if (fn.inputs?.length) return 'inputs';
	return 'none';
}

function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
	const target = index + delta;
	if (target < 0 || target >= list.length) return list;
	const next = [...list];
	const [item] = next.splice(index, 1);
	next.splice(target, 0, item);
	return next;
}

function newInput(taken: Set<string>): ActionInput {
	const name = uniqueApiName('field', taken);
	return {
		name,
		label: 'New field',
		type: 'text',
		required: false,
	};
}

function newScreen(taken: Set<string>, index: number): FlowScreen {
	const id = uniqueApiName(`step_${index + 1}`, taken);
	return {
		id,
		title: `Step ${index + 1}`,
		inputs: [],
	};
}

/** Clean out empty optional properties before saving so strict Zod schemas always accept the payload. */
function cleanInput(inp: ActionInput): ActionInput {
	const out: ActionInput = {
		name: inp.name.trim(),
		label: inp.label.trim() || inp.name.trim(),
		type: inp.type,
	};
	if (inp.required) out.required = true;
	if ((inp.type === 'select' || inp.type === 'multiSelect') && inp.options?.length) {
		out.options = inp.options.map((o) => o.trim()).filter(Boolean);
	}
	if (inp.type === 'reference' && inp.reference?.targets.length) {
		out.reference = {
			targets: inp.reference.targets,
			cardinality: inp.reference.cardinality ?? 'one',
			...(inp.reference.displayField ? { displayField: inp.reference.displayField } : {}),
		};
	}
	if (inp.constraints && Object.keys(inp.constraints).length > 0) {
		const cleaned: NonNullable<ActionInput['constraints']> = {};
		if (inp.constraints.currencyCode) cleaned.currencyCode = inp.constraints.currencyCode.toUpperCase().slice(0, 3);
		if (typeof inp.constraints.scale === 'number') cleaned.scale = inp.constraints.scale;
		if (typeof inp.constraints.min === 'number') cleaned.min = inp.constraints.min;
		if (typeof inp.constraints.max === 'number') cleaned.max = inp.constraints.max;
		if (typeof inp.constraints.maxLength === 'number') cleaned.maxLength = inp.constraints.maxLength;
		if (inp.constraints.accept?.length) cleaned.accept = inp.constraints.accept;
		if (Object.keys(cleaned).length > 0) out.constraints = cleaned;
	}
	if (inp.default !== undefined && inp.default !== '') out.default = inp.default;
	if (inp.visibleWhen?.trim()) out.visibleWhen = inp.visibleWhen.trim();
	if (inp.requiredWhen?.trim()) out.requiredWhen = inp.requiredWhen.trim();
	if (inp.helpText?.trim()) out.helpText = inp.helpText.trim();
	return out;
}

function cleanBranch(b: ScreenBranch): ScreenBranch {
	const out: ScreenBranch = { to: b.to };
	if (b.when) out.when = b.when;
	if (b.cel?.trim()) out.cel = b.cel.trim();
	return out;
}

function cleanScreen(s: FlowScreen): FlowScreen {
	const out: FlowScreen = {
		id: s.id.trim(),
		title: s.title.trim() || s.id.trim(),
		inputs: s.inputs.map(cleanInput),
	};
	if (s.description?.trim()) out.description = s.description.trim();
	if (s.banner?.trim()) out.banner = s.banner.trim();
	if (s.nextLabel?.trim()) out.nextLabel = s.nextLabel.trim();
	const branches = (s.branches ?? []).map(cleanBranch).filter((b) => b.to && (b.when || b.cel));
	if (branches.length > 0) out.branches = branches;
	if (s.next?.trim()) out.next = s.next.trim();
	return out;
}

export function ScreenFlowEditor({ fn, tables, recordTypes, saving, error, onSave }: ScreenFlowEditorProps) {
	const [mode, setMode] = useState<FlowMode>(() => modeOf(fn));
	const [inputs, setInputs] = useState<ActionInput[]>(() => fn.inputs ?? []);
	const [screens, setScreens] = useState<FlowScreen[]>(() => fn.screens ?? []);

	const fnSignature = useMemo(
		() => JSON.stringify({ inputs: fn.inputs ?? null, screens: fn.screens ?? null }),
		[fn.inputs, fn.screens],
	);

	useEffect(() => {
		setMode(modeOf(fn));
		setInputs(fn.inputs ?? []);
		setScreens(fn.screens ?? []);
	}, [fnSignature]);

	const primaryRt =
		fn.trigger.kind === 'action' && fn.trigger.recordType ? recordTypes[fn.trigger.recordType] : undefined;

	const referenceTargets = useMemo(() => {
		const list: { value: string; label: string }[] = [{ value: MEMBER_TARGET, label: 'Person (workspace member)' }];
		for (const t of tables) {
			list.push({ value: t.name, label: `${t.pluralLabel} (${t.name})` });
		}
		return list;
	}, [tables]);

	const currentPayload = useMemo(() => {
		if (mode === 'none') return { inputs: null, screens: null };
		if (mode === 'inputs') return { inputs: inputs.map(cleanInput), screens: null };
		return { inputs: null, screens: screens.map(cleanScreen) };
	}, [mode, inputs, screens]);

	const savedPayload = useMemo(
		() => ({
			inputs: fn.inputs?.length ? fn.inputs : null,
			screens: fn.screens?.length ? fn.screens : null,
		}),
		[fn.inputs, fn.screens],
	);

	const dirty = JSON.stringify(currentPayload) !== JSON.stringify(savedPayload);

	const handleModeChange = (next: string) => {
		const m = next as FlowMode;
		setMode(m);
		if (m === 'inputs' && inputs.length === 0 && screens.length > 0) {
			setInputs(screens.flatMap((s) => s.inputs));
		} else if (m === 'screens' && screens.length === 0) {
			setScreens([
				{
					id: 'step_1',
					title: fn.label || 'Step 1',
					description: fn.description,
					inputs: inputs.length ? inputs : [],
				},
			]);
		}
	};

	const resetDraft = () => {
		setMode(modeOf(fn));
		setInputs(fn.inputs ?? []);
		setScreens(fn.screens ?? []);
	};

	const allScreenInputsCount = screens.reduce((sum, s) => sum + s.inputs.length, 0);
	const allBranchesCount = screens.reduce((sum, s) => sum + (s.branches?.length ?? 0), 0);

	return (
		<Stack gap="md">
			<Paper withBorder p="sm">
				<Stack gap="xs">
					<Group justify="space-between" align="center" wrap="wrap">
						<div>
							<Text size="sm" fw={600}>
								Input experience
							</Text>
							<Text size="xs" c="dimmed">
								Choose whether this button runs immediately, asks questions in one dialog, or walks people through a
								multi-step Screen Flow.
							</Text>
						</div>
						<SegmentedControl
							size="xs"
							value={mode}
							onChange={handleModeChange}
							data={[
								{ value: 'none', label: 'No inputs' },
								{ value: 'inputs', label: 'Single modal' },
								{ value: 'screens', label: 'Multi-step Screen Flow' },
							]}
						/>
					</Group>
					{mode === 'screens' && (
						<Group gap="xs">
							<Badge size="xs" variant="light" color="indigo">
								{screens.length} {screens.length === 1 ? 'screen' : 'screens'}
							</Badge>
							<Badge size="xs" variant="light" color="blue">
								{allScreenInputsCount} {allScreenInputsCount === 1 ? 'field' : 'fields'}
							</Badge>
							<Badge size="xs" variant="light" color="violet">
								{allBranchesCount} {allBranchesCount === 1 ? 'branch rule' : 'branch rules'}
							</Badge>
						</Group>
					)}
				</Stack>
			</Paper>

			{mode === 'none' && (
				<Paper withBorder p="md">
					<Text size="sm" c="dimmed">
						Clicking <b>{fn.label}</b> runs its steps immediately without asking for extra information. Switch to{' '}
						<b>Single modal</b> or <b>Multi-step Screen Flow</b> above to ask questions first.
					</Text>
				</Paper>
			)}

			{mode === 'inputs' && (
				<Stack gap="sm">
					<Group justify="space-between" align="center">
						<Text size="sm" fw={600}>
							Modal fields ({inputs.length})
						</Text>
						<Button
							size="xs"
							variant="light"
							leftSection={<IconPlus size={14} />}
							onClick={() => {
								const taken = new Set(inputs.map((i) => i.name));
								setInputs([...inputs, newInput(taken)]);
							}}
						>
							Add field
						</Button>
					</Group>
					{inputs.length === 0 ? (
						<Paper withBorder p="md">
							<Text size="sm" c="dimmed">
								No fields yet. Click <b>Add field</b> to ask people for text, choices, money, dates, people, or linked
								records.
							</Text>
						</Paper>
					) : (
						inputs.map((inp, i) => (
							<ActionInputCard
								key={`${i}-${inp.name}`}
								input={inp}
								index={i}
								total={inputs.length}
								otherInputs={inputs.filter((_, idx) => idx !== i)}
								primaryRecordType={primaryRt}
								referenceTargets={referenceTargets}
								onChange={(next) => setInputs(inputs.map((x, idx) => (idx === i ? next : x)))}
								onMove={(delta) => setInputs(moveItem(inputs, i, delta))}
								onRemove={() => setInputs(inputs.filter((_, idx) => idx !== i))}
							/>
						))
					)}
				</Stack>
			)}

			{mode === 'screens' && (
				<Stack gap="md">
					{screens.map((screen, si) => {
						// Collected inputs up through this screen (available for branching and field conditions).
						const inputsSoFar = screens.slice(0, si + 1).flatMap((s) => s.inputs);
						const priorInputs = screens.slice(0, si).flatMap((s) => s.inputs);
						const allInputNames = new Set(screens.flatMap((s) => s.inputs.map((x) => x.name)));
						const otherScreens = screens.filter((_, idx) => idx !== si);
						return (
							<FlowScreenCard
								key={`${si}-${screen.id}`}
								screen={screen}
								index={si}
								total={screens.length}
								otherScreens={otherScreens}
								inputsSoFar={inputsSoFar}
								priorInputs={priorInputs}
								allInputNames={allInputNames}
								primaryRecordType={primaryRt}
								referenceTargets={referenceTargets}
								onChange={(next) => setScreens(screens.map((s, idx) => (idx === si ? next : s)))}
								onMove={(delta) => setScreens(moveItem(screens, si, delta))}
								onRemove={() => setScreens(screens.filter((_, idx) => idx !== si))}
							/>
						);
					})}
					<Group>
						<Button
							size="xs"
							variant="light"
							leftSection={<IconPlus size={14} />}
							onClick={() => {
								const taken = new Set(screens.map((s) => s.id));
								setScreens([...screens, newScreen(taken, screens.length)]);
							}}
						>
							Add screen
						</Button>
					</Group>
				</Stack>
			)}

			{error && (
				<Alert color="red" icon={<IconAlertCircle size={16} />} title="Couldn't save screens & inputs">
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
					<Button
						size="xs"
						loading={saving}
						disabled={!dirty || (mode === 'screens' && screens.length === 0)}
						onClick={() => onSave(currentPayload)}
					>
						Save screens & inputs
					</Button>
				</Group>
			</Group>
		</Stack>
	);
}

/** One screen card inside a multi-step Screen Flow. */
function FlowScreenCard({
	screen,
	index,
	total,
	otherScreens,
	inputsSoFar,
	priorInputs,
	allInputNames,
	primaryRecordType,
	referenceTargets,
	onChange,
	onMove,
	onRemove,
}: {
	screen: FlowScreen;
	index: number;
	total: number;
	otherScreens: FlowScreen[];
	inputsSoFar: ActionInput[];
	priorInputs: ActionInput[];
	allInputNames: Set<string>;
	primaryRecordType?: ResolvedRecordType;
	referenceTargets: { value: string; label: string }[];
	onChange: (next: FlowScreen) => void;
	onMove: (delta: -1 | 1) => void;
	onRemove: () => void;
}) {
	const [idTouched, setIdTouched] = useState(false);

	const branchTargetOptions = useMemo(
		() => [
			...otherScreens.map((s) => ({ value: s.id, label: `Go to screen: ${s.title || s.id}` })),
			{ value: 'submit', label: 'Submit & run steps' },
		],
		[otherScreens],
	);

	const defaultNextOptions = useMemo(
		() => [
			{
				value: '',
				label: index + 1 < total ? 'Next screen in order (default)' : 'Submit & run steps (default)',
			},
			...branchTargetOptions,
		],
		[branchTargetOptions, index, total],
	);

	const conditionFields = useMemo(() => inputsSoFar.map(inputAsConditionField), [inputsSoFar]);

	const bannerInsertTokens = useMemo(() => {
		const tokens: { label: string; expr: string }[] = [];
		for (const f of (primaryRecordType?.fields ?? []).slice(0, 6)) {
			tokens.push({ label: f.label, expr: `{{ record.${f.name} }}` });
		}
		for (const inp of priorInputs.slice(0, 4)) {
			tokens.push({ label: inp.label, expr: `{{ input.${inp.name} }}` });
		}
		return tokens;
	}, [primaryRecordType, priorInputs]);

	const branches = screen.branches ?? [];

	return (
		<Paper withBorder p="md" radius="md">
			<Stack gap="sm">
				<Group justify="space-between" align="center">
					<Group gap="xs">
						<Badge size="sm" variant="filled" color="indigo">
							Screen {index + 1}
						</Badge>
						<Text size="sm" fw={600}>
							{screen.title || screen.id}
						</Text>
					</Group>
					<Group gap={4}>
						<Tooltip label="Move up">
							<ActionIcon size="sm" variant="subtle" color="gray" disabled={index === 0} onClick={() => onMove(-1)}>
								<IconArrowUp size={14} />
							</ActionIcon>
						</Tooltip>
						<Tooltip label="Move down">
							<ActionIcon
								size="sm"
								variant="subtle"
								color="gray"
								disabled={index === total - 1}
								onClick={() => onMove(1)}
							>
								<IconArrowDown size={14} />
							</ActionIcon>
						</Tooltip>
						<Tooltip label="Remove screen">
							<ActionIcon
								size="sm"
								variant="subtle"
								color="red"
								disabled={total <= 1}
								onClick={onRemove}
								aria-label="Remove screen"
							>
								<IconTrash size={14} />
							</ActionIcon>
						</Tooltip>
					</Group>
				</Group>

				<Group grow align="flex-start" gap="xs">
					<TextInput
						size="xs"
						label="Screen title"
						placeholder="e.g. Deal details"
						value={screen.title}
						onChange={(e) => {
							const title = e.currentTarget.value;
							const nextId = idTouched ? screen.id : toApiName(title, screen.id);
							onChange({ ...screen, title, id: nextId });
						}}
					/>
					<TextInput
						size="xs"
						label="Screen key"
						placeholder="step_1"
						value={screen.id}
						onChange={(e) => {
							setIdTouched(true);
							onChange({ ...screen, id: e.currentTarget.value });
						}}
					/>
				</Group>

				<Group grow align="flex-start" gap="xs">
					<TextInput
						size="xs"
						label="Description (optional)"
						placeholder="Short instructions shown under the title"
						value={screen.description ?? ''}
						onChange={(e) => onChange({ ...screen, description: e.currentTarget.value })}
					/>
					<TextInput
						size="xs"
						label="Next button label (optional)"
						placeholder={index + 1 < total ? 'Next' : 'Submit'}
						value={screen.nextLabel ?? ''}
						onChange={(e) => onChange({ ...screen, nextLabel: e.currentTarget.value })}
					/>
				</Group>

				<Stack gap={4}>
					<TextInput
						size="xs"
						label="Instruction banner (optional)"
						placeholder="e.g. Reviewing {{ record.title }}"
						value={screen.banner ?? ''}
						onChange={(e) => onChange({ ...screen, banner: e.currentTarget.value })}
					/>
					{bannerInsertTokens.length > 0 && (
						<Group gap={4} wrap="wrap">
							<Text size="xs" c="dimmed">
								Insert:
							</Text>
							{bannerInsertTokens.map((t) => (
								<Button
									key={t.expr}
									size="compact-xs"
									variant="default"
									onClick={() => onChange({ ...screen, banner: `${screen.banner ?? ''}${t.expr}` })}
								>
									{t.label}
								</Button>
							))}
						</Group>
					)}
				</Stack>

				<Divider label={`Fields on this screen (${screen.inputs.length})`} labelPosition="left" />

				{screen.inputs.length === 0 ? (
					<Text size="xs" c="dimmed">
						No fields on this screen yet. Screens with no fields work great as confirmation or review screens.
					</Text>
				) : (
					<Stack gap="xs">
						{screen.inputs.map((inp, ii) => (
							<ActionInputCard
								key={`${ii}-${inp.name}`}
								input={inp}
								index={ii}
								total={screen.inputs.length}
								otherInputs={inputsSoFar.filter((x) => x.name !== inp.name)}
								primaryRecordType={primaryRecordType}
								referenceTargets={referenceTargets}
								onChange={(next) =>
									onChange({
										...screen,
										inputs: screen.inputs.map((x, idx) => (idx === ii ? next : x)),
									})
								}
								onMove={(delta) => onChange({ ...screen, inputs: moveItem(screen.inputs, ii, delta) })}
								onRemove={() =>
									onChange({
										...screen,
										inputs: screen.inputs.filter((_, idx) => idx !== ii),
									})
								}
							/>
						))}
					</Stack>
				)}

				<Group>
					<Button
						size="xs"
						variant="subtle"
						leftSection={<IconPlus size={14} />}
						onClick={() =>
							onChange({
								...screen,
								inputs: [...screen.inputs, newInput(allInputNames)],
							})
						}
					>
						Add field to this screen
					</Button>
				</Group>

				<Divider
					label={
						<Group gap={4}>
							<IconGitBranch size={13} />
							<span>Where to go next</span>
						</Group>
					}
					labelPosition="left"
				/>

				<Stack gap="xs">
					{branches.map((branch, bi) => (
						<ScreenBranchRow
							key={bi}
							branch={branch}
							index={bi}
							conditionFields={conditionFields}
							targetOptions={branchTargetOptions}
							onChange={(next) =>
								onChange({
									...screen,
									branches: branches.map((b, idx) => (idx === bi ? next : b)),
								})
							}
							onRemove={() =>
								onChange({
									...screen,
									branches: branches.filter((_, idx) => idx !== bi),
								})
							}
						/>
					))}

					<Group justify="space-between" align="flex-end" wrap="wrap" gap="xs">
						<Button
							size="xs"
							variant="subtle"
							leftSection={<IconGitBranch size={14} />}
							onClick={() => {
								const firstTarget = otherScreens[0]?.id ?? 'submit';
								const firstField = conditionFields[0];
								const starter: ScreenBranch = firstField
									? {
											to: firstTarget,
											when: {
												field: firstField.name,
												op: firstField.type === 'boolean' ? 'eq' : 'isNotEmpty',
												...(firstField.type === 'boolean' ? { value: true } : {}),
											},
										}
									: { to: firstTarget, cel: 'true' };
								onChange({ ...screen, branches: [...branches, starter] });
							}}
						>
							Add branch rule
						</Button>

						<Select
							size="xs"
							label="Otherwise go to"
							style={{ minWidth: 230 }}
							allowDeselect={false}
							data={defaultNextOptions}
							value={screen.next ?? ''}
							onChange={(val) => onChange({ ...screen, next: val || undefined })}
						/>
					</Group>
				</Stack>
			</Stack>
		</Paper>
	);
}

/** One conditional branch rule (`branches[i]`) on a Screen Flow screen. */
function ScreenBranchRow({
	branch,
	index,
	conditionFields,
	targetOptions,
	onChange,
	onRemove,
}: {
	branch: ScreenBranch;
	index: number;
	conditionFields: ResolvedField[];
	targetOptions: { value: string; label: string }[];
	onChange: (next: ScreenBranch) => void;
	onRemove: () => void;
}) {
	const useCel = Boolean(branch.cel && !branch.when);

	return (
		<Paper withBorder p="xs" bg="var(--mantine-color-default-hover)">
			<Stack gap="xs">
				<Group justify="space-between" align="center">
					<Group gap="xs">
						<Badge size="xs" variant="light" color="violet">
							Rule {index + 1}
						</Badge>
						<SegmentedControl
							size="xs"
							value={useCel ? 'cel' : 'when'}
							onChange={(mode) => {
								if (mode === 'cel') {
									onChange({ to: branch.to, cel: branch.cel || '' });
								} else {
									onChange({ to: branch.to, when: branch.when });
								}
							}}
							data={[
								{ value: 'when', label: 'Simple condition' },
								{ value: 'cel', label: 'Formula' },
							]}
						/>
					</Group>
					<ActionIcon size="sm" variant="subtle" color="gray" onClick={onRemove} aria-label="Remove branch rule">
						<IconTrash size={14} />
					</ActionIcon>
				</Group>

				{useCel ? (
					<TextInput
						size="xs"
						label="If formula is true"
						placeholder='e.g. input.track == "Enterprise" || input.discount >= 20'
						value={branch.cel ?? ''}
						onChange={(e) => onChange({ to: branch.to, cel: e.currentTarget.value })}
					/>
				) : conditionFields.length > 0 ? (
					<ConditionBuilder
						fields={conditionFields}
						value={branch.when}
						onChange={(when) => onChange({ to: branch.to, when })}
						emptyText="Add a condition on answers from this or earlier screens."
						addLabel="Add condition"
					/>
				) : (
					<Text size="xs" c="dimmed">
						Add at least one input field on this screen (or an earlier screen) to branch on answers, or switch to
						Formula.
					</Text>
				)}

				<Select
					size="xs"
					label="Then go to"
					allowDeselect={false}
					data={targetOptions}
					value={branch.to}
					onChange={(val) => {
						if (val) onChange({ ...branch, to: val });
					}}
				/>
			</Stack>
		</Paper>
	);
}

/** One ActionInput field card supporting all 18 Sharable FIELD_TYPES + dynamic type options + advanced rules. */
function ActionInputCard({
	input,
	index,
	total,
	otherInputs,
	primaryRecordType,
	referenceTargets,
	onChange,
	onMove,
	onRemove,
}: {
	input: ActionInput;
	index: number;
	total: number;
	otherInputs: ActionInput[];
	primaryRecordType?: ResolvedRecordType;
	referenceTargets: { value: string; label: string }[];
	onChange: (next: ActionInput) => void;
	onMove: (delta: -1 | 1) => void;
	onRemove: () => void;
}) {
	const [nameTouched, setNameTouched] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(
		Boolean(input.default !== undefined || input.visibleWhen || input.requiredWhen),
	);

	const handleTypeChange = (val: string | null) => {
		if (!val) return;
		const type = val as FieldType;
		const next: ActionInput = { ...input, type };
		if (type === 'select' || type === 'multiSelect') {
			if (!next.options?.length) next.options = ['Option 1', 'Option 2'];
		} else {
			delete next.options;
		}
		if (type === 'reference') {
			if (!next.reference?.targets.length) {
				next.reference = { targets: [referenceTargets[0]?.value ?? MEMBER_TARGET], cardinality: 'one' };
			}
		} else {
			delete next.reference;
		}
		if (type === 'currency') {
			next.constraints = {
				...(next.constraints ?? {}),
				currencyCode: next.constraints?.currencyCode ?? 'USD',
				scale: next.constraints?.scale ?? 2,
			};
		}
		// Reset incompatible default when changing type.
		delete next.default;
		onChange(next);
	};

	const hasAdvanced = Boolean(input.default !== undefined || input.visibleWhen || input.requiredWhen);

	return (
		<Paper withBorder p="sm" radius="sm">
			<Stack gap="xs">
				<Group justify="space-between" align="center">
					<Group gap="xs">
						<Badge size="xs" variant="light" color="gray">
							{FIELD_TYPE_LABELS[input.type] ?? EXTRA_TYPE_LABELS[input.type] ?? input.type}
						</Badge>
						<Text size="xs" fw={600}>
							{input.label || input.name}
						</Text>
						{input.required && (
							<Badge size="xs" variant="dot" color="red">
								Required
							</Badge>
						)}
					</Group>
					<Group gap={4}>
						<ActionIcon size="xs" variant="subtle" color="gray" disabled={index === 0} onClick={() => onMove(-1)}>
							<IconArrowUp size={13} />
						</ActionIcon>
						<ActionIcon
							size="xs"
							variant="subtle"
							color="gray"
							disabled={index === total - 1}
							onClick={() => onMove(1)}
						>
							<IconArrowDown size={13} />
						</ActionIcon>
						<ActionIcon size="xs" variant="subtle" color="red" onClick={onRemove} aria-label="Remove field">
							<IconTrash size={13} />
						</ActionIcon>
					</Group>
				</Group>

				<Group grow align="flex-start" gap="xs">
					<TextInput
						size="xs"
						label="Label"
						placeholder="e.g. Discount percent"
						value={input.label}
						onChange={(e) => {
							const label = e.currentTarget.value;
							const nextName = nameTouched ? input.name : toApiName(label, input.name);
							onChange({ ...input, label, name: nextName });
						}}
					/>
					<TextInput
						size="xs"
						label="Field key"
						placeholder="discount_percent"
						value={input.name}
						onChange={(e) => {
							setNameTouched(true);
							onChange({ ...input, name: e.currentTarget.value });
						}}
					/>
					<Select
						size="xs"
						label="Type"
						searchable
						allowDeselect={false}
						data={ALL_FIELD_TYPE_OPTIONS}
						value={input.type}
						onChange={handleTypeChange}
					/>
				</Group>

				<Group align="center" gap="md" wrap="wrap">
					<Switch
						size="xs"
						label="Required"
						checked={Boolean(input.required)}
						onChange={(e) => onChange({ ...input, required: e.currentTarget.checked })}
					/>
					<TextInput
						size="xs"
						style={{ flex: 1, minWidth: 180 }}
						placeholder="Help text shown under this field (optional)"
						value={input.helpText ?? ''}
						onChange={(e) => onChange({ ...input, helpText: e.currentTarget.value })}
						aria-label="Help text"
					/>
				</Group>

				{(input.type === 'select' || input.type === 'multiSelect') && (
					<TagsInput
						size="xs"
						label="Choices"
						placeholder="Type a choice and press Enter"
						value={input.options ?? []}
						onChange={(options) => onChange({ ...input, options })}
					/>
				)}

				{input.type === 'reference' && (
					<Group grow align="flex-end" gap="xs">
						<Select
							size="xs"
							label="Links to"
							searchable
							allowDeselect={false}
							data={referenceTargets}
							value={input.reference?.targets[0] ?? MEMBER_TARGET}
							onChange={(val) => {
								if (!val) return;
								onChange({
									...input,
									reference: {
										targets: [val],
										cardinality: input.reference?.cardinality ?? 'one',
									},
								});
							}}
						/>
						<div>
							<Text size="xs" fw={500} mb={4}>
								Selection
							</Text>
							<SegmentedControl
								size="xs"
								fullWidth
								value={input.reference?.cardinality ?? 'one'}
								onChange={(c) =>
									onChange({
										...input,
										reference: {
											targets: input.reference?.targets ?? [MEMBER_TARGET],
											cardinality: c as 'one' | 'many',
										},
									})
								}
								data={[
									{ value: 'one', label: 'Single record' },
									{ value: 'many', label: 'Multiple' },
								]}
							/>
						</div>
					</Group>
				)}

				{input.type === 'currency' && (
					<Group grow gap="xs">
						<Select
							size="xs"
							label="Currency"
							searchable
							allowDeselect={false}
							data={CURRENCY_CODES}
							value={input.constraints?.currencyCode ?? 'USD'}
							onChange={(val) =>
								onChange({
									...input,
									constraints: { ...(input.constraints ?? {}), currencyCode: val ?? 'USD' },
								})
							}
						/>
						<NumberInput
							size="xs"
							label="Decimal places"
							min={0}
							max={6}
							value={input.constraints?.scale ?? 2}
							onChange={(val) =>
								onChange({
									...input,
									constraints: {
										...(input.constraints ?? {}),
										scale: typeof val === 'number' ? val : 2,
									},
								})
							}
						/>
					</Group>
				)}

				{input.type === 'file' && (
					<TagsInput
						size="xs"
						label="Accepted file types (optional)"
						placeholder="e.g. application/pdf, image/*"
						value={input.constraints?.accept ?? []}
						onChange={(accept) =>
							onChange({
								...input,
								constraints: { ...(input.constraints ?? {}), accept: accept.length ? accept : undefined },
							})
						}
					/>
				)}

				<div>
					<Button
						size="compact-xs"
						variant="subtle"
						color={hasAdvanced ? 'indigo' : 'gray'}
						leftSection={advancedOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
						onClick={() => setAdvancedOpen((o) => !o)}
					>
						Default value & visibility rules{hasAdvanced ? ' (configured)' : ''}
					</Button>
					<Collapse expanded={advancedOpen}>
						<Stack gap="xs" mt="xs" pl="sm" style={{ borderLeft: '2px solid var(--mantine-color-default-border)' }}>
							<DefaultValueEditor input={input} onChange={(val) => onChange({ ...input, default: val })} />

							<FieldCelRuleEditor
								label="Show this field only when"
								value={input.visibleWhen}
								otherInputs={otherInputs}
								primaryRecordType={primaryRecordType}
								onChange={(visibleWhen) => onChange({ ...input, visibleWhen })}
							/>

							<FieldCelRuleEditor
								label="Make this field required when"
								value={input.requiredWhen}
								otherInputs={otherInputs}
								primaryRecordType={primaryRecordType}
								onChange={(requiredWhen) => onChange({ ...input, requiredWhen })}
							/>
						</Stack>
					</Collapse>
				</div>
			</Stack>
		</Paper>
	);
}

/** Type-aware default value control for an ActionInput. */
function DefaultValueEditor({
	input,
	onChange,
}: {
	input: ActionInput;
	onChange: (val: ActionInput['default']) => void;
}) {
	if (input.type === 'file' || input.type === 'reference' || input.type === 'json') {
		return null;
	}
	if (input.type === 'boolean') {
		const mode = input.default === true ? 'yes' : input.default === false ? 'no' : 'none';
		return (
			<div>
				<Text size="xs" fw={500} mb={4}>
					Default value
				</Text>
				<SegmentedControl
					size="xs"
					value={mode}
					onChange={(v) => onChange(v === 'yes' ? true : v === 'no' ? false : undefined)}
					data={[
						{ value: 'none', label: 'None' },
						{ value: 'yes', label: 'Yes' },
						{ value: 'no', label: 'No' },
					]}
				/>
			</div>
		);
	}
	if (input.type === 'number' || input.type === 'currency' || input.type === 'percent') {
		return (
			<NumberInput
				size="xs"
				label="Default value (optional)"
				placeholder="Leave blank for none"
				value={typeof input.default === 'number' ? input.default : ''}
				onChange={(n) => onChange(typeof n === 'number' ? n : undefined)}
			/>
		);
	}
	if (input.type === 'select' && input.options?.length) {
		return (
			<Select
				size="xs"
				label="Default value (optional)"
				placeholder="None"
				clearable
				data={input.options.map((o) => ({ value: o, label: o }))}
				value={typeof input.default === 'string' ? input.default : null}
				onChange={(v) => onChange(v ?? undefined)}
			/>
		);
	}
	if (input.type === 'multiSelect' && input.options?.length) {
		return (
			<MultiSelect
				size="xs"
				label="Default choices (optional)"
				placeholder="None"
				data={input.options.map((o) => ({ value: o, label: o }))}
				value={Array.isArray(input.default) ? input.default.map(String) : []}
				onChange={(vals) => onChange(vals.length ? vals : undefined)}
			/>
		);
	}
	return (
		<TextInput
			size="xs"
			label="Default value (optional)"
			placeholder="Pre-filled value"
			value={typeof input.default === 'string' ? input.default : ''}
			onChange={(e) => onChange(e.currentTarget.value || undefined)}
		/>
	);
}

type SimpleOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'isEmpty' | 'isNotEmpty';

interface ParsedSimpleCel {
	target: string; // e.g. "input.track" or "record.stage"
	op: SimpleOp;
	value: string;
}

const SIMPLE_OP_LABELS: { value: SimpleOp; label: string }[] = [
	{ value: 'eq', label: 'is' },
	{ value: 'neq', label: 'is not' },
	{ value: 'isNotEmpty', label: 'is filled in' },
	{ value: 'isEmpty', label: 'is empty' },
	{ value: 'gt', label: 'is more than' },
	{ value: 'gte', label: 'is at least' },
	{ value: 'lt', label: 'is less than' },
	{ value: 'lte', label: 'is at most' },
];

/** Parse a single-clause CEL condition over `input.<x>` or `record.<x>` so makers can edit it visually. */
function parseSimpleCel(expr: string | undefined): ParsedSimpleCel | null {
	if (!expr?.trim()) return null;
	const s = expr.trim();
	const emptyMatch = /^(!)?isEmpty\(((?:input|record)\.[a-z][a-z0-9_]*)\)$/.exec(s);
	if (emptyMatch) {
		return { target: emptyMatch[2], op: emptyMatch[1] ? 'isNotEmpty' : 'isEmpty', value: '' };
	}
	const cmpMatch = /^((?:input|record)\.[a-z][a-z0-9_]*)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(s);
	if (!cmpMatch) return null;
	const opMap: Record<string, SimpleOp> = { '==': 'eq', '!=': 'neq', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte' };
	const rawVal = cmpMatch[3].trim();
	let value = rawVal;
	if ((rawVal.startsWith('"') && rawVal.endsWith('"')) || (rawVal.startsWith("'") && rawVal.endsWith("'"))) {
		try {
			value = JSON.parse(rawVal.startsWith("'") ? `"${rawVal.slice(1, -1)}"` : rawVal);
		} catch {
			value = rawVal.slice(1, -1);
		}
	}
	return { target: cmpMatch[1], op: opMap[cmpMatch[2]], value };
}

function buildSimpleCel(
	clause: ParsedSimpleCel,
	typeOf: (target: string) => FieldType | undefined,
): string | undefined {
	if (!clause.target) return undefined;
	if (clause.op === 'isEmpty') return `isEmpty(${clause.target})`;
	if (clause.op === 'isNotEmpty') return `!isEmpty(${clause.target})`;
	const opStr: Record<Exclude<SimpleOp, 'isEmpty' | 'isNotEmpty'>, string> = {
		eq: '==',
		neq: '!=',
		gt: '>',
		gte: '>=',
		lt: '<',
		lte: '<=',
	};
	const t = typeOf(clause.target);
	if (t === 'boolean') {
		const boolVal = clause.value === 'false' ? 'false' : 'true';
		return `${clause.target} ${opStr[clause.op]} ${boolVal}`;
	}
	if (t === 'number' || t === 'currency' || t === 'percent') {
		const num = Number(clause.value);
		if (Number.isFinite(num) && clause.value.trim() !== '') {
			return `${clause.target} ${opStr[clause.op]} ${num}`;
		}
	}
	return `${clause.target} ${opStr[clause.op]} ${JSON.stringify(clause.value)}`;
}

/**
 * Maker-friendly visual editor for `visibleWhen` / `requiredWhen` CEL conditions over `input.<name>` and `record.<field>`.
 * Falls back cleanly to a description/editor for complex compound CEL written by AI.
 */
function FieldCelRuleEditor({
	label,
	value,
	otherInputs,
	primaryRecordType,
	onChange,
}: {
	label: string;
	value: string | undefined;
	otherInputs: ActionInput[];
	primaryRecordType?: ResolvedRecordType;
	onChange: (cel: string | undefined) => void;
}) {
	const sources = useMemo(() => {
		const items: { value: string; label: string; type: FieldType; options?: string[] }[] = [];
		for (const inp of otherInputs) {
			items.push({
				value: `input.${inp.name}`,
				label: `Answer: ${inp.label || inp.name}`,
				type: inp.type,
				options: inp.options,
			});
		}
		for (const f of primaryRecordType?.fields ?? []) {
			items.push({
				value: `record.${f.name}`,
				label: `${primaryRecordType?.label ?? 'Record'}: ${f.label}`,
				type: f.type,
				options: f.options?.map((o) => o.value),
			});
		}
		return items;
	}, [otherInputs, primaryRecordType]);

	const parsed = parseSimpleCel(value);
	const isCustom = Boolean(value?.trim() && !parsed);
	const selectedMeta = sources.find((s) => s.value === parsed?.target);
	const typeOf = (target: string) => sources.find((s) => s.value === target)?.type;

	if (!value?.trim()) {
		return (
			<Group justify="space-between" align="center">
				<Text size="xs" c="dimmed">
					{label}: Always
				</Text>
				<Button
					size="compact-xs"
					variant="subtle"
					disabled={sources.length === 0}
					onClick={() => {
						const first = sources[0];
						if (!first) return;
						const starter: ParsedSimpleCel = {
							target: first.value,
							op: first.type === 'boolean' ? 'eq' : first.options?.length ? 'eq' : 'isNotEmpty',
							value: first.type === 'boolean' ? 'true' : (first.options?.[0] ?? ''),
						};
						onChange(buildSimpleCel(starter, typeOf));
					}}
				>
					Add rule
				</Button>
			</Group>
		);
	}

	if (isCustom) {
		return (
			<Paper withBorder p="xs">
				<Stack gap={4}>
					<Group justify="space-between" align="center">
						<Text size="xs" fw={500}>
							{label}
						</Text>
						<Button size="compact-xs" variant="subtle" color="red" onClick={() => onChange(undefined)}>
							Clear
						</Button>
					</Group>
					<TextInput
						size="xs"
						value={value}
						onChange={(e) => onChange(e.currentTarget.value || undefined)}
						aria-label={label}
					/>
				</Stack>
			</Paper>
		);
	}

	const clause = parsed!;
	const needsValue = clause.op !== 'isEmpty' && clause.op !== 'isNotEmpty';

	return (
		<Stack gap={4}>
			<Group justify="space-between" align="center">
				<Text size="xs" fw={500}>
					{label}
				</Text>
				<Button size="compact-xs" variant="subtle" color="gray" onClick={() => onChange(undefined)}>
					Clear
				</Button>
			</Group>
			<Group gap="xs" wrap="wrap" align="center">
				<Select
					size="xs"
					style={{ flex: 1, minWidth: 140 }}
					searchable
					allowDeselect={false}
					data={sources.map((s) => ({ value: s.value, label: s.label }))}
					value={clause.target}
					onChange={(target) => {
						if (!target) return;
						const meta = sources.find((s) => s.value === target);
						const next: ParsedSimpleCel = {
							target,
							op: clause.op,
							value: meta?.type === 'boolean' ? 'true' : (meta?.options?.[0] ?? ''),
						};
						onChange(buildSimpleCel(next, typeOf));
					}}
					aria-label="Condition field"
				/>
				<Select
					size="xs"
					style={{ width: 130 }}
					allowDeselect={false}
					data={SIMPLE_OP_LABELS}
					value={clause.op}
					onChange={(op) => {
						if (!op) return;
						onChange(buildSimpleCel({ ...clause, op: op as SimpleOp }, typeOf));
					}}
					aria-label="Condition operator"
				/>
				{needsValue &&
					(selectedMeta?.type === 'boolean' ? (
						<SegmentedControl
							size="xs"
							value={clause.value === 'false' ? 'false' : 'true'}
							onChange={(v) => onChange(buildSimpleCel({ ...clause, value: v }, typeOf))}
							data={[
								{ value: 'true', label: 'Yes' },
								{ value: 'false', label: 'No' },
							]}
						/>
					) : selectedMeta?.options?.length ? (
						<Select
							size="xs"
							style={{ flex: 1, minWidth: 120 }}
							data={selectedMeta.options.map((o) => ({ value: o, label: o }))}
							value={clause.value}
							onChange={(v) => onChange(buildSimpleCel({ ...clause, value: v ?? '' }, typeOf))}
							aria-label="Condition value"
						/>
					) : (
						<TextInput
							size="xs"
							style={{ flex: 1, minWidth: 120 }}
							placeholder="Value"
							value={clause.value}
							onChange={(e) => onChange(buildSimpleCel({ ...clause, value: e.currentTarget.value }, typeOf))}
							aria-label="Condition value"
						/>
					))}
			</Group>
		</Stack>
	);
}
