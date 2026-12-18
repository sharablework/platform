/**
 * The condition builder: rows of [field] [is / is not / is empty / …] [value], joined by "all" or "any". One
 * component for list filters, "show only when", "required when", rules and row access. Makers never see an
 * expression: `CelCondition` writes CEL behind the scenes, and describes CEL it didn't write instead of editing it.
 */
import {
	ActionIcon,
	Button,
	Group,
	MultiSelect,
	NumberInput,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	TagsInput,
	Text,
	TextInput,
} from '@mantine/core';
import { DateInput } from '@mantine/dates';
import {
	type Condition,
	type ConditionTarget,
	celToCondition,
	conditionOps,
	conditionRows,
	conditionToCel,
	describeCondition,
	type Filter,
	type FilterOp,
	isContextRef,
	opTakesValue,
	opWords,
	type ResolvedField,
	rowsToFilter,
} from '@sharablework/metadata';
import { IconPlus, IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { FieldInput } from '../fields/FieldInput.tsx';

export interface ConditionBuilderProps {
	fields: ResolvedField[];
	value: Filter | undefined;
	onChange: (f: Filter | undefined) => void;
	/** `cel` offers only what a rule can express (see `conditionOps`). */
	target?: ConditionTarget;
	/** Offer "me" for people fields (list filters and row access). */
	allowCurrentUser?: boolean;
	/** Words for an empty builder, e.g. "Always shown". */
	emptyText?: string;
	addLabel?: string;
}

const NUMERIC = ['number', 'currency', 'percent'];

/** A row with everything it needs: an operator that takes no value, or a value that isn't blank. */
function complete(r: Condition): boolean {
	if (!opTakesValue(r.op)) return true;
	const v = r.value;
	return !(v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0));
}
const DATES = ['date', 'datetime'];

/** A sensible first value for a new row, so it is valid as soon as it appears. */
function initialValue(f: ResolvedField, op: FilterOp, target: ConditionTarget): Condition['value'] {
	if (!opTakesValue(op)) return undefined;
	if (f.type === 'boolean') return true;
	if (op === 'lastDays' || op === 'nextDays') return 30;
	if (DATES.includes(f.type) && (target === 'cel' || op === 'eq')) return { context: 'today' };
	if (op === 'between') return [0, 100];
	if (op === 'in' || op === 'notIn') return [];
	if (f.options?.length) return f.options[0].value;
	if (NUMERIC.includes(f.type)) return 0;
	return '';
}

export function ConditionBuilder({
	fields,
	value,
	onChange,
	target = 'filter',
	allowCurrentUser = false,
	emptyText = 'No conditions',
	addLabel = 'Add a condition',
}: ConditionBuilderProps) {
	const usable = fields.filter((f) => conditionOps(f, target).length > 0);
	const parsed = conditionRows(value);
	// The rows being edited, including ones still waiting for a value. Only complete rows are saved, so adding a
	// row never filters everything out before it has a value.
	const [draft, setDraft] = useState<{ join: 'and' | 'or'; rows: Condition[] }>(parsed ?? { join: 'and', rows: [] });
	const saved = JSON.stringify(value ?? null);
	useEffect(() => {
		// The value changed from outside (another edit, a reload): start again from it.
		if (JSON.stringify(rowsToFilter(draft.join, draft.rows.filter(complete)) ?? null) !== saved)
			setDraft(conditionRows(value) ?? { join: 'and', rows: [] });
	}, [saved]);
	if (!parsed)
		return (
			<Paper withBorder p="sm">
				<Stack gap="xs">
					<Text size="sm">{describeCondition(value, fields)}</Text>
					<Group>
						<Button size="xs" variant="default" onClick={() => onChange(undefined)}>
							Start over with simple conditions
						</Button>
					</Group>
				</Stack>
			</Paper>
		);
	const { join, rows } = draft;
	const set = (next: Condition[], j = join) => {
		setDraft({ join: j, rows: next });
		const out = rowsToFilter(j, next.filter(complete));
		if (JSON.stringify(out ?? null) !== saved) onChange(out);
	};
	const add = () => {
		// Choices and yes/no fields are what people usually filter on.
		const f = usable.find((x) => x.type === 'select') ?? usable.find((x) => x.type === 'boolean') ?? usable[0];
		if (!f) return;
		const op = conditionOps(f, target)[0];
		set([...rows, { field: f.name, op, ...(opTakesValue(op) ? { value: initialValue(f, op, target) } : {}) }]);
	};
	return (
		<Stack gap="xs">
			{rows.length === 0 && (
				<Text size="sm" c="dimmed">
					{emptyText}
				</Text>
			)}
			{rows.length > 1 && (
				<Group gap="xs">
					<Text size="sm">Match</Text>
					<SegmentedControl
						size="xs"
						value={join}
						onChange={(j) => set(rows, j as 'and' | 'or')}
						data={[
							{ value: 'and', label: 'all of these' },
							{ value: 'or', label: 'any of these' },
						]}
					/>
				</Group>
			)}
			{rows.map((row, i) => (
				<ConditionRow
					key={i}
					row={row}
					fields={usable}
					target={target}
					allowCurrentUser={allowCurrentUser}
					onChange={(r) => set(rows.map((x, j) => (j === i ? r : x)))}
					onRemove={() => set(rows.filter((_, j) => j !== i))}
				/>
			))}
			<Group>
				<Button size="xs" variant="subtle" leftSection={<IconPlus size={14} />} onClick={add} disabled={!usable.length}>
					{addLabel}
				</Button>
			</Group>
		</Stack>
	);
}

function ConditionRow({
	row,
	fields,
	target,
	allowCurrentUser,
	onChange,
	onRemove,
}: {
	row: Condition;
	fields: ResolvedField[];
	target: ConditionTarget;
	allowCurrentUser: boolean;
	onChange: (r: Condition) => void;
	onRemove: () => void;
}) {
	const field = fields.find((f) => f.name === row.field) ?? fields[0];
	const ops = field ? conditionOps(field, target) : [];
	const pickField = (name: string | null) => {
		const f = fields.find((x) => x.name === name);
		if (!f) return;
		const op = conditionOps(f, target).includes(row.op) ? row.op : conditionOps(f, target)[0];
		onChange({ field: f.name, op, ...(opTakesValue(op) ? { value: initialValue(f, op, target) } : {}) });
	};
	const pickOp = (op: string | null) => {
		if (!op || !field) return;
		const o = op as FilterOp;
		const keep =
			opTakesValue(o) &&
			(o === row.op ||
				(!['in', 'notIn', 'between', 'lastDays', 'nextDays'].includes(o) &&
					!['in', 'notIn', 'between', 'lastDays', 'nextDays'].includes(row.op)));
		onChange({
			field: row.field,
			op: o,
			...(opTakesValue(o) ? { value: keep ? row.value : initialValue(field, o, target) } : {}),
		});
	};
	return (
		// Two lines, so it fits the design panel: field and condition, then the value.
		<Stack gap={4}>
			<Group gap="xs" wrap="nowrap">
				<Select
					size="xs"
					style={{ flex: 1, minWidth: 0 }}
					searchable
					allowDeselect={false}
					value={field?.name ?? null}
					onChange={pickField}
					data={fields.map((f) => ({ value: f.name, label: f.label }))}
					aria-label="Field"
				/>
				<Select
					size="xs"
					style={{ flex: 1, minWidth: 0 }}
					allowDeselect={false}
					value={row.op}
					onChange={pickOp}
					data={ops.map((op) => ({ value: op, label: opWords(op, field?.type ?? 'text') }))}
					aria-label="Condition"
				/>
				<ActionIcon variant="subtle" color="gray" onClick={onRemove} aria-label="Remove condition">
					<IconX size={14} />
				</ActionIcon>
			</Group>
			{field && opTakesValue(row.op) && (
				<div style={{ marginRight: 32 }}>
					<ValueInput
						field={field}
						row={row}
						target={target}
						allowCurrentUser={allowCurrentUser}
						onChange={(value) => onChange({ ...row, value })}
					/>
				</div>
			)}
		</Stack>
	);
}

function ValueInput({
	field,
	row,
	target,
	allowCurrentUser,
	onChange,
}: {
	field: ResolvedField;
	row: Condition;
	target: ConditionTarget;
	allowCurrentUser: boolean;
	onChange: (v: Condition['value']) => void;
}) {
	const v = row.value;
	const options = field.options?.map((o) => ({ value: o.value, label: o.label }));
	if (row.op === 'lastDays' || row.op === 'nextDays')
		return (
			<NumberInput
				size="xs"
				min={0}
				suffix=" days"
				value={typeof v === 'number' ? v : 30}
				onChange={(n) => onChange(typeof n === 'number' ? n : 0)}
				aria-label="Days"
			/>
		);
	if (DATES.includes(field.type)) {
		if (target === 'cel')
			return (
				<Text size="sm" pt={4}>
					today
				</Text>
			);
		const today = isContextRef(v) && v.context === 'today';
		return (
			<Group gap={4} wrap="nowrap">
				<SegmentedControl
					size="xs"
					value={today ? 'today' : 'date'}
					onChange={(x) => onChange(x === 'today' ? { context: 'today' } : new Date().toISOString().slice(0, 10))}
					data={[
						{ value: 'today', label: 'Today' },
						{ value: 'date', label: 'A date' },
					]}
				/>
				{!today && (
					<DateInput
						size="xs"
						valueFormat="D MMM YYYY"
						value={typeof v === 'string' ? v : null}
						onChange={(d) => onChange(d ? String(d).slice(0, 10) : null)}
						aria-label="Date"
					/>
				)}
			</Group>
		);
	}
	if (field.type === 'boolean')
		return (
			<SegmentedControl
				size="xs"
				value={v === false ? 'no' : 'yes'}
				onChange={(x) => onChange(x === 'yes')}
				data={[
					{ value: 'yes', label: 'Yes' },
					{ value: 'no', label: 'No' },
				]}
			/>
		);
	if (row.op === 'between') {
		const [a, b] = Array.isArray(v) ? v : [0, 100];
		return (
			<Group gap={4} wrap="nowrap">
				<NumberInput
					size="xs"
					value={Number(a)}
					onChange={(n) => onChange([Number(n) || 0, Number(b)])}
					aria-label="From"
				/>
				<Text size="sm">and</Text>
				<NumberInput
					size="xs"
					value={Number(b)}
					onChange={(n) => onChange([Number(a), Number(n) || 0])}
					aria-label="To"
				/>
			</Group>
		);
	}
	if (row.op === 'in' || row.op === 'notIn') {
		const list = Array.isArray(v) ? v.map(String) : [];
		return options ? (
			<MultiSelect size="xs" data={options} value={list} onChange={onChange} placeholder="Choose" aria-label="Values" />
		) : (
			<TagsInput size="xs" value={list} onChange={onChange} placeholder="Type, then Enter" aria-label="Values" />
		);
	}
	if (options && (field.type === 'select' || field.type === 'multiSelect'))
		return (
			<Select
				size="xs"
				data={options}
				value={typeof v === 'string' ? v : null}
				onChange={(x) => onChange(x ?? '')}
				allowDeselect={false}
				aria-label="Value"
			/>
		);
	if (NUMERIC.includes(field.type))
		return (
			<NumberInput
				size="xs"
				value={typeof v === 'number' ? v : 0}
				onChange={(n) => onChange(Number(n) || 0)}
				aria-label="Value"
			/>
		);
	if (field.type === 'reference') {
		const people = field.reference?.targets[0] === '@member';
		const me = isContextRef(v) && v.context === 'currentUser';
		return (
			<Group gap={4} wrap="nowrap">
				{people && allowCurrentUser && (
					<SegmentedControl
						size="xs"
						value={me ? 'me' : 'someone'}
						onChange={(x) => onChange(x === 'me' ? { context: 'currentUser' } : null)}
						data={[
							{ value: 'me', label: 'Me' },
							{ value: 'someone', label: 'Someone' },
						]}
					/>
				)}
				{!me && (
					<div style={{ flex: 1 }}>
						<FieldInput
							field={{ ...field, reference: field.reference && { ...field.reference, cardinality: 'one' } }}
							value={typeof v === 'string' ? v : null}
							onChange={(x) => onChange(x as string)}
							bare
						/>
					</div>
				)}
			</Group>
		);
	}
	return (
		<TextInput
			size="xs"
			value={typeof v === 'string' ? v : ''}
			onChange={(e) => onChange(e.currentTarget.value)}
			aria-label="Value"
		/>
	);
}

/**
 * A condition stored as CEL (`visibleWhen`, `requiredWhen`, a rule). Edits as rows; CEL it didn't write (set by
 * the assistant or by hand) is described, with a way to start over, and never shown as code.
 */
export function CelCondition({
	fields,
	value,
	onChange,
	emptyText,
	addLabel,
}: {
	fields: ResolvedField[];
	value: string | undefined;
	onChange: (cel: string | undefined) => void;
	emptyText?: string;
	addLabel?: string;
}) {
	const [error, setError] = useState<string>();
	const filter = celToCondition(value, fields);
	if (value?.trim() && !filter)
		return (
			<Paper withBorder p="sm">
				<Stack gap="xs">
					<Text size="sm">A custom condition, set by the assistant or in the app's files.</Text>
					<Group>
						<Button size="xs" variant="default" onClick={() => onChange(undefined)}>
							Replace it with simple conditions
						</Button>
					</Group>
				</Stack>
			</Paper>
		);
	return (
		<Stack gap={4}>
			<ConditionBuilder
				fields={fields}
				value={filter}
				target="cel"
				emptyText={emptyText}
				addLabel={addLabel}
				onChange={(f) => {
					try {
						setError(undefined);
						onChange(f ? conditionToCel(f, fields) : undefined);
					} catch (e) {
						setError((e as Error).message);
					}
				}}
			/>
			{error && (
				<Text size="xs" c="red">
					{error}
				</Text>
			)}
		</Stack>
	);
}
