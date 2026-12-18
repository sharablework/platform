/**
 * Data rules (§12.3, §2.1 "Data rule"): what happens to sensitive data where, and how far apps that show it reach.
 * Admins edit rules as sentences; custom rules (written as conditions) show in Advanced. Changes apply at once to
 * every app; they never block a publish.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Code,
	Collapse,
	Group,
	Loader,
	Paper,
	Select,
	SimpleGrid,
	Stack,
	Switch,
	Text,
	Title,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { AudienceRule, CapRule, Policy, RuleData, ShapeRule } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useMe } from '../session.tsx';
import { problemLines } from './problem.ts';

type Shown<T> = T & { words: string; custom: boolean };
interface Rules {
	policies: Shown<Policy>[];
	audience: Shown<AudienceRule>[];
	isDefault: boolean;
}

/** The kinds of data a rule can be about, as people say them. */
const DATA: { value: string; label: string; data: RuleData }[] = [
	{ value: 'personal', label: 'Personal data', data: { labels: ['pii'] } },
	{ value: 'health', label: 'Health data', data: { labels: ['phi'] } },
	{ value: 'card', label: 'Card data', data: { labels: ['pci'] } },
	{ value: 'financial', label: 'Financial data', data: { labels: ['financial'] } },
	{ value: 'secret', label: 'Secrets', data: { labels: ['credential'] } },
	{ value: 'outsiders', label: 'Text written by outsiders', data: { labels: ['untrusted'] } },
	{ value: 'personalHealthCard', label: 'Personal, health or card data', data: { labels: ['pii', 'phi', 'pci'] } },
	{ value: 'restricted', label: 'Restricted data', data: { level: 'restricted' } },
	{ value: 'confidential', label: 'Confidential or restricted data', data: { level: 'confidential' } },
];
const dataKey = (d: RuleData) =>
	DATA.find(
		(x) =>
			JSON.stringify(x.data) ===
			JSON.stringify({ ...(d.level ? { level: d.level } : {}), ...(d.labels?.length ? { labels: d.labels } : {}) }),
	)?.value;

const EFFECTS = [
	{ value: 'hide', label: 'is left out' },
	{ value: 'maskPartial', label: 'is partly hidden' },
	{ value: 'maskFull', label: 'is hidden' },
	{ value: 'maskHash', label: 'is replaced by a code' },
	{ value: 'record', label: 'is recorded each time it’s read' },
];
const WHERE = [
	{ value: 'anywhere', label: 'anywhere' },
	{ value: 'app', label: 'in apps' },
	{ value: 'ai', label: 'for Claude and other AI' },
	{ value: 'api', label: 'in the data API' },
	{ value: 'export', label: 'in exports' },
	{ value: 'codeWithNetwork', label: 'for code that calls other services' },
	{ value: 'share', label: 'in other workspaces' },
];
const WHO = [
	{ value: 'everyone', label: 'for everyone' },
	{ value: 'guests', label: 'for guests and people outside' },
	{ value: 'outside', label: 'for people outside the workspace' },
];
const REACH = [
	{ value: 'members', label: 'specific people at most' },
	{ value: 'workspace', label: 'the workspace at most' },
	{ value: 'authenticated', label: 'signed-in people at most' },
];

/**
 * One data rule on its own, as its block in the machine shows it (§7.11): the rule as a sentence of choices, saved
 * with the rest of the workspace's rules. Only workspace admins change it.
 */
export function DataRuleEditor({ ws, id }: { ws: string; id: string }) {
	const qc = useQueryClient();
	const me = useMe();
	const role = me.data?.workspaces.find((w) => w.slug === ws)?.role;
	const admin = role === 'owner' || role === 'admin';
	const base = `/api/admin/v1/w/${ws}/data-rules`;
	const q = useQuery({ queryKey: ['data-rules', ws], queryFn: () => api.get<Rules>(base) });
	const [rule, setRule] = useState<ShapeRule | undefined>();
	const [advanced, setAdvanced] = useState(false);
	const policy = q.data?.policies.find((p) => p.id === id);
	useEffect(() => setRule(policy?.rule), [policy]);
	const save = useMutation({
		mutationFn: (v: { policies: Policy[]; removing: boolean }) =>
			api.put<Rules>(base, { policies: v.policies, audience: q.data?.audience ?? [] }),
		onSuccess: (r) => {
			qc.setQueryData(['data-rules', ws], r);
			void qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			notifications.show({ color: 'teal', message: 'Data rule saved. It applies to every app now.' });
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't save", message: problemLines(e).join(' ') }),
	});
	if (q.isPending) return <Loader />;
	if (!q.data) return <Alert color="red">{q.error?.message}</Alert>;
	if (!policy) return <Alert color="gray">This data rule has been removed from the workspace.</Alert>;
	const all = q.data.policies;
	const dirty = JSON.stringify(rule) !== JSON.stringify(policy.rule);
	return (
		<Stack gap="sm">
			{!admin && <Alert color="gray">Only workspace admins can change data rules.</Alert>}
			{rule && !policy.custom ? (
				<SimpleGrid cols={2} spacing="xs">
					<Select
						size="xs"
						label="Which data"
						disabled={!admin}
						allowDeselect={false}
						data={DATA}
						value={dataKey(rule.data) ?? null}
						placeholder={policy.words}
						onChange={(v) => {
							const d = DATA.find((x) => x.value === v);
							if (d) setRule({ ...rule, data: d.data });
						}}
					/>
					<Select
						size="xs"
						label="What happens"
						disabled={!admin}
						allowDeselect={false}
						data={EFFECTS}
						value={rule.effect}
						onChange={(v) => v && setRule({ ...rule, effect: v as ShapeRule['effect'] })}
					/>
					<Select
						size="xs"
						label="Where"
						disabled={!admin}
						allowDeselect={false}
						data={WHERE}
						value={rule.where}
						onChange={(v) => v && setRule({ ...rule, where: v as ShapeRule['where'] })}
					/>
					<Select
						size="xs"
						label="For whom"
						disabled={!admin}
						allowDeselect={false}
						data={WHO}
						value={rule.who}
						onChange={(v) => v && setRule({ ...rule, who: v as ShapeRule['who'] })}
					/>
				</SimpleGrid>
			) : (
				<CustomRow words={policy.words} when={policy.when} advanced={advanced} admin={false} onRemove={() => {}} />
			)}
			<Group justify="space-between">
				<Switch
					size="xs"
					label="Advanced: show the condition"
					checked={advanced}
					onChange={(e) => setAdvanced(e.currentTarget.checked)}
				/>
				{admin && (
					<Group gap="xs">
						<Button
							size="xs"
							variant="subtle"
							color="red"
							leftSection={<IconTrash size={14} />}
							loading={save.isPending && save.variables?.removing}
							onClick={() => save.mutate({ policies: all.filter((p) => p.id !== id), removing: true })}
						>
							Remove rule
						</Button>
						<Button
							size="xs"
							disabled={!dirty || !rule}
							loading={save.isPending && !save.variables?.removing}
							onClick={() =>
								save.mutate({ policies: all.map((p) => (p.id === id ? { ...p, rule } : p)), removing: false })
							}
						>
							Save rule
						</Button>
					</Group>
				)}
			</Group>
			{advanced && policy.when !== 'true' && !policy.custom && <Code block>{policy.when}</Code>}
		</Stack>
	);
}

export function DataRulesPage({ ws }: { ws: string }) {
	const qc = useQueryClient();
	const me = useMe();
	const role = me.data?.workspaces.find((w) => w.slug === ws)?.role;
	const admin = role === 'owner' || role === 'admin';
	const base = `/api/admin/v1/w/${ws}/data-rules`;
	const q = useQuery({ queryKey: ['data-rules', ws], queryFn: () => api.get<Rules>(base) });
	const [policies, setPolicies] = useState<Shown<Policy>[]>([]);
	const [audience, setAudience] = useState<Shown<AudienceRule>[]>([]);
	const [dirty, setDirty] = useState(false);
	const [advanced, setAdvanced] = useState(false);
	useEffect(() => {
		if (q.data) {
			setPolicies(q.data.policies);
			setAudience(q.data.audience);
			setDirty(false);
		}
	}, [q.data]);
	const done = (r: Rules) => {
		qc.setQueryData(['data-rules', ws], r);
		notifications.show({ color: 'teal', message: 'Data rules saved. They apply to every app now.' });
	};
	const onError = (e: unknown) =>
		notifications.show({ color: 'red', title: "Couldn't save", message: problemLines(e).join(' ') });
	const save = useMutation({
		mutationFn: () => api.put<Rules>(base, { policies, audience }),
		onSuccess: done,
		onError,
	});
	const reset = useMutation({ mutationFn: () => api.post<Rules>(`${base}/reset`, {}), onSuccess: done, onError });
	if (q.isPending) return <Loader />;
	if (!q.data) return <Alert color="red">{q.error?.message}</Alert>;

	const setRule = (i: number, rule: ShapeRule) => {
		setPolicies(policies.map((p, j) => (j === i ? { ...p, rule } : p)));
		setDirty(true);
	};
	const setCap = (i: number, rule: CapRule) => {
		setAudience(audience.map((a, j) => (j === i ? { ...a, rule, max: rule.max } : a)));
		setDirty(true);
	};

	return (
		<Stack gap="lg" maw={980}>
			<div>
				<Group gap="sm">
					<Title order={2}>Data rules</Title>
					{q.data.isDefault && (
						<Badge variant="light" color="gray">
							The defaults
						</Badge>
					)}
				</Group>
				<Text c="dimmed" size="sm">
					What happens to sensitive data, and how far apps that show it can be shared. Columns are marked sensitive in
					their settings. Rules apply to every app at once and never stop anyone publishing.
				</Text>
			</div>
			{!admin && <Alert color="gray">Only workspace admins can change data rules.</Alert>}

			<Paper withBorder p="md">
				<Text fw={600} mb="sm">
					How sensitive data is handled
				</Text>
				<Stack gap="xs">
					{policies.map((p, i) =>
						p.rule && !p.custom ? (
							<Stack key={p.id} gap={2}>
								<Group gap={6} wrap="nowrap">
									<Select
										size="xs"
										w={200}
										disabled={!admin}
										allowDeselect={false}
										data={DATA}
										value={dataKey(p.rule.data) ?? null}
										placeholder={p.words}
										onChange={(v) => {
											const d = DATA.find((x) => x.value === v);
											if (d && p.rule) setRule(i, { ...p.rule, data: d.data });
										}}
										aria-label="Which data"
									/>
									<Select
										size="xs"
										w={190}
										disabled={!admin}
										allowDeselect={false}
										data={EFFECTS}
										value={p.rule.effect}
										onChange={(v) => v && p.rule && setRule(i, { ...p.rule, effect: v as ShapeRule['effect'] })}
										aria-label="What happens"
									/>
									<Select
										size="xs"
										w={220}
										disabled={!admin}
										allowDeselect={false}
										data={WHERE}
										value={p.rule.where}
										onChange={(v) => v && p.rule && setRule(i, { ...p.rule, where: v as ShapeRule['where'] })}
										aria-label="Where"
									/>
									<Select
										size="xs"
										w={210}
										disabled={!admin}
										allowDeselect={false}
										data={WHO}
										value={p.rule.who}
										onChange={(v) => v && p.rule && setRule(i, { ...p.rule, who: v as ShapeRule['who'] })}
										aria-label="For whom"
									/>
									{admin && (
										<Tooltip label="Remove rule">
											<ActionIcon
												variant="subtle"
												color="red"
												onClick={() => {
													setPolicies(policies.filter((_, j) => j !== i));
													setDirty(true);
												}}
												aria-label="Remove rule"
											>
												<IconTrash size={14} />
											</ActionIcon>
										</Tooltip>
									)}
								</Group>
								{advanced && p.when !== 'true' && <Code>{p.when}</Code>}
							</Stack>
						) : (
							<CustomRow
								key={p.id}
								words={p.words}
								when={p.when}
								advanced={advanced}
								admin={admin}
								onRemove={() => {
									setPolicies(policies.filter((_, j) => j !== i));
									setDirty(true);
								}}
							/>
						),
					)}
					{admin && (
						<div>
							<Button
								size="xs"
								variant="subtle"
								leftSection={<IconPlus size={14} />}
								onClick={() => {
									const rule: ShapeRule = {
										data: { labels: ['pii'] },
										where: 'ai',
										who: 'everyone',
										effect: 'maskPartial',
									};
									setPolicies([
										...policies,
										{
											id: `rule-${Date.now().toString(36)}`,
											when: 'true',
											effect: 'audit',
											rule,
											words: '',
											custom: false,
										},
									]);
									setDirty(true);
								}}
							>
								Add a rule
							</Button>
						</div>
					)}
				</Stack>
			</Paper>

			<Paper withBorder p="md">
				<Text fw={600}>How far apps can be shared</Text>
				<Text size="xs" c="dimmed" mb="sm">
					An app that shows this data reaches no further, whatever its sharing says. Only me and specific people are
					always possible.
				</Text>
				<Stack gap="xs">
					{audience.map((a, i) =>
						a.rule && !a.custom ? (
							<Group key={`cap-${i}-${a.max}`} gap={6}>
								<Text size="sm">Apps that show</Text>
								<Select
									size="xs"
									w={240}
									disabled={!admin}
									allowDeselect={false}
									data={DATA}
									value={dataKey(a.rule.data) ?? null}
									placeholder={a.words}
									onChange={(v) => {
										const d = DATA.find((x) => x.value === v);
										if (d && a.rule) setCap(i, { ...a.rule, data: d.data });
									}}
									aria-label="Which data"
								/>
								<Text size="sm">reach</Text>
								<Select
									size="xs"
									w={220}
									disabled={!admin}
									allowDeselect={false}
									data={REACH}
									value={a.rule.max}
									onChange={(v) => v && a.rule && setCap(i, { ...a.rule, max: v as CapRule['max'] })}
									aria-label="Reach at most"
								/>
								{admin && (
									<ActionIcon
										variant="subtle"
										color="red"
										onClick={() => {
											setAudience(audience.filter((_, j) => j !== i));
											setDirty(true);
										}}
										aria-label="Remove limit"
									>
										<IconTrash size={14} />
									</ActionIcon>
								)}
							</Group>
						) : (
							<CustomRow
								key={`cap-${i}`}
								words={a.words}
								when={a.when}
								advanced={advanced}
								admin={admin}
								onRemove={() => {
									setAudience(audience.filter((_, j) => j !== i));
									setDirty(true);
								}}
							/>
						),
					)}
					{admin && (
						<div>
							<Button
								size="xs"
								variant="subtle"
								leftSection={<IconPlus size={14} />}
								onClick={() => {
									const rule: CapRule = { data: { labels: ['financial'] }, max: 'workspace' };
									setAudience([...audience, { when: 'true', max: 'workspace', rule, words: '', custom: false }]);
									setDirty(true);
								}}
							>
								Add a limit
							</Button>
						</div>
					)}
				</Stack>
			</Paper>

			<Group justify="space-between">
				<Switch
					size="xs"
					label="Advanced: show conditions"
					checked={advanced}
					onChange={(e) => setAdvanced(e.currentTarget.checked)}
				/>
				{admin && (
					<Group>
						<Button
							variant="default"
							loading={reset.isPending}
							disabled={q.data.isDefault && !dirty}
							onClick={() => reset.mutate()}
						>
							Back to the defaults
						</Button>
						<Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>
							Save rules
						</Button>
					</Group>
				)}
			</Group>
			<Collapse expanded={advanced}>
				<Text size="xs" c="dimmed">
					Each rule runs as a condition on the field, the channel, who is asking and the operation (policies.yaml in the
					spec’s terms). Custom rules are written as conditions by developers or the CLI.
				</Text>
			</Collapse>
		</Stack>
	);
}

function CustomRow({
	words,
	when,
	advanced,
	admin,
	onRemove,
}: {
	words: string;
	when: string;
	advanced: boolean;
	admin: boolean;
	onRemove: () => void;
}) {
	return (
		<Group gap={6} align="flex-start" wrap="nowrap">
			<Badge size="sm" variant="light" color="grape">
				Custom
			</Badge>
			<Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
				<Text size="sm">{words}</Text>
				{advanced && <Code block>{when}</Code>}
			</Stack>
			{admin && (
				<ActionIcon variant="subtle" color="red" onClick={onRemove} aria-label="Remove rule">
					<IconTrash size={14} />
				</ActionIcon>
			)}
		</Group>
	);
}
