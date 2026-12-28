/**
 * Visual editor for Action Inputs and Multi-Step Screen Flows (Floor 2 Engine Room).
 *
 * Designed for non-technical builders:
 * - Visual miniature dialog storyboard in Multi-step Screen Flow mode showing screens, fields, and branch arrows
 *   at a glance; click a screen to focus & edit it without facing a 30-input wall.
 * - Collapsed question preview rows; click any question to edit its 3 essentials (Label, Type, Required).
 * - Progressive disclosure via `MoreOptionsRow`: technical keys (`Screen key`, `Field key`), descriptions, banners,
 *   button text, help text, defaults, and conditional visibility stay tucked away until clicked (or populated).
 * - Supports all 18 Sharable `FIELD_TYPES` cleanly.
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
	SimpleGrid,
	Stack,
	Switch,
	TagsInput,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import {
	type ActionInput,
	DEFAULT_CLASSIFICATION,
	defaultCapabilities,
	describeCondition,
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
	IconArrowRight,
	IconArrowUp,
	IconChevronDown,
	IconChevronRight,
	IconCode,
	IconGitBranch,
	IconPlus,
	IconTrash,
} from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { ConditionBuilder } from '../design/ConditionBuilder.tsx';
import { MoreOptionsRow } from '../design/Floor2ConfigShell.tsx';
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

function fieldTypeLabel(t: FieldType): string {
	return FIELD_TYPE_LABELS[t] ?? EXTRA_TYPE_LABELS[t] ?? t;
}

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
		label: 'New question',
		type: 'text',
		required: false,
	};
}

export function newScreen(taken: Set<string>, index: number): FlowScreen {
	const id = uniqueApiName(`step_${index + 1}`, taken);
	return {
		id,
		title: `Screen ${index + 1}`,
		inputs: [],
	};
}

/** Clean out empty optional properties before saving so strict Zod schemas always accept the payload. */
export function cleanInput(inp: ActionInput): ActionInput {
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
		if (inp.constraints.pattern?.trim()) cleaned.pattern = inp.constraints.pattern.trim();
		if (inp.constraints.allowCustom) cleaned.allowCustom = true;
		if (inp.constraints.jsonSchema && Object.keys(inp.constraints.jsonSchema).length > 0) {
			cleaned.jsonSchema = inp.constraints.jsonSchema;
		}
		if (typeof inp.constraints.maxSize === 'number' && inp.constraints.maxSize > 0) {
			cleaned.maxSize = inp.constraints.maxSize;
		}
		if (inp.constraints.accept?.length) cleaned.accept = inp.constraints.accept;
		if (inp.constraints.capture) cleaned.capture = inp.constraints.capture;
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

export function cleanScreen(s: FlowScreen): FlowScreen {
	const out: FlowScreen = {
		id: s.id.trim(),
		title: s.title.trim() || s.id.trim(),
		inputs: s.inputs.map(cleanInput),
	};
	if (s.description?.trim()) out.description = s.description.trim();
	if (s.banner?.trim()) out.banner = s.banner.trim();
	if (s.nextLabel?.trim()) out.nextLabel = s.nextLabel.trim();
	if (s.steps?.length) out.steps = s.steps;
	const branches = (s.branches ?? []).map(cleanBranch).filter((b) => b.to && (b.when || b.cel));
	if (branches.length > 0) out.branches = branches;
	if (s.next?.trim()) out.next = s.next.trim();
	return out;
}

/**
 * Progressive-disclosure inline editor for a single Screen step inside the unified vertical workflow spine.
 * All optional settings (subtitle, banner, Next button label, branching, screen key) stay collapsed until clicked.
 */
export function ScreenStepInlineEditor({
	screen,
	screenIndex,
	totalScreens,
	otherScreens,
	inputsSoFar,
	priorInputs,
	priorStepRefs = [],
	allInputNames,
	primaryRecordType,
	tables,
	onChange,
}: {
	screen: FlowScreen;
	screenIndex: number;
	totalScreens: number;
	otherScreens: FlowScreen[];
	inputsSoFar: ActionInput[];
	priorInputs: ActionInput[];
	priorStepRefs?: { label: string; ref: string }[];
	allInputNames: Set<string>;
	primaryRecordType?: ResolvedRecordType;
	tables: TableDef[];
	onChange: (next: FlowScreen) => void;
}) {
	const [idTouched, setIdTouched] = useState(false);
	const [expandedFieldIdx, setExpandedFieldIdx] = useState<number | null>(null);
	const [descOpen, setDescOpen] = useState(false);
	const [bannerOpen, setBannerOpen] = useState(false);
	const [nextLabelOpen, setNextLabelOpen] = useState(false);
	const [routingOpen, setRoutingOpen] = useState(false);
	const [keyOpen, setKeyOpen] = useState(false);

	const referenceTargets = useMemo(() => {
		const list: { value: string; label: string }[] = [{ value: MEMBER_TARGET, label: 'Person (workspace member)' }];
		for (const t of tables) {
			list.push({ value: t.name, label: t.pluralLabel });
		}
		return list;
	}, [tables]);

	const branchTargetOptions = useMemo(
		() => [
			...otherScreens.map((s) => ({ value: s.id, label: `Go to screen: ${s.title || s.id}` })),
			{ value: 'submit', label: 'Submit & run remaining steps' },
		],
		[otherScreens],
	);

	const defaultNextOptions = useMemo(
		() => [
			{
				value: '',
				label:
					screenIndex + 1 < totalScreens ? 'Next step in order (default)' : 'Continue to remaining steps (default)',
			},
			...branchTargetOptions,
		],
		[branchTargetOptions, screenIndex, totalScreens],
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
		for (const st of priorStepRefs.slice(0, 4)) {
			tokens.push({ label: st.label, expr: `{{ ${st.ref} }}` });
		}
		return tokens;
	}, [primaryRecordType, priorInputs, priorStepRefs]);

	const branches = screen.branches ?? [];

	return (
		<Stack gap="sm">
			<TextInput
				size="xs"
				label="Screen title"
				placeholder="e.g. Step 1: Take Photo"
				value={screen.title}
				onChange={(e) => {
					const title = e.currentTarget.value;
					const nextId = idTouched ? screen.id : toApiName(title, screen.id);
					onChange({ ...screen, title, id: nextId });
				}}
			/>

			<Stack gap="xs">
				<Group justify="space-between" align="center">
					<Text size="xs" fw={700} tt="uppercase" c="dimmed">
						Questions on this screen ({screen.inputs.length})
					</Text>
					<Button
						size="compact-xs"
						variant="light"
						radius="xl"
						leftSection={<IconPlus size={13} />}
						onClick={() => {
							const nextIdx = screen.inputs.length;
							onChange({
								...screen,
								inputs: [...screen.inputs, newInput(allInputNames)],
							});
							setExpandedFieldIdx(nextIdx);
						}}
					>
						Add question
					</Button>
				</Group>

				{screen.inputs.length === 0 ? (
					<Text size="xs" c="dimmed">
						No questions on this screen yet — works well as a confirmation step, or add questions above.
					</Text>
				) : (
					screen.inputs.map((inp, ii) => (
						<ActionInputCard
							key={`${ii}-${inp.name}`}
							input={inp}
							index={ii}
							total={screen.inputs.length}
							expanded={expandedFieldIdx === ii}
							onToggleExpand={() => setExpandedFieldIdx((cur) => (cur === ii ? null : ii))}
							otherInputs={inputsSoFar.filter((x) => x.name !== inp.name)}
							priorStepRefs={priorStepRefs}
							primaryRecordType={primaryRecordType}
							referenceTargets={referenceTargets}
							onChange={(next) =>
								onChange({
									...screen,
									inputs: screen.inputs.map((x, idx) => (idx === ii ? next : x)),
								})
							}
							onMove={(delta) => {
								onChange({ ...screen, inputs: moveItem(screen.inputs, ii, delta) });
								setExpandedFieldIdx((cur) => (cur === ii ? ii + delta : cur));
							}}
							onRemove={() => {
								onChange({
									...screen,
									inputs: screen.inputs.filter((_, idx) => idx !== ii),
								});
								setExpandedFieldIdx(null);
							}}
						/>
					))
				)}
			</Stack>

			<MoreOptionsRow
				items={[
					{
						key: 'desc',
						label: 'Subtitle / description',
						active: Boolean(screen.description),
						open: descOpen,
						onToggle: () => setDescOpen((o) => !o),
					},
					{
						key: 'banner',
						label: 'Instruction banner',
						active: Boolean(screen.banner),
						open: bannerOpen,
						onToggle: () => setBannerOpen((o) => !o),
					},
					{
						key: 'nextBtn',
						label: screen.nextLabel ? `Next button: “${screen.nextLabel}”` : 'Custom Next button',
						active: Boolean(screen.nextLabel),
						open: nextLabelOpen,
						onToggle: () => setNextLabelOpen((o) => !o),
					},
					...(totalScreens > 1 || branches.length > 0 || screen.next
						? [
								{
									key: 'routing',
									label:
										branches.length > 0
											? `Branching (${branches.length})`
											: screen.next
												? 'Custom routing'
												: 'Branching / skip screens',
									active: branches.length > 0 || Boolean(screen.next),
									open: routingOpen,
									onToggle: () => setRoutingOpen((o) => !o),
								},
							]
						: []),
					{
						key: 'key',
						label: `Screen key (${screen.id})`,
						active: false,
						open: keyOpen,
						onToggle: () => setKeyOpen((o) => !o),
					},
				]}
			/>

			<Collapse expanded={descOpen}>
				<TextInput
					size="xs"
					label="Short description under title"
					placeholder="Short instructions shown under the screen title"
					value={screen.description ?? ''}
					onChange={(e) => onChange({ ...screen, description: e.currentTarget.value })}
				/>
			</Collapse>

			<Collapse expanded={bannerOpen}>
				<Stack gap={4}>
					<TextInput
						size="xs"
						label="Instruction banner"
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
									variant="subtle"
									color="gray"
									onClick={() =>
										onChange({ ...screen, banner: `${screen.banner ? `${screen.banner} ` : ''}${t.expr}` })
									}
								>
									+ {t.label}
								</Button>
							))}
						</Group>
					)}
				</Stack>
			</Collapse>

			<Collapse expanded={nextLabelOpen}>
				<TextInput
					size="xs"
					label="Next button label"
					placeholder={screenIndex + 1 < totalScreens ? 'Next' : 'Run'}
					value={screen.nextLabel ?? ''}
					onChange={(e) => onChange({ ...screen, nextLabel: e.currentTarget.value })}
				/>
			</Collapse>

			<Collapse expanded={routingOpen}>
				<Stack gap="xs" pt={4}>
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
							variant="light"
							color="grape"
							radius="xl"
							leftSection={<IconGitBranch size={13} />}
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
							style={{ minWidth: 220 }}
							allowDeselect={false}
							data={defaultNextOptions}
							value={screen.next ?? ''}
							onChange={(val) => onChange({ ...screen, next: val || undefined })}
						/>
					</Group>
				</Stack>
			</Collapse>

			<Collapse expanded={keyOpen}>
				<TextInput
					size="xs"
					label="Technical screen key (auto-generated from title)"
					placeholder="step_1"
					value={screen.id}
					onChange={(e) => {
						setIdTouched(true);
						onChange({ ...screen, id: e.currentTarget.value });
					}}
				/>
			</Collapse>
		</Stack>
	);
}

export function ScreenFlowEditor({ fn, tables, recordTypes, saving, error, onSave }: ScreenFlowEditorProps) {
	const [mode, setMode] = useState<FlowMode>(() => modeOf(fn));
	const [inputs, setInputs] = useState<ActionInput[]>(() => fn.inputs ?? []);
	const [screens, setScreens] = useState<FlowScreen[]>(() => fn.screens ?? []);
	const [selectedScreenIdx, setSelectedScreenIdx] = useState(0);
	const [expandedInputIdx, setExpandedInputIdx] = useState<number | null>(null);

	const fnSignature = useMemo(
		() => JSON.stringify({ inputs: fn.inputs ?? null, screens: fn.screens ?? null }),
		[fn.inputs, fn.screens],
	);

	useEffect(() => {
		setMode(modeOf(fn));
		setInputs(fn.inputs ?? []);
		setScreens(fn.screens ?? []);
		setSelectedScreenIdx(0);
		setExpandedInputIdx(null);
	}, [fnSignature]);

	const primaryRt =
		fn.trigger.kind === 'action' && fn.trigger.recordType ? recordTypes[fn.trigger.recordType] : undefined;

	const referenceTargets = useMemo(() => {
		const list: { value: string; label: string }[] = [{ value: MEMBER_TARGET, label: 'Person (workspace member)' }];
		for (const t of tables) {
			list.push({ value: t.name, label: t.pluralLabel });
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
		setExpandedInputIdx(null);
		if (m === 'inputs' && inputs.length === 0 && screens.length > 0) {
			setInputs(screens.flatMap((s) => s.inputs));
		} else if (m === 'screens' && screens.length === 0) {
			setScreens([
				{
					id: 'step_1',
					title: fn.label || 'Screen 1',
					description: fn.description,
					inputs: inputs.length ? inputs : [],
				},
			]);
			setSelectedScreenIdx(0);
		}
	};

	const resetDraft = () => {
		setMode(modeOf(fn));
		setInputs(fn.inputs ?? []);
		setScreens(fn.screens ?? []);
		setSelectedScreenIdx(0);
		setExpandedInputIdx(null);
	};

	const safeScreenIdx = Math.min(selectedScreenIdx, Math.max(0, screens.length - 1));
	const activeScreen = screens[safeScreenIdx];
	const screenLabelOf = (id: string) =>
		id === 'submit' ? 'Run steps' : (screens.find((s) => s.id === id)?.title ?? id);

	return (
		<Stack gap="sm">
			{/* Clear 3-option mode selector */}
			<SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xs">
				{[
					{
						value: 'none' as const,
						title: 'Run immediately',
						desc: 'No questions asked when clicked',
					},
					{
						value: 'inputs' as const,
						title: 'Single dialog',
						desc: inputs.length
							? `${inputs.length} ${inputs.length === 1 ? 'question' : 'questions'}`
							: 'Ask questions in one popup',
					},
					{
						value: 'screens' as const,
						title: 'Multi-step screens',
						desc: screens.length
							? `${screens.length} ${screens.length === 1 ? 'screen' : 'screens'}`
							: 'Guided screens with branching',
					},
				].map((opt) => {
					const active = mode === opt.value;
					return (
						<UnstyledButton key={opt.value} onClick={() => handleModeChange(opt.value)}>
							<Paper
								withBorder
								radius="md"
								p="xs"
								style={{
									borderColor: active ? 'var(--mantine-color-sharable-6)' : undefined,
									background: active
										? 'color-mix(in srgb, var(--mantine-color-sharable-6) 8%, var(--mantine-color-body))'
										: 'var(--mantine-color-body)',
								}}
							>
								<Text size="xs" fw={700} c={active ? 'sharable' : undefined}>
									{opt.title}
								</Text>
								<Text size="xs" c="dimmed">
									{opt.desc}
								</Text>
							</Paper>
						</UnstyledButton>
					);
				})}
			</SimpleGrid>

			{mode === 'none' && (
				<Paper withBorder radius="md" p="md">
					<Text size="sm" c="dimmed">
						Clicking <b>{fn.label}</b> runs its steps immediately without asking for extra information. Choose{' '}
						<b>Single dialog</b> or <b>Multi-step screens</b> above if you want to ask questions first.
					</Text>
				</Paper>
			)}

			{mode === 'inputs' && (
				<Paper withBorder radius="md" p="sm">
					<Stack gap="xs">
						<Group justify="space-between" align="center">
							<div>
								<Text size="sm" fw={600}>
									Dialog questions ({inputs.length})
								</Text>
								<Text size="xs" c="dimmed">
									Click any question to edit it. Technical field keys are managed automatically.
								</Text>
							</div>
							<Button
								size="xs"
								variant="light"
								radius="xl"
								leftSection={<IconPlus size={14} />}
								onClick={() => {
									const taken = new Set(inputs.map((i) => i.name));
									const nextIdx = inputs.length;
									setInputs([...inputs, newInput(taken)]);
									setExpandedInputIdx(nextIdx);
								}}
							>
								Add question
							</Button>
						</Group>
						{inputs.length === 0 ? (
							<Text size="xs" c="dimmed" py="xs">
								No questions yet. Click <b>Add question</b> to ask for text, choices, money, dates, people, or linked
								records.
							</Text>
						) : (
							inputs.map((inp, i) => (
								<ActionInputCard
									key={`${i}-${inp.name}`}
									input={inp}
									index={i}
									total={inputs.length}
									expanded={expandedInputIdx === i}
									onToggleExpand={() => setExpandedInputIdx((cur) => (cur === i ? null : i))}
									otherInputs={inputs.filter((_, idx) => idx !== i)}
									primaryRecordType={primaryRt}
									referenceTargets={referenceTargets}
									onChange={(next) => setInputs(inputs.map((x, idx) => (idx === i ? next : x)))}
									onMove={(delta) => {
										setInputs(moveItem(inputs, i, delta));
										setExpandedInputIdx((cur) => (cur === i ? i + delta : cur));
									}}
									onRemove={() => {
										setInputs(inputs.filter((_, idx) => idx !== i));
										setExpandedInputIdx(null);
									}}
								/>
							))
						)}
					</Stack>
				</Paper>
			)}

			{mode === 'screens' && (
				<Stack gap="sm">
					{/* Visual Miniature Dialog Storyboard Map */}
					<Paper withBorder radius="md" p="sm" bg="var(--mantine-color-default-hover)">
						<Group justify="space-between" align="center" mb="xs">
							<Text size="xs" fw={700} tt="uppercase" c="dimmed">
								Screen storyboard · click a screen to edit
							</Text>
							<Button
								size="compact-xs"
								variant="light"
								radius="xl"
								leftSection={<IconPlus size={13} />}
								onClick={() => {
									const taken = new Set(screens.map((s) => s.id));
									const nextIdx = screens.length;
									setScreens([...screens, newScreen(taken, screens.length)]);
									setSelectedScreenIdx(nextIdx);
								}}
							>
								Add screen
							</Button>
						</Group>

						<Group gap="xs" align="stretch" wrap="wrap">
							{screens.map((scr, si) => {
								const isSelected = si === safeScreenIdx;
								const branchCount = scr.branches?.length ?? 0;
								return (
									<Group key={`${si}-${scr.id}`} gap="xs" align="center" wrap="nowrap">
										<UnstyledButton onClick={() => setSelectedScreenIdx(si)}>
											<Paper
												withBorder
												radius="md"
												p="xs"
												w={185}
												style={{
													borderColor: isSelected ? 'var(--mantine-color-sharable-6)' : undefined,
													boxShadow: isSelected
														? '0 4px 12px -4px color-mix(in srgb, var(--mantine-color-sharable-6) 35%, transparent)'
														: undefined,
													background: 'var(--mantine-color-body)',
												}}
											>
												<Group justify="space-between" align="center" mb={4} wrap="nowrap">
													<Badge size="xs" variant={isSelected ? 'filled' : 'light'} color="sharable">
														{si + 1}
													</Badge>
													<Text size="xs" fw={700} truncate style={{ flex: 1 }}>
														{scr.title || scr.id}
													</Text>
												</Group>
												<Stack gap={3}>
													{scr.inputs.length === 0 ? (
														<Text size="xs" c="dimmed" fs="italic">
															Info / confirm screen
														</Text>
													) : (
														scr.inputs.slice(0, 3).map((inp) => (
															<Group key={inp.name} justify="space-between" gap={4} wrap="nowrap">
																<Text size="xs" truncate>
																	{inp.label}
																	{inp.required ? ' *' : ''}
																</Text>
																<Text size="xs" c="dimmed" style={{ fontSize: 10, flexShrink: 0 }}>
																	{fieldTypeLabel(inp.type)}
																</Text>
															</Group>
														))
													)}
													{scr.inputs.length > 3 && (
														<Text size="xs" c="dimmed">
															+{scr.inputs.length - 3} more
														</Text>
													)}
												</Stack>
												{branchCount > 0 && (
													<Badge
														size="xs"
														variant="light"
														color="grape"
														mt={6}
														leftSection={<IconGitBranch size={10} />}
													>
														{branchCount} {branchCount === 1 ? 'branch' : 'branches'}
													</Badge>
												)}
											</Paper>
										</UnstyledButton>

										{si < screens.length - 1 ? (
											<Stack gap={2} align="center">
												<IconArrowRight size={14} color="var(--mantine-color-dimmed)" />
												{scr.branches?.length ? (
													<Text size="xs" c="grape" fw={600} style={{ fontSize: 10 }}>
														branch
													</Text>
												) : null}
											</Stack>
										) : (
											<Group gap={4} wrap="nowrap">
												<IconArrowRight size={14} color="var(--mantine-color-dimmed)" />
												<Badge size="xs" variant="light" color="teal">
													Run steps
												</Badge>
											</Group>
										)}
									</Group>
								);
							})}
						</Group>
					</Paper>

					{/* Focused Editor for the Selected Screen ONLY */}
					{activeScreen && (
						<FlowScreenCard
							key={`${safeScreenIdx}-${activeScreen.id}`}
							screen={activeScreen}
							index={safeScreenIdx}
							total={screens.length}
							otherScreens={screens.filter((_, idx) => idx !== safeScreenIdx)}
							inputsSoFar={screens.slice(0, safeScreenIdx + 1).flatMap((s) => s.inputs)}
							priorInputs={screens.slice(0, safeScreenIdx).flatMap((s) => s.inputs)}
							allInputNames={new Set(screens.flatMap((s) => s.inputs.map((x) => x.name)))}
							primaryRecordType={primaryRt}
							referenceTargets={referenceTargets}
							screenLabelOf={screenLabelOf}
							onChange={(next) => setScreens(screens.map((s, idx) => (idx === safeScreenIdx ? next : s)))}
							onMove={(delta) => {
								setScreens(moveItem(screens, safeScreenIdx, delta));
								setSelectedScreenIdx(safeScreenIdx + delta);
							}}
							onRemove={() => {
								setScreens(screens.filter((_, idx) => idx !== safeScreenIdx));
								setSelectedScreenIdx(Math.max(0, safeScreenIdx - 1));
							}}
						/>
					)}
				</Stack>
			)}

			{error && (
				<Alert color="red" icon={<IconAlertCircle size={16} />} title="Couldn't save screens & inputs">
					{error}
				</Alert>
			)}

			<Paper withBorder radius="md" p="xs" bg="var(--mantine-color-default-hover)">
				<Group justify="space-between" align="center" wrap="wrap" gap="xs">
					<Text size="xs" c="dimmed">
						{dirty ? 'You have unsaved changes.' : 'All changes saved.'}
					</Text>
					<Group gap="xs">
						{dirty && (
							<Button size="xs" variant="subtle" color="gray" onClick={resetDraft} disabled={saving}>
								Discard
							</Button>
						)}
						<Button
							size="xs"
							loading={saving}
							disabled={!dirty || (mode === 'screens' && screens.length === 0)}
							onClick={() => onSave(currentPayload)}
						>
							{dirty ? 'Save screens & questions' : 'Saved'}
						</Button>
					</Group>
				</Group>
			</Paper>
		</Stack>
	);
}

/** Focused editor for one screen inside a multi-step Screen Flow, with 80/20 progressive disclosure. */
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
	screenLabelOf,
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
	screenLabelOf: (id: string) => string;
	onChange: (next: FlowScreen) => void;
	onMove: (delta: -1 | 1) => void;
	onRemove: () => void;
}) {
	const [idTouched, setIdTouched] = useState(false);
	const [expandedFieldIdx, setExpandedFieldIdx] = useState<number | null>(null);
	const [descOpen, setDescOpen] = useState(Boolean(screen.description));
	const [bannerOpen, setBannerOpen] = useState(Boolean(screen.banner));
	const [nextLabelOpen, setNextLabelOpen] = useState(Boolean(screen.nextLabel));
	const [keyOpen, setKeyOpen] = useState(false);
	const [routingOpen, setRoutingOpen] = useState(Boolean((screen.branches?.length ?? 0) > 0 || screen.next));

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
				{/* Screen Title Bar */}
				<Group justify="space-between" align="center" wrap="nowrap">
					<Group gap="xs" style={{ flex: 1, minWidth: 0 }}>
						<Badge size="sm" variant="filled" color="sharable">
							Screen {index + 1}
						</Badge>
						<TextInput
							size="xs"
							style={{ flex: 1, maxWidth: 340 }}
							placeholder="Screen title (e.g. Discount details)"
							value={screen.title}
							onChange={(e) => {
								const title = e.currentTarget.value;
								const nextId = idTouched ? screen.id : toApiName(title, screen.id);
								onChange({ ...screen, title, id: nextId });
							}}
							aria-label="Screen title"
						/>
					</Group>
					<Group gap={4} wrap="nowrap">
						<Tooltip label="Move earlier">
							<ActionIcon size="sm" variant="subtle" color="gray" disabled={index === 0} onClick={() => onMove(-1)}>
								<IconArrowUp size={14} />
							</ActionIcon>
						</Tooltip>
						<Tooltip label="Move later">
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

				{/* Questions on this screen (read-first preview rows) */}
				<Stack gap="xs">
					<Group justify="space-between" align="center">
						<Text size="xs" fw={700} tt="uppercase" c="dimmed">
							Questions on this screen ({screen.inputs.length})
						</Text>
						<Button
							size="compact-xs"
							variant="light"
							radius="xl"
							leftSection={<IconPlus size={13} />}
							onClick={() => {
								const nextIdx = screen.inputs.length;
								onChange({
									...screen,
									inputs: [...screen.inputs, newInput(allInputNames)],
								});
								setExpandedFieldIdx(nextIdx);
							}}
						>
							Add question
						</Button>
					</Group>

					{screen.inputs.length === 0 ? (
						<Text size="xs" c="dimmed">
							No questions on this screen yet — works well as a review or confirmation step, or add questions above.
						</Text>
					) : (
						screen.inputs.map((inp, ii) => (
							<ActionInputCard
								key={`${ii}-${inp.name}`}
								input={inp}
								index={ii}
								total={screen.inputs.length}
								expanded={expandedFieldIdx === ii}
								onToggleExpand={() => setExpandedFieldIdx((cur) => (cur === ii ? null : ii))}
								otherInputs={inputsSoFar.filter((x) => x.name !== inp.name)}
								primaryRecordType={primaryRecordType}
								referenceTargets={referenceTargets}
								onChange={(next) =>
									onChange({
										...screen,
										inputs: screen.inputs.map((x, idx) => (idx === ii ? next : x)),
									})
								}
								onMove={(delta) => {
									onChange({ ...screen, inputs: moveItem(screen.inputs, ii, delta) });
									setExpandedFieldIdx((cur) => (cur === ii ? ii + delta : cur));
								}}
								onRemove={() => {
									onChange({
										...screen,
										inputs: screen.inputs.filter((_, idx) => idx !== ii),
									});
									setExpandedFieldIdx(null);
								}}
							/>
						))
					)}
				</Stack>

				{/* Where to go next / Branching */}
				<Divider />
				<Stack gap="xs">
					<Group justify="space-between" align="center" wrap="wrap">
						<Group gap={6}>
							<IconGitBranch size={14} color="var(--mantine-color-grape-6)" />
							<Text size="xs" fw={700} tt="uppercase" c="dimmed">
								Where to go next
							</Text>
							{branches.length === 0 && !screen.next && (
								<Badge size="xs" variant="light" color="gray">
									{index + 1 < total ? 'Next screen' : 'Submit & run steps'}
								</Badge>
							)}
						</Group>
						<Button
							size="compact-xs"
							variant="subtle"
							color={branches.length > 0 || screen.next ? 'grape' : 'gray'}
							rightSection={routingOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
							onClick={() => setRoutingOpen((o) => !o)}
						>
							{routingOpen ? 'Hide routing' : '+ Add branching'}
						</Button>
					</Group>

					{!routingOpen && branches.length > 0 && (
						<Group gap={6} wrap="wrap">
							{branches.map((b, bi) => {
								const cond = b.when ? describeCondition(b.when, conditionFields) : b.cel || 'condition';
								return (
									<Badge key={bi} size="xs" variant="light" color="grape">
										If {cond} → {screenLabelOf(b.to)}
									</Badge>
								);
							})}
						</Group>
					)}

					<Collapse expanded={routingOpen}>
						<Stack gap="xs" pt={4}>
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
									variant="light"
									color="grape"
									radius="xl"
									leftSection={<IconGitBranch size={13} />}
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
									style={{ minWidth: 220 }}
									allowDeselect={false}
									data={defaultNextOptions}
									value={screen.next ?? ''}
									onChange={(val) => onChange({ ...screen, next: val || undefined })}
								/>
							</Group>
						</Stack>
					</Collapse>
				</Stack>

				{/* Progressive Disclosure for rare screen settings */}
				<MoreOptionsRow
					items={[
						{
							key: 'desc',
							label: 'Subtitle / description',
							active: Boolean(screen.description),
							open: descOpen,
							onToggle: () => setDescOpen((o) => !o),
						},
						{
							key: 'banner',
							label: 'Instruction banner',
							active: Boolean(screen.banner),
							open: bannerOpen,
							onToggle: () => setBannerOpen((o) => !o),
						},
						{
							key: 'nextBtn',
							label: 'Custom Next button text',
							active: Boolean(screen.nextLabel),
							open: nextLabelOpen,
							onToggle: () => setNextLabelOpen((o) => !o),
						},
						{
							key: 'key',
							label: `Screen key (${screen.id})`,
							active: false,
							open: keyOpen,
							onToggle: () => setKeyOpen((o) => !o),
						},
					]}
				/>

				<Collapse expanded={descOpen}>
					<TextInput
						size="xs"
						label="Short description under title"
						placeholder="Short instructions shown under the screen title"
						value={screen.description ?? ''}
						onChange={(e) => onChange({ ...screen, description: e.currentTarget.value })}
					/>
				</Collapse>

				<Collapse expanded={bannerOpen}>
					<Stack gap={4}>
						<TextInput
							size="xs"
							label="Instruction banner"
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
										radius="xl"
										onClick={() => onChange({ ...screen, banner: `${screen.banner ?? ''}${t.expr}` })}
									>
										+ {t.label}
									</Button>
								))}
							</Group>
						)}
					</Stack>
				</Collapse>

				<Collapse expanded={nextLabelOpen}>
					<TextInput
						size="xs"
						label="Next button label"
						placeholder={index + 1 < total ? 'Next' : 'Submit'}
						value={screen.nextLabel ?? ''}
						onChange={(e) => onChange({ ...screen, nextLabel: e.currentTarget.value })}
					/>
				</Collapse>

				<Collapse expanded={keyOpen}>
					<TextInput
						size="xs"
						label="Technical screen key (auto-generated from title)"
						placeholder="step_1"
						value={screen.id}
						onChange={(e) => {
							setIdTouched(true);
							onChange({ ...screen, id: e.currentTarget.value });
						}}
					/>
				</Collapse>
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
		<Paper withBorder p="xs" radius="sm" bg="var(--mantine-color-default-hover)">
			<Stack gap="xs">
				<Group justify="space-between" align="center">
					<Group gap="xs">
						<Badge size="xs" variant="light" color="grape">
							Branch {index + 1} · IF
						</Badge>
						<Button
							size="compact-xs"
							variant="subtle"
							color="gray"
							leftSection={<IconCode size={11} />}
							onClick={() => {
								if (useCel) onChange({ to: branch.to, when: branch.when });
								else onChange({ to: branch.to, cel: branch.cel || '' });
							}}
						>
							{useCel ? 'Simple condition' : 'Formula'}
						</Button>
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
						Add at least one question on this screen (or an earlier screen) to branch on answers.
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

/**
 * One ActionInput question card:
 * Collapsed by default into a clean miniature form-field row; click to edit its 3 essentials
 * (Label, Type, Required) with optional metadata tucked behind `MoreOptionsRow`.
 */
function dynamicDefaultLabel(val: ActionInput['default']): string | undefined {
	if (!val || typeof val !== 'object' || Array.isArray(val)) return undefined;
	if ('ref' in val && typeof val.ref === 'string') {
		return val.ref.startsWith('steps.') ? val.ref.slice(6) : val.ref;
	}
	if ('context' in val && typeof val.context === 'string') {
		if (val.context === 'today') return "Today's date";
		if (val.context === 'now') return 'Current date & time';
		if (val.context === 'currentUser') return 'Current user';
		return val.context;
	}
	return undefined;
}

function ActionInputCard({
	input,
	index,
	total,
	expanded,
	onToggleExpand,
	otherInputs,
	priorStepRefs = [],
	primaryRecordType,
	referenceTargets,
	onChange,
	onMove,
	onRemove,
}: {
	input: ActionInput;
	index: number;
	total: number;
	expanded: boolean;
	onToggleExpand: () => void;
	otherInputs: ActionInput[];
	priorStepRefs?: { label: string; ref: string }[];
	primaryRecordType?: ResolvedRecordType;
	referenceTargets: { value: string; label: string }[];
	onChange: (next: ActionInput) => void;
	onMove: (delta: -1 | 1) => void;
	onRemove: () => void;
}) {
	const [nameTouched, setNameTouched] = useState(false);
	const [helpOpen, setHelpOpen] = useState(Boolean(input.helpText));
	const [defaultOpen, setDefaultOpen] = useState(input.default !== undefined);
	const [rulesOpen, setRulesOpen] = useState(Boolean(input.visibleWhen || input.requiredWhen));
	const [keyOpen, setKeyOpen] = useState(false);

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
		delete next.default;
		onChange(next);
	};

	const hasRules = Boolean(input.visibleWhen || input.requiredWhen);
	const prefillLabel = dynamicDefaultLabel(input.default);

	return (
		<Paper
			withBorder
			p="xs"
			radius="sm"
			style={{
				borderColor: expanded ? 'var(--mantine-color-sharable-5)' : undefined,
				background: 'var(--mantine-color-body)',
			}}
		>
			<Stack gap="xs">
				<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
					<UnstyledButton onClick={onToggleExpand} style={{ flex: 1, minWidth: 0 }}>
						<Group gap="xs" wrap="wrap" align="center">
							{expanded ? (
								<IconChevronDown size={14} color="var(--mantine-color-dimmed)" />
							) : (
								<IconChevronRight size={14} color="var(--mantine-color-dimmed)" />
							)}
							<Text size="xs" fw={600}>
								{input.label || input.name}
							</Text>
							<Badge size="xs" variant="light" color="gray">
								{fieldTypeLabel(input.type)}
							</Badge>
							{input.required && (
								<Badge size="xs" variant="dot" color="red">
									Required
								</Badge>
							)}
							{prefillLabel && (
								<Badge size="xs" variant="light" color="pink">
									Pre-filled: {prefillLabel}
								</Badge>
							)}
							{hasRules && (
								<Badge size="xs" variant="light" color="grape">
									Conditional
								</Badge>
							)}
							{!expanded && (input.type === 'select' || input.type === 'multiSelect') && input.options?.length ? (
								<Text size="xs" c="dimmed" truncate>
									({input.options.slice(0, 3).join(', ')}
									{input.options.length > 3 ? '…' : ''})
								</Text>
							) : null}
						</Group>
					</UnstyledButton>
					<Group gap={2} wrap="nowrap">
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
						<ActionIcon size="xs" variant="subtle" color="red" onClick={onRemove} aria-label="Remove question">
							<IconTrash size={13} />
						</ActionIcon>
					</Group>
				</Group>

				<Collapse expanded={expanded}>
					<Stack gap="xs" pt="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
						{/* Only the 3 essential controls visible by default */}
						<Group grow align="flex-end" gap="xs" wrap="wrap">
							<TextInput
								size="xs"
								label="Question label"
								placeholder="e.g. Discount percent"
								value={input.label}
								onChange={(e) => {
									const label = e.currentTarget.value;
									const nextName = nameTouched ? input.name : toApiName(label, input.name);
									onChange({ ...input, label, name: nextName });
								}}
							/>
							<Select
								size="xs"
								label="Answer type"
								searchable
								allowDeselect={false}
								data={ALL_FIELD_TYPE_OPTIONS}
								value={input.type}
								onChange={handleTypeChange}
							/>
							<Switch
								size="xs"
								pb={6}
								label="Required"
								checked={Boolean(input.required)}
								onChange={(e) => onChange({ ...input, required: e.currentTarget.checked })}
							/>
						</Group>

						{/* Type-specific essentials */}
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
											{ value: 'one', label: 'Single' },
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
								label="Accepted file types"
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

						{/* Progressive disclosure for optional question settings */}
						<MoreOptionsRow
							items={[
								{
									key: 'help',
									label: 'Help text',
									active: Boolean(input.helpText),
									open: helpOpen,
									onToggle: () => setHelpOpen((o) => !o),
								},
								...(input.type !== 'file' && input.type !== 'reference' && input.type !== 'json'
									? [
											{
												key: 'default',
												label: 'Default value',
												active: input.default !== undefined,
												open: defaultOpen,
												onToggle: () => setDefaultOpen((o) => !o),
											},
										]
									: []),
								{
									key: 'rules',
									label: 'Show / require when…',
									active: hasRules,
									open: rulesOpen,
									onToggle: () => setRulesOpen((o) => !o),
								},
								{
									key: 'key',
									label: `Field key (${input.name})`,
									active: false,
									open: keyOpen,
									onToggle: () => setKeyOpen((o) => !o),
								},
							]}
						/>

						<Collapse expanded={helpOpen}>
							<TextInput
								size="xs"
								label="Help text shown under this question"
								placeholder="Short hint to help people answer"
								value={input.helpText ?? ''}
								onChange={(e) => onChange({ ...input, helpText: e.currentTarget.value })}
							/>
						</Collapse>

						<Collapse expanded={defaultOpen}>
							<DefaultValueEditor
								input={input}
								priorStepRefs={priorStepRefs}
								onChange={(val) => onChange({ ...input, default: val })}
							/>
						</Collapse>

						<Collapse expanded={rulesOpen}>
							<Stack gap="xs" pl="sm" style={{ borderLeft: '2px solid var(--mantine-color-default-border)' }}>
								<FieldCelRuleEditor
									label="Show this question only when"
									value={input.visibleWhen}
									otherInputs={otherInputs}
									primaryRecordType={primaryRecordType}
									onChange={(visibleWhen) => onChange({ ...input, visibleWhen })}
								/>
								<FieldCelRuleEditor
									label="Require an answer only when"
									value={input.requiredWhen}
									otherInputs={otherInputs}
									primaryRecordType={primaryRecordType}
									onChange={(requiredWhen) => onChange({ ...input, requiredWhen })}
								/>
							</Stack>
						</Collapse>

						<Collapse expanded={keyOpen}>
							<TextInput
								size="xs"
								label="Technical field key (auto-generated from label)"
								placeholder="discount_percent"
								value={input.name}
								onChange={(e) => {
									setNameTouched(true);
									onChange({ ...input, name: e.currentTarget.value });
								}}
							/>
						</Collapse>
					</Stack>
				</Collapse>
			</Stack>
		</Paper>
	);
}

/** Type-aware default value control for an ActionInput (including dynamic pre-fill from earlier steps). */
function DefaultValueEditor({
	input,
	priorStepRefs = [],
	onChange,
}: {
	input: ActionInput;
	priorStepRefs?: { label: string; ref: string }[];
	onChange: (val: ActionInput['default']) => void;
}) {
	if (input.type === 'file' || input.type === 'reference' || input.type === 'json') {
		return null;
	}
	const dynLabel = dynamicDefaultLabel(input.default);
	if (dynLabel) {
		return (
			<Group gap="xs" align="center" wrap="wrap">
				<Badge size="sm" variant="light" color="pink">
					Pre-filled from {dynLabel}
				</Badge>
				<Button size="compact-xs" variant="subtle" color="gray" onClick={() => onChange(undefined)}>
					Clear
				</Button>
			</Group>
		);
	}
	const stepButtons = priorStepRefs.length > 0 && (
		<Group gap={4} wrap="wrap" mt={4}>
			<Text size="xs" c="dimmed">
				Or pre-fill from earlier step:
			</Text>
			{priorStepRefs.slice(0, 6).map((s) => (
				<Button
					key={s.ref}
					size="compact-xs"
					variant="light"
					color="pink"
					onClick={() => onChange({ ref: s.ref } as ActionInput['default'])}
				>
					{s.label}
				</Button>
			))}
		</Group>
	);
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
				{stepButtons}
			</div>
		);
	}
	if (input.type === 'number' || input.type === 'currency' || input.type === 'percent') {
		return (
			<div>
				<NumberInput
					size="xs"
					label="Default value"
					placeholder="Leave blank for none"
					value={typeof input.default === 'number' ? input.default : ''}
					onChange={(n) => onChange(typeof n === 'number' ? n : undefined)}
				/>
				{stepButtons}
			</div>
		);
	}
	if (input.type === 'select' && input.options?.length) {
		return (
			<div>
				<Select
					size="xs"
					label="Default value"
					placeholder="None"
					clearable
					data={input.options.map((o) => ({ value: o, label: o }))}
					value={typeof input.default === 'string' ? input.default : null}
					onChange={(v) => onChange(v ?? undefined)}
				/>
				{stepButtons}
			</div>
		);
	}
	if (input.type === 'multiSelect' && input.options?.length) {
		return (
			<div>
				<MultiSelect
					size="xs"
					label="Default choices"
					placeholder="None"
					data={input.options.map((o) => ({ value: o, label: o }))}
					value={Array.isArray(input.default) ? input.default.map(String) : []}
					onChange={(vals) => onChange(vals.length ? vals : undefined)}
				/>
				{stepButtons}
			</div>
		);
	}
	return (
		<div>
			<TextInput
				size="xs"
				label="Default value"
				placeholder="Pre-filled value"
				value={typeof input.default === 'string' ? input.default : ''}
				onChange={(e) => onChange(e.currentTarget.value || undefined)}
			/>
			{stepButtons}
		</div>
	);
}

type SimpleOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'isEmpty' | 'isNotEmpty';

interface ParsedSimpleCel {
	target: string;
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
					Add condition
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
