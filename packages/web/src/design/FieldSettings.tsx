/**
 * The field itself, as its table defines it for every app: description, choices (with colours), number format,
 * text length, unique values. Also the "New field" dialog, used from lists and record pages in design mode.
 */
import {
	ActionIcon,
	Button,
	Checkbox,
	ColorSwatch,
	Group,
	Loader,
	Menu,
	Modal,
	NumberInput,
	SegmentedControl,
	Select,
	SimpleGrid,
	Stack,
	Switch,
	Text,
	Textarea,
	TextInput,
	UnstyledButton,
} from '@mantine/core';
import {
	type Classification,
	describeTemplate,
	type FieldConstraints,
	type FieldDef,
	type FieldType,
	type FormulaTemplate,
	type SelectOption,
	type TableDef,
} from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { IconArrowDown, IconArrowUp, IconPlus, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { FIELD_TYPE_LABELS } from '../words.ts';
import { APP_COLORS, swatch } from './AppPanels.tsx';
import { CalculatedEditor } from './CalculatedField.tsx';
import { move } from './ListPanel.tsx';
import { problemText, useDefinition, useRefreshDraft } from './useDefinition.ts';

/** Choices with a colour each, renamed in place, reordered, added and removed. */
export function ChoicesEditor({
	options,
	onChange,
}: {
	options: SelectOption[];
	onChange: (o: SelectOption[]) => void;
}) {
	const [adding, setAdding] = useState('');
	const add = () => {
		const label = adding.trim();
		if (!label || options.some((o) => o.label.toLowerCase() === label.toLowerCase())) return;
		onChange([...options, { value: label, label, color: APP_COLORS[options.length % APP_COLORS.length] }]);
		setAdding('');
	};
	return (
		<Stack gap={4}>
			{options.map((o, i) => (
				<Group key={o.value} gap={6} wrap="nowrap">
					<Menu position="bottom-start" withinPortal>
						<Menu.Target>
							<UnstyledButton aria-label={`Colour of ${o.label}`}>
								<ColorSwatch color={`var(--mantine-color-${o.color ?? 'gray'}-filled)`} size={18} />
							</UnstyledButton>
						</Menu.Target>
						<Menu.Dropdown>
							<SimpleGrid cols={7} spacing={4} p={4}>
								{APP_COLORS.map((c) => (
									<UnstyledButton
										key={c}
										aria-label={c}
										onClick={() => onChange(options.map((x, j) => (j === i ? { ...x, color: c } : x)))}
									>
										<ColorSwatch color={swatch(c)} size={20} />
									</UnstyledButton>
								))}
							</SimpleGrid>
						</Menu.Dropdown>
					</Menu>
					<TextInput
						size="xs"
						style={{ flex: 1 }}
						defaultValue={o.label}
						key={o.label}
						onBlur={(e) => {
							const v = e.currentTarget.value.trim();
							if (v && v !== o.label) onChange(options.map((x, j) => (j === i ? { ...x, label: v } : x)));
						}}
					/>
					<ActionIcon
						variant="subtle"
						size="sm"
						disabled={i === 0}
						onClick={() => onChange(move(options, i, -1))}
						aria-label="Move up"
					>
						<IconArrowUp size={14} />
					</ActionIcon>
					<ActionIcon
						variant="subtle"
						size="sm"
						disabled={i === options.length - 1}
						onClick={() => onChange(move(options, i, 1))}
						aria-label="Move down"
					>
						<IconArrowDown size={14} />
					</ActionIcon>
					<ActionIcon
						variant="subtle"
						size="sm"
						color="gray"
						disabled={options.length === 1}
						onClick={() => onChange(options.filter((_, j) => j !== i))}
						aria-label="Remove choice"
					>
						<IconX size={14} />
					</ActionIcon>
				</Group>
			))}
			<Group gap={6} wrap="nowrap">
				<TextInput
					size="xs"
					style={{ flex: 1 }}
					placeholder="Add a choice"
					value={adding}
					onChange={(e) => setAdding(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key !== 'Enter') return;
						e.preventDefault();
						add();
					}}
				/>
				<Button size="xs" variant="light" onClick={add} disabled={!adding.trim()}>
					Add
				</Button>
			</Group>
		</Stack>
	);
}

/** Settings of the field in its table: every app that uses the table sees them. */
export function TableFieldSettings({
	ws,
	app,
	table,
	field,
}: {
	ws: string;
	app: string;
	table: string;
	field: string;
}) {
	const { def, loading, save } = useDefinition<TableDef>(ws, app, 'table', table);
	if (loading) return <Loader size="sm" />;
	const f = def?.fields.find((x) => x.name === field);
	if (!def || !f) return null;
	const set = (patch: Partial<FieldDef>) =>
		save({ fields: def.fields.map((x) => (x.name === field ? { ...x, ...patch } : x)) });
	const setConstraint = (patch: Partial<FieldConstraints>) => {
		const next = { ...f.constraints, ...patch };
		for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as Record<string, unknown>)[k];
		set({ constraints: next });
	};
	const numeric = f.type === 'number' || f.type === 'currency' || f.type === 'percent';
	if (f.formula) return <CalculationSummary ws={ws} app={app} table={def} field={f} />;
	const computed = Boolean(f.lookup || f.rollup);
	const texty = f.type === 'text' || f.type === 'longText';
	return (
		<Stack gap="sm">
			<Text size="xs" c="dimmed">
				Type: {FIELD_TYPE_LABELS[f.type] ?? f.type}
				{f.lookup ? ' (lookup)' : f.rollup ? ' (rollup)' : ''}. These apply to the {def.pluralLabel} table, in every app
				that uses it.
			</Text>
			<Textarea
				label="Description"
				description="What it holds. AI assistants read it too."
				autosize
				minRows={1}
				defaultValue={f.description ?? ''}
				key={`d-${f.description}`}
				onBlur={(e) => {
					const v = e.currentTarget.value.trim();
					if (v !== (f.description ?? '')) set({ description: v || undefined });
				}}
			/>
			{!computed && (f.type === 'select' || f.type === 'multiSelect') && (
				<Stack gap={4}>
					<Text size="sm" fw={500}>
						Choices
					</Text>
					<ChoicesEditor options={f.options ?? []} onChange={(options) => set({ options })} />
					<Text size="xs" c="dimmed">
						Removing a choice leaves records that have it as they are.
					</Text>
				</Stack>
			)}
			{numeric && !computed && (
				<Group grow>
					<NumberInput
						size="xs"
						label="Decimal places"
						min={0}
						max={10}
						value={f.constraints?.scale ?? ''}
						onChange={(n) => setConstraint({ scale: typeof n === 'number' ? n : undefined })}
					/>
					<NumberInput
						size="xs"
						label="Lowest"
						value={f.constraints?.min ?? ''}
						onChange={(n) => setConstraint({ min: typeof n === 'number' ? n : undefined })}
					/>
					<NumberInput
						size="xs"
						label="Highest"
						value={f.constraints?.max ?? ''}
						onChange={(n) => setConstraint({ max: typeof n === 'number' ? n : undefined })}
					/>
				</Group>
			)}
			{!computed && f.type === 'currency' && (
				<Select
					size="xs"
					label="Currency"
					allowDeselect={false}
					value={f.constraints?.currencyCode ?? 'USD'}
					data={['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'CHF', 'INR', 'SGD', 'NZD']}
					onChange={(c) => c && setConstraint({ currencyCode: c })}
				/>
			)}
			{texty && !computed && (
				<NumberInput
					size="xs"
					label="Longest allowed (characters)"
					min={1}
					value={f.constraints?.maxLength ?? ''}
					onChange={(n) => setConstraint({ maxLength: typeof n === 'number' && n > 0 ? n : undefined })}
				/>
			)}
			{!computed && f.type !== 'boolean' && f.type !== 'multiSelect' && f.type !== 'file' && (
				<Switch
					label="No two records the same"
					description="Each record must have a different value here."
					checked={Boolean(f.unique)}
					onChange={(e) => set({ unique: e.currentTarget.checked || undefined })}
				/>
			)}
			<SensitiveData classification={f.classification} onChange={(classification) => set({ classification })} />
		</Stack>
	);
}

/** Sensitive data choices (§2.1 "Personal, Financial, Health, Restricted"), each a classification (§12.1). */
const SENSITIVITY: { value: string; label: string; level: Classification['level']; labels: string[] }[] = [
	{ value: 'none', label: 'Not sensitive', level: 'internal', labels: [] },
	{ value: 'personal', label: 'Personal', level: 'confidential', labels: ['pii'] },
	{ value: 'financial', label: 'Financial', level: 'confidential', labels: ['financial'] },
	{ value: 'health', label: 'Health', level: 'restricted', labels: ['phi'] },
	{ value: 'restricted', label: 'Restricted (secrets, ID numbers, card numbers)', level: 'restricted', labels: [] },
];

export function sensitivityOf(c: Classification | undefined): string {
	if (!c) return 'none';
	if (c.labels.includes('phi')) return 'health';
	if (c.level === 'restricted') return 'restricted';
	if (c.labels.includes('pii')) return 'personal';
	if (c.level === 'confidential' || (c.labels.includes('financial') && c.level !== 'internal')) return 'financial';
	return 'none';
}

function SensitiveData({
	classification,
	onChange,
}: {
	classification: Classification | undefined;
	onChange: (c: Classification) => void;
}) {
	const value = sensitivityOf(classification);
	const suggested = classification?.source === 'suggested' && value !== 'none';
	const choose = (v: string) => {
		const s = SENSITIVITY.find((x) => x.value === v);
		if (!s) return;
		// Restricted keeps the kind of data it is (personal, card, secret) as well.
		const labels = v === 'restricted' ? (classification?.labels ?? []) : s.labels;
		onChange({ level: s.level, labels, source: 'confirmed' });
	};
	return (
		<Stack gap={4}>
			<Group gap={6} align="flex-end">
				<Select
					size="xs"
					label="Sensitive data"
					style={{ flex: 1 }}
					allowDeselect={false}
					value={value}
					data={SENSITIVITY.map((s) => ({ value: s.value, label: s.label }))}
					onChange={(v) => v && choose(v)}
				/>
				{suggested && (
					<Button size="xs" variant="light" onClick={() => choose(value)}>
						Confirm
					</Button>
				)}
			</Group>
			<Text size="xs" c="dimmed">
				{suggested
					? 'Suggested by Sharable from the column. Confirm it, or choose another.'
					: value === 'none'
						? 'Anyone who can open an app that shows it sees it.'
						: value === 'personal'
							? 'Partly hidden from guests. Apps that show it stay within the workspace.'
							: value === 'financial'
								? 'Apps that show it stay within the workspace, and each read is recorded.'
								: 'Never sent to AI. Apps that show it are only shared with specific people, and each read is recorded.'}
			</Text>
		</Stack>
	);
}

const NEW_TYPES: FieldType[] = [
	'text',
	'longText',
	'number',
	'currency',
	'percent',
	'date',
	'datetime',
	'boolean',
	'select',
	'multiSelect',
	'email',
	'phone',
	'url',
	'reference',
];

/**
 * Add a field to a data type's table and to the data type, then hand its name back (to place it on a layout or a
 * list). The field belongs to the table, so every app using it can show it.
 */
export function NewFieldModal({
	ws,
	app,
	recordType,
	opened,
	onClose,
	onCreated,
}: {
	ws: string;
	app: string;
	recordType: string;
	opened: boolean;
	onClose: () => void;
	onCreated: (field: string) => void;
}) {
	const env = useRuntimeEnv();
	const refresh = useRefreshDraft(ws, app);
	const rt = env.runtime.recordTypes[recordType];
	const [label, setLabel] = useState('');
	const [type, setType] = useState('text');
	const [options, setOptions] = useState<SelectOption[]>([]);
	const [target, setTarget] = useState<string | null>(null);
	const [many, setMany] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const [calculated, setCalculated] = useState(false);
	const tables = [
		...new Map(Object.values(env.runtime.recordTypes).map((r) => [r.table.name, r.pluralLabel])).entries(),
	];
	const choice = type === 'select' || type === 'multiSelect';
	const valid = label.trim() && (!choice || options.length) && (type !== 'reference' || target);
	const reset = () => {
		setLabel('');
		setType('text');
		setOptions([]);
		setTarget(null);
		setMany(false);
		setError(undefined);
	};
	const create = async () => {
		if (!rt) return;
		setBusy(true);
		setError(undefined);
		try {
			const base = `/api/admin/v1/w/${ws}`;
			const table = await api.get<{ definition: TableDef; revision: number }>(`${base}/tables/${rt.table.name}`);
			const before = new Set(table.definition.fields.map((f) => f.name));
			const added = await api.put<{ definition: TableDef }>(
				`${base}/tables/${rt.table.name}`,
				{
					fields: [
						...table.definition.fields,
						{
							label: label.trim(),
							type,
							...(choice ? { options } : {}),
							...(type === 'reference' ? { reference: { targets: [target], cardinality: many ? 'many' : 'one' } } : {}),
						},
					],
				},
				{ headers: { 'if-match': `"${table.revision}"` } },
			);
			const made = added.definition.fields.find((f) => !before.has(f.name));
			if (!made) throw new Error('The field was not added.');
			const rtDef = await api.get<{ definition: { fields: { field: string }[] }; revision: number }>(
				`${base}/record-types/${recordType}`,
			);
			if (!rtDef.definition.fields.some((f) => f.field === made.name))
				await api.put(
					`${base}/record-types/${recordType}`,
					{ fields: [...rtDef.definition.fields, { field: made.name, visible: true }] },
					{ headers: { 'if-match': `"${rtDef.revision}"` } },
				);
			await refresh();
			onCreated(made.name);
			reset();
			onClose();
		} catch (e) {
			setError(problemText(e));
		} finally {
			setBusy(false);
		}
	};
	return (
		<Modal opened={opened} onClose={onClose} title={`New field for ${rt?.pluralLabel ?? 'this table'}`} size="lg">
			<SegmentedControl
				fullWidth
				mb="md"
				value={calculated ? 'calc' : 'value'}
				onChange={(v) => setCalculated(v === 'calc')}
				data={[
					{ value: 'value', label: 'People fill it in' },
					{ value: 'calc', label: 'Calculated' },
				]}
			/>
			{calculated && rt ? (
				<CalculatedEditor
					ws={ws}
					app={app}
					rt={rt}
					onCancel={onClose}
					onDone={(name) => {
						onCreated(name);
						setCalculated(false);
						onClose();
					}}
				/>
			) : (
				<Stack>
					<TextInput
						label="Name"
						placeholder="e.g. Renewal date"
						value={label}
						onChange={(e) => setLabel(e.currentTarget.value)}
						data-autofocus
					/>
					<Select
						label="Holds"
						allowDeselect={false}
						value={type}
						onChange={(t) => t && setType(t)}
						data={NEW_TYPES.map((t) => ({ value: t, label: FIELD_TYPE_LABELS[t] ?? t }))}
					/>
					{choice && (
						<Stack gap={4}>
							<Text size="sm" fw={500}>
								Choices
							</Text>
							<ChoicesEditor options={options} onChange={setOptions} />
						</Stack>
					)}
					{type === 'reference' && (
						<>
							<Select
								label="Links to"
								value={target}
								onChange={setTarget}
								data={[
									{ value: '@member', label: 'People in this workspace' },
									...tables.map(([t, l]) => ({ value: t, label: l })),
								]}
							/>
							<Checkbox label="Allow more than one" checked={many} onChange={(e) => setMany(e.currentTarget.checked)} />
						</>
					)}
					{error && (
						<Text size="sm" c="red">
							{error}
						</Text>
					)}
					<Group justify="flex-end">
						<Button variant="default" onClick={onClose}>
							Cancel
						</Button>
						<Button leftSection={<IconPlus size={14} />} disabled={!valid} loading={busy} onClick={create}>
							Add field
						</Button>
					</Group>
				</Stack>
			)}
		</Modal>
	);
}

/** A calculated field: what it works out, in words, and a way to change it. */
function CalculationSummary({ ws, app, table, field }: { ws: string; app: string; table: TableDef; field: FieldDef }) {
	const env = useRuntimeEnv();
	const [editing, setEditing] = useState(false);
	const rt = Object.values(env.runtime.recordTypes).find((r) => r.table.name === table.name);
	const others = rt?.fields.filter((f) => f.name !== field.name) ?? [];
	const template = field.formulaTemplate as FormulaTemplate | undefined;
	let words = field.description ?? 'A custom calculation.';
	if (template)
		try {
			words = describeTemplate(template, others);
		} catch {
			// The template names a field that is gone: fall back to the description.
		}
	return (
		<Stack gap="xs">
			<Text size="sm">
				<b>Calculated:</b> {words}
			</Text>
			<Text size="xs" c="dimmed">
				It updates by itself whenever the fields it uses change. It belongs to the {table.pluralLabel} table, so every
				app that uses the table shows it.
			</Text>
			{rt && (
				<Button size="xs" variant="light" onClick={() => setEditing(true)} style={{ alignSelf: 'flex-start' }}>
					Change the calculation
				</Button>
			)}
			{rt && (
				<Modal opened={editing} onClose={() => setEditing(false)} title={`Change ${field.label}`} size="lg">
					<CalculatedEditor
						ws={ws}
						app={app}
						rt={rt}
						field={field}
						onCancel={() => setEditing(false)}
						onDone={() => setEditing(false)}
					/>
				</Modal>
			)}
		</Stack>
	);
}
