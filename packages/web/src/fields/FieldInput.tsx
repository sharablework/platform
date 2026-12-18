/** One editor per field type, driven by the resolved field (labels, options, constraints, required). */
import {
	Checkbox,
	Combobox,
	Group,
	Input,
	InputBase,
	Loader,
	MultiSelect,
	NumberInput,
	Pill,
	PillsInput,
	Select,
	Textarea,
	TextInput,
	useCombobox,
} from '@mantine/core';
import { DateInput, DateTimePicker, TimeInput } from '@mantine/dates';
import { useDebouncedValue } from '@mantine/hooks';
import type { ResolvedField } from '@sharablework/metadata';
import { recordTypeForTable, useRecords } from '@sharablework/renderer';
import { ComponentFrame } from '@sharablework/runtime';
import { useMemo, useState } from 'react';
import { useOptionalRuntimeEnv, useRuntimeEnv } from './RuntimeContext.tsx';

export interface FieldInputProps {
	field: ResolvedField;
	value: unknown;
	onChange: (v: unknown) => void;
	required?: boolean;
	error?: string;
	disabled?: boolean;
	/** Hide the label (grid cells). */
	bare?: boolean;
	autoFocus?: boolean;
	/** Display names of the current reference value(s), from the record (see `referenceLabels`). */
	labels?: Record<string, string>;
}

export function FieldInput(props: FieldInputProps) {
	const env = useOptionalRuntimeEnv();
	const f = props.field;
	// A field with its own editor (§9.4): a UI component in its sandbox, which sets the value through the bridge.
	if (f.editor && env?.runtime.components?.[f.editor] && !props.disabled && !f.unavailable)
		return (
			<Input.Wrapper
				label={props.bare ? undefined : f.label}
				description={props.bare ? undefined : f.helpText}
				withAsterisk={props.required && !props.bare}
				error={props.error}
			>
				<ComponentFrame
					name={f.editor}
					field={{ name: f.name, label: f.label, type: f.type, required: Boolean(props.required) }}
					value={props.value}
					onChange={props.onChange}
				/>
			</Input.Wrapper>
		);
	return <BuiltInInput {...props} />;
}

function BuiltInInput(props: FieldInputProps) {
	const { field: f, value, onChange, required, error, disabled, bare, autoFocus } = props;
	const common = {
		label: bare ? undefined : f.label,
		// A field gone from its system says so (§8.12): it reads as empty and can't be set.
		description: bare ? undefined : f.unavailable ? `${f.unavailable}: it can't be set here.` : f.helpText,
		withAsterisk: required && !bare,
		error,
		disabled,
		autoFocus,
	};
	const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
	const textOrNull = (s: string) => (s === '' ? null : s);
	switch (f.type) {
		case 'text':
		case 'email':
		case 'phone':
		case 'url':
			return (
				<TextInput
					{...common}
					type={f.type === 'email' ? 'email' : f.type === 'url' ? 'url' : f.type === 'phone' ? 'tel' : 'text'}
					maxLength={f.constraints.maxLength}
					value={str(value)}
					onChange={(e) => onChange(textOrNull(e.currentTarget.value))}
				/>
			);
		case 'longText':
			return (
				<Textarea
					{...common}
					autosize
					minRows={bare ? 1 : 3}
					value={str(value)}
					onChange={(e) => onChange(textOrNull(e.currentTarget.value))}
				/>
			);
		case 'richText': {
			const text = value && typeof value === 'object' ? (value as { value: string }).value : str(value);
			return (
				<Textarea
					{...common}
					autosize
					minRows={bare ? 1 : 4}
					value={text}
					onChange={(e) => onChange(textOrNull(e.currentTarget.value))}
				/>
			);
		}
		case 'number':
		case 'currency':
		case 'percent':
			return (
				<NumberInput
					{...common}
					value={typeof value === 'number' ? value : ''}
					onChange={(v) => onChange(v === '' ? null : Number(v))}
					min={f.constraints.min}
					max={f.constraints.max}
					decimalScale={f.constraints.scale ?? (f.type === 'currency' ? 2 : undefined)}
					thousandSeparator=","
					prefix={f.type === 'currency' ? currencySymbol(f.constraints.currencyCode) : undefined}
					suffix={f.type === 'percent' ? '%' : undefined}
				/>
			);
		case 'date':
			return (
				<DateInput
					{...common}
					clearable
					valueFormat="MMM D, YYYY"
					value={value ? String(value) : null}
					onChange={(v) => onChange(v ? String(v).slice(0, 10) : null)}
				/>
			);
		case 'datetime':
			return (
				<DateTimePicker
					{...common}
					clearable
					value={value ? new Date(String(value)) : null}
					onChange={(v) => onChange(v ? new Date(v).toISOString() : null)}
				/>
			);
		case 'time':
			return <TimeInput {...common} value={str(value)} onChange={(e) => onChange(textOrNull(e.currentTarget.value))} />;
		case 'boolean':
			return (
				<Checkbox
					label={bare ? undefined : f.label}
					description={bare ? undefined : f.unavailable ? `${f.unavailable}: it can't be set here.` : f.helpText}
					error={error}
					disabled={disabled}
					checked={value === true}
					onChange={(e) => onChange(e.currentTarget.checked)}
					mt={bare ? 0 : 'lg'}
				/>
			);
		case 'select':
			return (
				<Select
					{...common}
					clearable
					searchable
					data={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
					value={value ? String(value) : null}
					onChange={(v) => onChange(v)}
				/>
			);
		case 'multiSelect':
			return (
				<MultiSelect
					{...common}
					clearable
					searchable
					data={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
					value={Array.isArray(value) ? (value as string[]) : []}
					onChange={(v) => onChange(v)}
				/>
			);
		case 'reference':
			return <ReferenceInput {...props} />;
		default:
			return <TextInput {...common} value={str(value)} onChange={(e) => onChange(textOrNull(e.currentTarget.value))} />;
	}
}

function currencySymbol(code = 'USD'): string {
	try {
		return (
			new Intl.NumberFormat('en-US', { style: 'currency', currency: code })
				.formatToParts(0)
				.find((p) => p.type === 'currency')?.value ?? ''
		);
	} catch {
		return '';
	}
}

interface Option {
	id: string;
	label: string;
}

/** Search-as-you-type picker over the target table's records, or the workspace's members. */
function ReferenceInput({ field: f, value, onChange, required, error, disabled, bare, labels }: FieldInputProps) {
	const env = useRuntimeEnv();
	const target = f.reference?.targets[0] ?? '';
	const many = f.reference?.cardinality === 'many';
	const isMember = target === '@member';
	const targetRt = isMember ? undefined : recordTypeForTable(env.runtime, target);
	const [search, setSearch] = useState('');
	const [debounced] = useDebouncedValue(search, 200);
	const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });
	const records = useRecords(
		env.source,
		targetRt?.name ?? '',
		{ search: debounced || undefined, limit: 20 },
		Boolean(targetRt) && combobox.dropdownOpened,
	);
	const titleOf = useMemo(() => {
		const titleField =
			targetRt?.display.title && 'field' in targetRt.display.title ? targetRt.display.title.field : undefined;
		return (r: Record<string, unknown>) => String((titleField && r[titleField]) || r.id);
	}, [targetRt]);

	const options: Option[] = isMember
		? env.runtime.members
				.filter((m) => m.displayName.toLowerCase().includes(search.toLowerCase()))
				.map((m) => ({ id: m.id, label: m.displayName }))
		: (records.data?.items ?? []).map((r) => ({ id: r.id, label: titleOf(r) }));

	// Labels of the current value(s): from the record's own display, then from loaded options.
	const [known, setKnown] = useState<Record<string, string>>(labels ?? {});
	const ids: string[] = many ? ((value as string[] | null) ?? []) : value ? [String(value)] : [];
	const labelOf = (id: string) =>
		known[id] ??
		options.find((o) => o.id === id)?.label ??
		env.runtime.members.find((m) => m.id === id)?.displayName ??
		id;

	const pick = (o: Option) => {
		setKnown((k) => ({ ...k, [o.id]: o.label }));
		if (many) onChange(ids.includes(o.id) ? ids.filter((x) => x !== o.id) : [...ids, o.id]);
		else {
			onChange(o.id);
			combobox.closeDropdown();
		}
		setSearch('');
	};

	if (!isMember && !targetRt) {
		return (
			<TextInput
				label={bare ? undefined : f.label}
				disabled
				value={ids.join(', ')}
				description="This app can't open that table."
				readOnly
			/>
		);
	}

	const dropdown = (
		<Combobox.Dropdown>
			<Combobox.Options mah={260} style={{ overflowY: 'auto' }}>
				{records.isFetching && !isMember ? (
					<Combobox.Empty>
						<Loader size="xs" />
					</Combobox.Empty>
				) : options.length === 0 ? (
					<Combobox.Empty>Nothing found</Combobox.Empty>
				) : (
					options.map((o) => (
						<Combobox.Option value={o.id} key={o.id} active={ids.includes(o.id)}>
							<Group gap="xs">{o.label}</Group>
						</Combobox.Option>
					))
				)}
			</Combobox.Options>
		</Combobox.Dropdown>
	);

	return (
		<Combobox
			store={combobox}
			onOptionSubmit={(id) => {
				const o = options.find((x) => x.id === id);
				if (o) pick(o);
			}}
			withinPortal
		>
			<Combobox.DropdownTarget>
				{many ? (
					<PillsInput
						label={bare ? undefined : f.label}
						withAsterisk={required && !bare}
						error={error}
						disabled={disabled}
						onClick={() => combobox.openDropdown()}
					>
						<Pill.Group>
							{ids.map((id) => (
								<Pill key={id} withRemoveButton onRemove={() => onChange(ids.filter((x) => x !== id))}>
									{labelOf(id)}
								</Pill>
							))}
							<Combobox.EventsTarget>
								<PillsInput.Field
									value={search}
									placeholder={ids.length ? undefined : 'Search…'}
									onFocus={() => combobox.openDropdown()}
									onChange={(e) => {
										setSearch(e.currentTarget.value);
										combobox.openDropdown();
									}}
								/>
							</Combobox.EventsTarget>
						</Pill.Group>
					</PillsInput>
				) : (
					<InputBase
						label={bare ? undefined : f.label}
						withAsterisk={required && !bare}
						error={error}
						disabled={disabled}
						rightSection={
							ids.length && !required ? <Combobox.ClearButton onClear={() => onChange(null)} /> : <Combobox.Chevron />
						}
						value={combobox.dropdownOpened ? search : ids[0] ? labelOf(ids[0]) : ''}
						placeholder="Search…"
						onFocus={() => combobox.openDropdown()}
						onClick={() => combobox.openDropdown()}
						onBlur={() => {
							combobox.closeDropdown();
							setSearch('');
						}}
						onChange={(e) => {
							setSearch(e.currentTarget.value);
							combobox.openDropdown();
						}}
					/>
				)}
			</Combobox.DropdownTarget>
			{dropdown}
		</Combobox>
	);
}

/** Seed picker labels from a record's enriched reference values ({id, display}). */
export function referenceLabels(value: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	for (const v of Array.isArray(value) ? value : [value]) {
		if (v && typeof v === 'object' && 'id' in v)
			out[(v as { id: string }).id] = (v as { display?: string }).display ?? (v as { id: string }).id;
	}
	return out;
}
