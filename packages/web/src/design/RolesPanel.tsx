/**
 * Design mode & Floor 2 Access Shield: who can do what in the app (§11.2), in plain words.
 *
 * When opened from a specific Floor 2 Data Type (`focusRecordType`), scopes immediately to a scannable
 * 1-row-per-role pill matrix for that data type (`See`, `Add`, `Change`, `Delete` + active restriction summary)
 * with a 1-click toggle to view all data types across the app.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Collapse,
	Group,
	Loader,
	MultiSelect,
	Paper,
	SegmentedControl,
	Stack,
	Switch,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import {
	type AppDef,
	type AppRole,
	type CrudFlags,
	describeCondition,
	MEMBER_TARGET,
	type RecordTypePermission,
	type ResolvedField,
	type ResolvedRecordType,
} from '@sharablework/metadata';
import { IconChevronDown, IconChevronRight, IconEye, IconPlus, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { ConditionBuilder } from './ConditionBuilder.tsx';
import { Floor2IdentityBanner } from './Floor2ConfigShell.tsx';
import { useDefinition } from './useDefinition.ts';

const OPS: { key: keyof CrudFlags; label: string }[] = [
	{ key: 'read', label: 'See' },
	{ key: 'create', label: 'Add' },
	{ key: 'update', label: 'Change' },
	{ key: 'delete', label: 'Delete' },
];
const NONE: CrudFlags = { create: false, read: false, update: false, delete: false };
const ALL: CrudFlags = { create: true, read: true, update: true, delete: true };
const VIEW_ONLY: CrudFlags = { create: false, read: true, update: false, delete: false };

/** A role's stable name from its label: names never change after, so renaming a role is safe. */
export function roleName(label: string, taken: string[]): string {
	const base =
		label
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '_')
			.replace(/^_+|_+$/g, '')
			.replace(/^([^a-z])/, 'r_$1') || 'role';
	let name = base;
	for (let i = 2; taken.includes(name); i++) name = `${base}_${i}`;
	return name;
}

/** Fields that hold a workspace member, for "only their own records". */
export function ownerFields(rt: ResolvedRecordType): ResolvedField[] {
	return rt.fields.filter(
		(f) => f.type === 'reference' && f.reference?.targets.includes(MEMBER_TARGET) && f.reference.cardinality === 'one',
	);
}

/** Common setups, so a maker starts from something sensible rather than a blank grid. */
export function starterRoles(kind: 'viewers' | 'own', recordTypes: ResolvedRecordType[]): AppRole[] {
	const each = (ops: CrudFlags, own = false): RecordTypePermission[] =>
		recordTypes.map((rt) => {
			const owner = own ? ownerFields(rt)[0] : undefined;
			return {
				recordType: rt.name,
				operations: owner ? { ...ops, delete: false } : own ? VIEW_ONLY : ops,
				...(owner
					? { rowFilter: { field: owner.name, op: 'eq' as const, value: { context: 'currentUser' as const } } }
					: {}),
			};
		});
	if (kind === 'viewers')
		return [
			{ name: 'viewer', label: 'Viewer', default: true, permissions: each(VIEW_ONLY) },
			{ name: 'editor', label: 'Editor', permissions: each(ALL) },
		];
	return [
		{ name: 'member', label: 'Member', default: true, permissions: each({ ...ALL, delete: false }, true) },
		{ name: 'manager', label: 'Manager', permissions: each(ALL) },
	];
}

export function RolesPanel({
	ws,
	app,
	focusRecordType,
	onPreviewAs,
}: {
	ws: string;
	app: string;
	/** Optional data type name to scope the matrix to first (with a toggle to show all data types). */
	focusRecordType?: string;
	onPreviewAs: (as: string) => void;
}) {
	const env = useRuntimeEnv();
	const { def, loading, save } = useDefinition<AppDef>(ws, app, 'app', app);
	const [showAllTypes, setShowAllTypes] = useState(!focusRecordType);

	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">Roles can't be edited here.</Text>;
	const allRecordTypes = Object.values(env.runtime.recordTypes);
	const focusedRt = focusRecordType ? env.runtime.recordTypes[focusRecordType] : undefined;
	const visibleRecordTypes = !showAllTypes && focusedRt ? [focusedRt] : allRecordTypes;
	const roles = def.roles;
	const setRoles = (next: AppRole[]) => save({ roles: next });
	const setRole = (i: number, role: AppRole) => setRoles(roles.map((r, j) => (j === i ? role : r)));
	const anyOwner = allRecordTypes.some((rt) => ownerFields(rt).length > 0);

	return (
		<Stack gap="sm">
			<Floor2IdentityBanner
				archetype="access"
				eyebrowSuffix={focusedRt && !showAllTypes ? focusedRt.pluralLabel : 'App Roles'}
				title={focusedRt && !showAllTypes ? `Who can see & change ${focusedRt.pluralLabel}` : 'Who can do what'}
				summary="Builders always have full access. Everyone else gets what their roles allow — enforced in screens, APIs, and AI chats."
				actions={
					focusedRt && allRecordTypes.length > 1 ? (
						<Button size="xs" variant="default" onClick={() => setShowAllTypes((s) => !s)}>
							{showAllTypes ? `Focus on ${focusedRt.pluralLabel}` : `All data types (${allRecordTypes.length})`}
						</Button>
					) : undefined
				}
			/>

			{roles.length === 0 ? (
				<Paper withBorder radius="md" p="sm">
					<Stack gap="xs">
						<Alert color="orange" variant="light" p="xs">
							Right now everyone who can open the app can see, add, change and delete everything. Pick a starting point:
						</Alert>
						<Button
							variant="light"
							justify="start"
							size="xs"
							onClick={() => setRoles(starterRoles('viewers', allRecordTypes))}
						>
							Everyone can look; some people can edit
						</Button>
						{anyOwner && (
							<Button
								variant="light"
								justify="start"
								size="xs"
								onClick={() => setRoles(starterRoles('own', allRecordTypes))}
							>
								People work on their own records; managers see everything
							</Button>
						)}
						<Button
							variant="subtle"
							justify="start"
							size="xs"
							onClick={() =>
								setRoles([
									{
										name: 'member',
										label: 'Member',
										default: true,
										permissions: allRecordTypes.map((rt) => ({ recordType: rt.name, operations: VIEW_ONLY })),
									},
								])
							}
						>
							Start with one role I'll set up myself
						</Button>
					</Stack>
				</Paper>
			) : (
				<>
					{roles.map((role, i) => (
						<RoleCard
							key={role.name}
							role={role}
							recordTypes={visibleRecordTypes}
							compactSingleType={Boolean(focusedRt && !showAllTypes)}
							onChange={(r) => setRole(i, r)}
							onRemove={() => setRoles(roles.filter((_, j) => j !== i))}
							onPreviewAs={() => onPreviewAs(`role:${role.name}`)}
						/>
					))}
					<Group justify="space-between" align="center" wrap="wrap" gap="xs">
						<Button
							size="xs"
							variant="light"
							radius="xl"
							leftSection={<IconPlus size={14} />}
							onClick={() =>
								setRoles([
									...roles,
									{
										name: roleName(
											'New role',
											roles.map((r) => r.name),
										),
										label: 'New role',
										permissions: allRecordTypes.map((rt) => ({ recordType: rt.name, operations: VIEW_ONLY })),
									},
								])
							}
						>
							Add a role
						</Button>
						<Button size="xs" variant="subtle" color="red" onClick={() => setRoles([])}>
							Remove all roles
						</Button>
					</Group>
				</>
			)}
		</Stack>
	);
}

function RoleCard({
	role,
	recordTypes,
	compactSingleType,
	onChange,
	onRemove,
	onPreviewAs,
}: {
	role: AppRole;
	recordTypes: ResolvedRecordType[];
	compactSingleType: boolean;
	onChange: (r: AppRole) => void;
	onRemove: () => void;
	onPreviewAs: () => void;
}) {
	const [editingName, setEditingName] = useState(false);
	const permFor = (rt: string) => role.permissions.find((p) => p.recordType === rt);
	const setPerm = (rt: string, perm: RecordTypePermission | undefined) => {
		const rest = role.permissions.filter((p) => p.recordType !== rt);
		onChange({ ...role, permissions: perm ? [...rest, perm] : rest });
	};

	return (
		<Paper withBorder radius="md" p="sm">
			<Stack gap="xs">
				<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
					{editingName || !compactSingleType ? (
						<TextInput
							size="xs"
							style={{ flex: 1, maxWidth: 260 }}
							aria-label="Role name"
							defaultValue={role.label}
							key={role.label}
							onBlur={(e) => {
								const label = e.currentTarget.value.trim();
								if (label && label !== role.label) onChange({ ...role, label });
								setEditingName(false);
							}}
						/>
					) : (
						<Group gap="xs" wrap="wrap" align="center">
							<UnstyledButton onClick={() => setEditingName(true)}>
								<Text size="sm" fw={700}>
									{role.label}
								</Text>
							</UnstyledButton>
							{role.default && (
								<Badge size="xs" variant="light" color="grape">
									Default role
								</Badge>
							)}
						</Group>
					)}

					<Group gap={4} wrap="nowrap">
						<Switch
							size="xs"
							label="Default"
							checked={Boolean(role.default)}
							onChange={(e) => {
								const next = { ...role, default: e.currentTarget.checked || undefined };
								if (!next.default) delete next.default;
								onChange(next);
							}}
						/>
						<Tooltip label={`See the app as a ${role.label} would`}>
							<ActionIcon variant="light" size="sm" onClick={onPreviewAs} aria-label={`Preview as ${role.label}`}>
								<IconEye size={14} />
							</ActionIcon>
						</Tooltip>
						<Tooltip label="Remove this role">
							<ActionIcon variant="subtle" color="red" size="sm" onClick={onRemove} aria-label={`Remove ${role.label}`}>
								<IconTrash size={14} />
							</ActionIcon>
						</Tooltip>
					</Group>
				</Group>

				<Stack gap={6}>
					{recordTypes.map((rt) => (
						<PermissionRow
							key={rt.name}
							rt={rt}
							perm={permFor(rt.name)}
							compactSingleType={compactSingleType}
							onChange={(p) => setPerm(rt.name, p)}
						/>
					))}
				</Stack>
			</Stack>
		</Paper>
	);
}

function PermissionRow({
	rt,
	perm,
	compactSingleType,
	onChange,
}: {
	rt: ResolvedRecordType;
	perm: RecordTypePermission | undefined;
	compactSingleType: boolean;
	onChange: (p: RecordTypePermission | undefined) => void;
}) {
	const [open, setOpen] = useState(false);
	const ops = perm?.operations ?? NONE;
	const setOp = (key: keyof CrudFlags, on: boolean) => {
		let next = { ...ops, [key]: on };
		if (key !== 'read' && on) next.read = true;
		if (key === 'read' && !on) next = NONE;
		if (!Object.values(next).some(Boolean)) return onChange(undefined);
		onChange({ ...(perm ?? { recordType: rt.name }), operations: next });
	};
	const hidden = perm?.hiddenFields ?? [];
	const readOnly = perm?.readOnlyFields ?? [];
	const fieldData = rt.fields.map((f) => ({ value: f.name, label: f.label }));
	const editable = rt.fields.filter((f) => !f.computed).map((f) => ({ value: f.name, label: f.label }));
	const summary = [
		perm?.rowFilter ? `only ${describeCondition(perm.rowFilter, rt.fields).toLowerCase()}` : undefined,
		hidden.length ? `${hidden.length} hidden` : undefined,
		readOnly.length ? `${readOnly.length} read-only` : undefined,
	]
		.filter(Boolean)
		.join(' · ');

	const set = (patch: Partial<RecordTypePermission>) => {
		if (!perm) return;
		const next = { ...perm, ...patch } as Record<string, unknown>;
		for (const [k, v] of Object.entries(patch))
			if (v === undefined || (Array.isArray(v) && v.length === 0)) delete next[k];
		onChange(next as RecordTypePermission);
	};

	return (
		<Paper withBorder radius="sm" p="xs" bg="var(--mantine-color-default-hover)">
			<Group justify="space-between" align="center" wrap="wrap" gap="xs">
				<UnstyledButton onClick={() => setOpen((o) => !o)} disabled={!ops.read} style={{ flex: 1, minWidth: 150 }}>
					<Group gap={6} wrap="nowrap">
						{ops.read && open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
						{!compactSingleType && (
							<Text size="xs" fw={600} truncate>
								{rt.pluralLabel}
							</Text>
						)}
						<Text size="xs" c={summary ? 'grape' : 'dimmed'} fw={summary ? 600 : 400} truncate>
							{ops.read ? summary || 'All records, all fields · click to restrict' : "Can't see these"}
						</Text>
					</Group>
				</UnstyledButton>

				{/* Scannable Pill Toggles */}
				<Group gap={6} wrap="wrap">
					{OPS.map((o) => (
						<Button
							key={o.key}
							size="compact-xs"
							radius="xl"
							variant={ops[o.key] ? 'filled' : 'default'}
							color={ops[o.key] ? 'grape' : undefined}
							onClick={() => setOp(o.key, !ops[o.key])}
							aria-pressed={ops[o.key]}
						>
							{o.label}
						</Button>
					))}
				</Group>
			</Group>

			<Collapse expanded={open && ops.read}>
				<Stack gap="xs" mt="xs" pt="xs" style={{ borderTop: '1px dashed var(--mantine-color-default-border)' }}>
					<div>
						<Text size="xs" fw={500} mb={4}>
							Which records can they see?
						</Text>
						<SegmentedControl
							size="xs"
							value={perm?.rowFilter ? 'some' : 'all'}
							data={[
								{ value: 'all', label: 'All of them' },
								{ value: 'some', label: 'Only some' },
							]}
							onChange={(v) => {
								if (v === 'all') return set({ rowFilter: undefined });
								const owner = ownerFields(rt)[0];
								set({
									rowFilter: owner
										? { field: owner.name, op: 'eq', value: { context: 'currentUser' } }
										: { field: rt.fields[0]?.name ?? 'id', op: 'isNotEmpty' },
								});
							}}
						/>
						{perm?.rowFilter && (
							<div style={{ marginTop: 6 }}>
								<ConditionBuilder
									fields={rt.fields}
									value={perm.rowFilter}
									onChange={(f) => set({ rowFilter: f })}
									allowCurrentUser
									addLabel="Add a condition"
								/>
							</div>
						)}
					</div>
					<MultiSelect
						size="xs"
						label="Fields they can't see"
						placeholder={hidden.length ? undefined : 'None'}
						data={fieldData}
						value={hidden}
						onChange={(v) => set({ hiddenFields: v })}
					/>
					{(ops.create || ops.update) && (
						<MultiSelect
							size="xs"
							label="Fields they can see but not change"
							placeholder={readOnly.length ? undefined : 'None'}
							data={editable.filter((f) => !hidden.includes(f.value))}
							value={readOnly}
							onChange={(v) => set({ readOnlyFields: v })}
						/>
					)}
				</Stack>
			</Collapse>
		</Paper>
	);
}
