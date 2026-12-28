/**
 * A table's own editor (§7.8): its data in a spreadsheet-like grid, its fields in product words, and the sync panel
 * for a synced table. Used by the table's page in the Studio and by the table's block in the machine (§7.11).
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Checkbox,
	Group,
	Loader,
	Modal,
	Paper,
	ScrollArea,
	Select,
	Stack,
	Table,
	Tabs,
	TagsInput,
	Text,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { FieldDef, ResolvedField, ResolvedRecordType, TableDef } from '@sharablework/metadata';
import {
	ApiError,
	api,
	type RecordRow,
	recordTypeForTable,
	useRecordMutations,
	useRecords,
} from '@sharablework/renderer';
import {
	IconBooks,
	IconCalculator,
	IconExternalLink,
	IconLink,
	IconPencil,
	IconPlus,
	IconShare,
	IconShareOff,
	IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { RelationalFieldModal } from '../design/RelationalFieldModal.tsx';
import { FieldInput, referenceLabels } from '../fields/FieldInput.tsx';
import { FieldValue } from '../fields/FieldValue.tsx';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { FIELD_TYPE_LABELS, WORDS } from '../words.ts';
import { ScopeBadge, UnshareAssetModal } from './AssetScopeControls.tsx';
import { SyncPanel } from './SyncPanel.tsx';

export interface Envelope<T> {
	name: string;
	definition: T;
	revision: number;
	scope?: string | null;
	shared?: boolean;
	ownerApp?: { slug: string; name: string };
	usedBy?: { slug: string; name: string }[];
}

export function errorMessage(e: unknown): string {
	if (e instanceof ApiError) return e.errors.length ? e.errors.map((x) => x.message).join(' ') : e.message;
	return e instanceof Error ? e.message : String(e);
}
function useTableDef(ws: string, table: string) {
	return useQuery({
		queryKey: [`draft:${ws}`, 'table', table],
		queryFn: () => api.get<Envelope<TableDef>>(`/api/admin/v1/w/${ws}/tables/${table}`),
	});
}

/** The table's page in the Studio. */
export function TablePage({ ws }: { ws: string }) {
	const { table = '' } = useParams();
	const def = useTableDef(ws, table);
	if (def.isPending) return <Loader />;
	if (!def.data) return <Alert color="red">{def.error?.message}</Alert>;
	const rt = def.data.definition;
	return (
		<Stack>
			<Group justify="space-between" wrap="wrap" gap="xs">
				<Group gap="xs" wrap="wrap">
					<Title order={3}>{rt.pluralLabel}</Title>
					{!def.data.shared && <ScopeBadge ws={ws} shared={false} ownerApp={def.data.ownerApp} />}
				</Group>
				<TableShare ws={ws} table={table} />
			</Group>
			<TableEditor ws={ws} table={table} />
		</Stack>
	);
}

function TableShare({ ws, table }: { ws: string; table: string }) {
	const env = useRuntimeEnv();
	const rt = recordTypeForTable(env.runtime, table);
	return rt ? <ShareButton ws={ws} recordType={rt.name} label={rt.pluralLabel} /> : null;
}

/** A table's data and fields, with the sync panel when it is copied from a connection. */
export function TableEditor({
	ws,
	table,
	withShare = false,
	defaultTab = 'data',
	onOpenBlock,
}: {
	ws: string;
	table: string;
	withShare?: boolean;
	defaultTab?: 'data' | 'fields';
	onOpenBlock?: (ref: string) => void;
}) {
	const env = useRuntimeEnv();
	const def = useTableDef(ws, table);
	const rt = recordTypeForTable(env.runtime, table);
	if (def.isPending) return <Loader />;
	if (!def.data) return <Alert color="red">{def.error?.message}</Alert>;
	const producedBy = def.data.definition.pipeline;
	return (
		<Stack>
			{withShare && rt && (
				<Group justify="flex-end">
					<ShareButton ws={ws} recordType={rt.name} label={rt.pluralLabel} />
				</Group>
			)}
			{producedBy && (
				<Alert color="teal" variant="light">
					<Group justify="space-between" align="center" gap="sm" wrap="wrap">
						<Text size="sm">
							This read-only table is kept up to date by the data flow <b>{producedBy}</b>.
						</Text>
						{onOpenBlock && (
							<Button size="xs" variant="light" onClick={() => onOpenBlock(`pipeline:${producedBy}`)}>
								Open data flow
							</Button>
						)}
					</Group>
				</Alert>
			)}
			{def.data.definition.storage === 'synced' && <SyncPanel ws={ws} table={table} />}
			<Tabs defaultValue={defaultTab} keepMounted={false}>
				<Tabs.List>
					<Tabs.Tab value="data">Data</Tabs.Tab>
					<Tabs.Tab value="fields">{WORDS.field.many}</Tabs.Tab>
				</Tabs.List>
				<Tabs.Panel value="data" pt="md">
					{rt ? (
						<DataGrid key={rt.name + rt.fields.length} rt={rt} />
					) : (
						<Text c="dimmed">No data type uses this table yet.</Text>
					)}
				</Tabs.Panel>
				<Tabs.Panel value="fields" pt="md">
					<FieldsEditor ws={ws} envelope={def.data} recordType={rt?.name} />
				</Tabs.Panel>
			</Tabs>
		</Stack>
	);
}

/** A spreadsheet-like grid: click a cell to edit it, Enter or leaving the cell saves, Escape cancels. */
function DataGrid({ rt }: { rt: ResolvedRecordType }) {
	const env = useRuntimeEnv();
	const navigate = useNavigate();
	const [search, setSearch] = useState('');
	const [limit, setLimit] = useState(100);
	const q = useRecords(env.source, rt.name, { search: search || undefined, limit, count: true });
	const { update, remove } = useRecordMutations(env.source, rt.name);
	const [editing, setEditing] = useState<{ id: string; field: string; value: unknown } | null>(null);

	const commit = async (row: RecordRow) => {
		if (!editing) return;
		const { field, value } = editing;
		setEditing(null);
		const before = JSON.stringify(normalize(row[field]));
		if (JSON.stringify(value) === before) return;
		try {
			await update.mutateAsync({ id: row.id, values: { [field]: value }, version: row.version });
		} catch (e) {
			notifications.show({ color: 'red', title: "Couldn't save", message: errorMessage(e) });
		}
	};

	if (q.isPending) return <Loader />;
	const rows = q.data?.items ?? [];
	return (
		<Stack gap="xs">
			<Group justify="space-between">
				<TextInput
					size="xs"
					w={260}
					placeholder="Search"
					value={search}
					onChange={(e) => setSearch(e.currentTarget.value)}
				/>
				{rt.operations.create ? (
					<Button size="xs" leftSection={<IconPlus size={14} />} onClick={() => navigate(env.newPath(rt.name))}>
						Add {rt.label.toLowerCase()}
					</Button>
				) : rt.table.storage === 'live' ? (
					<Text size="xs" c="dimmed">
						Read live from its connection. Changes are made there.
					</Text>
				) : rt.table.storage === 'synced' ? (
					<Text size="xs" c="dimmed">
						Copied from its connection. Changes are made there.
					</Text>
				) : null}
			</Group>
			<Paper withBorder>
				<ScrollArea>
					<Table
						withColumnBorders
						verticalSpacing={4}
						horizontalSpacing="xs"
						style={{ minWidth: rt.fields.length * 160 }}
					>
						<Table.Thead>
							<Table.Tr>
								{rt.fields.map((f) => (
									<Table.Th key={f.name} style={{ whiteSpace: 'nowrap' }}>
										<Group gap={4} wrap="nowrap">
											<Text size="sm" fw={600}>
												{f.label}
											</Text>
											{f.computed && (
												<Tooltip
													label={
														f.lookup
															? 'Lookup from linked record'
															: f.rollup
																? 'Rollup of linked rows'
																: 'Calculated automatically'
													}
												>
													<IconCalculator size={14} color="var(--mantine-color-dimmed)" />
												</Tooltip>
											)}
										</Group>
									</Table.Th>
								))}
								<Table.Th w={70} />
							</Table.Tr>
						</Table.Thead>
						<Table.Tbody>
							{rows.map((row) => (
								<Table.Tr key={row.id}>
									{rt.fields.map((f) => {
										const active = editing?.id === row.id && editing.field === f.name;
										return (
											<Table.Td
												key={f.name}
												onClick={() =>
													!active &&
													f.updateable &&
													setEditing({ id: row.id, field: f.name, value: normalize(row[f.name]) })
												}
												style={{ cursor: f.updateable ? 'text' : 'default', minWidth: 140, maxWidth: 280, height: 36 }}
												bg={f.updateable ? undefined : 'var(--mantine-color-default-hover)'}
											>
												{active ? (
													<CellEditor
														field={f}
														row={row}
														value={editing.value}
														set={(v) => setEditing({ ...editing, value: v })}
														commit={() => commit(row)}
														cancel={() => setEditing(null)}
													/>
												) : (
													<FieldValue field={f} value={row[f.name]} record={row} compact />
												)}
											</Table.Td>
										);
									})}
									<Table.Td>
										<Group gap={2} wrap="nowrap">
											<Tooltip label="Open">
												<span style={{ display: 'inline-flex' }}>
													<ActionIcon
														variant="subtle"
														size="sm"
														component={Link}
														to={env.recordPath(rt.name, row.id)}
														aria-label="Open"
													>
														<IconExternalLink size={14} />
													</ActionIcon>
												</span>
											</Tooltip>
											{rt.operations.delete && (
												<Tooltip label="Delete">
													<ActionIcon
														variant="subtle"
														color="red"
														size="sm"
														onClick={() => remove.mutate(row.id)}
														aria-label="Delete"
													>
														<IconTrash size={14} />
													</ActionIcon>
												</Tooltip>
											)}
										</Group>
									</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
				</ScrollArea>
			</Paper>
			<Group justify="space-between">
				<Text size="xs" c="dimmed">
					{q.data?.total ?? rows.length} {WORDS.record.many.toLowerCase()}
				</Text>
				{q.data?.nextCursor && (
					<Button size="xs" variant="default" onClick={() => setLimit((l) => l + 100)}>
						Show more
					</Button>
				)}
			</Group>
		</Stack>
	);
}

/** Form-shaped values: references as ids. */
function normalize(v: unknown): unknown {
	if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' && 'id' in x ? (x as { id: string }).id : x));
	if (v && typeof v === 'object' && 'id' in v) return (v as { id: string }).id;
	return v ?? null;
}

function CellEditor({
	field,
	row,
	value,
	set,
	commit,
	cancel,
}: {
	field: ResolvedField;
	row: RecordRow;
	value: unknown;
	set: (v: unknown) => void;
	commit: () => void;
	cancel: () => void;
}) {
	const instant =
		field.type === 'boolean' || field.type === 'select' || field.type === 'reference' || field.type === 'date';
	return (
		<fieldset
			style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}
			onKeyDown={(e) => {
				if (e.key === 'Enter' && field.type !== 'longText') commit();
				if (e.key === 'Escape') cancel();
			}}
			onBlur={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !instant) commit();
			}}
		>
			<FieldInput
				field={field}
				value={value}
				bare
				autoFocus
				labels={referenceLabels(row[field.name])}
				onChange={(v) => {
					set(v);
					if (instant) setTimeout(commit, 0);
				}}
			/>
		</fieldset>
	);
}

// ---------------------------------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------------------------------

function FieldsEditor({ ws, envelope, recordType }: { ws: string; envelope: Envelope<TableDef>; recordType?: string }) {
	const qc = useQueryClient();
	const table = envelope.definition;
	const [opened, modal] = useDisclosure();
	const [relational, setRelational] = useState<{ opened: boolean; field?: FieldDef }>({ opened: false });
	const save = useMutation({
		mutationFn: (fields: unknown[]) =>
			api.put(
				`/api/admin/v1/w/${ws}/tables/${table.name}`,
				{ fields },
				{ headers: { 'if-match': `"${envelope.revision}"` } },
			),
		onSuccess: () => qc.invalidateQueries({ queryKey: [`draft:${ws}`] }),
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't save", message: errorMessage(e) }),
	});
	const rename = (f: FieldDef, label: string) => {
		if (!label.trim() || label === f.label) return;
		save.mutate(table.fields.map((x) => (x.id === f.id ? { ...x, label } : x)));
	};
	const toggleRequired = (f: FieldDef) =>
		save.mutate(table.fields.map((x) => (x.id === f.id ? { ...x, required: !x.required } : x)));
	const removeField = (f: FieldDef) => save.mutate(table.fields.filter((x) => x.id !== f.id));

	return (
		<Stack>
			<Paper withBorder>
				<Table verticalSpacing="xs">
					<Table.Thead>
						<Table.Tr>
							<Table.Th>Name</Table.Th>
							<Table.Th>Type</Table.Th>
							<Table.Th>Required</Table.Th>
							<Table.Th w={76} />
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{table.fields.map((f) => (
							<Table.Tr key={f.id}>
								<Table.Td>
									<TextInput
										variant="unstyled"
										defaultValue={f.label}
										onBlur={(e) => rename(f, e.currentTarget.value)}
										onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
									/>
								</Table.Td>
								<Table.Td>
									<Group gap={6}>
										<Text size="sm">{FIELD_TYPE_LABELS[f.type] ?? f.type}</Text>
										{f.formula && (
											<Badge size="xs" variant="light" color="gray">
												Calculated
											</Badge>
										)}
										{f.lookup && (
											<Badge size="xs" variant="light" color="indigo">
												Lookup
											</Badge>
										)}
										{f.rollup && (
											<Badge size="xs" variant="light" color="teal">
												Rollup
											</Badge>
										)}
										{f.type === 'reference' && (
											<Badge size="xs" variant="light">
												{f.reference?.targets[0] === '@member' ? 'people' : f.reference?.targets[0]}
											</Badge>
										)}
										{f.options && (
											<Text size="xs" c="dimmed" truncate maw={240}>
												{f.options.map((o) => o.label).join(', ')}
											</Text>
										)}
									</Group>
								</Table.Td>
								<Table.Td>
									<Checkbox
										checked={f.required}
										disabled={Boolean(f.formula || f.lookup || f.rollup)}
										onChange={() => toggleRequired(f)}
										aria-label="Required"
									/>
								</Table.Td>
								<Table.Td>
									<Group gap={2} wrap="nowrap" justify="flex-end">
										{(f.lookup || f.rollup) && (
											<Tooltip label={`Edit ${f.rollup ? 'rollup' : 'lookup'}`}>
												<ActionIcon
													variant="subtle"
													color="gray"
													onClick={() => setRelational({ opened: true, field: f })}
													aria-label={`Edit ${f.label}`}
												>
													<IconPencil size={14} />
												</ActionIcon>
											</Tooltip>
										)}
										<Tooltip label="Remove field">
											<ActionIcon variant="subtle" color="red" onClick={() => removeField(f)} aria-label="Remove field">
												<IconTrash size={14} />
											</ActionIcon>
										</Tooltip>
									</Group>
								</Table.Td>
							</Table.Tr>
						))}
					</Table.Tbody>
				</Table>
			</Paper>
			<Group>
				<Button leftSection={<IconPlus size={14} />} variant="light" onClick={modal.open} loading={save.isPending}>
					Add a field
				</Button>
				<Button
					leftSection={<IconLink size={14} />}
					variant="default"
					onClick={() => setRelational({ opened: true })}
					loading={save.isPending}
				>
					Add lookup or rollup
				</Button>
			</Group>
			<AddFieldModal
				opened={opened}
				onClose={modal.close}
				onAdd={(f) => {
					save.mutate([...table.fields, f]);
					modal.close();
				}}
			/>
			<RelationalFieldModal
				ws={ws}
				table={table}
				recordType={recordType}
				field={relational.field}
				opened={relational.opened}
				onClose={() => setRelational({ opened: false })}
			/>
		</Stack>
	);
}

function AddFieldModal({
	opened,
	onClose,
	onAdd,
}: {
	opened: boolean;
	onClose: () => void;
	onAdd: (f: Record<string, unknown>) => void;
}) {
	const env = useRuntimeEnv();
	const [label, setLabel] = useState('');
	const [type, setType] = useState<string>('text');
	const [options, setOptions] = useState<string[]>([]);
	const [target, setTarget] = useState<string | null>(null);
	const [many, setMany] = useState(false);
	const [required, setRequired] = useState(false);
	const tables = [...new Set(Object.values(env.runtime.recordTypes).map((r) => r.table.name))];
	const valid =
		label.trim() && (type !== 'reference' || target) && (!['select', 'multiSelect'].includes(type) || options.length);
	const submit = () => {
		onAdd({
			label: label.trim(),
			type,
			required,
			...(['select', 'multiSelect'].includes(type) ? { options } : {}),
			...(type === 'reference' ? { reference: { targets: [target], cardinality: many ? 'many' : 'one' } } : {}),
		});
		setLabel('');
		setOptions([]);
		setTarget(null);
		setRequired(false);
	};
	return (
		<Modal opened={opened} onClose={onClose} title="Add a field">
			<Stack>
				<TextInput
					label="Name"
					placeholder="e.g. Renewal date"
					value={label}
					onChange={(e) => setLabel(e.currentTarget.value)}
					data-autofocus
				/>
				<Select
					label="Type"
					value={type}
					onChange={(v) => setType(v ?? 'text')}
					data={Object.entries(FIELD_TYPE_LABELS).map(([value, l]) => ({ value, label: l }))}
					allowDeselect={false}
				/>
				{['select', 'multiSelect'].includes(type) && (
					<TagsInput label="Choices" description="Press Enter after each one." value={options} onChange={setOptions} />
				)}
				{type === 'reference' && (
					<>
						<Select
							label="Links to"
							value={target}
							onChange={setTarget}
							data={[
								{ value: '@member', label: 'People in this workspace' },
								...tables.map((t) => ({ value: t, label: t })),
							]}
						/>
						<Checkbox label="Allow more than one" checked={many} onChange={(e) => setMany(e.currentTarget.checked)} />
					</>
				)}
				<Checkbox label="Required" checked={required} onChange={(e) => setRequired(e.currentTarget.checked)} />
				<Group justify="flex-end">
					<Button variant="default" onClick={onClose}>
						Cancel
					</Button>
					<Button disabled={!valid} onClick={submit}>
						Add field
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}

/** Share or unshare a data type / table with the workspace Library (§8.7). */
function ShareButton({ ws, recordType, label }: { ws: string; recordType: string; label: string }) {
	const qc = useQueryClient();
	const [unshareOpened, unshareModal] = useDisclosure(false);
	const assets = useQuery({
		queryKey: [`draft:${ws}`, 'assets'],
		queryFn: () => api.get<{ items: { asset: string }[] }>(`/api/admin/v1/w/${ws}/assets`),
	});
	const share = useMutation({
		mutationFn: () => api.post(`/api/admin/v1/w/${ws}/assets/recordType:${recordType}/share`),
		onSuccess: () => {
			notifications.show({ message: `${label} is in the Library. Other apps can use it now.`, color: 'teal' });
			qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't share", message: errorMessage(e) }),
	});
	const sharedAssetKey = assets.data?.items.some((a) => a.asset === `recordType:${recordType}`)
		? `recordType:${recordType}`
		: assets.data?.items.some((a) => a.asset === `table:${recordType}`)
			? `table:${recordType}`
			: undefined;
	if (sharedAssetKey) {
		return (
			<>
				<Group gap={6} wrap="nowrap">
					<Badge variant="light" color="teal" leftSection={<IconBooks size={12} />}>
						In the Library
					</Badge>
					<Tooltip label="Remove from the Library (blocked if other apps depend on it)">
						<Button size="xs" variant="default" leftSection={<IconShareOff size={14} />} onClick={unshareModal.open}>
							Unshare
						</Button>
					</Tooltip>
				</Group>
				<UnshareAssetModal
					ws={ws}
					asset={sharedAssetKey}
					title={label}
					opened={unshareOpened}
					onClose={unshareModal.close}
				/>
			</>
		);
	}
	return (
		<Tooltip label="Let other apps in this workspace use it">
			<Button
				size="xs"
				variant="default"
				leftSection={<IconShare size={14} />}
				loading={share.isPending}
				onClick={() => share.mutate()}
			>
				Share
			</Button>
		</Tooltip>
	);
}
