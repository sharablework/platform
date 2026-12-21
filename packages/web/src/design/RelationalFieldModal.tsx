/**
 * Lookup & Rollup field builder (Design Mode & Table Editor): pull a field from a linked record (Lookup) or summarize
 * linked rows in a related table (Rollup) in plain product words, with live preview and inline validation.
 */
import {
	Alert,
	Badge,
	Button,
	Collapse,
	Group,
	Loader,
	Modal,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	Text,
	TextInput,
} from '@mantine/core';
import { check } from '@sharablework/expressions';
import {
	celSchemaFor,
	describeCondition,
	type FieldConstraints,
	type FieldDef,
	type FieldType,
	Filter,
	isNumeric,
	type LookupSpec,
	MEMBER_TARGET,
	makeField,
	type PathError,
	type ResolvedField,
	type RollupFn,
	type RollupSpec,
	type SelectOption,
	type TableDef,
	toApiName,
	validateTable,
} from '@sharablework/metadata';
import { api, recordTypeForTable } from '@sharablework/renderer';
import { IconChevronDown, IconChevronRight, IconFilter } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useOptionalRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { FIELD_TYPE_LABELS } from '../words.ts';
import { ConditionBuilder } from './ConditionBuilder.tsx';
import { problemText } from './useDefinition.ts';

export type RelationalMode = 'lookup' | 'rollup';

interface TableEnvelope {
	definition: TableDef;
	revision: number;
}

interface RelatedSource {
	key: string;
	table: TableDef;
	via: FieldDef;
}

const ORDERED_TYPES: readonly FieldType[] = ['number', 'currency', 'percent', 'date', 'datetime', 'time'];
const DATE_TYPES: readonly FieldType[] = ['date', 'datetime', 'time'];

const ROLLUP_FN_OPTIONS: { value: RollupFn; label: string }[] = [
	{ value: 'count', label: 'Count' },
	{ value: 'sum', label: 'Sum' },
	{ value: 'avg', label: 'Average' },
	{ value: 'min', label: 'Minimum' },
	{ value: 'max', label: 'Maximum' },
];

function volatileFieldNames(table: TableDef): Set<string> {
	const schema = celSchemaFor(table.fields);
	return new Set(
		table.fields
			.filter((f) => Boolean(f.lookup || f.rollup || (f.formula && check(f.formula, schema).volatile)))
			.map((f) => f.name),
	);
}

/** Convert a table's non-volatile authored fields into ResolvedField shape for ConditionBuilder. */
function toConditionFields(table: TableDef): ResolvedField[] {
	const vol = volatileFieldNames(table);
	return table.fields
		.filter((f) => !f.source?.unavailable && !vol.has(f.name))
		.map((f) => ({
			id: f.id,
			name: f.name,
			label: f.label,
			description: f.description,
			type: f.type,
			constraints: f.constraints ?? {},
			options: f.options,
			allowCustom: Boolean(f.constraints?.allowCustom),
			reference: f.reference,
			required: f.required,
			createable: f.createable,
			updateable: f.updateable,
			readOnly: !f.updateable,
			computed: Boolean(f.computed || f.formula || f.lookup || f.rollup),
			formula: f.formula,
			lookup: f.lookup,
			rollup: f.rollup,
			volatile: false,
			role: f.role,
			capabilities: f.capabilities,
			classification: f.classification,
			unique: f.unique,
		}));
}

function parseRollupFilter(raw: Record<string, unknown> | undefined): Filter | undefined {
	if (!raw) return undefined;
	const parsed = Filter.safeParse(raw);
	return parsed.success ? parsed.data : undefined;
}

function eligibleRollupFields(table: TableDef | undefined, fn: RollupFn): FieldDef[] {
	if (!table || fn === 'count') return [];
	const vol = volatileFieldNames(table);
	return table.fields.filter((f) => {
		if (f.source?.unavailable || vol.has(f.name)) return false;
		if (fn === 'sum' || fn === 'avg') return isNumeric(f.type);
		return ORDERED_TYPES.includes(f.type);
	});
}

function countFilterConditions(filter: Filter | undefined): number {
	if (!filter) return 0;
	if ('and' in filter) return filter.and.reduce((n, f) => n + countFilterConditions(f), 0);
	if ('or' in filter) return filter.or.reduce((n, f) => n + countFilterConditions(f), 0);
	if ('not' in filter) return countFilterConditions(filter.not);
	return 1;
}

function rollupSummaryVerb(fn: RollupFn, targetType: FieldType | undefined): string {
	switch (fn) {
		case 'count':
			return 'Number of';
		case 'sum':
			return 'Total of';
		case 'avg':
			return 'Average of';
		case 'min':
			return targetType && DATE_TYPES.includes(targetType) ? 'Earliest' : 'Lowest';
		case 'max':
			return targetType && DATE_TYPES.includes(targetType) ? 'Latest' : 'Highest';
	}
}

export interface RelationalFieldEditorProps {
	ws: string;
	/** App slug when inside Design Mode (refreshes the app preview in addition to Studio). */
	app?: string;
	/** Name of the table to add/edit the field on. */
	tableName: string;
	/** Current table definition when already loaded (optional; otherwise loaded from workspace tables). */
	table?: TableDef;
	/** Record type to expose a newly created field on (optional; inferred from runtime when absent). */
	recordType?: string;
	/** Existing lookup or rollup field when editing; omit to create a new field. */
	field?: FieldDef;
	/** Initial mode when creating a new field. */
	initialMode?: RelationalMode;
	/** When set, locks the mode and hides the Lookup/Rollup switcher (used inside CalculatedEditor). */
	lockedMode?: RelationalMode;
	/** Optional initial label when switching over from another editor (e.g. CalculatedEditor). */
	initialLabel?: string;
	onDone: (fieldName: string) => void;
	onCancel: () => void;
}

export function RelationalFieldEditor({
	ws,
	app,
	tableName,
	table: tableProp,
	recordType,
	field,
	initialMode,
	lockedMode,
	initialLabel,
	onDone,
	onCancel,
}: RelationalFieldEditorProps) {
	const qc = useQueryClient();
	const env = useOptionalRuntimeEnv();
	const tablesQuery = useQuery({
		queryKey: [`draft:${ws}`, 'tables'],
		queryFn: () => api.get<{ items: TableEnvelope[] }>(`/api/admin/v1/w/${ws}/tables`),
	});

	const allTables = useMemo(() => {
		const map = new Map<string, TableDef>();
		for (const item of tablesQuery.data?.items ?? []) map.set(item.definition.name, item.definition);
		if (tableProp) map.set(tableProp.name, tableProp);
		return [...map.values()];
	}, [tablesQuery.data, tableProp]);

	const tableByName = useMemo(() => new Map(allTables.map((t) => [t.name, t])), [allTables]);
	const currentTable = tableByName.get(tableName) ?? tableProp;

	// Single-cardinality reference fields on the current table pointing to one non-@member table.
	const linkFields = useMemo(
		() =>
			(currentTable?.fields ?? []).filter(
				(f) =>
					f.type === 'reference' &&
					f.reference &&
					f.reference.cardinality === 'one' &&
					f.reference.targets.length === 1 &&
					f.reference.targets[0] !== MEMBER_TARGET &&
					(!f.source?.unavailable || f.name === field?.lookup?.reference),
			),
		[currentTable, field?.lookup?.reference],
	);

	// Workspace tables that have a reference field targeting the current table.
	const relatedSources = useMemo<RelatedSource[]>(() => {
		if (!currentTable) return [];
		const out: RelatedSource[] = [];
		for (const candidate of allTables) {
			for (const via of candidate.fields) {
				if (via.type !== 'reference' || !via.reference?.targets.includes(currentTable.name)) continue;
				if (via.source?.unavailable && !(field?.rollup?.table === candidate.name && field?.rollup?.via === via.name))
					continue;
				out.push({ key: `${candidate.name}::${via.name}`, table: candidate, via });
			}
		}
		return out;
	}, [allTables, currentTable, field?.rollup?.table, field?.rollup?.via]);

	const [mode, setMode] = useState<RelationalMode>(
		lockedMode ?? (field?.rollup ? 'rollup' : field?.lookup ? 'lookup' : (initialMode ?? 'lookup')),
	);
	const [modeChosen, setModeChosen] = useState(Boolean(lockedMode || field || initialMode));
	const [label, setLabel] = useState(field?.label ?? initialLabel ?? '');

	// Lookup state
	const [linkFieldName, setLinkFieldName] = useState<string | null>(field?.lookup?.reference ?? null);
	const [lookupFieldName, setLookupFieldName] = useState<string | null>(field?.lookup?.field ?? null);

	// Rollup state
	const [sourceKey, setSourceKey] = useState<string | null>(
		field?.rollup ? `${field.rollup.table}::${field.rollup.via}` : null,
	);
	const [rollupFn, setRollupFn] = useState<RollupFn>(field?.rollup?.fn ?? 'count');
	const [rollupFieldName, setRollupFieldName] = useState<string | null>(field?.rollup?.field ?? null);
	const initialFilter = useMemo(() => parseRollupFilter(field?.rollup?.filter), [field?.rollup?.filter]);
	const [rollupFilter, setRollupFilter] = useState<Filter | undefined>(initialFilter);
	const [filterOpen, setFilterOpen] = useState(Boolean(initialFilter));

	const [busy, setBusy] = useState(false);
	const [saveError, setSaveError] = useState<string>();

	const activeMode = lockedMode ?? mode;

	// If opening fresh without an explicit initial mode and the table has no outgoing links but has incoming links,
	// open directly on Rollup so the maker immediately sees a ready-to-use builder.
	useEffect(() => {
		if (modeChosen || tablesQuery.isPending) return;
		if (linkFields.length === 0 && relatedSources.length > 0) {
			setMode('rollup');
			setModeChosen(true);
		}
	}, [modeChosen, tablesQuery.isPending, linkFields.length, relatedSources.length]);

	// Lookup derived selections
	const effectiveLinkName = linkFieldName ?? linkFields[0]?.name ?? null;
	const selectedLink = linkFields.find((f) => f.name === effectiveLinkName);
	const lookupTargetTable = selectedLink?.reference?.targets[0]
		? tableByName.get(selectedLink.reference.targets[0])
		: undefined;

	const lookupTargetFields = useMemo(() => {
		if (!lookupTargetTable) return [];
		const vol = volatileFieldNames(lookupTargetTable);
		return lookupTargetTable.fields.filter(
			(f) =>
				(!f.source?.unavailable &&
					!vol.has(f.name) &&
					!(lookupTargetTable.name === currentTable?.name && f.name === field?.name)) ||
				(selectedLink?.name === field?.lookup?.reference && f.name === field?.lookup?.field),
		);
	}, [
		lookupTargetTable,
		currentTable?.name,
		field?.name,
		field?.lookup?.reference,
		field?.lookup?.field,
		selectedLink?.name,
	]);

	const effectiveLookupFieldName =
		lookupFieldName && lookupTargetFields.some((f) => f.name === lookupFieldName)
			? lookupFieldName
			: (lookupTargetFields[0]?.name ?? null);
	const selectedLookupField = lookupTargetFields.find((f) => f.name === effectiveLookupFieldName);

	// Rollup derived selections
	const effectiveSourceKey =
		sourceKey && relatedSources.some((s) => s.key === sourceKey) ? sourceKey : (relatedSources[0]?.key ?? null);
	const selectedSource = relatedSources.find((s) => s.key === effectiveSourceKey);
	const rollupTargetFields = useMemo(
		() => eligibleRollupFields(selectedSource?.table, rollupFn),
		[selectedSource?.table, rollupFn],
	);
	const effectiveRollupFieldName =
		rollupFn === 'count'
			? null
			: rollupFieldName && rollupTargetFields.some((f) => f.name === rollupFieldName)
				? rollupFieldName
				: (rollupTargetFields[0]?.name ?? null);
	const selectedRollupField = rollupTargetFields.find((f) => f.name === effectiveRollupFieldName);

	const childConditionFields = useMemo(
		() => (selectedSource ? toConditionFields(selectedSource.table) : []),
		[selectedSource],
	);

	// Derive the field type, constraints, options, and spec for the current configuration.
	const derived = useMemo<{
		type: FieldType;
		constraints?: FieldConstraints;
		options?: SelectOption[];
		reference?: FieldDef['reference'];
		lookup?: LookupSpec;
		rollup?: RollupSpec;
	} | null>(() => {
		if (activeMode === 'lookup') {
			if (!selectedLink || !selectedLookupField) return null;
			return {
				type: selectedLookupField.type,
				constraints: selectedLookupField.constraints,
				options:
					selectedLookupField.type === 'select' || selectedLookupField.type === 'multiSelect'
						? selectedLookupField.options
						: undefined,
				reference: selectedLookupField.type === 'reference' ? selectedLookupField.reference : undefined,
				lookup: { reference: selectedLink.name, field: selectedLookupField.name },
			};
		}
		if (!selectedSource) return null;
		if (rollupFn !== 'count' && !selectedRollupField) return null;
		const spec: RollupSpec = {
			table: selectedSource.table.name,
			via: selectedSource.via.name,
			fn: rollupFn,
			...(rollupFn !== 'count' && selectedRollupField ? { field: selectedRollupField.name } : {}),
			...(rollupFilter ? { filter: rollupFilter as unknown as Record<string, unknown> } : {}),
		};
		return {
			type: rollupFn === 'count' ? 'number' : (selectedRollupField?.type ?? 'number'),
			constraints: rollupFn === 'count' ? undefined : selectedRollupField?.constraints,
			rollup: spec,
		};
	}, [activeMode, selectedLink, selectedLookupField, selectedSource, rollupFn, selectedRollupField, rollupFilter]);

	// Client-side validation via the shared pure `validateTable` so issues like live table sources,
	// duplicate/reserved names, or circular/chained lookups appear inline immediately.
	const validationErrors = useMemo<PathError[]>(() => {
		if (!currentTable || !derived) return [];
		const trimmed = label.trim();
		const candidateName = field ? field.name : trimmed ? toApiName(trimmed) : '__relational_preview__';
		const candidateLabel = trimmed || 'This field';
		const candidate = makeField({
			name: candidateName,
			label: candidateLabel,
			type: derived.type,
			constraints: derived.constraints,
			options: derived.options,
			reference: derived.reference,
			lookup: derived.lookup,
			rollup: derived.rollup,
		});
		const candidateWithId = field ? { ...candidate, id: field.id } : candidate;
		const candidateIndex = field ? currentTable.fields.findIndex((f) => f.id === field.id) : currentTable.fields.length;
		const nextFields = field
			? currentTable.fields.map((f) => (f.id === field.id ? candidateWithId : f))
			: [...currentTable.fields, candidateWithId];
		const candidateTable: TableDef = { ...currentTable, fields: nextFields };
		const prefix = `fields.${candidateIndex}`;
		return validateTable(candidateTable, {
			tableNames: () => [...tableByName.keys()],
			table: (n) => (n === currentTable.name ? candidateTable : tableByName.get(n)),
		}).filter((err) => {
			if (err.path !== prefix && !err.path.startsWith(`${prefix}.`)) return false;
			// Don't complain about placeholder name before the maker has typed a label.
			if (!trimmed && !field && err.path === `${prefix}.name`) return false;
			return true;
		});
	}, [currentTable, derived, label, field, tableByName]);

	const handleLinkChange = (nextLink: string | null) => {
		setLinkFieldName(nextLink);
		setLookupFieldName(null);
		setSaveError(undefined);
	};

	const handleSourceChange = (nextKey: string | null) => {
		setSourceKey(nextKey);
		setRollupFieldName(null);
		setRollupFilter(undefined);
		setSaveError(undefined);
	};

	const save = async () => {
		if (!currentTable || !derived || !label.trim()) return;
		setBusy(true);
		setSaveError(undefined);
		try {
			const base = `/api/admin/v1/w/${ws}`;
			const fresh = await api.get<TableEnvelope>(`${base}/tables/${currentTable.name}`);
			const trimmed = label.trim();
			const targetName = field ? field.name : toApiName(trimmed);

			let savedName = field?.name;
			if (field) {
				const patch: Record<string, unknown> = {
					label: trimmed,
					type: derived.type,
					constraints: derived.constraints ?? null,
					options: derived.options ?? null,
					reference: derived.reference ?? null,
					lookup: derived.lookup ?? null,
					rollup: derived.rollup ?? null,
					formula: null,
					formulaTemplate: null,
					required: false,
				};
				await api.put<TableEnvelope>(
					`${base}/tables/${currentTable.name}`,
					{
						fields: fresh.definition.fields.map((f) => (f.id === field.id ? { ...f, ...patch } : f)),
					},
					{ headers: { 'if-match': `"${fresh.revision}"` } },
				);
			} else {
				const before = new Set(fresh.definition.fields.map((f) => f.name));
				const newField: Record<string, unknown> = {
					name: targetName,
					label: trimmed,
					type: derived.type,
					...(derived.constraints ? { constraints: derived.constraints } : {}),
					...(derived.options ? { options: derived.options } : {}),
					...(derived.reference ? { reference: derived.reference } : {}),
					...(derived.lookup ? { lookup: derived.lookup } : {}),
					...(derived.rollup ? { rollup: derived.rollup } : {}),
				};
				const added = await api.put<TableEnvelope>(
					`${base}/tables/${currentTable.name}`,
					{ fields: [...fresh.definition.fields, newField] },
					{ headers: { 'if-match': `"${fresh.revision}"` } },
				);
				savedName = added.definition.fields.find((f) => !before.has(f.name))?.name ?? targetName;
				const rtName = recordType ?? (env ? recordTypeForTable(env.runtime, currentTable.name)?.name : undefined);
				if (rtName) {
					const rtDef = await api.get<{ definition: { fields: { field: string }[] }; revision: number }>(
						`${base}/record-types/${rtName}`,
					);
					if (!rtDef.definition.fields.some((f) => f.field === savedName)) {
						await api.put(
							`${base}/record-types/${rtName}`,
							{ fields: [...rtDef.definition.fields, { field: savedName, visible: true }] },
							{ headers: { 'if-match': `"${rtDef.revision}"` } },
						);
					}
				}
			}

			await Promise.all([
				...(app ? [qc.invalidateQueries({ queryKey: [`preview:${ws}:${app}`] })] : []),
				qc.invalidateQueries({ queryKey: [`draft:${ws}`] }),
			]);
			onDone(savedName ?? targetName);
		} catch (e) {
			setSaveError(problemText(e));
		} finally {
			setBusy(false);
		}
	};

	if (tablesQuery.isPending && !currentTable) return <Loader size="sm" />;
	if (tablesQuery.error) return <Alert color="red">{problemText(tablesQuery.error)}</Alert>;
	if (!currentTable) return <Alert color="red">Could not load this table.</Alert>;

	const labelPlaceholder =
		activeMode === 'lookup'
			? selectedLink && selectedLookupField
				? `e.g. ${selectedLink.label} ${selectedLookupField.label}`
				: 'e.g. Company tier'
			: selectedSource
				? rollupFn === 'count'
					? `e.g. Number of ${selectedSource.table.pluralLabel}`
					: selectedRollupField
						? `e.g. ${rollupSummaryVerb(rollupFn, selectedRollupField.type).replace(/ of$/, '')} ${selectedRollupField.label}`
						: 'e.g. Total pipeline'
				: 'e.g. Total pipeline';

	const filterCount = countFilterConditions(rollupFilter);
	const canSave = Boolean(label.trim() && derived && validationErrors.length === 0);

	return (
		<Stack gap="sm">
			{!lockedMode && (
				<SegmentedControl
					fullWidth
					value={activeMode}
					onChange={(v) => {
						setMode(v as RelationalMode);
						setModeChosen(true);
						setSaveError(undefined);
					}}
					data={[
						{ value: 'lookup', label: 'From a linked record (Lookup)' },
						{ value: 'rollup', label: 'Summary of linked rows (Rollup)' },
					]}
				/>
			)}

			<TextInput
				label="Field label"
				placeholder={labelPlaceholder}
				value={label}
				onChange={(e) => {
					setLabel(e.currentTarget.value);
					setSaveError(undefined);
				}}
				data-autofocus
			/>

			{activeMode === 'lookup' && (
				<Stack gap="sm">
					{linkFields.length === 0 ? (
						<Alert color="blue" variant="light">
							{currentTable.pluralLabel} doesn&apos;t have a single link to another table yet. Add a &ldquo;Link to
							another table&rdquo; field first, then you can pull fields from that linked table.
						</Alert>
					) : (
						<>
							<Select
								label="Link field"
								placeholder="Choose a link field"
								allowDeselect={false}
								value={effectiveLinkName}
								onChange={handleLinkChange}
								data={linkFields.map((f) => {
									const target = f.reference?.targets[0] ? tableByName.get(f.reference.targets[0]) : undefined;
									return {
										value: f.name,
										label: target ? `${f.label} (${target.label})` : f.label,
									};
								})}
							/>
							<Select
								label="Field to pull"
								placeholder={tablesQuery.isPending ? 'Loading fields…' : 'Choose a field from the linked table'}
								allowDeselect={false}
								searchable
								disabled={!lookupTargetTable || lookupTargetFields.length === 0}
								value={effectiveLookupFieldName}
								onChange={(v) => {
									setLookupFieldName(v);
									setSaveError(undefined);
								}}
								data={lookupTargetFields.map((f) => ({
									value: f.name,
									label: `${f.label} (${FIELD_TYPE_LABELS[f.type] ?? f.type})`,
								}))}
							/>
							{lookupTargetTable && lookupTargetFields.length === 0 && (
								<Text size="xs" c="dimmed">
									{lookupTargetTable.pluralLabel} has no fields available to pull.
								</Text>
							)}
						</>
					)}
				</Stack>
			)}

			{activeMode === 'rollup' && (
				<Stack gap="sm">
					{tablesQuery.isPending ? (
						<Group gap="xs">
							<Loader size="xs" />
							<Text size="sm" c="dimmed">
								Finding related tables…
							</Text>
						</Group>
					) : relatedSources.length === 0 ? (
						<Alert color="blue" variant="light">
							No other table links to {currentTable.pluralLabel} yet. Add a &ldquo;Link to another table&rdquo; field
							pointing to {currentTable.label} on another table first, then you can summarize its rows here.
						</Alert>
					) : (
						<>
							<Select
								label="Related table"
								placeholder="Choose a related table"
								allowDeselect={false}
								value={effectiveSourceKey}
								onChange={handleSourceChange}
								data={relatedSources.map((s) => ({
									value: s.key,
									label: `${s.table.pluralLabel} (via ${s.via.label})`,
								}))}
							/>

							<Stack gap={4}>
								<Text size="sm" fw={500}>
									Calculation
								</Text>
								<SegmentedControl
									fullWidth
									size="xs"
									value={rollupFn}
									onChange={(v) => {
										setRollupFn(v as RollupFn);
										setSaveError(undefined);
									}}
									data={ROLLUP_FN_OPTIONS}
								/>
							</Stack>

							{rollupFn !== 'count' && (
								<>
									<Select
										label="Field to summarize"
										placeholder="Choose a field"
										allowDeselect={false}
										searchable
										disabled={rollupTargetFields.length === 0}
										value={effectiveRollupFieldName}
										onChange={(v) => {
											setRollupFieldName(v);
											setSaveError(undefined);
										}}
										data={rollupTargetFields.map((f) => ({
											value: f.name,
											label: `${f.label} (${FIELD_TYPE_LABELS[f.type] ?? f.type})`,
										}))}
									/>
									{selectedSource && rollupTargetFields.length === 0 && (
										<Text size="xs" c="dimmed">
											{selectedSource.table.pluralLabel} has no{' '}
											{rollupFn === 'sum' || rollupFn === 'avg' ? 'number' : 'number or date'} fields to summarize.
										</Text>
									)}
								</>
							)}

							{selectedSource && (
								<Stack gap="xs">
									<Group gap="xs">
										<Button
											size="xs"
											variant="subtle"
											color="gray"
											px={4}
											leftSection={filterOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
											rightSection={<IconFilter size={12} />}
											onClick={() => setFilterOpen((o) => !o)}
										>
											Only include rows matching…
										</Button>
										{filterCount > 0 && (
											<Badge size="xs" variant="light">
												{filterCount} {filterCount === 1 ? 'condition' : 'conditions'}
											</Badge>
										)}
									</Group>
									<Collapse expanded={filterOpen}>
										<Paper withBorder p="xs">
											<ConditionBuilder
												fields={childConditionFields}
												value={rollupFilter}
												onChange={(f) => {
													setRollupFilter(f);
													setSaveError(undefined);
												}}
												emptyText={`Include all linked ${selectedSource.table.pluralLabel.toLowerCase()}.`}
												addLabel="Add a condition"
											/>
										</Paper>
									</Collapse>
								</Stack>
							)}
						</>
					)}
				</Stack>
			)}

			{derived && activeMode === 'lookup' && lookupTargetTable && selectedLookupField && (
				<Paper withBorder p="xs" bg="var(--mantine-color-default-hover)">
					<Stack gap={2}>
						<Text size="sm">
							Shows each {currentTable.label}&apos;s linked {lookupTargetTable.label}&apos;s{' '}
							<b>{selectedLookupField.label}</b> (updates automatically).
						</Text>
						<Text size="xs" c="dimmed">
							Result type: {FIELD_TYPE_LABELS[derived.type] ?? derived.type}
						</Text>
					</Stack>
				</Paper>
			)}

			{derived && activeMode === 'rollup' && selectedSource && (
				<Paper withBorder p="xs" bg="var(--mantine-color-default-hover)">
					<Stack gap={2}>
						<Text size="sm">
							{rollupFn === 'count' ? (
								<>
									Number of linked <b>{selectedSource.table.pluralLabel}</b>
								</>
							) : (
								<>
									{rollupSummaryVerb(rollupFn, selectedRollupField?.type)} <b>{selectedRollupField?.label}</b> across
									linked <b>{selectedSource.table.pluralLabel}</b>
								</>
							)}
							{rollupFilter ? (
								<>
									{' '}
									where <b>{describeCondition(rollupFilter, childConditionFields)}</b>
								</>
							) : null}
							.
						</Text>
						<Text size="xs" c="dimmed">
							Result type: {FIELD_TYPE_LABELS[derived.type] ?? derived.type} (updates automatically)
						</Text>
					</Stack>
				</Paper>
			)}

			{validationErrors.length > 0 && (
				<Alert color="red">
					<Stack gap={4}>
						{validationErrors.map((err, i) => (
							<Text size="sm" key={`${err.path}-${i}`}>
								{err.message}
							</Text>
						))}
					</Stack>
				</Alert>
			)}

			{saveError && <Alert color="red">{saveError}</Alert>}

			<Group justify="flex-end">
				<Button variant="default" onClick={onCancel}>
					Cancel
				</Button>
				<Button disabled={!canSave} loading={busy} onClick={save}>
					{field ? 'Save field' : activeMode === 'lookup' ? 'Add lookup field' : 'Add rollup field'}
				</Button>
			</Group>
		</Stack>
	);
}

export interface RelationalFieldModalProps {
	ws: string;
	app?: string;
	table: TableDef;
	recordType?: string;
	field?: FieldDef;
	initialMode?: RelationalMode;
	opened: boolean;
	onClose: () => void;
	onDone?: (fieldName: string) => void;
}

export function RelationalFieldModal({
	ws,
	app,
	table,
	recordType,
	field,
	initialMode,
	opened,
	onClose,
	onDone,
}: RelationalFieldModalProps) {
	const title = field
		? `Edit ${field.rollup ? 'rollup' : 'lookup'} field`
		: `Add lookup or rollup to ${table.pluralLabel}`;
	return (
		<Modal opened={opened} onClose={onClose} title={title} size="lg">
			{opened && (
				<RelationalFieldEditor
					key={field?.id ?? initialMode ?? 'new'}
					ws={ws}
					app={app}
					tableName={table.name}
					table={table}
					recordType={recordType}
					field={field}
					initialMode={initialMode}
					onCancel={onClose}
					onDone={(name) => {
						onDone?.(name);
						onClose();
					}}
				/>
			)}
		</Modal>
	);
}
