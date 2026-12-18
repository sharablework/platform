/**
 * Design mode: who can do what in the app (§11.2), in plain words. Each role says, per data type, whether people can
 * see, add, change and delete records, which records they see, and which fields are hidden or can't be changed.
 * This is access, enforced on the server everywhere (app, API, AI); hiding a field on one screen is the layout's job.
 */
import {
	ActionIcon,
	Alert,
	Button,
	Checkbox,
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
	Title,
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

export function RolesPanel({ ws, app, onPreviewAs }: { ws: string; app: string; onPreviewAs: (as: string) => void }) {
	const env = useRuntimeEnv();
	const { def, loading, save } = useDefinition<AppDef>(ws, app, 'app', app);
	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">Roles can't be edited here.</Text>;
	const recordTypes = Object.values(env.runtime.recordTypes);
	const roles = def.roles;
	const setRoles = (next: AppRole[]) => save({ roles: next });
	const setRole = (i: number, role: AppRole) => setRoles(roles.map((r, j) => (j === i ? role : r)));
	const anyOwner = recordTypes.some((rt) => ownerFields(rt).length > 0);

	return (
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					App
				</Text>
				<Title order={4}>Who can do what</Title>
				<Text size="xs" c="dimmed">
					You and the app's other builders can always see and do everything. Everyone else gets what their roles allow,
					in the app, its API and AI chats. To hide a field on one page only, edit that page instead.
				</Text>
			</div>
			{roles.length === 0 ? (
				<Stack gap="xs">
					<Alert color="orange" variant="light">
						Right now everyone who can open the app can see, add, change and delete everything. Pick a starting point:
					</Alert>
					<Button variant="light" justify="start" onClick={() => setRoles(starterRoles('viewers', recordTypes))}>
						Everyone can look; some people can edit
					</Button>
					{anyOwner && (
						<Button variant="light" justify="start" onClick={() => setRoles(starterRoles('own', recordTypes))}>
							People work on their own records; managers see everything
						</Button>
					)}
					<Button
						variant="subtle"
						justify="start"
						onClick={() =>
							setRoles([
								{
									name: 'member',
									label: 'Member',
									default: true,
									permissions: recordTypes.map((rt) => ({ recordType: rt.name, operations: VIEW_ONLY })),
								},
							])
						}
					>
						Start with one role I'll set up myself
					</Button>
				</Stack>
			) : (
				<>
					{roles.map((role, i) => (
						<RoleCard
							key={role.name}
							role={role}
							recordTypes={recordTypes}
							onChange={(r) => setRole(i, r)}
							onRemove={() => setRoles(roles.filter((_, j) => j !== i))}
							onPreviewAs={() => onPreviewAs(`role:${role.name}`)}
						/>
					))}
					<Group gap="xs">
						<Button
							size="xs"
							variant="light"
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
										permissions: recordTypes.map((rt) => ({ recordType: rt.name, operations: VIEW_ONLY })),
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
	onChange,
	onRemove,
	onPreviewAs,
}: {
	role: AppRole;
	recordTypes: ResolvedRecordType[];
	onChange: (r: AppRole) => void;
	onRemove: () => void;
	onPreviewAs: () => void;
}) {
	const permFor = (rt: string) => role.permissions.find((p) => p.recordType === rt);
	const setPerm = (rt: string, perm: RecordTypePermission | undefined) => {
		const rest = role.permissions.filter((p) => p.recordType !== rt);
		onChange({ ...role, permissions: perm ? [...rest, perm] : rest });
	};
	return (
		<Paper withBorder p="sm">
			<Stack gap="xs">
				<Group gap="xs" wrap="nowrap">
					<TextInput
						size="xs"
						style={{ flex: 1 }}
						aria-label="Role name"
						defaultValue={role.label}
						key={role.label}
						onBlur={(e) => {
							const label = e.currentTarget.value.trim();
							if (label && label !== role.label) onChange({ ...role, label });
						}}
					/>
					<Tooltip label={`See the app as a ${role.label} would`}>
						<ActionIcon variant="light" onClick={onPreviewAs} aria-label={`Preview as ${role.label}`}>
							<IconEye size={14} />
						</ActionIcon>
					</Tooltip>
					<Tooltip label="Remove this role">
						<ActionIcon variant="subtle" color="red" onClick={onRemove} aria-label={`Remove ${role.label}`}>
							<IconTrash size={14} />
						</ActionIcon>
					</Tooltip>
				</Group>
				<Switch
					size="xs"
					label="Everyone who can open the app has this role"
					checked={Boolean(role.default)}
					onChange={(e) => {
						const next = { ...role, default: e.currentTarget.checked || undefined };
						if (!next.default) delete next.default;
						onChange(next);
					}}
				/>
				{!role.default && (
					<Text size="xs" c="dimmed">
						Give people this role when you share the app with them.
					</Text>
				)}
				<Stack gap={4}>
					{recordTypes.map((rt) => (
						<PermissionRow key={rt.name} rt={rt} perm={permFor(rt.name)} onChange={(p) => setPerm(rt.name, p)} />
					))}
				</Stack>
			</Stack>
		</Paper>
	);
}

function PermissionRow({
	rt,
	perm,
	onChange,
}: {
	rt: ResolvedRecordType;
	perm: RecordTypePermission | undefined;
	onChange: (p: RecordTypePermission | undefined) => void;
}) {
	const [open, setOpen] = useState(false);
	const ops = perm?.operations ?? NONE;
	const setOp = (key: keyof CrudFlags, on: boolean) => {
		// Adding, changing or deleting means seeing; not seeing means none of the others.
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
		readOnly.length ? `${readOnly.length} can't change` : undefined,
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
		<Paper withBorder p={6} bg="var(--mantine-color-default-hover)">
			<UnstyledButton onClick={() => setOpen((o) => !o)} disabled={!ops.read} w="100%">
				<Group gap={4} wrap="nowrap">
					{ops.read && open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
					<Text size="sm" fw={500} truncate>
						{rt.pluralLabel}
					</Text>
					<Text size="xs" c="dimmed" truncate style={{ flex: 1 }}>
						· {ops.read ? summary || 'all records, all fields' : "can't see these"}
					</Text>
				</Group>
			</UnstyledButton>
			<Group gap="md" mt={6} ml={18}>
				{OPS.map((o) => (
					<Checkbox
						key={o.key}
						size="xs"
						label={o.label}
						checked={ops[o.key]}
						onChange={(e) => setOp(o.key, e.currentTarget.checked)}
					/>
				))}
			</Group>
			<Collapse expanded={open && ops.read}>
				<Stack gap="xs" mt="sm">
					<div>
						<Text size="xs" fw={500} mb={4}>
							Which records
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
							<ConditionBuilder
								fields={rt.fields}
								value={perm.rowFilter}
								onChange={(f) => set({ rowFilter: f })}
								allowCurrentUser
								addLabel="Add a condition"
							/>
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
