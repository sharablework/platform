/**
 * Design mode: visual state-machine editor for `RecordTypeDef.lifecycle` (Phase 10c).
 * Makers configure a status choice field, starting/final states, allowed transitions, role gates,
 * required fields, and human-in-the-loop approval gates without touching raw CEL or JSON.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Collapse,
	Divider,
	Group,
	Loader,
	MultiSelect,
	Paper,
	Select,
	SimpleGrid,
	Stack,
	Switch,
	Text,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
	describeLifecycle,
	fromStates,
	type LifecycleApproval,
	type LifecycleDef,
	type LifecycleTransition,
	MEMBER_TARGET,
	type RecordTypeDef,
	type ResolvedField,
	type SelectOption,
	validateLifecycle,
} from '@sharablework/metadata';
import {
	IconAlertCircle,
	IconArrowRight,
	IconGitBranch,
	IconListCheck,
	IconPlus,
	IconShieldCheck,
	IconSparkles,
	IconTrash,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { useDefinition } from './useDefinition.ts';

export interface LifecycleTransitionDraft {
	id: string;
	from: string[];
	to: string;
	label: string;
	roles: string[];
	requireFields: string[];
	when?: string;
	message?: string;
	approvalEnabled: boolean;
	approvalRoles: string[];
	approverField: string;
	onReject: string;
	instructions: string;
}

export interface LifecycleDraft {
	field: string;
	initial: string;
	terminal: string[];
	transitions: LifecycleTransitionDraft[];
}

let nextDraftId = 1;
function draftId(): string {
	nextDraftId += 1;
	return `tr_${nextDraftId}`;
}

export function toLifecycleDraft(def: LifecycleDef): LifecycleDraft {
	return {
		field: def.field,
		initial: def.initial ?? '',
		terminal: def.terminal ? [...def.terminal] : [],
		transitions: def.transitions.map((t) => ({
			id: draftId(),
			from: fromStates(t),
			to: t.to,
			label: t.label ?? '',
			roles: t.roles ? [...t.roles] : [],
			requireFields: t.requireFields ? [...t.requireFields] : [],
			...(t.when ? { when: t.when } : {}),
			...(t.message ? { message: t.message } : {}),
			approvalEnabled: Boolean(t.approval),
			approvalRoles: t.approval?.roles ? [...t.approval.roles] : [],
			approverField: t.approval?.approverField ?? '',
			onReject: t.approval?.onReject ?? '',
			instructions: t.approval?.instructions ?? '',
		})),
	};
}

export function toLifecycleDef(draft: LifecycleDraft): LifecycleDef {
	const transitions: LifecycleTransition[] = draft.transitions.map((t) => {
		const out: LifecycleTransition = {
			from: t.from.length === 1 ? t.from[0] : [...t.from],
			to: t.to,
		};
		const label = t.label.trim();
		if (label) out.label = label;
		if (t.roles.length > 0) out.roles = [...t.roles];
		if (t.requireFields.length > 0) out.requireFields = [...t.requireFields];
		if (t.when) out.when = t.when;
		if (t.message) out.message = t.message;
		if (t.approvalEnabled) {
			const approval: LifecycleApproval = {};
			if (t.approvalRoles.length > 0) approval.roles = [...t.approvalRoles];
			if (t.approverField) approval.approverField = t.approverField;
			if (t.onReject) approval.onReject = t.onReject;
			const instructions = t.instructions.trim();
			if (instructions) approval.instructions = instructions;
			out.approval = approval;
		}
		return out;
	});
	const out: LifecycleDef = { field: draft.field, transitions };
	if (draft.initial) out.initial = draft.initial;
	if (draft.terminal.length > 0) out.terminal = [...draft.terminal];
	return out;
}

export function buildLinearPipeline(field: string, options: SelectOption[]): LifecycleDraft {
	const transitions: LifecycleTransitionDraft[] = [];
	for (let i = 0; i < options.length - 1; i++) {
		transitions.push({
			id: draftId(),
			from: [options[i].value],
			to: options[i + 1].value,
			label: '',
			roles: [],
			requireFields: [],
			approvalEnabled: false,
			approvalRoles: [],
			approverField: '',
			onReject: '',
			instructions: '',
		});
	}
	return {
		field,
		initial: options[0]?.value ?? '',
		terminal: options.length >= 2 ? [options[options.length - 1].value] : [],
		transitions,
	};
}

export function pickNextTransition(
	options: SelectOption[],
	existing: LifecycleTransitionDraft[],
): LifecycleTransitionDraft {
	const seen = new Set<string>();
	for (const t of existing) {
		for (const f of t.from) seen.add(`${f}\0${t.to}`);
	}
	let from = options[0]?.value ?? '';
	let to = options[1]?.value ?? '';
	let found = false;
	for (let i = 0; i < options.length - 1 && !found; i++) {
		const a = options[i].value;
		const b = options[i + 1].value;
		if (!seen.has(`${a}\0${b}`)) {
			from = a;
			to = b;
			found = true;
		}
	}
	for (let i = 0; i < options.length && !found; i++) {
		for (let j = 0; j < options.length && !found; j++) {
			if (i === j) continue;
			const a = options[i].value;
			const b = options[j].value;
			if (!seen.has(`${a}\0${b}`)) {
				from = a;
				to = b;
				found = true;
			}
		}
	}
	return {
		id: draftId(),
		from: from ? [from] : [],
		to,
		label: '',
		roles: [],
		requireFields: [],
		approvalEnabled: false,
		approvalRoles: [],
		approverField: '',
		onReject: '',
		instructions: '',
	};
}

export function validateLifecycleDraft(draft: LifecycleDraft, fields: ResolvedField[]): string[] {
	const errors: string[] = [];
	if (!draft.field) errors.push('Pick a status choice field.');
	if (draft.transitions.length === 0) {
		errors.push('Add at least one transition so records can move between states.');
		return errors;
	}
	let incomplete = false;
	draft.transitions.forEach((t, i) => {
		if (t.from.length === 0) {
			errors.push(`Transition ${i + 1} needs at least one starting state.`);
			incomplete = true;
		}
		if (!t.to) {
			errors.push(`Transition ${i + 1} needs a target state.`);
			incomplete = true;
		}
	});
	if (incomplete || !draft.field) return errors;
	for (const err of validateLifecycle(toLifecycleDef(draft), fields)) {
		errors.push(err.message);
	}
	return errors;
}

function canonicalLifecycleJson(def: LifecycleDef | undefined | null): string {
	if (!def) return 'null';
	return JSON.stringify(toLifecycleDef(toLifecycleDraft(def)));
}

function mergeSelectData(
	base: { value: string; label: string }[],
	extras: string[],
	missingSuffix = ' (missing)',
): { value: string; label: string }[] {
	const seen = new Set(base.map((item) => item.value));
	const result = [...base];
	for (const v of extras) {
		if (v && !seen.has(v)) {
			seen.add(v);
			result.push({ value: v, label: `${v}${missingSuffix}` });
		}
	}
	return result;
}

export function LifecycleEditor({ ws, app, recordType }: { ws: string; app: string; recordType: string }) {
	const env = useRuntimeEnv();
	const rt = env.runtime.recordTypes[recordType];
	const { def, loading, save, saving } = useDefinition<RecordTypeDef>(ws, app, 'recordType', recordType);

	const savedLifecycle = def?.lifecycle ?? null;
	const savedJson = useMemo(() => canonicalLifecycleJson(savedLifecycle), [savedLifecycle]);

	const [draft, setDraft] = useState<LifecycleDraft | null>(() =>
		savedLifecycle ? toLifecycleDraft(savedLifecycle) : null,
	);
	const [setupField, setSetupField] = useState<string>('');
	const initializedRef = useRef<string | undefined>(undefined);
	const lastSavedJsonRef = useRef<string>(savedJson);

	// Keep local draft synced with server definition on initial load, recordType switch, or external changes when clean.
	useEffect(() => {
		if (!def) return;
		const key = `${recordType}:${def.id}`;
		const prevSaved = lastSavedJsonRef.current;
		lastSavedJsonRef.current = savedJson;
		if (initializedRef.current !== key) {
			initializedRef.current = key;
			setDraft(savedLifecycle ? toLifecycleDraft(savedLifecycle) : null);
			return;
		}
		if (prevSaved !== savedJson) {
			const currentJson = draft ? JSON.stringify(toLifecycleDef(draft)) : 'null';
			if (currentJson === prevSaved) {
				setDraft(savedLifecycle ? toLifecycleDraft(savedLifecycle) : null);
			}
		}
	}, [def, recordType, savedLifecycle, savedJson, draft]);

	const selectFields = useMemo(() => (rt ? rt.fields.filter((f) => f.type === 'select' && !f.computed) : []), [rt]);

	// Choose a sensible default status field for initial setup.
	const defaultCandidateField = useMemo(() => {
		const statusRole = selectFields.find((f) => f.role === 'status' && (f.options?.length ?? 0) >= 2);
		if (statusRole) return statusRole.name;
		const withChoices = selectFields.find((f) => (f.options?.length ?? 0) >= 2);
		return withChoices?.name ?? selectFields[0]?.name ?? '';
	}, [selectFields]);

	const activeSetupField = selectFields.some((f) => f.name === setupField) ? setupField : defaultCandidateField;

	if (loading) return <Loader size="sm" />;
	if (!def || !rt) return <Text c="dimmed">This data type's lifecycle can't be edited here.</Text>;

	const appRoles = env.runtime.appRoles ?? [];
	const memberFields = rt.fields.filter(
		(f) => f.type === 'reference' && f.reference?.cardinality === 'one' && f.reference.targets.includes(MEMBER_TARGET),
	);

	if (selectFields.length === 0) {
		return (
			<Stack gap="md">
				<div>
					<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
						Lifecycle · {rt.pluralLabel}
					</Text>
					<Title order={4}>Lifecycle &amp; approvals</Title>
				</div>
				<Paper withBorder p="md">
					<Stack gap="xs">
						<Group gap="xs">
							<IconGitBranch size={18} />
							<Text size="sm" fw={600}>
								Add a Choice field first
							</Text>
						</Group>
						<Text size="sm" c="dimmed">
							A lifecycle tracks how a {rt.label.toLowerCase()} moves through stages (like Draft, In Review, Approved).
							Add a Choice field (such as Status or Stage) in <b>Fields &amp; formulas</b>, then come back here to set
							up transitions and approvals.
						</Text>
					</Stack>
				</Paper>
			</Stack>
		);
	}

	// Empty state when no lifecycle is configured yet and user hasn't started drafting one.
	if (!draft) {
		const candidate = selectFields.find((f) => f.name === activeSetupField);
		const candidateOptions = candidate?.options ?? [];
		const canPreset = candidateOptions.length >= 2;
		return (
			<Stack gap="md">
				<div>
					<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
						Lifecycle · {rt.pluralLabel}
					</Text>
					<Title order={4}>Lifecycle &amp; approvals</Title>
					<Text size="xs" c="dimmed">
						Control which state changes are allowed, who can make them, which fields must be filled in first, and which
						steps require approval — enforced across the app, its API, and AI chats.
					</Text>
				</div>
				<Paper withBorder p="md">
					<Stack gap="sm">
						<Select
							size="xs"
							label="Status field to govern"
							description="Pick the Choice field that tracks each record's stage or status."
							data={selectFields.map((f) => ({ value: f.name, label: f.label }))}
							value={activeSetupField}
							onChange={(v) => v && setSetupField(v)}
							allowDeselect={false}
						/>
						{candidateOptions.length > 0 ? (
							<Group gap={6} wrap="wrap">
								{candidateOptions.map((opt, idx) => (
									<Group key={opt.value} gap={6} wrap="nowrap">
										<Badge size="sm" variant="light" color={opt.color ?? 'gray'}>
											{opt.label}
										</Badge>
										{idx < candidateOptions.length - 1 && (
											<IconArrowRight size={12} color="var(--mantine-color-dimmed)" />
										)}
									</Group>
								))}
							</Group>
						) : (
							<Alert color="orange" variant="light" p="xs">
								<Text size="xs">
									<b>{candidate?.label}</b> has no choices yet. Add at least two choices in <b>Fields &amp; formulas</b>{' '}
									before wiring transitions.
								</Text>
							</Alert>
						)}
						{candidateOptions.length === 1 && (
							<Alert color="orange" variant="light" p="xs">
								<Text size="xs">
									<b>{candidate?.label}</b> only has one choice. Add at least one more choice in{' '}
									<b>Fields &amp; formulas</b> to create transitions.
								</Text>
							</Alert>
						)}
						<Group gap="xs" mt={4}>
							<Button
								size="xs"
								leftSection={<IconSparkles size={14} />}
								disabled={!canPreset}
								onClick={() => setDraft(buildLinearPipeline(activeSetupField, candidateOptions))}
							>
								Linear pipeline preset
							</Button>
							<Button
								size="xs"
								variant="light"
								leftSection={<IconPlus size={14} />}
								disabled={!canPreset}
								onClick={() =>
									setDraft({
										field: activeSetupField,
										initial: candidateOptions[0]?.value ?? '',
										terminal: [],
										transitions: [pickNextTransition(candidateOptions, [])],
									})
								}
							>
								Start from scratch
							</Button>
						</Group>
					</Stack>
				</Paper>
			</Stack>
		);
	}

	const selectedField = selectFields.find((f) => f.name === draft.field);
	const options = selectedField?.options ?? [];
	const optionByValue = new Map(options.map((o) => [o.value, o]));
	const baseOptionData = options.map((o) => ({ value: o.value, label: o.label }));
	const baseRoleData = appRoles.map((r) => ({ value: r.name, label: r.label }));
	const baseRequiredFieldData = rt.fields
		.filter((f) => !f.computed && f.name !== draft.field)
		.map((f) => ({ value: f.name, label: f.label }));
	const baseMemberFieldData = memberFields.map((f) => ({ value: f.name, label: f.label }));

	const fieldPickerData = mergeSelectData(
		selectFields.map((f) => ({ value: f.name, label: f.label })),
		[draft.field],
	);
	const initialOptionData = mergeSelectData(baseOptionData, draft.initial ? [draft.initial] : []);
	const terminalOptionData = mergeSelectData(baseOptionData, draft.terminal);

	const validationErrors = validateLifecycleDraft(draft, rt.fields);
	const draftJson = JSON.stringify(toLifecycleDef(draft));
	const isDirty = draftJson !== savedJson;

	// Build a safe preview lifecycle for live plain-English summary via `describeLifecycle`.
	const previewTransitions = draft.transitions.filter((t) => t.from.length > 0 && t.to);
	const summaryLines =
		previewTransitions.length > 0
			? describeLifecycle(toLifecycleDef({ ...draft, transitions: previewTransitions }))
			: [];

	const updateTransition = (id: string, patch: Partial<LifecycleTransitionDraft>) => {
		setDraft((prev) =>
			prev
				? {
						...prev,
						transitions: prev.transitions.map((t) => (t.id === id ? { ...t, ...patch } : t)),
					}
				: prev,
		);
	};

	const removeTransition = (id: string) => {
		setDraft((prev) => (prev ? { ...prev, transitions: prev.transitions.filter((t) => t.id !== id) } : prev));
	};

	const handleFieldChange = (nextField: string | null) => {
		if (!nextField || nextField === draft.field) return;
		const nextObj = selectFields.find((f) => f.name === nextField);
		const nextOpts = nextObj?.options ?? [];
		setDraft({
			field: nextField,
			initial: nextOpts[0]?.value ?? '',
			terminal: [],
			transitions: nextOpts.length >= 2 ? [pickNextTransition(nextOpts, [])] : [],
		});
	};

	const handleSave = () => {
		if (validationErrors.length > 0) return;
		const nextDef = toLifecycleDef(draft);
		save(
			{ lifecycle: nextDef },
			{
				onSuccess: () => {
					notifications.show({
						color: 'teal',
						message: `Saved lifecycle for ${rt.pluralLabel}.`,
					});
				},
			},
		);
	};

	const handleDisable = () => {
		if (!savedLifecycle) {
			setDraft(null);
			return;
		}
		save({ lifecycle: null } as never, {
			onSuccess: () => {
				setDraft(null);
				notifications.show({
					color: 'teal',
					message: `Turned off lifecycle for ${rt.pluralLabel}.`,
				});
			},
		});
	};

	const optionLabel = (val: string) => optionByValue.get(val)?.label ?? val;

	return (
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					Lifecycle · {rt.pluralLabel}
				</Text>
				<Title order={4}>Lifecycle &amp; approvals</Title>
				<Text size="xs" c="dimmed">
					Every {rt.label.toLowerCase()} follows these allowed state changes and approval gates across the app, its API,
					and AI chats.
				</Text>
			</div>

			<Paper withBorder p="sm">
				<Stack gap="xs">
					<Select
						size="xs"
						label="Status field"
						data={fieldPickerData}
						value={draft.field}
						onChange={handleFieldChange}
						allowDeselect={false}
					/>
					<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
						<Select
							size="xs"
							label="Starting state"
							description="New records start here automatically."
							placeholder="Any choice"
							data={initialOptionData}
							value={draft.initial || null}
							onChange={(v) => setDraft({ ...draft, initial: v ?? '' })}
							clearable
						/>
						<MultiSelect
							size="xs"
							label="Final / closed states"
							description="No further changes are allowed once reached."
							placeholder="None"
							data={terminalOptionData}
							value={draft.terminal}
							onChange={(v) => setDraft({ ...draft, terminal: v })}
						/>
					</SimpleGrid>
				</Stack>
			</Paper>

			<Stack gap="xs">
				<Group justify="space-between" align="center" wrap="wrap" gap="xs">
					<Text size="sm" fw={600}>
						Allowed transitions ({draft.transitions.length})
					</Text>
					<Group gap="xs">
						{options.length >= 2 && (
							<Tooltip label="Wire every choice in order from first to last">
								<Button
									size="xs"
									variant="subtle"
									leftSection={<IconSparkles size={14} />}
									onClick={() => setDraft(buildLinearPipeline(draft.field, options))}
								>
									Linear pipeline preset
								</Button>
							</Tooltip>
						)}
						<Button
							size="xs"
							variant="light"
							leftSection={<IconPlus size={14} />}
							disabled={options.length < 2}
							onClick={() =>
								setDraft({
									...draft,
									transitions: [...draft.transitions, pickNextTransition(options, draft.transitions)],
								})
							}
						>
							Add transition
						</Button>
					</Group>
				</Group>

				{options.length < 2 && (
					<Alert color="orange" variant="light" p="xs">
						<Text size="xs">
							This field needs at least two choices before transitions can be added. Add choices in{' '}
							<b>Fields &amp; formulas</b>.
						</Text>
					</Alert>
				)}

				{draft.transitions.length === 0 ? (
					<Text size="sm" c="dimmed">
						No transitions yet. Add one or apply the linear pipeline preset above.
					</Text>
				) : (
					draft.transitions.map((t, idx) => (
						<TransitionCard
							key={t.id}
							index={idx}
							transition={t}
							optionByValue={optionByValue}
							baseOptionData={baseOptionData}
							baseRoleData={baseRoleData}
							baseRequiredFieldData={baseRequiredFieldData}
							baseMemberFieldData={baseMemberFieldData}
							hasAppRoles={appRoles.length > 0}
							hasMemberFields={memberFields.length > 0}
							onChange={(patch) => updateTransition(t.id, patch)}
							onRemove={() => removeTransition(t.id)}
						/>
					))
				)}
			</Stack>

			{summaryLines.length > 0 && (
				<Paper withBorder p="sm" bg="var(--mantine-color-default-hover)">
					<Stack gap={6}>
						<Group gap={6}>
							<IconListCheck size={15} />
							<Text size="xs" fw={700} tt="uppercase" c="dimmed">
								Plain-English summary
							</Text>
						</Group>
						<Text size="xs" c="dimmed">
							Tracks <b>{selectedField?.label ?? draft.field}</b>
							{draft.initial ? (
								<>
									{' '}
									· starts in <b>{optionLabel(draft.initial)}</b>
								</>
							) : null}
							{draft.terminal.length > 0 ? (
								<>
									{' '}
									· final: <b>{draft.terminal.map(optionLabel).join(', ')}</b>
								</>
							) : null}
						</Text>
						<Stack gap={2}>
							{summaryLines.map((line, i) => (
								<Text key={`${i}-${line}`} size="xs">
									• {line}
								</Text>
							))}
						</Stack>
					</Stack>
				</Paper>
			)}

			{validationErrors.length > 0 && (
				<Alert color="red" variant="light" icon={<IconAlertCircle size={16} />} p="xs">
					<Stack gap={2}>
						{validationErrors.map((msg, i) => (
							<Text key={`${i}-${msg}`} size="xs">
								{msg}
							</Text>
						))}
					</Stack>
				</Alert>
			)}

			<Divider />

			<Group justify="space-between" align="center" wrap="wrap" gap="xs">
				<Group gap="xs">
					<Button size="xs" loading={saving} disabled={!isDirty || validationErrors.length > 0} onClick={handleSave}>
						Save lifecycle
					</Button>
					{isDirty && (
						<Button
							size="xs"
							variant="subtle"
							disabled={saving}
							onClick={() => setDraft(savedLifecycle ? toLifecycleDraft(savedLifecycle) : null)}
						>
							Discard changes
						</Button>
					)}
				</Group>
				<Button size="xs" variant="subtle" color="red" disabled={saving} onClick={handleDisable}>
					{savedLifecycle ? 'Turn off lifecycle' : 'Cancel'}
				</Button>
			</Group>
		</Stack>
	);
}

function TransitionCard({
	index,
	transition,
	optionByValue,
	baseOptionData,
	baseRoleData,
	baseRequiredFieldData,
	baseMemberFieldData,
	hasAppRoles,
	hasMemberFields,
	onChange,
	onRemove,
}: {
	index: number;
	transition: LifecycleTransitionDraft;
	optionByValue: Map<string, SelectOption>;
	baseOptionData: { value: string; label: string }[];
	baseRoleData: { value: string; label: string }[];
	baseRequiredFieldData: { value: string; label: string }[];
	baseMemberFieldData: { value: string; label: string }[];
	hasAppRoles: boolean;
	hasMemberFields: boolean;
	onChange: (patch: Partial<LifecycleTransitionDraft>) => void;
	onRemove: () => void;
}) {
	const fromData = mergeSelectData(baseOptionData, transition.from);
	const toData = mergeSelectData(baseOptionData, transition.to ? [transition.to] : []);
	const rejectData = mergeSelectData(baseOptionData, transition.onReject ? [transition.onReject] : []);
	const roleData = mergeSelectData(baseRoleData, transition.roles, ' (role)');
	const approvalRoleData = mergeSelectData(baseRoleData, transition.approvalRoles, ' (role)');
	const reqFieldData = mergeSelectData(baseRequiredFieldData, transition.requireFields);
	const approverFieldData = mergeSelectData(
		baseMemberFieldData,
		transition.approverField ? [transition.approverField] : [],
	);

	const renderBadge = (val: string) => {
		const opt = optionByValue.get(val);
		return (
			<Badge key={val} size="sm" variant="light" color={opt?.color ?? 'gray'}>
				{opt?.label ?? val}
			</Badge>
		);
	};

	return (
		<Paper withBorder p="sm">
			<Stack gap="xs">
				<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
					<Group gap={6} wrap="wrap" align="center">
						{transition.from.length > 0 ? (
							transition.from.map(renderBadge)
						) : (
							<Badge size="sm" variant="outline" color="gray">
								Pick starting state
							</Badge>
						)}
						<IconArrowRight size={14} color="var(--mantine-color-dimmed)" />
						{transition.to ? (
							renderBadge(transition.to)
						) : (
							<Badge size="sm" variant="outline" color="gray">
								Pick target state
							</Badge>
						)}
						{transition.label.trim() && (
							<Text size="xs" c="dimmed">
								· “{transition.label.trim()}”
							</Text>
						)}
						{transition.approvalEnabled && (
							<Badge size="xs" variant="light" color="violet" leftSection={<IconShieldCheck size={11} />}>
								Approval
							</Badge>
						)}
					</Group>
					<Tooltip label="Remove this transition">
						<ActionIcon
							variant="subtle"
							color="red"
							size="sm"
							onClick={onRemove}
							aria-label={`Remove transition ${index + 1}`}
						>
							<IconTrash size={14} />
						</ActionIcon>
					</Tooltip>
				</Group>

				<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
					<MultiSelect
						size="xs"
						label="From state(s)"
						placeholder="Pick starting state"
						data={fromData}
						value={transition.from}
						onChange={(v) => onChange({ from: v })}
					/>
					<Select
						size="xs"
						label="To state"
						placeholder="Pick target state"
						data={toData}
						value={transition.to || null}
						onChange={(v) => onChange({ to: v ?? '' })}
						allowDeselect={false}
					/>
				</SimpleGrid>

				<TextInput
					size="xs"
					label="Action label (optional)"
					placeholder="e.g. Submit for review"
					value={transition.label}
					onChange={(e) => onChange({ label: e.currentTarget.value })}
				/>

				<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
					<MultiSelect
						size="xs"
						label="Who can move it"
						placeholder={
							transition.roles.length
								? undefined
								: hasAppRoles
									? 'Anyone who can edit'
									: 'Anyone who can edit (add roles in Who can do what)'
						}
						data={roleData}
						value={transition.roles}
						onChange={(v) => onChange({ roles: v })}
						disabled={!hasAppRoles && transition.roles.length === 0}
					/>
					<MultiSelect
						size="xs"
						label="Required fields before moving"
						placeholder={transition.requireFields.length ? undefined : 'None required'}
						data={reqFieldData}
						value={transition.requireFields}
						onChange={(v) => onChange({ requireFields: v })}
					/>
				</SimpleGrid>

				<Switch
					size="xs"
					label="Require approval"
					description="People request sign-off instead of moving directly to this state."
					checked={transition.approvalEnabled}
					onChange={(e) => onChange({ approvalEnabled: e.currentTarget.checked })}
				/>

				<Collapse expanded={transition.approvalEnabled}>
					<Paper withBorder p="xs" bg="var(--mantine-color-default-hover)">
						<Stack gap="xs">
							<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
								<MultiSelect
									size="xs"
									label="Approver roles"
									placeholder={
										transition.approvalRoles.length
											? undefined
											: hasAppRoles
												? 'App builders & workspace admins'
												: 'App builders & workspace admins'
									}
									data={approvalRoleData}
									value={transition.approvalRoles}
									onChange={(v) => onChange({ approvalRoles: v })}
									disabled={!hasAppRoles && transition.approvalRoles.length === 0}
								/>
								<Select
									size="xs"
									label="Approver person field"
									placeholder={
										hasMemberFields ? 'Optional — pick a person field' : 'No person fields on this data type'
									}
									data={approverFieldData}
									value={transition.approverField || null}
									onChange={(v) => onChange({ approverField: v ?? '' })}
									clearable
									disabled={!hasMemberFields && !transition.approverField}
								/>
							</SimpleGrid>
							<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
								<Select
									size="xs"
									label="If rejected, move back to"
									placeholder="Stay in current state"
									data={rejectData}
									value={transition.onReject || null}
									onChange={(v) => onChange({ onReject: v ?? '' })}
									clearable
								/>
								<TextInput
									size="xs"
									label="Instructions for approver"
									placeholder="e.g. Check budget before approving"
									maxLength={400}
									value={transition.instructions}
									onChange={(e) => onChange({ instructions: e.currentTarget.value })}
								/>
							</SimpleGrid>
						</Stack>
					</Paper>
				</Collapse>

				{transition.when && (
					<Text size="xs" c="dimmed">
						Also checks an extra condition set by the assistant or in code.
					</Text>
				)}
			</Stack>
		</Paper>
	);
}
