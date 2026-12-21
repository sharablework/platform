/**
 * Design mode: a data type's rules (validations, §6). A maker says when saving should be stopped and what to tell
 * people; the server checks every save against them, from the app, its API and AI chats. Each rule is stored as a CEL
 * expression that must hold: `!(<the condition>)`. Rules written some other way are described, not edited.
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
	Stack,
	Text,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import {
	celToCondition,
	conditionToCel,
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
	IconPlus,
	IconTrash,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { ConditionBuilder } from './ConditionBuilder.tsx';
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
	onOpenLifecycle,
}: {
	ws: string;
	app: string;
	recordType: string;
	onOpenLifecycle?: () => void;
}) {
	const env = useRuntimeEnv();
	const rt = env.runtime.recordTypes[recordType];
	const { def, loading, save } = useDefinition<RecordTypeDef>(ws, app, 'recordType', recordType);
	const [draft, setDraft] = useState<{ filter?: Filter; message: string; field?: string } | undefined>();
	const [lifecycleOpen, setLifecycleOpen] = useState(false);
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
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					Rules · {rt.pluralLabel}
				</Text>
				<Title order={4}>Checks before saving</Title>
				<Text size="xs" c="dimmed">
					A {rt.label.toLowerCase()} can't be saved while a rule's conditions are true, wherever it's saved from: this
					app, its API or an AI chat. People see your message instead.
				</Text>
			</div>
			{rules.length === 0 && !draft && (
				<Text size="sm" c="dimmed">
					No rules yet.
				</Text>
			)}
			{rules.map((rule, i) => (
				<RuleCard
					key={`${i}-${rule.rule}`}
					rule={rule}
					fields={fields}
					fieldOptions={fieldOptions}
					onChange={(r) => setRules(rules.map((x, j) => (j === i ? r : x)))}
					onRemove={() => setRules(rules.filter((_, j) => j !== i))}
				/>
			))}
			{draft ? (
				<Paper withBorder p="sm">
					<Stack gap="xs">
						<Text size="sm" fw={500}>
							Don't allow saving when…
						</Text>
						<ConditionBuilder
							fields={fields}
							value={draft.filter}
							onChange={(filter) => setDraft({ ...draft, filter })}
							target="cel"
							emptyText="Add the conditions that make a record wrong."
							addLabel="Add a condition"
						/>
						<TextInput
							size="xs"
							label="Message people see"
							placeholder={`e.g. Say why the ${rt.label.toLowerCase()} was lost.`}
							value={draft.message}
							onChange={(e) => setDraft({ ...draft, message: e.currentTarget.value })}
						/>
						<Select
							size="xs"
							label="Show the message"
							data={fieldOptions}
							value={draft.field ?? ''}
							onChange={(v) => setDraft({ ...draft, field: v || undefined })}
							allowDeselect={false}
						/>
						<Group gap="xs">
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
								Add rule
							</Button>
							<Button size="xs" variant="subtle" onClick={() => setDraft(undefined)}>
								Cancel
							</Button>
						</Group>
					</Stack>
				</Paper>
			) : (
				<Button
					size="xs"
					variant="light"
					leftSection={<IconPlus size={14} />}
					onClick={() => setDraft({ message: '' })}
					style={{ alignSelf: 'flex-start' }}
				>
					Add a rule
				</Button>
			)}
			<Divider />
			<Paper withBorder p="sm">
				<Stack gap="xs">
					<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
						<Group gap={6} wrap="nowrap">
							<IconGitBranch size={15} />
							<Text size="sm" fw={600}>
								Lifecycle &amp; approvals
							</Text>
							{def.lifecycle && (
								<Badge size="xs" variant="light" color="teal">
									{def.lifecycle.transitions.length}{' '}
									{def.lifecycle.transitions.length === 1 ? 'transition' : 'transitions'}
								</Badge>
							)}
						</Group>
						{onOpenLifecycle ? (
							<Button size="xs" variant="light" rightSection={<IconArrowRight size={13} />} onClick={onOpenLifecycle}>
								{def.lifecycle ? 'Edit lifecycle' : 'Set up lifecycle'}
							</Button>
						) : (
							<Button
								size="xs"
								variant="light"
								rightSection={lifecycleOpen ? <IconChevronUp size={13} /> : <IconChevronDown size={13} />}
								onClick={() => setLifecycleOpen((o) => !o)}
							>
								{lifecycleOpen ? 'Hide editor' : def.lifecycle ? 'Edit lifecycle' : 'Set up lifecycle'}
							</Button>
						)}
					</Group>
					{lifecycleSummary.length > 0 ? (
						<Stack gap={2}>
							{lifecycleSummary.map((line, i) => (
								<Text key={`${i}-${line}`} size="xs" c="dimmed">
									• {line}
								</Text>
							))}
						</Stack>
					) : (
						<Text size="xs" c="dimmed">
							Control allowed status changes, required fields per step, and approval gates for{' '}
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
	onChange,
	onRemove,
}: {
	rule: Rule;
	fields: ResolvedField[];
	fieldOptions: { value: string; label: string }[];
	onChange: (r: Rule) => void;
	onRemove: () => void;
}) {
	const condition = ruleCondition(rule.rule, fields);
	return (
		<Paper withBorder p="sm">
			<Stack gap="xs">
				<Group justify="space-between" wrap="nowrap">
					<Text size="sm" fw={500}>
						Don't allow saving when…
					</Text>
					<Tooltip label="Remove this rule">
						<ActionIcon variant="subtle" color="red" onClick={onRemove} aria-label="Remove rule">
							<IconTrash size={14} />
						</ActionIcon>
					</Tooltip>
				</Group>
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
					label="Message people see"
					defaultValue={rule.message}
					key={rule.message}
					onBlur={(e) => {
						const message = e.currentTarget.value.trim();
						if (message && message !== rule.message) onChange({ ...rule, message });
					}}
				/>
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
			</Stack>
		</Paper>
	);
}
