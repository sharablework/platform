/**
 * Design mode, more for one list: ready-made views (tabs), colour rules and totals. Each saves straight to the list's
 * definition in the app's unpublished version.
 */
import {
	ActionIcon,
	Button,
	ColorSwatch,
	Divider,
	Group,
	Paper,
	Select,
	Stack,
	Text,
	TextInput,
	Tooltip,
} from '@mantine/core';
import {
	type Filter,
	isNumeric,
	type ListViewDef,
	type ResolvedRecordType,
	type TotalFn,
} from '@sharablework/metadata';
import { IconArrowDown, IconArrowUp, IconPlus, IconTrash } from '@tabler/icons-react';
import { TOTAL_WORDS } from '../words.ts';
import { APP_COLORS, swatch } from './AppPanels.tsx';
import { ConditionBuilder } from './ConditionBuilder.tsx';
import { move } from './ListPanel.tsx';

type Save = (patch: Partial<ListViewDef>) => void;

/** Clear a list setting when it's empty: `null` removes the key. */
const orNull = <T,>(list: T[]) => (list.length ? list : null) as unknown as T[];

export function ListExtras({ def, rt, save }: { def: ListViewDef; rt: ResolvedRecordType; save: Save }) {
	return (
		<>
			<Divider />
			<TabsEditor def={def} rt={rt} save={save} />
			<Divider />
			<HighlightsEditor def={def} rt={rt} save={save} />
			<Divider />
			<TotalsEditor def={def} rt={rt} save={save} />
		</>
	);
}

function TabsEditor({ def, rt, save }: { def: ListViewDef; rt: ResolvedRecordType; save: Save }) {
	const tabs = def.tabs ?? [];
	const set = (next: NonNullable<ListViewDef['tabs']>) => save({ tabs: orNull(next) });
	const sortable = rt.fields.filter((f) => f.capabilities.sort && !f.volatile);
	return (
		<Stack gap="xs">
			<div>
				<Text size="sm" fw={500}>
					Ready-made views
				</Text>
				<Text size="xs" c="dimmed">
					Tabs above the list, like "My deals" or "Closing soon". "All" always comes first.
				</Text>
			</div>
			{tabs.map((t, i) => (
				<Paper key={`${i}-${t.label}`} withBorder p="xs">
					<Stack gap={6}>
						<Group gap={4} wrap="nowrap">
							<TextInput
								size="xs"
								style={{ flex: 1 }}
								aria-label="Tab name"
								defaultValue={t.label}
								onBlur={(e) => {
									const label = e.currentTarget.value.trim();
									if (label && label !== t.label) set(tabs.map((x, j) => (j === i ? { ...x, label } : x)));
								}}
							/>
							<ActionIcon variant="subtle" size="sm" onClick={() => set(move(tabs, i, -1))} aria-label="Move left">
								<IconArrowUp size={14} />
							</ActionIcon>
							<ActionIcon variant="subtle" size="sm" onClick={() => set(move(tabs, i, 1))} aria-label="Move right">
								<IconArrowDown size={14} />
							</ActionIcon>
							<ActionIcon
								variant="subtle"
								color="red"
								size="sm"
								onClick={() => set(tabs.filter((_, j) => j !== i))}
								aria-label="Remove tab"
							>
								<IconTrash size={14} />
							</ActionIcon>
						</Group>
						<ConditionBuilder
							fields={rt.fields}
							value={t.filter}
							allowCurrentUser
							emptyText="Shows everything in the list."
							addLabel="Only records where…"
							onChange={(filter?: Filter) =>
								set(
									tabs.map((x, j) => {
										if (j !== i) return x;
										const next = { ...x, filter };
										if (!filter) delete next.filter;
										return next;
									}),
								)
							}
						/>
						<Select
							size="xs"
							label="In order of"
							placeholder="The list's usual order"
							clearable
							data={sortable.flatMap((f) => [
								{ value: `${f.name}:asc`, label: `${f.label}, lowest first` },
								{ value: `${f.name}:desc`, label: `${f.label}, highest first` },
							])}
							value={t.sort?.[0] ? `${t.sort[0].field}:${t.sort[0].direction}` : null}
							onChange={(v) =>
								set(
									tabs.map((x, j) => {
										if (j !== i) return x;
										const next = { ...x };
										if (v) {
											const [field, direction] = v.split(':') as [string, 'asc' | 'desc'];
											next.sort = [{ field, direction }];
										} else delete next.sort;
										return next;
									}),
								)
							}
						/>
					</Stack>
				</Paper>
			))}
			<Button
				size="xs"
				variant="light"
				leftSection={<IconPlus size={14} />}
				style={{ alignSelf: 'flex-start' }}
				onClick={() => set([...tabs, { label: `View ${tabs.length + 1}` }])}
			>
				Add a view
			</Button>
		</Stack>
	);
}

function HighlightsEditor({ def, rt, save }: { def: ListViewDef; rt: ResolvedRecordType; save: Save }) {
	const rules = def.highlights ?? [];
	const set = (next: NonNullable<ListViewDef['highlights']>) => save({ highlights: orNull(next) });
	const first = rt.fields.find((f) => f.type === 'select') ?? rt.fields[0];
	return (
		<Stack gap="xs">
			<div>
				<Text size="sm" fw={500}>
					Colour rows
				</Text>
				<Text size="xs" c="dimmed">
					Colour records that need attention. The first rule a record matches wins.
				</Text>
			</div>
			{rules.map((h, i) => (
				<Paper
					key={`${i}-${h.color}`}
					withBorder
					p="xs"
					style={{ borderLeft: `4px solid var(--mantine-color-${h.color}-6)` }}
				>
					<Stack gap={6}>
						<Group justify="space-between" wrap="nowrap">
							<Group gap={4}>
								{APP_COLORS.filter((c) => c !== 'slate').map((c) => (
									<Tooltip key={c} label={c}>
										<ColorSwatch
											component="button"
											color={swatch(c)}
											size={16}
											onClick={() => set(rules.map((x, j) => (j === i ? { ...x, color: c } : x)))}
											style={{
												cursor: 'pointer',
												outline: c === h.color ? '2px solid var(--mantine-color-text)' : undefined,
											}}
											aria-label={`Colour ${c}`}
										/>
									</Tooltip>
								))}
							</Group>
							<ActionIcon
								variant="subtle"
								color="red"
								size="sm"
								onClick={() => set(rules.filter((_, j) => j !== i))}
								aria-label="Remove colour rule"
							>
								<IconTrash size={14} />
							</ActionIcon>
						</Group>
						<ConditionBuilder
							fields={rt.fields}
							value={h.when}
							allowCurrentUser
							addLabel="Add a condition"
							onChange={(when?: Filter) => when && set(rules.map((x, j) => (j === i ? { ...x, when } : x)))}
						/>
					</Stack>
				</Paper>
			))}
			{first && (
				<Button
					size="xs"
					variant="light"
					leftSection={<IconPlus size={14} />}
					style={{ alignSelf: 'flex-start' }}
					onClick={() =>
						set([
							...rules,
							{
								color: ['red', 'orange', 'green', 'blue'][rules.length % 4],
								when:
									first.type === 'select' && first.options?.[0]
										? { field: first.name, op: 'eq', value: first.options[0].value }
										: { field: first.name, op: 'isEmpty' },
							},
						])
					}
				>
					Add a colour rule
				</Button>
			)}
		</Stack>
	);
}

function TotalsEditor({ def, rt, save }: { def: ListViewDef; rt: ResolvedRecordType; save: Save }) {
	const totals = def.totals ?? [];
	const numeric = rt.fields.filter((f) => isNumeric(f.type) && !f.volatile);
	const set = (next: NonNullable<ListViewDef['totals']>) => save({ totals: orNull(next) });
	if (!numeric.length) return null;
	const label = (n: string) => numeric.find((f) => f.name === n)?.label ?? n;
	return (
		<Stack gap="xs">
			<div>
				<Text size="sm" fw={500}>
					Totals
				</Text>
				<Text size="xs" c="dimmed">
					Shown under the table, over every record in the list, not just the page.
				</Text>
			</div>
			{totals.map((t, i) => (
				<Group key={`${t.fn}-${t.field}`} gap={4} wrap="nowrap">
					<Select
						size="xs"
						w={110}
						allowDeselect={false}
						data={Object.entries(TOTAL_WORDS).map(([value, l]) => ({ value, label: l }))}
						value={t.fn}
						onChange={(fn) => fn && set(totals.map((x, j) => (j === i ? { ...x, fn: fn as TotalFn } : x)))}
						aria-label="Kind of total"
					/>
					<Text size="xs">of</Text>
					<Select
						size="xs"
						style={{ flex: 1 }}
						allowDeselect={false}
						data={numeric.map((f) => ({ value: f.name, label: f.label }))}
						value={t.field}
						onChange={(field) => field && set(totals.map((x, j) => (j === i ? { ...x, field } : x)))}
						aria-label={`Field for ${TOTAL_WORDS[t.fn]} of ${label(t.field)}`}
					/>
					<ActionIcon
						variant="subtle"
						color="red"
						size="sm"
						onClick={() => set(totals.filter((_, j) => j !== i))}
						aria-label="Remove total"
					>
						<IconTrash size={14} />
					</ActionIcon>
				</Group>
			))}
			<Button
				size="xs"
				variant="light"
				leftSection={<IconPlus size={14} />}
				style={{ alignSelf: 'flex-start' }}
				onClick={() => set([...totals, { fn: 'sum', field: numeric[0].name }])}
			>
				Add a total
			</Button>
		</Stack>
	);
}
