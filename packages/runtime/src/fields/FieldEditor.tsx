/**
 * One editor per field type (§7.6), for forms, record pages and grid cells. In a form it has its label, help and
 * error; `bare` it fills a grid cell and says when editing is done (Enter, Escape, Tab, or picking a value).
 */
import type { ResolvedField } from '@sharablework/metadata';
import { recordTypeForTable, useRecords } from '@sharablework/renderer';
import {
	Checkbox,
	Combobox,
	cn,
	DateInput,
	Field,
	Input,
	NumberInput,
	Skeleton,
	Switch,
	Textarea,
} from '@sharablework/ui';
import { type KeyboardEvent, lazy, Suspense, useMemo, useState } from 'react';
import { ComponentFrame } from '../ComponentFrame.tsx';
import { useOptionalRuntimeEnv, useRuntimeEnv } from '../env.tsx';
import { optionColor } from './FieldValue.tsx';
import { referenceIds, referenceLabels } from './ref-utils.ts';

export { referenceIds, referenceLabels };

const FileFieldEditor = lazy(() => import('./RichFields.tsx').then((m) => ({ default: m.FileFieldEditor })));
const RichTextFieldEditor = lazy(() => import('./RichFields.tsx').then((m) => ({ default: m.RichTextFieldEditor })));
const JsonFieldEditor = lazy(() => import('./RichFields.tsx').then((m) => ({ default: m.JsonFieldEditor })));

export type DoneHow = 'enter' | 'tab' | 'shift-tab' | 'escape' | 'blur' | 'picked';

export interface FieldEditorProps {
	field: ResolvedField;
	value: unknown;
	/** The new value (ids for links), and how it should show until saved (titles for links). */
	onChange: (v: unknown, display?: unknown) => void;
	required?: boolean;
	error?: string;
	disabled?: boolean;
	/** In a grid cell: no label or border, focused, and reports when editing is done. */
	bare?: boolean;
	/** On a record page: no label (it stands above), focused, and reports when editing is done. */
	inline?: boolean;
	onDone?: (how: DoneHow) => void;
	autoFocus?: boolean;
	/** Labels of the current link value(s), from the record (see `referenceLabels`). */
	labels?: Record<string, string>;
	/** Text typed into a cell to start editing it: replaces the value. */
	initialText?: string;
	className?: string;
}

export function FieldEditor(props: FieldEditorProps) {
	const env = useOptionalRuntimeEnv();
	const f = props.field;
	// A field with its own editor (§9.4): a UI component in its sandbox.
	if (f.editor && env?.runtime.components?.[f.editor] && !props.disabled && !f.unavailable) {
		const frame = (
			<ComponentFrame
				name={f.editor}
				field={{ name: f.name, label: f.label, type: f.type, required: Boolean(props.required) }}
				value={props.value}
				onChange={(v) => props.onChange(v)}
			/>
		);
		if (props.bare) return frame;
		return (
			<Field label={f.label} description={f.helpText} error={props.error} required={props.required}>
				{() => frame}
			</Field>
		);
	}
	if (props.bare || props.inline) return <Editor {...props} ids={{ id: undefined, invalid: Boolean(props.error) }} />;
	const description = f.unavailable ? `${f.unavailable}: it can't be set here.` : f.helpText;
	if (f.type === 'boolean')
		return (
			<Field description={description} error={props.error} className={props.className}>
				{({ id, describedBy }) => (
					<label
						htmlFor={id}
						className="flex h-control cursor-pointer items-center gap-2.5 text-sm font-medium sm:mt-[26px]"
					>
						<Switch
							id={id}
							aria-describedby={describedBy}
							checked={props.value === true}
							disabled={props.disabled}
							onCheckedChange={(v) => props.onChange(v)}
						/>
						{f.label}
					</label>
				)}
			</Field>
		);
	return (
		<Field
			label={f.label}
			description={description}
			error={props.error}
			required={props.required}
			className={props.className}
		>
			{(ids) => <Editor {...props} ids={ids} />}
		</Field>
	);
}

function Editor({
	field: f,
	value,
	onChange,
	disabled,
	bare,
	inline,
	onDone,
	autoFocus,
	labels,
	initialText,
	required,
	ids,
}: FieldEditorProps & { ids: { id?: string; describedBy?: string; invalid: boolean } }) {
	const done = bare || inline;
	const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
	const textOrNull = (s: string) => (s === '' ? null : s);
	const focus = autoFocus ?? done;
	const common = {
		id: ids.id,
		'aria-describedby': ids.describedBy,
		'aria-invalid': ids.invalid || undefined,
		disabled,
		autoFocus: focus,
	};
	const cell = bare ? 'h-full min-h-8 rounded-none border-0 bg-transparent shadow-none focus:ring-0 px-2' : '';
	const keys = (e: KeyboardEvent<HTMLElement>, multiline = false) => {
		if (!done) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			onDone?.('escape');
		} else if (e.key === 'Enter' && !(multiline && e.shiftKey)) {
			e.preventDefault();
			onDone?.('enter');
		} else if (e.key === 'Tab') {
			e.preventDefault();
			onDone?.(e.shiftKey ? 'shift-tab' : 'tab');
		}
	};
	const blur = () => done && onDone?.('blur');
	switch (f.type) {
		case 'text':
		case 'email':
		case 'phone':
		case 'url':
			return (
				<Input
					{...common}
					className={cell}
					type={f.type === 'email' ? 'email' : f.type === 'url' ? 'url' : f.type === 'phone' ? 'tel' : 'text'}
					maxLength={f.constraints.maxLength}
					defaultValue={initialText ?? str(value)}
					onChange={(e) => onChange(textOrNull(e.target.value))}
					onKeyDown={(e) => keys(e)}
					onBlur={blur}
				/>
			);
		case 'longText': {
			const text = value && typeof value === 'object' ? (value as { value: string }).value : str(value);
			return (
				<Textarea
					{...common}
					rows={bare ? 3 : 4}
					className={cn(bare && 'min-h-24 rounded-none border-0 shadow-ui-lg focus:ring-0')}
					defaultValue={initialText ?? text}
					onChange={(e) => onChange(textOrNull(e.target.value))}
					onKeyDown={(e) => keys(e, true)}
					onBlur={blur}
				/>
			);
		}
		case 'richText': {
			const text = value && typeof value === 'object' ? (value as { value: string }).value : str(value);
			if (bare) {
				return (
					<Textarea
						{...common}
						rows={3}
						className="min-h-24 rounded-none border-0 shadow-ui-lg focus:ring-0"
						defaultValue={initialText ?? text}
						onChange={(e) => onChange(textOrNull(e.target.value))}
						onKeyDown={(e) => keys(e, true)}
						onBlur={blur}
					/>
				);
			}
			return (
				<Suspense fallback={<Skeleton className="h-32 w-full" />}>
					<RichTextFieldEditor
						id={ids.id}
						describedBy={ids.describedBy}
						invalid={ids.invalid}
						disabled={disabled}
						autoFocus={focus}
						inline={inline}
						value={initialText ?? text}
						onChange={(v) => onChange(v)}
						onDone={(how) => onDone?.(how)}
					/>
				</Suspense>
			);
		}
		case 'number':
		case 'currency':
		case 'percent':
			return (
				<NumberInput
					{...common}
					className={cell}
					value={typeof value === 'number' ? value : null}
					defaultText={initialText}
					onValueChange={(v) => onChange(v)}
					scale={f.constraints.scale ?? (f.type === 'currency' ? 2 : undefined)}
					prefix={f.type === 'currency' ? currencySymbol(f.constraints.currencyCode) : undefined}
					suffix={f.type === 'percent' ? '%' : undefined}
					min={f.constraints.min}
					max={f.constraints.max}
					onKeyDown={(e) => keys(e)}
					onBlur={blur}
				/>
			);
		case 'date':
		case 'datetime':
			return (
				<DateInput
					id={ids.id}
					describedBy={ids.describedBy}
					invalid={ids.invalid}
					disabled={disabled}
					kind={f.type}
					value={value ? String(value) : null}
					onChange={(v) => onChange(v)}
					autoFocus={focus}
					bare={bare}
					onDone={() => onDone?.('picked')}
				/>
			);
		case 'time':
			return (
				<Input
					{...common}
					type="time"
					className={cell}
					defaultValue={str(value)}
					onChange={(e) => onChange(textOrNull(e.target.value))}
					onKeyDown={(e) => keys(e)}
					onBlur={blur}
				/>
			);
		case 'boolean':
			return (
				<div className="flex h-full items-center px-2">
					<Checkbox
						checked={value === true}
						disabled={disabled}
						aria-label={f.label}
						onCheckedChange={(v) => {
							onChange(v);
							onDone?.('picked');
						}}
					/>
				</div>
			);
		case 'select':
		case 'multiSelect': {
			const options = (f.options ?? []).map((o) => ({
				value: o.value,
				label: o.label,
				color: optionColor(f, o.label, o.color),
			}));
			return f.type === 'select' ? (
				<Combobox
					id={ids.id}
					describedBy={ids.describedBy}
					invalid={ids.invalid}
					disabled={disabled}
					options={options}
					value={value ? String(value) : null}
					onChange={(v) => {
						onChange(v);
						onDone?.('picked');
					}}
					clearable={!required}
					defaultOpen={done}
					onClose={() => onDone?.('blur')}
					bare={bare}
					placeholder={bare ? '' : 'Choose…'}
				/>
			) : (
				<Combobox
					multiple
					id={ids.id}
					describedBy={ids.describedBy}
					invalid={ids.invalid}
					disabled={disabled}
					options={options}
					value={Array.isArray(value) ? (value as string[]) : []}
					onChange={(v) => onChange(v)}
					clearable
					defaultOpen={done}
					onClose={() => onDone?.('blur')}
					bare={bare}
					placeholder={bare ? '' : 'Choose…'}
				/>
			);
		}
		case 'reference':
			return (
				<ReferenceEditor
					field={f}
					value={value}
					onChange={onChange}
					labels={labels}
					disabled={disabled}
					bare={bare}
					inline={inline}
					onDone={onDone}
					required={required}
					ids={ids}
				/>
			);
		case 'file':
			return (
				<Suspense fallback={<Skeleton className="h-20 w-full" />}>
					<FileFieldEditor
						field={f}
						value={value}
						onChange={onChange}
						onDone={(how) => onDone?.(how)}
						disabled={disabled}
						invalid={ids.invalid}
						id={ids.id}
						describedBy={ids.describedBy}
					/>
				</Suspense>
			);
		case 'json':
			return (
				<Suspense fallback={<Skeleton className="h-28 w-full" />}>
					<JsonFieldEditor
						id={ids.id}
						describedBy={ids.describedBy}
						invalid={ids.invalid}
						disabled={disabled}
						autoFocus={focus}
						inline={inline}
						value={value}
						onChange={(v) => onChange(v)}
						onDone={(how) => onDone?.(how)}
					/>
				</Suspense>
			);
		default:
			return (
				<Input
					{...common}
					className={cell}
					defaultValue={str(value)}
					onChange={(e) => onChange(textOrNull(e.target.value))}
					onKeyDown={(e) => keys(e)}
					onBlur={blur}
				/>
			);
	}
}

function currencySymbol(code = 'USD'): string {
	try {
		return (
			new Intl.NumberFormat(undefined, { style: 'currency', currency: code })
				.formatToParts(0)
				.find((p) => p.type === 'currency')?.value ?? ''
		);
	} catch {
		return '';
	}
}

/** Search-as-you-type over the linked table's records, or the workspace's people. */
function ReferenceEditor({
	field: f,
	value,
	onChange,
	labels,
	disabled,
	bare,
	inline,
	onDone,
	required,
	ids,
}: Pick<
	FieldEditorProps,
	'field' | 'value' | 'onChange' | 'labels' | 'disabled' | 'bare' | 'inline' | 'onDone' | 'required'
> & {
	ids: { id?: string; describedBy?: string; invalid: boolean };
}) {
	const env = useRuntimeEnv();
	const target = f.reference?.targets[0] ?? '';
	const many = f.reference?.cardinality === 'many';
	const isMember = target === '@member';
	const targetRt = isMember ? undefined : recordTypeForTable(env.runtime, target);
	const [search, setSearch] = useState('');
	const records = useRecords(
		env.source,
		targetRt?.name ?? '',
		{ search: search || undefined, limit: 20 },
		Boolean(targetRt),
	);
	const titleOf = useMemo(() => {
		const titleField =
			targetRt?.display.title && 'field' in targetRt.display.title ? targetRt.display.title.field : undefined;
		return (r: Record<string, unknown>) => String((titleField && r[titleField]) || 'Untitled');
	}, [targetRt]);
	const known = { ...referenceLabels(value), ...(labels ?? {}) };
	const options = isMember
		? env.runtime.members.map((m) => ({ value: m.id, label: m.displayName }))
		: (records.data?.items ?? []).map((r) => ({ value: r.id, label: titleOf(r) }));
	for (const o of options) known[o.value] = o.label;
	const current = referenceIds(value);
	const display = (idList: string[]) => idList.map((id) => ({ id, display: known[id] ?? id }));
	if (!isMember && !targetRt)
		return <Input disabled value={Object.values(known).join(', ')} readOnly aria-label={f.label} />;
	const common = {
		id: ids.id,
		describedBy: ids.describedBy,
		invalid: ids.invalid,
		disabled,
		options,
		labels: known,
		onSearch: isMember ? undefined : setSearch,
		loading: records.isFetching && !isMember,
		defaultOpen: bare || inline,
		onClose: () => onDone?.('blur'),
		bare,
		placeholder: bare ? '' : 'Search…',
		emptyText: isMember ? 'No one found' : `No ${targetRt?.pluralLabel.toLowerCase() ?? 'records'} found`,
	};
	return many ? (
		<Combobox {...common} multiple clearable value={current} onChange={(v) => onChange(v, display(v))} />
	) : (
		<Combobox
			{...common}
			clearable={!required}
			value={current[0] ?? null}
			onChange={(v) => {
				onChange(v, v ? display([v])[0] : null);
				onDone?.('picked');
			}}
		/>
	);
}
