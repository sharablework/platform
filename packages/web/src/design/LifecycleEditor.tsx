/**
 * Design mode & Floor 2 Stage Map: visual state-machine editor for `RecordTypeDef.lifecycle` (Phase 10c).
 *
 * Visual pattern:
 * - Mint/Teal Lifecycle identity banner with a live natural-language summary of the stage field, start, and final states.
 * - Interactive horizontal Stage Track (`● Start` ──▶ `Stage` ─[🛡 Approval]─▶ `■ Final`) where clicking any arrow
 *   focuses that transition below.
 * - Collapsed 1-line transition rails showing only active gate pills; clicking expands only that transition with
 *   progressive disclosure (`MoreOptionsRow`) for optional roles, required fields, custom labels, and approval extras.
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
	Tooltip,
	UnstyledButton,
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
	IconChevronDown,
	IconChevronRight,
	IconGitBranch,
	IconLock,
	IconPlus,
	IconSettings,
	IconShieldCheck,
	IconSparkles,
	IconTrash,
} from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { Floor2IdentityBanner, MoreOptionsRow } from './Floor2ConfigShell.tsx';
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

export function LifecycleEditor({
	ws,
	app,
	recordType,
	focusTransitionIndex,
}: {
	ws: string;
	app: string;
	recordType: string;
	/** Optional 0-based transition index to auto-expand when clicked directly on Floor 2. */
	focusTransitionIndex?: number;
}) {
	const env = useRuntimeEnv();
	const rt = env.runtime.recordTypes[recordType];
	const { def, loading, save, saving } = useDefinition<RecordTypeDef>(ws, app, 'recordType', recordType);

	const savedLifecycle = def?.lifecycle ?? null;
	const savedJson = useMemo(() => canonicalLifecycleJson(savedLifecycle), [savedLifecycle]);

	const [draft, setDraft] = useState<LifecycleDraft | null>(() =>
		savedLifecycle ? toLifecycleDraft(savedLifecycle) : null,
	);
	const [setupField, setSetupField] = useState<string>('');
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [expandedId, setExpandedId] = useState<string | null>(null);
	const initializedRef = useRef<string | undefined>(undefined);
	const lastSavedJsonRef = useRef<string>(savedJson);

	useEffect(() => {
		if (!def) return;
		const key = `${recordType}:${def.id}`;
		const prevSaved = lastSavedJsonRef.current;
		lastSavedJsonRef.current = savedJson;
		if (initializedRef.current !== key) {
			initializedRef.current = key;
			const nextDraft = savedLifecycle ? toLifecycleDraft(savedLifecycle) : null;
			setDraft(nextDraft);
			if (nextDraft && focusTransitionIndex !== undefined && nextDraft.transitions[focusTransitionIndex]) {
				setExpandedId(nextDraft.transitions[focusTransitionIndex].id);
			}
			return;
		}
		if (prevSaved !== savedJson) {
			const currentJson = draft ? JSON.stringify(toLifecycleDef(draft)) : 'null';
			if (currentJson === prevSaved) {
				setDraft(savedLifecycle ? toLifecycleDraft(savedLifecycle) : null);
			}
		}
	}, [def, recordType, savedLifecycle, savedJson, draft, focusTransitionIndex]);

	const selectFields = useMemo(() => (rt ? rt.fields.filter((f) => f.type === 'select' && !f.computed) : []), [rt]);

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
			<Stack gap="sm">
				<Floor2IdentityBanner
					archetype="lifecycle"
					eyebrowSuffix={rt.pluralLabel}
					title="Stage map & approvals"
					summary={`Track how ${/^[aeiou]/i.test(rt.label) ? 'an' : 'a'} ${rt.label.toLowerCase()} moves through stages with optional sign-off gates.`}
				/>
				<Paper withBorder radius="md" p="md">
					<Stack gap="xs">
						<Group gap="xs">
							<IconGitBranch size={18} color="var(--mantine-color-teal-6)" />
							<Text size="sm" fw={600}>
								Add a Choice field first
							</Text>
						</Group>
						<Text size="sm" c="dimmed">
							Add a Choice field (such as Status or Stage) in <b>Fields &amp; formulas</b>, then come back here to wire
							its stage map and approval gates.
						</Text>
					</Stack>
				</Paper>
			</Stack>
		);
	}

	// Empty state when no lifecycle is configured yet
	if (!draft) {
		const candidate = selectFields.find((f) => f.name === activeSetupField);
		const candidateOptions = candidate?.options ?? [];
		const canPreset = candidateOptions.length >= 2;
		return (
			<Stack gap="sm">
				<Floor2IdentityBanner
					archetype="lifecycle"
					eyebrowSuffix={rt.pluralLabel}
					title="Stage map & approvals"
					summary="Control allowed stage changes, who can move records, required fields per step, and human sign-off gates."
				/>
				<Paper withBorder radius="md" p="md">
					<Stack gap="sm">
						<Select
							size="xs"
							label="Stage field to govern"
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
											{idx === 0 ? '● ' : idx === candidateOptions.length - 1 ? '■ ' : ''}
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
								Wire stages in order (1-click)
							</Button>
							<Button
								size="xs"
								variant="light"
								leftSection={<IconPlus size={14} />}
								disabled={!canPreset}
								onClick={() => {
									const first = pickNextTransition(candidateOptions, []);
									setDraft({
										field: activeSetupField,
										initial: candidateOptions[0]?.value ?? '',
										terminal: [],
										transitions: [first],
									});
									setExpandedId(first.id);
								}}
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

	const optionLabel = (val: string) => optionByValue.get(val)?.label ?? val;
	const approvalCount = draft.transitions.filter((t) => t.approvalEnabled).length;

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
		setExpandedId((cur) => (cur === id ? null : cur));
	};

	const handleFieldChange = (nextField: string | null) => {
		if (!nextField || nextField === draft.field) return;
		const nextObj = selectFields.find((f) => f.name === nextField);
		const nextOpts = nextObj?.options ?? [];
		const first = nextOpts.length >= 2 ? pickNextTransition(nextOpts, []) : undefined;
		setDraft({
			field: nextField,
			initial: nextOpts[0]?.value ?? '',
			terminal: [],
			transitions: first ? [first] : [],
		});
		setExpandedId(first?.id ?? null);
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

	// Keep describeLifecycle imported and used for accessible summary
	const previewTransitions = draft.transitions.filter((t) => t.from.length > 0 && t.to);
	const summaryLines =
		previewTransitions.length > 0
			? describeLifecycle(toLifecycleDef({ ...draft, transitions: previewTransitions }))
			: [];

	return (
		<Stack gap="sm">
			<Floor2IdentityBanner
				archetype="lifecycle"
				eyebrowSuffix={rt.pluralLabel}
				title={`${selectedField?.label ?? draft.field} journey`}
				summary={
					<>
						Governs <b>{selectedField?.label ?? draft.field}</b>
						{draft.initial ? (
							<>
								{' '}
								· starts in <b>{optionLabel(draft.initial)}</b>
							</>
						) : null}
						{draft.terminal.length > 0 ? (
							<>
								{' '}
								· locks at <b>{draft.terminal.map(optionLabel).join(', ')}</b>
							</>
						) : null}
						{approvalCount > 0 ? (
							<>
								{' '}
								· {approvalCount} {approvalCount === 1 ? 'approval gate' : 'approval gates'}
							</>
						) : null}
					</>
				}
				actions={
					<>
						{options.length >= 2 && (
							<Tooltip label="Wire every choice in order from first to last">
								<Button
									size="xs"
									variant="default"
									leftSection={<IconSparkles size={13} />}
									onClick={() => {
										setDraft(buildLinearPipeline(draft.field, options));
										setExpandedId(null);
									}}
								>
									Linear preset
								</Button>
							</Tooltip>
						)}
						<Button
							size="xs"
							leftSection={<IconPlus size={14} />}
							disabled={options.length < 2}
							onClick={() => {
								const next = pickNextTransition(options, draft.transitions);
								setDraft({
									...draft,
									transitions: [...draft.transitions, next],
								});
								setExpandedId(next.id);
							}}
						>
							Add path
						</Button>
					</>
				}
			/>

			{/* Interactive Horizontal Metro Stage Track */}
			<Paper withBorder radius="md" p="sm">
				<Stack gap="xs">
					<Group justify="space-between" align="center" wrap="wrap" gap="xs">
						<Text size="xs" fw={700} tt="uppercase" c="dimmed">
							Stage map · click any arrow to edit its rules
						</Text>
						<Button
							size="compact-xs"
							variant="subtle"
							color="gray"
							leftSection={<IconSettings size={12} />}
							onClick={() => setSettingsOpen((o) => !o)}
						>
							{settingsOpen ? 'Hide stage settings' : 'Start & final states'}
						</Button>
					</Group>

					<Group gap={6} wrap="wrap" align="center">
						{options.map((opt, idx) => {
							const isStart = draft.initial === opt.value;
							const isTerminal = draft.terminal.includes(opt.value);
							const nextOpt = options[idx + 1];
							const directTr = nextOpt
								? draft.transitions.find((t) => t.from.includes(opt.value) && t.to === nextOpt.value)
								: undefined;
							return (
								<Group key={opt.value} gap={6} wrap="nowrap" align="center">
									<Badge
										size="md"
										radius="sm"
										variant="light"
										color={opt.color ?? 'gray'}
										style={{
											border: isStart
												? '1.5px solid var(--mantine-color-teal-6)'
												: isTerminal
													? '1.5px solid var(--mantine-color-default-border)'
													: undefined,
										}}
									>
										{isStart ? '● ' : isTerminal ? '■ ' : ''}
										{opt.label}
									</Badge>
									{nextOpt &&
										(directTr ? (
											<Button
												size="compact-xs"
												radius="xl"
												variant={expandedId === directTr.id ? 'filled' : 'light'}
												color={directTr.approvalEnabled ? 'grape' : 'teal'}
												leftSection={directTr.approvalEnabled ? <IconShieldCheck size={11} /> : undefined}
												rightSection={<IconArrowRight size={11} />}
												onClick={() => setExpandedId((cur) => (cur === directTr.id ? null : directTr.id))}
											>
												{directTr.approvalEnabled ? 'Approval' : directTr.label.trim() || 'Move'}
											</Button>
										) : (
											<Text size="xs" c="dimmed">
												·
											</Text>
										))}
								</Group>
							);
						})}
					</Group>

					<Collapse expanded={settingsOpen}>
						<Stack gap="xs" pt="xs" style={{ borderTop: '1px dashed var(--mantine-color-default-border)' }}>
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
									label="Starting state (●)"
									description="New records start here automatically."
									placeholder="Any choice"
									data={initialOptionData}
									value={draft.initial || null}
									onChange={(v) => setDraft({ ...draft, initial: v ?? '' })}
									clearable
								/>
								<MultiSelect
									size="xs"
									label="Final / locked states (■)"
									description="No further changes allowed once reached."
									placeholder="None"
									data={terminalOptionData}
									value={draft.terminal}
									onChange={(v) => setDraft({ ...draft, terminal: v })}
								/>
							</SimpleGrid>
						</Stack>
					</Collapse>
				</Stack>
			</Paper>

			{options.length < 2 && (
				<Alert color="orange" variant="light" p="xs">
					<Text size="xs">
						This field needs at least two choices before transitions can be added. Add choices in{' '}
						<b>Fields &amp; formulas</b>.
					</Text>
				</Alert>
			)}

			{/* Compact Read-First Transition Rails */}
			<Stack gap="xs">
				<Text size="xs" fw={700} tt="uppercase" c="dimmed">
					Allowed paths ({draft.transitions.length})
				</Text>
				{draft.transitions.length === 0 ? (
					<Text size="sm" c="dimmed">
						No paths yet. Click <b>Add path</b> or <b>Linear preset</b> above.
					</Text>
				) : (
					draft.transitions.map((t, idx) => (
						<TransitionCard
							key={t.id}
							index={idx}
							transition={t}
							expanded={expandedId === t.id}
							onToggleExpand={() => setExpandedId((cur) => (cur === t.id ? null : t.id))}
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
						{isDirty ? 'Save lifecycle' : 'Saved'}
					</Button>
					{isDirty && (
						<Button
							size="xs"
							variant="subtle"
							disabled={saving}
							onClick={() => setDraft(savedLifecycle ? toLifecycleDraft(savedLifecycle) : null)}
						>
							Discard
						</Button>
					)}
					{summaryLines.length > 0 && !isDirty && (
						<Text size="xs" c="dimmed">
							{summaryLines.length} active {summaryLines.length === 1 ? 'path' : 'paths'}
						</Text>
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
	expanded,
	onToggleExpand,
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
	expanded: boolean;
	onToggleExpand: () => void;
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
	const [labelOpen, setLabelOpen] = useState(Boolean(transition.label));
	const [rolesOpen, setRolesOpen] = useState(transition.roles.length > 0);
	const [reqOpen, setReqOpen] = useState(transition.requireFields.length > 0);
	const [approvalExtrasOpen, setApprovalExtrasOpen] = useState(
		Boolean(transition.approverField || transition.onReject || transition.instructions),
	);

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

	const roleLabels = transition.roles.map((r) => baseRoleData.find((x) => x.value === r)?.label ?? r);

	return (
		<Paper
			withBorder
			radius="md"
			p="xs"
			style={{
				borderColor: expanded ? 'var(--mantine-color-teal-6)' : undefined,
				background: 'var(--mantine-color-body)',
			}}
		>
			<Stack gap="xs">
				{/* Read-first 1-line rail showing only active gates */}
				<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
					<UnstyledButton onClick={onToggleExpand} style={{ flex: 1, minWidth: 0 }}>
						<Group gap={6} wrap="wrap" align="center">
							{expanded ? (
								<IconChevronDown size={14} color="var(--mantine-color-dimmed)" />
							) : (
								<IconChevronRight size={14} color="var(--mantine-color-dimmed)" />
							)}
							{transition.from.length > 0 ? (
								transition.from.map(renderBadge)
							) : (
								<Badge size="sm" variant="outline" color="gray">
									Pick start
								</Badge>
							)}
							<IconArrowRight size={13} color="var(--mantine-color-dimmed)" />
							{transition.to ? (
								renderBadge(transition.to)
							) : (
								<Badge size="sm" variant="outline" color="gray">
									Pick target
								</Badge>
							)}
							{transition.label.trim() && (
								<Text size="xs" c="dimmed">
									“{transition.label.trim()}”
								</Text>
							)}
							{transition.approvalEnabled && (
								<Badge size="xs" variant="light" color="grape" leftSection={<IconShieldCheck size={11} />}>
									Approval
								</Badge>
							)}
							{roleLabels.length > 0 && (
								<Badge size="xs" variant="light" color="indigo" leftSection={<IconLock size={10} />}>
									{roleLabels.join(', ')}
								</Badge>
							)}
							{transition.requireFields.length > 0 && (
								<Badge size="xs" variant="light" color="gray">
									✓ {transition.requireFields.length} required
								</Badge>
							)}
							{!expanded &&
								!transition.approvalEnabled &&
								roleLabels.length === 0 &&
								transition.requireFields.length === 0 && (
									<Text size="xs" c="dimmed">
										· Anyone can move
									</Text>
								)}
						</Group>
					</UnstyledButton>
					<Tooltip label="Remove this path">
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

				<Collapse expanded={expanded}>
					<Stack gap="xs" pt="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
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

						<Switch
							size="xs"
							label="Require approval before moving"
							description="People request sign-off instead of moving directly to this state."
							checked={transition.approvalEnabled}
							onChange={(e) => onChange({ approvalEnabled: e.currentTarget.checked })}
						/>

						<Collapse expanded={transition.approvalEnabled}>
							<Paper withBorder radius="sm" p="xs" bg="var(--mantine-color-default-hover)">
								<Stack gap="xs">
									<MultiSelect
										size="xs"
										label="Who can approve"
										placeholder="App builders & workspace admins"
										data={approvalRoleData}
										value={transition.approvalRoles}
										onChange={(v) => onChange({ approvalRoles: v })}
										disabled={!hasAppRoles && transition.approvalRoles.length === 0}
									/>
									<MoreOptionsRow
										items={[
											{
												key: 'apExtras',
												label: 'Approver person, rejection state & note',
												active: Boolean(transition.approverField || transition.onReject || transition.instructions),
												open: approvalExtrasOpen,
												onToggle: () => setApprovalExtrasOpen((o) => !o),
											},
										]}
									/>
									<Collapse expanded={approvalExtrasOpen}>
										<Stack gap="xs">
											<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
												<Select
													size="xs"
													label="Approver person field"
													placeholder={hasMemberFields ? 'Optional — pick a person field' : 'No person fields'}
													data={approverFieldData}
													value={transition.approverField || null}
													onChange={(v) => onChange({ approverField: v ?? '' })}
													clearable
													disabled={!hasMemberFields && !transition.approverField}
												/>
												<Select
													size="xs"
													label="If rejected, move back to"
													placeholder="Stay in current state"
													data={rejectData}
													value={transition.onReject || null}
													onChange={(v) => onChange({ onReject: v ?? '' })}
													clearable
												/>
											</SimpleGrid>
											<TextInput
												size="xs"
												label="Instructions for approver"
												placeholder="e.g. Check budget before approving"
												maxLength={400}
												value={transition.instructions}
												onChange={(e) => onChange({ instructions: e.currentTarget.value })}
											/>
										</Stack>
									</Collapse>
								</Stack>
							</Paper>
						</Collapse>

						{/* 80/20 Progressive Disclosure for optional transition gates */}
						<MoreOptionsRow
							items={[
								{
									key: 'roles',
									label: transition.roles.length ? `Restricted (${transition.roles.length} roles)` : 'Who can move it',
									active: transition.roles.length > 0,
									open: rolesOpen,
									onToggle: () => setRolesOpen((o) => !o),
								},
								{
									key: 'req',
									label: transition.requireFields.length
										? `Required fields (${transition.requireFields.length})`
										: 'Require fields first',
									active: transition.requireFields.length > 0,
									open: reqOpen,
									onToggle: () => setReqOpen((o) => !o),
								},
								{
									key: 'lbl',
									label: transition.label ? `Button: “${transition.label}”` : 'Custom button label',
									active: Boolean(transition.label),
									open: labelOpen,
									onToggle: () => setLabelOpen((o) => !o),
								},
							]}
						/>

						<Collapse expanded={rolesOpen}>
							<MultiSelect
								size="xs"
								label="Who can move records along this path"
								placeholder={hasAppRoles ? 'Anyone who can edit' : 'Anyone who can edit (add roles in Who can do what)'}
								data={roleData}
								value={transition.roles}
								onChange={(v) => onChange({ roles: v })}
								disabled={!hasAppRoles && transition.roles.length === 0}
							/>
						</Collapse>

						<Collapse expanded={reqOpen}>
							<MultiSelect
								size="xs"
								label="Fields that must be filled in before moving"
								placeholder="None required"
								data={reqFieldData}
								value={transition.requireFields}
								onChange={(v) => onChange({ requireFields: v })}
							/>
						</Collapse>

						<Collapse expanded={labelOpen}>
							<TextInput
								size="xs"
								label="Action button label"
								placeholder="e.g. Submit for review"
								value={transition.label}
								onChange={(e) => onChange({ label: e.currentTarget.value })}
							/>
						</Collapse>

						{transition.when && (
							<Text size="xs" c="dimmed">
								Also checks an extra condition set by the assistant or in code.
							</Text>
						)}
					</Stack>
				</Collapse>
			</Stack>
		</Paper>
	);
}
