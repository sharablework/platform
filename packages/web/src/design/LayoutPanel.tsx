/**
 * Design mode: a record page or a form. Sections of fields, up to four on a line, arranged with plain moves; fields
 * taken off go to a "Not shown" tray. Record pages also hold related lists, discussions, and history. Selecting a field
 * opens its settings (FieldPanel): help text, required, and "show only when".
 */
import {
	ActionIcon,
	Badge,
	Button,
	Divider,
	Group,
	Loader,
	Menu,
	Paper,
	Select,
	Stack,
	Switch,
	Text,
	TextInput,
	Title,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import type { DetailViewDef, FormViewDef, GridLayout, ResolvedRecordType, Section } from '@sharablework/metadata';
import {
	IconArrowDown,
	IconArrowLeft,
	IconArrowRight,
	IconArrowsJoin,
	IconArrowsSplit,
	IconArrowUp,
	IconDots,
	IconEyeOff,
	IconMessageCircle,
	IconPlus,
	IconSettings,
	IconTrash,
} from '@tabler/icons-react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { NewFieldModal } from './FieldSettings.tsx';
import { move } from './ListPanel.tsx';
import { useDefinition } from './useDefinition.ts';

type LayoutDef = DetailViewDef | FormViewDef;
type FieldsSection = Extract<Section, { kind: 'fields' }>;
type Cell = GridLayout['rows'][number]['cells'][number];

const MAX_PER_LINE = 4;

/** Cells per line, with spans recomputed so each line fills the width. */
function toLayout(lines: Cell[][]): GridLayout {
	return {
		columns: 12,
		rows: lines
			.filter((l) => l.length)
			.map((cells) => ({ cells: cells.map((c) => ({ ...c, span: Math.floor(12 / cells.length) })) })),
	};
}

function lines(section: FieldsSection): Cell[][] {
	return section.layout.rows.map((r) => r.cells);
}

/** Every field a layout shows. */
function placed(sections: Section[]): Set<string> {
	const out = new Set<string>();
	for (const s of sections)
		if (s.kind === 'fields') for (const r of s.layout.rows) for (const c of r.cells) if (c.field) out.add(c.field);
	return out;
}

export function LayoutPanel({
	ws,
	app,
	kind,
	view,
	recordType,
}: {
	ws: string;
	app: string;
	kind: 'detail' | 'form';
	view?: string;
	recordType: string;
}) {
	const env = useRuntimeEnv();
	const { def, loading, save } = useDefinition<LayoutDef>(ws, app, 'view', view);
	const [newFieldOpen, newField] = useDisclosure();
	const rt = env.runtime.recordTypes[recordType];
	const what = kind === 'detail' ? 'Record page' : 'Form';
	if (!view)
		return (
			<Text c="dimmed" size="sm">
				This {what.toLowerCase()} uses the standard layout. Ask the assistant to give {rt?.pluralLabel ?? 'it'} a{' '}
				{kind === 'detail' ? 'record page' : 'form'} of its own, then arrange it here.
			</Text>
		);
	if (loading) return <Loader size="sm" />;
	if (!def || !rt) return <Text c="dimmed">This {what.toLowerCase()} can't be edited here.</Text>;

	const sections = def.sections;
	const setSections = (next: Section[]) => save({ sections: next } as Partial<LayoutDef>);
	const shown = placed(sections);
	// Calculated fields can't be filled in, so forms don't offer them.
	const tray = rt.fields.filter((f) => !shown.has(f.name) && !(kind === 'form' && f.computed));
	const label = (name: string) => rt.fields.find((f) => f.name === name)?.label ?? name;
	const updateFields = (i: number, ls: Cell[][], patch: Partial<FieldsSection> = {}) =>
		setSections(
			sections.map((s, j) => (j === i && s.kind === 'fields' ? { ...s, ...patch, layout: toLayout(ls) } : s)),
		);
	const firstFields = sections.findIndex((s) => s.kind === 'fields');

	const addToSection = (i: number, field: string) => {
		const s = sections[i];
		if (s?.kind !== 'fields') return;
		updateFields(i, [...lines(s), [{ field, span: 12 }]]);
	};

	const related = relatedOptions(env.runtime.recordTypes, rt).filter(
		(r) => !sections.some((s) => s.kind === 'related' && s.recordType === r.recordType && s.via === r.via),
	);
	const hasComments = sections.some((s) => s.kind === 'comments');

	return (
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					{what}
				</Text>
				<Title order={4}>{rt.pluralLabel}</Title>
			</div>
			{def.kind === 'form' && (
				<Button
					size="xs"
					variant="light"
					style={{ alignSelf: 'flex-start' }}
					onClick={() => env.design?.select({ kind: 'rules', recordType })}
				>
					Checks before saving
				</Button>
			)}
			{def.kind === 'form' && (
				<TextInput
					label="Save button"
					placeholder="Save"
					defaultValue={def.submitLabel ?? ''}
					key={def.submitLabel}
					onBlur={(e) => {
						const v = e.currentTarget.value.trim();
						if (v !== (def.submitLabel ?? '')) save({ submitLabel: v || null } as unknown as Partial<LayoutDef>);
					}}
				/>
			)}
			{def.kind === 'form' && (
				<FormBehaviour
					steps={Boolean(def.steps)}
					sections={sections.filter((x) => x.kind === 'fields').length}
					after={def.afterSubmit}
					onSteps={(on) => save({ steps: on || null } as unknown as Partial<LayoutDef>)}
					onAfter={(after) => save({ afterSubmit: after ?? null } as unknown as Partial<LayoutDef>)}
				/>
			)}

			{sections.map((s, i) => {
				if (kind === 'detail' && s.kind === 'comments')
					return (
						<Paper key={`comments-${i}`} withBorder p="xs">
							<Group gap="xs" wrap="nowrap">
								<IconMessageCircle size={16} style={{ flexShrink: 0, color: 'var(--mantine-color-dimmed)' }} />
								<TextInput
									size="xs"
									style={{ flex: 1 }}
									aria-label="Discussion section title"
									placeholder="Discussion"
									defaultValue={s.label ?? 'Discussion'}
									key={s.label ?? 'Discussion'}
									onKeyDown={(e) => {
										if (e.key === 'Enter') e.currentTarget.blur();
									}}
									onBlur={(e) => {
										const v = e.currentTarget.value.trim();
										const next = v || 'Discussion';
										if (e.currentTarget.value !== next) e.currentTarget.value = next;
										if (next !== (s.label ?? 'Discussion'))
											setSections(sections.map((x, j) => (j === i ? { ...x, label: next } : x)));
									}}
								/>
								<Group gap={0} wrap="nowrap">
									<ActionIcon
										variant="subtle"
										size="sm"
										onClick={() => setSections(move(sections, i, -1))}
										disabled={i === 0}
										aria-label="Move up"
									>
										<IconArrowUp size={14} />
									</ActionIcon>
									<ActionIcon
										variant="subtle"
										size="sm"
										onClick={() => setSections(move(sections, i, 1))}
										disabled={i === sections.length - 1}
										aria-label="Move down"
									>
										<IconArrowDown size={14} />
									</ActionIcon>
									<ActionIcon
										variant="subtle"
										color="gray"
										size="sm"
										onClick={() => setSections(sections.filter((_, j) => j !== i))}
										aria-label="Remove"
									>
										<IconTrash size={14} />
									</ActionIcon>
								</Group>
							</Group>
						</Paper>
					);
				if (s.kind !== 'fields')
					return (
						<Paper key={`${s.kind}-${i}`} withBorder p="xs">
							<Group justify="space-between">
								<Text size="sm">
									{s.kind === 'related'
										? `List: ${s.label}`
										: s.kind === 'history'
											? 'History'
											: s.kind === 'comments'
												? (s.label ?? 'Discussion')
												: 'Custom block'}
								</Text>
								<Group gap={0}>
									<ActionIcon
										variant="subtle"
										size="sm"
										onClick={() => setSections(move(sections, i, -1))}
										disabled={i === 0}
										aria-label="Move up"
									>
										<IconArrowUp size={14} />
									</ActionIcon>
									<ActionIcon
										variant="subtle"
										size="sm"
										onClick={() => setSections(move(sections, i, 1))}
										disabled={i === sections.length - 1}
										aria-label="Move down"
									>
										<IconArrowDown size={14} />
									</ActionIcon>
									<ActionIcon
										variant="subtle"
										color="gray"
										size="sm"
										onClick={() => setSections(sections.filter((_, j) => j !== i))}
										aria-label="Remove"
									>
										<IconTrash size={14} />
									</ActionIcon>
								</Group>
							</Group>
						</Paper>
					);
				const ls = lines(s);
				const moveCell = (li: number, ci: number, to: 'left' | 'right' | 'up' | 'down' | 'alone' | 'join' | 'hide') => {
					const next = ls.map((l) => [...l]);
					const [cell] = next[li].splice(ci, 1);
					if (to === 'hide') return updateFields(i, next);
					if (to === 'left' || to === 'right') {
						next[li].splice(to === 'left' ? Math.max(0, ci - 1) : ci + 1, 0, cell);
						return updateFields(i, next);
					}
					if (to === 'alone') {
						next.splice(li + 1, 0, [cell]);
						return updateFields(i, next);
					}
					if (to === 'join') {
						if (li === 0 || next[li - 1].length >= MAX_PER_LINE) return;
						next[li - 1].push(cell);
						return updateFields(i, next);
					}
					if (next[li].length === 0) {
						// It was alone on its line: swap lines with the one above or below.
						const t = to === 'up' ? li - 1 : li + 1;
						if (t < 0 || t >= next.length) return;
						next[li] = next[t];
						next[t] = [cell];
					} else next.splice(to === 'up' ? li : li + 1, 0, [cell]);
					return updateFields(i, next);
				};
				return (
					<Paper key={`fields-${i}`} withBorder p="xs">
						<Stack gap="xs">
							<Group gap="xs" wrap="nowrap">
								<TextInput
									size="xs"
									style={{ flex: 1 }}
									placeholder="Section title (optional)"
									defaultValue={s.label ?? ''}
									key={s.label}
									onBlur={(e) => {
										const v = e.currentTarget.value.trim();
										if (v !== (s.label ?? '')) updateFields(i, ls, { label: v || undefined });
									}}
								/>
								{kind === 'detail' && (
									<Switch
										size="xs"
										label="Folds"
										checked={Boolean(s.collapsible)}
										onChange={(e) => updateFields(i, ls, { collapsible: e.currentTarget.checked || undefined })}
									/>
								)}
								<ActionIcon
									variant="subtle"
									size="sm"
									onClick={() => setSections(move(sections, i, -1))}
									disabled={i === 0}
									aria-label="Move section up"
								>
									<IconArrowUp size={14} />
								</ActionIcon>
								<ActionIcon
									variant="subtle"
									size="sm"
									color="gray"
									disabled={sections.filter((x) => x.kind === 'fields').length === 1}
									onClick={() => setSections(sections.filter((_, j) => j !== i))}
									aria-label="Remove section"
								>
									<IconTrash size={14} />
								</ActionIcon>
							</Group>
							{ls.map((cells, li) => (
								<Group key={li} gap={4} wrap="nowrap" grow>
									{cells.map((c, ci) => (
										<Paper
											key={c.field ?? `block-${ci}`}
											withBorder
											px={6}
											py={2}
											bg="var(--mantine-color-default-hover)"
										>
											<Group gap={2} wrap="nowrap" justify="space-between">
												<Text
													size="xs"
													truncate
													style={{ cursor: c.field ? 'pointer' : undefined }}
													onClick={() => c.field && env.design?.select({ kind: 'field', recordType, field: c.field })}
												>
													{c.field ? label(c.field) : 'Block'}
												</Text>
												<Menu position="bottom-end" withinPortal>
													<Menu.Target>
														<ActionIcon variant="subtle" size="xs" color="gray" aria-label="Arrange">
															<IconDots size={12} />
														</ActionIcon>
													</Menu.Target>
													<Menu.Dropdown>
														{c.field && (
															<Menu.Item
																leftSection={<IconSettings size={14} />}
																onClick={() =>
																	env.design?.select({ kind: 'field', recordType, field: c.field as string })
																}
															>
																Field settings
															</Menu.Item>
														)}
														<Menu.Item
															leftSection={<IconArrowLeft size={14} />}
															disabled={ci === 0}
															onClick={() => moveCell(li, ci, 'left')}
														>
															Move left
														</Menu.Item>
														<Menu.Item
															leftSection={<IconArrowRight size={14} />}
															disabled={ci === cells.length - 1}
															onClick={() => moveCell(li, ci, 'right')}
														>
															Move right
														</Menu.Item>
														<Menu.Item leftSection={<IconArrowUp size={14} />} onClick={() => moveCell(li, ci, 'up')}>
															Move up
														</Menu.Item>
														<Menu.Item
															leftSection={<IconArrowDown size={14} />}
															onClick={() => moveCell(li, ci, 'down')}
														>
															Move down
														</Menu.Item>
														<Menu.Item
															leftSection={<IconArrowsJoin size={14} />}
															disabled={li === 0 || ls[li - 1].length >= MAX_PER_LINE}
															onClick={() => moveCell(li, ci, 'join')}
														>
															Put next to the line above
														</Menu.Item>
														<Menu.Item
															leftSection={<IconArrowsSplit size={14} />}
															disabled={cells.length === 1}
															onClick={() => moveCell(li, ci, 'alone')}
														>
															Give it its own line
														</Menu.Item>
														<Menu.Divider />
														<Menu.Item leftSection={<IconEyeOff size={14} />} onClick={() => moveCell(li, ci, 'hide')}>
															Don't show here
														</Menu.Item>
													</Menu.Dropdown>
												</Menu>
											</Group>
										</Paper>
									))}
								</Group>
							))}
							{tray.length > 0 && (
								<Select
									size="xs"
									placeholder="Add a field to this section"
									leftSection={<IconPlus size={14} />}
									value={null}
									data={tray.map((f) => ({ value: f.name, label: f.label }))}
									onChange={(v) => v && addToSection(i, v)}
								/>
							)}
						</Stack>
					</Paper>
				);
			})}

			<Group gap="xs">
				{firstFields >= 0 && (
					<Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={newField.open}>
						New field
					</Button>
				)}
				<Button
					size="xs"
					variant="subtle"
					leftSection={<IconPlus size={14} />}
					onClick={() =>
						setSections([...sections, { kind: 'fields', label: 'New section', layout: { columns: 12, rows: [] } }])
					}
				>
					Add a section
				</Button>
				{kind === 'detail' && !sections.some((s) => s.kind === 'history') && (
					<Button
						size="xs"
						variant="subtle"
						leftSection={<IconPlus size={14} />}
						onClick={() => setSections([...sections, { kind: 'history', label: 'History' }])}
					>
						Add history
					</Button>
				)}
				{kind === 'detail' && (
					<Button
						size="xs"
						variant="subtle"
						leftSection={<IconMessageCircle size={14} />}
						disabled={hasComments}
						onClick={() => setSections([...sections, { kind: 'comments', label: 'Discussion' }])}
					>
						Add Discussion / Comments
					</Button>
				)}
			</Group>
			{kind === 'detail' && related.length > 0 && (
				<Select
					size="xs"
					label="Show a list of related records"
					placeholder="Choose"
					value={null}
					data={related.map((r) => ({ value: `${r.recordType}:${r.via}`, label: r.label }))}
					onChange={(v) => {
						const r = related.find((x) => `${x.recordType}:${x.via}` === v);
						if (r)
							setSections([...sections, { kind: 'related', label: r.title, recordType: r.recordType, via: r.via }]);
					}}
				/>
			)}

			{tray.length > 0 && (
				<>
					<Divider />
					<Stack gap={4}>
						<Text size="sm" fw={500}>
							Not shown here
						</Text>
						<Group gap={4}>
							{tray.map((f) => (
								<Badge
									key={f.name}
									variant="outline"
									tt="none"
									style={{ cursor: 'pointer' }}
									onClick={() => firstFields >= 0 && addToSection(firstFields, f.name)}
								>
									+ {f.label}
								</Badge>
							))}
						</Group>
						<Text size="xs" c="dimmed">
							Click one to add it to the first section. Nothing is deleted: the data stays.
						</Text>
					</Stack>
				</>
			)}
			<NewFieldModal
				ws={ws}
				app={app}
				recordType={recordType}
				opened={newFieldOpen}
				onClose={newField.close}
				onCreated={(name) => firstFields >= 0 && addToSection(firstFields, name)}
			/>
		</Stack>
	);
}

/** Data types that link to this one, as lists a record page can show. */
function relatedOptions(all: Record<string, ResolvedRecordType>, rt: ResolvedRecordType) {
	const out: { recordType: string; via: string; label: string; title: string }[] = [];
	for (const other of Object.values(all))
		for (const f of other.fields)
			if (f.reference?.targets.includes(rt.table.name))
				out.push({
					recordType: other.name,
					via: f.name,
					label: `${other.pluralLabel} (by ${f.label})`,
					title: other.pluralLabel,
				});
	return out;
}

/** A form's steps and what happens after saving. */
function FormBehaviour({
	steps,
	sections,
	after,
	onSteps,
	onAfter,
}: {
	steps: boolean;
	sections: number;
	after: FormViewDef['afterSubmit'];
	onSteps: (on: boolean) => void;
	onAfter: (a: FormViewDef['afterSubmit'] | undefined) => void;
}) {
	return (
		<Stack gap="xs">
			<Switch
				label="One section at a time"
				description={
					sections > 1
						? 'People fill in each section, then press Next. Section titles name the steps.'
						: 'Add a second section to split the form into steps.'
				}
				checked={steps}
				disabled={sections < 2 && !steps}
				onChange={(e) => onSteps(e.currentTarget.checked)}
			/>
			<Select
				label="After saving, go to"
				allowDeselect={false}
				data={[
					{ value: 'record', label: 'The record they saved' },
					{ value: 'list', label: 'The list' },
					{ value: 'another', label: 'A new blank form (adding several)' },
				]}
				value={after?.go ?? 'record'}
				onChange={(go) => {
					if (!go) return;
					if (go === 'record' && !after?.message) return onAfter(undefined);
					onAfter({ ...(after ?? {}), go: go as 'record' });
				}}
			/>
			<TextInput
				label="Message after saving"
				placeholder="Saved …"
				defaultValue={after?.message ?? ''}
				key={after?.message}
				onBlur={(e) => {
					const message = e.currentTarget.value.trim();
					if (message === (after?.message ?? '')) return;
					const go = after?.go ?? 'record';
					if (!message && go === 'record') return onAfter(undefined);
					onAfter({ go, ...(message ? { message } : {}) });
				}}
			/>
		</Stack>
	);
}
