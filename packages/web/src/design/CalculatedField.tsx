/**
 * Calculated fields without formulas (design mode): pick a template and fill it in, or describe the calculation and
 * let AI write it. Shows what it will work out in plain words before it is added.
 */
import {
	Alert,
	Badge,
	Button,
	Group,
	Loader,
	NumberInput,
	Paper,
	Select,
	Stack,
	Switch,
	Text,
	Textarea,
	TextInput,
} from '@mantine/core';
import {
	celToCondition,
	conditionToCel,
	describeTemplate,
	type FieldDef,
	type FieldType,
	type FormulaTemplate,
	type Operand,
	type ResolvedRecordType,
	type TableDef,
	TEMPLATE_KINDS,
	templateFields,
	templateToFormula,
} from '@sharablework/metadata';
import { api, useRecords } from '@sharablework/renderer';
import { IconArrowRight, IconPlus, IconSparkles, IconTable, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FieldValue } from '../fields/FieldValue.tsx';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { CelCondition } from './ConditionBuilder.tsx';
import { Floor2IdentityBanner } from './Floor2ConfigShell.tsx';
import { RelationalFieldEditor } from './RelationalFieldModal.tsx';
import { problemText, useRefreshDraft } from './useDefinition.ts';

type Mode = FormulaTemplate['kind'] | 'lookup' | 'rollup' | 'ai';

/** A sensible starting point for each template. */
function starter(kind: FormulaTemplate['kind'], rt: ResolvedRecordType): FormulaTemplate {
	const numbers = templateFields(rt.fields, 'number');
	const dates = templateFields(rt.fields, 'date');
	const texts = templateFields(rt.fields, 'text');
	switch (kind) {
		case 'math':
			return { kind, a: numbers[0] ? { field: numbers[0].name } : { number: 0 }, op: '*', b: { number: 1 } };
		case 'days':
			return { kind, from: { today: true }, to: dates[0] ? { field: dates[0].name } : { today: true } };
		case 'choose':
			return { kind, when: { field: rt.fields[0]?.name ?? '', op: 'isNotEmpty' }, ifTrue: 'Yes', ifFalse: 'No' };
		case 'join':
			return {
				kind,
				parts: texts.slice(0, 2).flatMap((f, i) => (i ? [{ text: ' ' }, { field: f.name }] : [{ field: f.name }])),
			};
	}
}

function OperandInput({
	value,
	onChange,
	rt,
	use,
}: {
	value: Operand;
	onChange: (o: Operand) => void;
	rt: ResolvedRecordType;
	use: 'number' | 'date';
}) {
	const fields = templateFields(rt.fields, use);
	const choice = 'field' in value ? value.field : 'today' in value ? '@today' : '@number';
	return (
		<Group gap={4} wrap="nowrap" style={{ flex: 1 }}>
			<Select
				size="xs"
				style={{ flex: 1 }}
				allowDeselect={false}
				value={choice}
				data={[
					...fields.map((f) => ({ value: f.name, label: f.label })),
					use === 'number' ? { value: '@number', label: 'A number' } : { value: '@today', label: 'Today' },
				]}
				onChange={(v) =>
					v && onChange(v === '@number' ? { number: 0 } : v === '@today' ? { today: true } : { field: v })
				}
			/>
			{'number' in value && (
				<NumberInput
					size="xs"
					w={90}
					value={value.number}
					onChange={(n) => onChange({ number: Number(n) || 0 })}
					aria-label="Number"
				/>
			)}
		</Group>
	);
}

export function CalculatedEditor({
	ws,
	app,
	rt,
	field,
	onDone,
	onCancel,
}: {
	ws: string;
	app: string;
	rt: ResolvedRecordType;
	/** Editing an existing calculated field; absent to add one. */
	field?: FieldDef;
	onDone: (fieldName: string) => void;
	onCancel: () => void;
}) {
	const refresh = useRefreshDraft(ws, app);
	const existing = field?.formulaTemplate as FormulaTemplate | undefined;
	const [mode, setMode] = useState<Mode>(
		field?.lookup ? 'lookup' : field?.rollup ? 'rollup' : (existing?.kind ?? (field ? 'ai' : 'math')),
	);
	const [template, setTemplate] = useState<FormulaTemplate>(existing ?? starter('math', rt));
	const [label, setLabel] = useState(field?.label ?? '');
	const [request, setRequest] = useState('');
	const [suggestion, setSuggestion] = useState<{
		formula: string;
		type: FieldType;
		label: string;
		description: string;
	}>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const others = rt.fields.filter((f) => f.name !== field?.name);

	const isRelational = mode === 'lookup' || mode === 'rollup';

	let preview: { formula: string; type: FieldType; words: string } | undefined;
	let problem: string | undefined;
	if (mode === 'ai') {
		if (suggestion) preview = { formula: suggestion.formula, type: suggestion.type, words: suggestion.description };
	} else if (!isRelational)
		try {
			const made = templateToFormula(template, others);
			preview = { ...made, words: describeTemplate(template, others) };
		} catch (e) {
			problem = (e as Error).message;
		}

	const pick = (m: Mode) => {
		setMode(m);
		setError(undefined);
		if (m !== 'ai' && m !== 'lookup' && m !== 'rollup') setTemplate(existing?.kind === m ? existing : starter(m, rt));
	};

	const describe = async () => {
		setBusy(true);
		setError(undefined);
		try {
			const s = await api.post<{ formula: string; type: FieldType; label: string; description: string }>(
				`/api/admin/v1/w/${ws}/ai/formula`,
				{ table: rt.table.name, request },
			);
			setSuggestion(s);
			if (!label.trim()) setLabel(s.label);
		} catch (e) {
			setError(problemText(e));
		} finally {
			setBusy(false);
		}
	};

	const save = async () => {
		if (!preview || !label.trim()) return;
		setBusy(true);
		setError(undefined);
		try {
			const base = `/api/admin/v1/w/${ws}`;
			const table = await api.get<{ definition: TableDef; revision: number }>(`${base}/tables/${rt.table.name}`);
			const calc = {
				formula: preview.formula,
				type: preview.type,
				...(mode === 'ai' ? { formulaTemplate: null } : { formulaTemplate: template }),
				...(mode === 'ai' && suggestion ? { description: suggestion.description } : {}),
			};
			let name = field?.name;
			if (field) {
				await api.put(
					`${base}/tables/${rt.table.name}`,
					{
						fields: table.definition.fields.map((f) => {
							if (f.name !== field.name) return f;
							return { ...f, ...calc, label: label.trim() };
						}),
					},
					{ headers: { 'if-match': `"${table.revision}"` } },
				);
			} else {
				const before = new Set(table.definition.fields.map((f) => f.name));
				const { formulaTemplate, ...rest } = calc;
				const added = await api.put<{ definition: TableDef }>(
					`${base}/tables/${rt.table.name}`,
					{
						fields: [
							...table.definition.fields,
							{ label: label.trim(), ...rest, ...(formulaTemplate ? { formulaTemplate } : {}) },
						],
					},
					{ headers: { 'if-match': `"${table.revision}"` } },
				);
				name = added.definition.fields.find((f) => !before.has(f.name))?.name;
				if (!name) throw new Error('The field was not added.');
				const rtDef = await api.get<{ definition: { fields: { field: string }[] }; revision: number }>(
					`${base}/record-types/${rt.name}`,
				);
				await api.put(
					`${base}/record-types/${rt.name}`,
					{ fields: [...rtDef.definition.fields, { field: name, visible: true }] },
					{ headers: { 'if-match': `"${rtDef.revision}"` } },
				);
			}
			await refresh();
			onDone(name as string);
		} catch (e) {
			setError(problemText(e));
		} finally {
			setBusy(false);
		}
	};

	const modeSelect = (
		<Select
			label="It works out"
			allowDeselect={false}
			value={mode}
			onChange={(m) => m && pick(m as Mode)}
			data={[
				...TEMPLATE_KINDS.map((t) => ({ value: t.kind, label: t.label })),
				{ value: 'lookup', label: 'A field from a linked record (Lookup)' },
				{ value: 'rollup', label: 'A summary of linked rows (Rollup)' },
				{ value: 'ai', label: 'Something else: describe it' },
			]}
		/>
	);

	if (isRelational) {
		return (
			<Stack>
				{modeSelect}
				<RelationalFieldEditor
					key={mode}
					ws={ws}
					app={app}
					tableName={rt.table.name}
					recordType={rt.name}
					field={field?.lookup || field?.rollup ? field : undefined}
					lockedMode={mode}
					initialLabel={label}
					onDone={onDone}
					onCancel={onCancel}
				/>
			</Stack>
		);
	}

	return (
		<Stack>
			<TextInput
				label="Name"
				placeholder="e.g. Total"
				value={label}
				onChange={(e) => setLabel(e.currentTarget.value)}
			/>
			{modeSelect}

			{mode === 'math' && template.kind === 'math' && (
				<Group gap={4} wrap="nowrap">
					<OperandInput rt={rt} use="number" value={template.a} onChange={(a) => setTemplate({ ...template, a })} />
					<Select
						size="xs"
						w={70}
						allowDeselect={false}
						value={template.op}
						data={[
							{ value: '+', label: '+' },
							{ value: '-', label: '−' },
							{ value: '*', label: '×' },
							{ value: '/', label: '÷' },
						]}
						onChange={(op) => op && setTemplate({ ...template, op: op as '+' })}
						aria-label="Operation"
					/>
					<OperandInput rt={rt} use="number" value={template.b} onChange={(b) => setTemplate({ ...template, b })} />
				</Group>
			)}

			{mode === 'days' && template.kind === 'days' && (
				<Group gap={4} wrap="nowrap" align="center">
					<Text size="sm">From</Text>
					<OperandInput
						rt={rt}
						use="date"
						value={template.from}
						onChange={(from) => setTemplate({ ...template, from })}
					/>
					<Text size="sm">to</Text>
					<OperandInput rt={rt} use="date" value={template.to} onChange={(to) => setTemplate({ ...template, to })} />
				</Group>
			)}

			{mode === 'choose' && template.kind === 'choose' && (
				<ChooseEditor rt={rt} others={others} template={template} onChange={setTemplate} />
			)}

			{mode === 'join' && template.kind === 'join' && <JoinEditor rt={rt} template={template} onChange={setTemplate} />}

			{mode === 'ai' && (
				<Stack gap="xs">
					<Textarea
						label="What should it work out?"
						placeholder="e.g. The amount after discount, rounded to whole dollars"
						autosize
						minRows={2}
						value={request}
						onChange={(e) => setRequest(e.currentTarget.value)}
					/>
					<Group>
						<Button
							size="xs"
							variant="light"
							leftSection={<IconSparkles size={14} />}
							loading={busy && !suggestion}
							disabled={!request.trim()}
							onClick={describe}
						>
							Work it out
						</Button>
					</Group>
					{!suggestion && field && (
						<Text size="xs" c="dimmed">
							Currently: {field.description ?? 'a custom calculation.'}
						</Text>
					)}
				</Stack>
			)}

			{preview && (
				<Paper withBorder p="xs" bg="var(--mantine-color-default-hover)">
					<Text size="sm">
						<b>{label.trim() || 'This field'}</b> = {preview.words}
					</Text>
				</Paper>
			)}
			{problem && (
				<Text size="sm" c="dimmed">
					{problem}
				</Text>
			)}
			{error && <Alert color="red">{error}</Alert>}
			<Group justify="flex-end">
				<Button variant="default" onClick={onCancel}>
					Cancel
				</Button>
				<Button
					disabled={!preview || !label.trim()}
					loading={busy && (mode !== 'ai' || Boolean(suggestion))}
					onClick={save}
				>
					{field ? 'Save calculation' : 'Add field'}
				</Button>
			</Group>
		</Stack>
	);
}

function ChooseEditor({
	others,
	template,
	onChange,
}: {
	rt: ResolvedRecordType;
	others: ResolvedRecordType['fields'];
	template: Extract<FormulaTemplate, { kind: 'choose' }>;
	onChange: (t: FormulaTemplate) => void;
}) {
	const numeric = typeof template.ifTrue === 'number';
	const [cel, setCel] = useState<string | undefined>(() => {
		try {
			return conditionToCel(template.when, others);
		} catch {
			return undefined;
		}
	});
	return (
		<Stack gap="xs">
			<Text size="sm" fw={500}>
				When
			</Text>
			<CelCondition
				fields={others}
				value={cel}
				emptyText="Add a condition."
				addLabel="Add a condition"
				onChange={(c) => {
					setCel(c);
					// Keep the rows, not the CEL: the template writes the CEL itself.
					const when = c ? celToCondition(c, others) : undefined;
					if (when) onChange({ ...template, when });
				}}
			/>
			<Switch
				size="xs"
				label="The values are numbers"
				checked={numeric}
				onChange={(e) =>
					onChange({
						...template,
						ifTrue: e.currentTarget.checked ? 1 : 'Yes',
						ifFalse: e.currentTarget.checked ? 0 : 'No',
					})
				}
			/>
			<Group grow>
				{numeric ? (
					<>
						<NumberInput
							size="xs"
							label="Then"
							value={template.ifTrue as number}
							onChange={(n) => onChange({ ...template, ifTrue: Number(n) || 0 })}
						/>
						<NumberInput
							size="xs"
							label="Otherwise"
							value={template.ifFalse as number}
							onChange={(n) => onChange({ ...template, ifFalse: Number(n) || 0 })}
						/>
					</>
				) : (
					<>
						<TextInput
							size="xs"
							label="Then"
							value={String(template.ifTrue)}
							onChange={(e) => onChange({ ...template, ifTrue: e.currentTarget.value })}
						/>
						<TextInput
							size="xs"
							label="Otherwise"
							value={String(template.ifFalse)}
							onChange={(e) => onChange({ ...template, ifFalse: e.currentTarget.value })}
						/>
					</>
				)}
			</Group>
		</Stack>
	);
}

function JoinEditor({
	rt,
	template,
	onChange,
}: {
	rt: ResolvedRecordType;
	template: Extract<FormulaTemplate, { kind: 'join' }>;
	onChange: (t: FormulaTemplate) => void;
}) {
	const fields = templateFields(rt.fields, 'text');
	const set = (parts: typeof template.parts) => onChange({ ...template, parts });
	return (
		<Stack gap={4}>
			{template.parts.map((p, i) => (
				<Group key={i} gap={4} wrap="nowrap">
					{'field' in p ? (
						<Select
							size="xs"
							style={{ flex: 1 }}
							allowDeselect={false}
							value={p.field}
							data={fields.map((f) => ({ value: f.name, label: f.label }))}
							onChange={(v) => v && set(template.parts.map((x, j) => (j === i ? { field: v } : x)))}
						/>
					) : (
						<TextInput
							size="xs"
							style={{ flex: 1 }}
							placeholder="Words or a space"
							value={p.text}
							onChange={(e) => set(template.parts.map((x, j) => (j === i ? { text: e.currentTarget.value } : x)))}
						/>
					)}
					<Button
						size="compact-xs"
						variant="subtle"
						color="gray"
						onClick={() => set(template.parts.filter((_, j) => j !== i))}
						aria-label="Remove"
					>
						<IconX size={14} />
					</Button>
				</Group>
			))}
			<Group gap="xs">
				<Button
					size="xs"
					variant="subtle"
					leftSection={<IconPlus size={14} />}
					disabled={!fields.length}
					onClick={() => set([...template.parts, { field: fields[0]?.name ?? '' }])}
				>
					Add a field
				</Button>
				<Button
					size="xs"
					variant="subtle"
					leftSection={<IconPlus size={14} />}
					onClick={() => set([...template.parts, { text: ' ' }])}
				>
					Add words
				</Button>
			</Group>
		</Stack>
	);
}

/**
 * Floor 2 Direct Live Calculator:
 * Opens directly on the clicked Formula, Lookup, or Rollup field with a visual equation/bridge/funnel bar
 * and a live preview evaluated on a real sample record from the app.
 */
export function DirectCalculatorPanel({
	ws,
	app,
	rt,
	fieldName,
	onShowAllFields,
}: {
	ws: string;
	app: string;
	rt: ResolvedRecordType;
	fieldName: string;
	onShowAllFields: () => void;
}) {
	const env = useRuntimeEnv();
	const tableQuery = useQuery({
		queryKey: [`draft:${ws}`, 'table', rt.table.name],
		queryFn: () => api.get<{ definition: TableDef }>(`/api/admin/v1/w/${ws}/tables/${rt.table.name}`),
	});
	const sampleQuery = useRecords(env.source, rt.name, { limit: 5 });
	const [sampleIdx, setSampleIdx] = useState(0);

	if (tableQuery.isPending) return <Loader size="sm" />;
	const fieldDef = tableQuery.data?.definition.fields.find((f) => f.name === fieldName);
	const resolvedField = rt.fields.find((f) => f.name === fieldName);
	if (!fieldDef || !resolvedField) {
		return (
			<Stack gap="sm">
				<Text size="sm" c="dimmed">
					Couldn't find that calculated field on {rt.pluralLabel}.
				</Text>
				<Button size="xs" variant="light" onClick={onShowAllFields} style={{ alignSelf: 'flex-start' }}>
					Browse all fields
				</Button>
			</Stack>
		);
	}

	const rows = sampleQuery.data?.items ?? [];
	const safeIdx = rows.length ? sampleIdx % rows.length : 0;
	const sampleRow = rows[safeIdx];
	const titleField = rt.fields.find((f) => f.role === 'title') ?? rt.fields[0];
	const sampleLabel = sampleRow && titleField ? String(sampleRow[titleField.name] ?? sampleRow.id) : undefined;

	const kindLabel = fieldDef.lookup ? 'Lookup' : fieldDef.rollup ? 'Rollup' : 'Formula';
	const refField = fieldDef.lookup ? rt.fields.find((f) => f.name === fieldDef.lookup?.reference) : undefined;
	const visualSummary = fieldDef.lookup
		? `Pulls "${fieldDef.lookup.field.replace(/_/g, ' ')}" from linked ${refField?.label ?? fieldDef.lookup.reference}`
		: fieldDef.rollup
			? `${fieldDef.rollup.fn.toUpperCase()} across linked ${fieldDef.rollup.table.replace(/_/g, ' ')}${fieldDef.rollup.field ? ` (${fieldDef.rollup.field.replace(/_/g, ' ')})` : ''}`
			: fieldDef.formulaTemplate
				? describeTemplate(fieldDef.formulaTemplate as FormulaTemplate, rt.fields)
				: fieldDef.description || 'Calculated automatically on every record';

	return (
		<Stack gap="sm">
			<Floor2IdentityBanner
				archetype="formula"
				eyebrowSuffix={`${rt.pluralLabel} · ${kindLabel}`}
				title={fieldDef.label}
				summary={
					<>
						<b>Updates automatically</b> — {visualSummary}.
					</>
				}
				actions={
					<Button size="xs" variant="default" leftSection={<IconTable size={14} />} onClick={onShowAllFields}>
						All fields
					</Button>
				}
			/>

			{/* Visual Live Equation / Bridge / Funnel Bar with Real Sample Record */}
			<Paper
				withBorder
				radius="md"
				p="sm"
				style={{
					borderColor: 'color-mix(in srgb, var(--mantine-color-yellow-6) 35%, var(--mantine-color-default-border))',
					background: 'color-mix(in srgb, var(--mantine-color-yellow-6) 6%, var(--mantine-color-body))',
				}}
			>
				<Stack gap="xs">
					<Group gap="xs" wrap="wrap" align="center" justify="space-between">
						<Group gap="xs" wrap="wrap" align="center">
							<Badge size="sm" variant="light" color="yellow">
								{kindLabel}
							</Badge>
							<Text size="sm" fw={600}>
								{visualSummary}
							</Text>
							{sampleRow && (
								<>
									<IconArrowRight size={14} color="var(--mantine-color-dimmed)" />
									<Badge size="md" variant="light" color="teal">
										<FieldValue field={resolvedField} value={sampleRow[resolvedField.name]} />
									</Badge>
								</>
							)}
						</Group>
						{rows.length > 1 && (
							<Button
								size="compact-xs"
								variant="subtle"
								color="gray"
								onClick={() => setSampleIdx((i) => (i + 1) % rows.length)}
							>
								Try another record
							</Button>
						)}
					</Group>
					{sampleRow ? (
						<Text size="xs" c="dimmed">
							Live value on <b>“{sampleLabel}”</b>
						</Text>
					) : (
						<Text size="xs" c="dimmed">
							Add a {rt.label.toLowerCase()} in the preview to see live sample results here.
						</Text>
					)}
				</Stack>
			</Paper>

			<Paper withBorder radius="md" p="sm">
				<CalculatedEditor ws={ws} app={app} rt={rt} field={fieldDef} onDone={() => {}} onCancel={onShowAllFields} />
			</Paper>
		</Stack>
	);
}
