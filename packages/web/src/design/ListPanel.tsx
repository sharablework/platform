/** Design mode: one list. Its name, how it shows (table, cards, board, calendar), columns, order, filter and quick filters. */
import {
	ActionIcon,
	Button,
	Checkbox,
	Divider,
	Group,
	Loader,
	MultiSelect,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	Text,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import type { ListMode, ListViewDef, ResolvedRecordType, SortSpec } from '@sharablework/metadata';
import { IconArrowDown, IconArrowUp, IconPlus, IconX } from '@tabler/icons-react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { MODE_LABELS } from '../words.ts';
import { ConditionBuilder } from './ConditionBuilder.tsx';
import { updateBoardGroupField } from './capabilities.ts';
import { NewFieldModal } from './FieldSettings.tsx';
import { ListExtras } from './ListExtras.tsx';
import { useDefinition } from './useDefinition.ts';

const MODES: ListMode[] = ['table', 'cards', 'board', 'calendar', 'feed'];

export function move<T>(list: T[], i: number, by: number): T[] {
	const j = i + by;
	if (j < 0 || j >= list.length) return list;
	const next = [...list];
	[next[i], next[j]] = [next[j], next[i]];
	return next;
}

export function ListPanel({ ws, app, view }: { ws: string; app: string; view: string }) {
	const env = useRuntimeEnv();
	const { def, loading, save } = useDefinition<ListViewDef>(ws, app, 'view', view);
	const [newFieldOpen, newField] = useDisclosure();
	const rt: ResolvedRecordType | undefined = def ? env.runtime.recordTypes[def.recordType] : undefined;
	if (loading) return <Loader size="sm" />;
	if (!def || !rt) return <Text c="dimmed">This list can't be edited here.</Text>;

	const fields = rt.fields;
	const label = (name: string) => fields.find((f) => f.name === name)?.label ?? name;
	const columns = def.columns;
	const hidden = fields.filter((f) => !columns.some((c) => c.field === f.name));
	const groupable = fields.filter((f) => f.type === 'select');
	const dated = fields.filter((f) => f.type === 'date' || f.type === 'datetime');
	const quickable = fields.filter((f) => f.type === 'select' || f.type === 'boolean');
	const sort = def.sort ?? [];

	const setModes = (modes: ListMode[]) => {
		if (!modes.length) return;
		const next: Partial<ListViewDef> = {
			modes,
			defaultMode: modes.includes(def.defaultMode) ? def.defaultMode : modes[0],
		};
		if (modes.includes('board') && !def.board && groupable[0]) next.board = { groupField: groupable[0].name };
		if (modes.includes('calendar') && !def.calendar && dated[0]) next.calendar = { startField: dated[0].name };
		if (modes.includes('feed') && !def.feed && dated[0]) next.feed = { dateField: dated[0].name };
		save(next);
	};

	return (
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					List
				</Text>
				<Title order={4}>{def.label}</Title>
			</div>
			<TextInput
				label="Name"
				defaultValue={def.label}
				key={def.label}
				onBlur={(e) =>
					e.currentTarget.value.trim() &&
					e.currentTarget.value !== def.label &&
					save({ label: e.currentTarget.value.trim() })
				}
			/>

			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Show as
				</Text>
				<Group gap="xs">
					{MODES.map((m) => {
						const unavailable =
							(m === 'board' && !groupable.length) || ((m === 'calendar' || m === 'feed') && !dated.length);
						return (
							<Tooltip
								key={m}
								label={m === 'board' ? 'Needs a choice field' : 'Needs a date field'}
								disabled={!unavailable}
							>
								<Checkbox
									label={MODE_LABELS[m]}
									checked={def.modes.includes(m)}
									disabled={unavailable}
									onChange={(e) =>
										setModes(e.currentTarget.checked ? [...def.modes, m] : def.modes.filter((x) => x !== m))
									}
								/>
							</Tooltip>
						);
					})}
				</Group>
				{def.modes.length > 1 && (
					<Select
						size="xs"
						label="Opens as"
						allowDeselect={false}
						value={def.defaultMode}
						data={def.modes.map((m) => ({ value: m, label: MODE_LABELS[m] }))}
						onChange={(m) => m && save({ defaultMode: m as ListMode })}
					/>
				)}
				{def.modes.includes('board') && (
					<Select
						size="xs"
						label="Board columns come from"
						allowDeselect={false}
						value={def.board?.groupField ?? null}
						data={groupable.map((f) => ({ value: f.name, label: f.label }))}
						onChange={(v) => v && save({ board: updateBoardGroupField(def.board, v) })}
					/>
				)}
				{def.modes.includes('calendar') && (
					<Select
						size="xs"
						label="Calendar date"
						allowDeselect={false}
						value={def.calendar?.startField ?? null}
						data={dated.map((f) => ({ value: f.name, label: f.label }))}
						onChange={(v) => v && save({ calendar: { ...def.calendar, startField: v } })}
					/>
				)}
				{def.modes.includes('feed') && (
					<Select
						size="xs"
						label="Timeline date"
						allowDeselect={false}
						value={def.feed?.dateField ?? null}
						data={dated.map((f) => ({ value: f.name, label: f.label }))}
						onChange={(v) => v && save({ feed: { ...def.feed, dateField: v } })}
					/>
				)}
			</Stack>

			<Divider />
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Columns
				</Text>
				<Paper withBorder>
					{columns.map((c, i) => (
						<Group key={c.field} justify="space-between" px="xs" py={4} wrap="nowrap">
							<Text size="sm" truncate>
								{label(c.field)}
							</Text>
							<Group gap={0} wrap="nowrap">
								<ActionIcon
									variant="subtle"
									size="sm"
									onClick={() => save({ columns: move(columns, i, -1) })}
									disabled={i === 0}
									aria-label="Move up"
								>
									<IconArrowUp size={14} />
								</ActionIcon>
								<ActionIcon
									variant="subtle"
									size="sm"
									onClick={() => save({ columns: move(columns, i, 1) })}
									disabled={i === columns.length - 1}
									aria-label="Move down"
								>
									<IconArrowDown size={14} />
								</ActionIcon>
								<ActionIcon
									variant="subtle"
									size="sm"
									color="gray"
									onClick={() => columns.length > 1 && save({ columns: columns.filter((x) => x.field !== c.field) })}
									disabled={columns.length === 1}
									aria-label="Hide column"
								>
									<IconX size={14} />
								</ActionIcon>
							</Group>
						</Group>
					))}
				</Paper>
				<Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={newField.open}>
					New field
				</Button>
				{hidden.length > 0 && (
					<Select
						size="xs"
						placeholder="Show another column"
						leftSection={<IconPlus size={14} />}
						value={null}
						data={hidden.map((f) => ({ value: f.name, label: f.label }))}
						onChange={(v) => v && save({ columns: [...columns, { field: v }] })}
					/>
				)}
			</Stack>

			<Divider />
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Order
				</Text>
				{sort.map((s, i) => (
					<Group key={s.field} gap="xs" wrap="nowrap">
						<Text size="sm" w={20} c="dimmed">
							{i === 0 ? 'By' : 'then'}
						</Text>
						<Select
							size="xs"
							style={{ flex: 1 }}
							allowDeselect={false}
							value={s.field}
							data={fields.filter((f) => f.capabilities.sort).map((f) => ({ value: f.name, label: f.label }))}
							onChange={(v) => v && save({ sort: sort.map((x, j) => (j === i ? { ...x, field: v } : x)) })}
						/>
						<SegmentedControl
							size="xs"
							value={s.direction}
							data={[
								{ value: 'asc', label: '↑' },
								{ value: 'desc', label: '↓' },
							]}
							onChange={(d) =>
								save({ sort: sort.map((x, j) => (j === i ? { ...x, direction: d as SortSpec['direction'] } : x)) })
							}
						/>
						<ActionIcon
							variant="subtle"
							color="gray"
							size="sm"
							onClick={() => save({ sort: sort.filter((_, j) => j !== i) })}
							aria-label="Remove"
						>
							<IconX size={14} />
						</ActionIcon>
					</Group>
				))}
				{sort.length === 0 && (
					<Text size="xs" c="dimmed">
						Newest first.
					</Text>
				)}
				<Group>
					<Button
						size="xs"
						variant="subtle"
						leftSection={<IconPlus size={14} />}
						onClick={() => {
							const f = fields.find((x) => x.capabilities.sort && !sort.some((s) => s.field === x.name));
							if (f) save({ sort: [...sort, { field: f.name, direction: 'asc' }] });
						}}
					>
						Add an order
					</Button>
				</Group>
			</Stack>

			<Divider />
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Which records
				</Text>
				<ConditionBuilder
					fields={fields.filter((f) => f.capabilities.filter.length > 0)}
					value={def.filter}
					allowCurrentUser
					emptyText="Every record."
					addLabel="Only records where…"
					onChange={(filter) => save({ filter: filter ?? null } as unknown as Partial<ListViewDef>)}
				/>
			</Stack>

			<NewFieldModal
				ws={ws}
				app={app}
				recordType={rt.name}
				opened={newFieldOpen}
				onClose={newField.close}
				onCreated={(name) => save({ columns: [...columns, { field: name }] })}
			/>
			{quickable.length > 0 && (
				<>
					<Divider />
					<MultiSelect
						label="Quick filters"
						description="Buttons people can use to narrow the list themselves."
						data={quickable.map((f) => ({ value: f.name, label: f.label }))}
						value={(def.userFilters ?? []).filter((n) => quickable.some((f) => f.name === n))}
						onChange={(userFilters) => save({ userFilters })}
					/>
				</>
			)}
			<ListExtras def={def} rt={rt} save={save} />
		</Stack>
	);
}
