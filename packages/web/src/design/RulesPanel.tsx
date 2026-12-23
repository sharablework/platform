/**
 * Design mode & Floor 2 Save Gate: a data type's validation rules (§6).
 *
 * Visual pattern:
 * - Crimson Save Gate identity banner so makers immediately know this blocks invalid saves.
 * - Scannable `IF [condition] ──⛔ Stop save──▶ [live error banner preview]` cards collapsed by default.
 * - Click any gate card to expand & edit; optional message placement sits behind `+ Where message appears`.
 */
import {
	ActionIcon,
	Badge,
	Button,
	Collapse,
	Divider,
	Group,
	Loader,
	Paper,
	Select,
	SimpleGrid,
	Stack,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import {
	celToCondition,
	conditionToCel,
	describeCondition,
	describeLifecycle,
	type Filter,
	type RecordTypeDef,
	type ResolvedField,
} from '@sharablework/metadata';
import {
	IconArrowRight,
	IconChevronDown,
	IconChevronUp,
	IconGitBranch,
	IconHandStop,
	IconPencil,
	IconPlus,
	IconTrash,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { ConditionBuilder } from './ConditionBuilder.tsx';
import { Floor2IdentityBanner, MoreOptionsRow } from './Floor2ConfigShell.tsx';
import { LifecycleEditor } from './LifecycleEditor.tsx';
import { useDefinition } from './useDefinition.ts';

type Rule = NonNullable<RecordTypeDef['validations']>[number];

/** The condition that stops saving, if this rule is one design mode wrote. */
export function ruleCondition(rule: string, fields: ResolvedField[]): Filter | undefined {
	const m = /^!\((.*)\)$/s.exec(rule.trim());
	return m ? celToCondition(m[1], fields) : undefined;
}

export function conditionRule(filter: Filter, fields: ResolvedField[]): string {
	return `!(${conditionToCel(filter, fields)})`;
}

export function RulesPanel({
	ws,
	app,
	recordType,
	focusRuleIndex,
	onOpenLifecycle,
}: {
	ws: string;
	app: string;
	recordType: string;
	/** Optional 0-based rule index to auto-expand (when opened from a specific Floor 2 gate node). */
	focusRuleIndex?: number;
	onOpenLifecycle?: () => void;
}) {
	const env = useRuntimeEnv();
	const rt = env.runtime.recordTypes[recordType];
	const { def, loading, save } = useDefinition<RecordTypeDef>(ws, app, 'recordType', recordType);
	const [draft, setDraft] = useState<{ filter?: Filter; message: string; field?: string } | undefined>();
	const [draftPlaceOpen, setDraftPlaceOpen] = useState(false);
	const [expandedIdx, setExpandedIdx] = useState<number | null>(focusRuleIndex ?? null);
	const [lifecycleOpen, setLifecycleOpen] = useState(false);

	useEffect(() => {
		if (focusRuleIndex !== undefined) setExpandedIdx(focusRuleIndex);
	}, [focusRuleIndex, recordType]);

	if (loading) return <Loader size="sm" />;
	if (!def || !rt) return <Text c="dimmed">These rules can't be edited here.</Text>;
	const rules = def.validations ?? [];
	const fields = rt.fields;
	const lifecycleSummary = def.lifecycle ? describeLifecycle(def.lifecycle) : [];
	const setRules = (next: Rule[]) => save({ validations: next.length ? next : null } as never);
	const fieldOptions = [
		{ value: '', label: 'At the top of the form' },
		...fields.filter((f) => !f.computed).map((f) => ({ value: f.name, label: `Under ${f.label}` })),
	];

	return (
		<Stack gap="sm">
			<Floor2IdentityBanner
				archetype="rule"
				eyebrowSuffix={rt.pluralLabel}
				title={`Checks before saving ${rt.pluralLabel.toLowerCase()}`}
				summary={
					<>
						<b>Stops incomplete or invalid saves</b> across screens, API calls, and AI chats — showing your message
						instead.
					</>
				}
				actions={
					!draft && (
						<Button
							size="xs"
							leftSection={<IconPlus size={14} />}
							onClick={() => {
								setDraft({ message: '' });
								setDraftPlaceOpen(false);
								setExpandedIdx(null);
							}}
						>
							Add check
						</Button>
					)
				}
			/>

			{rules.length === 0 && !draft && (
				<Paper withBorder radius="md" p="md">
					<Text size="sm" c="dimmed">
						No save checks yet. Click <b>Add check</b> to stop people from saving a {rt.label.toLowerCase()} when
						something is missing or out of range.
					</Text>
				</Paper>
			)}

			{rules.map((rule, i) => (
				<RuleCard
					key={`${i}-${rule.rule}`}
					rule={rule}
					fields={fields}
					fieldOptions={fieldOptions}
					expanded={expandedIdx === i}
					onToggleExpand={() => setExpandedIdx((cur) => (cur === i ? null : i))}
					onChange={(r) => setRules(rules.map((x, j) => (j === i ? r : x)))}
					onRemove={() => {
						setRules(rules.filter((_, j) => j !== i));
						setExpandedIdx(null);
					}}
				/>
			))}

			{draft && (
				<Paper
					withBorder
					radius="md"
					p="sm"
					style={{
						borderColor: 'var(--mantine-color-red-5)',
						background: 'var(--mantine-color-body)',
					}}
				>
					<Stack gap="xs">
						<Group gap="xs">
							<Badge size="xs" variant="light" color="red" leftSection={<IconHandStop size={11} />}>
								New save check
							</Badge>
							<Text size="xs" c="dimmed">
								Stop saving whenever this is true
							</Text>
						</Group>
						<ConditionBuilder
							fields={fields}
							value={draft.filter}
							onChange={(filter) => setDraft({ ...draft, filter })}
							target="cel"
							emptyText="Add the conditions that should block saving."
							addLabel="Add a condition"
						/>
						<TextInput
							size="xs"
							label="Message people see instead"
							placeholder={`e.g. Say why the ${rt.label.toLowerCase()} was lost.`}
							value={draft.message}
							onChange={(e) => setDraft({ ...draft, message: e.currentTarget.value })}
						/>
						<MoreOptionsRow
							items={[
								{
									key: 'place',
									label: draft.field
										? `Shown under ${fields.find((f) => f.name === draft.field)?.label ?? draft.field}`
										: 'Where message appears',
									active: Boolean(draft.field),
									open: draftPlaceOpen,
									onToggle: () => setDraftPlaceOpen((o) => !o),
								},
							]}
						/>
						<Collapse expanded={draftPlaceOpen}>
							<Select
								size="xs"
								label="Show the message"
								data={fieldOptions}
								value={draft.field ?? ''}
								onChange={(v) => setDraft({ ...draft, field: v || undefined })}
								allowDeselect={false}
							/>
						</Collapse>
						<Group gap="xs" pt={4}>
							<Button
								size="xs"
								disabled={!draft.filter || !draft.message.trim()}
								onClick={() => {
									if (!draft.filter) return;
									setRules([
										...rules,
										{
											rule: conditionRule(draft.filter, fields),
											message: draft.message.trim(),
											...(draft.field ? { fields: [draft.field] } : {}),
										},
									]);
									setDraft(undefined);
								}}
							>
								Add check
							</Button>
							<Button size="xs" variant="subtle" color="gray" onClick={() => setDraft(undefined)}>
								Cancel
							</Button>
						</Group>
					</Stack>
				</Paper>
			)}

			<Divider />
			<Paper withBorder radius="md" p="sm">
				<Stack gap="xs">
					<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
						<Group gap={6} wrap="nowrap">
							<IconGitBranch size={15} color="var(--mantine-color-teal-6)" />
							<Text size="sm" fw={600}>
								Lifecycle &amp; approvals
							</Text>
							{def.lifecycle && (
								<Badge size="xs" variant="light" color="teal">
									{def.lifecycle.transitions.length} {def.lifecycle.transitions.length === 1 ? 'path' : 'paths'}
								</Badge>
							)}
						</Group>
						{onOpenLifecycle ? (
							<Button
								size="xs"
								variant="light"
								color="teal"
								rightSection={<IconArrowRight size={13} />}
								onClick={onOpenLifecycle}
							>
								{def.lifecycle ? 'Open stage map' : 'Set up lifecycle'}
							</Button>
						) : (
							<Button
								size="xs"
								variant="light"
								color="teal"
								rightSection={lifecycleOpen ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
								onClick={() => setLifecycleOpen((o) => !o)}
							>
								{lifecycleOpen ? 'Hide editor' : def.lifecycle ? 'Edit lifecycle' : 'Set up lifecycle'}
							</Button>
						)}
					</Group>
					{lifecycleSummary.length > 0 ? (
						<Group gap={6} wrap="wrap">
							{lifecycleSummary.map((line, i) => (
								<Badge key={`${i}-${line}`} size="xs" variant="light" color="gray">
									{line}
								</Badge>
							))}
						</Group>
					) : (
						<Text size="xs" c="dimmed">
							Control allowed stage transitions, required fields per step, and approval gates for{' '}
							{rt.pluralLabel.toLowerCase()}.
						</Text>
					)}
					{!onOpenLifecycle && (
						<Collapse expanded={lifecycleOpen}>
							<Divider my="xs" />
							<LifecycleEditor ws={ws} app={app} recordType={recordType} />
						</Collapse>
					)}
				</Stack>
			</Paper>
		</Stack>
	);
}

function RuleCard({
	rule,
	fields,
	fieldOptions,
	expanded,
	onToggleExpand,
	onChange,
	onRemove,
}: {
	rule: Rule;
	fields: ResolvedField[];
	fieldOptions: { value: string; label: string }[];
	expanded: boolean;
	onToggleExpand: () => void;
	onChange: (r: Rule) => void;
	onRemove: () => void;
}) {
	const condition = ruleCondition(rule.rule, fields);
	const [placeOpen, setPlaceOpen] = useState(Boolean(rule.fields?.[0]));
	const attachedField = rule.fields?.[0] ? fields.find((f) => f.name === rule.fields?.[0]) : undefined;
	const conditionText = condition ? describeCondition(condition, fields) : 'Custom check (written by AI or code)';

	return (
		<Paper
			withBorder
			radius="md"
			p="sm"
			style={{
				borderColor: expanded
					? 'color-mix(in srgb, var(--mantine-color-red-6) 45%, var(--mantine-color-default-border))'
					: undefined,
				background: 'var(--mantine-color-body)',
			}}
		>
			<Stack gap="xs">
				{/* Read-First Visual Gate: IF -> Stop -> Live Error Banner Preview */}
				<Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
					<UnstyledButton onClick={onToggleExpand} style={{ flex: 1, minWidth: 0 }}>
						<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm" style={{ alignItems: 'center' }}>
							<Stack gap={4}>
								<Group gap={6} align="center" wrap="nowrap">
									<Badge size="xs" variant="light" color="grape">
										IF
									</Badge>
									<Text size="xs" fw={600} lh={1.35}>
										{conditionText}
									</Text>
								</Group>
								<Group gap={6} align="center">
									<Badge size="xs" variant="light" color="red" leftSection={<IconHandStop size={11} />}>
										Stop save
									</Badge>
									<Text size="xs" c="dimmed">
										{attachedField ? `Shown under ${attachedField.label}` : 'Shown at top of form'}
									</Text>
								</Group>
							</Stack>

							{/* Miniature live error preview */}
							<Paper
								radius="sm"
								px="xs"
								py={6}
								style={{
									background: 'color-mix(in srgb, var(--mantine-color-red-6) 7%, var(--mantine-color-body))',
									border: '1px solid color-mix(in srgb, var(--mantine-color-red-6) 25%, transparent)',
									borderLeft: '3px solid var(--mantine-color-red-6)',
								}}
							>
								<Text size="xs" fw={500} lh={1.35}>
									{rule.message}
								</Text>
							</Paper>
						</SimpleGrid>
					</UnstyledButton>

					<Group gap={2} wrap="nowrap">
						<Tooltip label={expanded ? 'Done editing' : 'Edit check'}>
							<ActionIcon size="sm" variant="subtle" color="gray" onClick={onToggleExpand} aria-label="Edit check">
								<IconPencil size={14} />
							</ActionIcon>
						</Tooltip>
						<Tooltip label="Remove this check">
							<ActionIcon size="sm" variant="subtle" color="red" onClick={onRemove} aria-label="Remove rule">
								<IconTrash size={14} />
							</ActionIcon>
						</Tooltip>
					</Group>
				</Group>

				<Collapse expanded={expanded}>
					<Stack gap="xs" pt="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
						<Text size="xs" fw={600} c="dimmed">
							Stop saving when…
						</Text>
						{condition ? (
							<ConditionBuilder
								fields={fields}
								value={condition}
								onChange={(f) => f && onChange({ ...rule, rule: conditionRule(f, fields) })}
								target="cel"
								addLabel="Add a condition"
							/>
						) : (
							<Text size="xs" c="dimmed">
								A custom rule written by the assistant or in code. You can change its message or remove it; ask the
								assistant to change what it checks.
							</Text>
						)}
						<TextInput
							size="xs"
							label="Message people see instead"
							defaultValue={rule.message}
							key={rule.message}
							onBlur={(e) => {
								const message = e.currentTarget.value.trim();
								if (message && message !== rule.message) onChange({ ...rule, message });
							}}
						/>
						<MoreOptionsRow
							items={[
								{
									key: 'place',
									label: attachedField ? `Shown under ${attachedField.label}` : 'Change where message appears',
									active: Boolean(attachedField),
									open: placeOpen,
									onToggle: () => setPlaceOpen((o) => !o),
								},
							]}
						/>
						<Collapse expanded={placeOpen}>
							<Select
								size="xs"
								label="Show the message"
								data={fieldOptions}
								value={rule.fields?.[0] ?? ''}
								allowDeselect={false}
								onChange={(v) => {
									const next = { ...rule };
									if (v) next.fields = [v];
									else delete next.fields;
									onChange(next);
								}}
							/>
						</Collapse>
					</Stack>
				</Collapse>
			</Stack>
		</Paper>
	);
}
