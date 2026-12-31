/**
 * The editors that open inside a block in the machine (§7.11) for blocks design mode has no panel for: the app's
 * AI assistants and data API, a custom block's code, Sharable storage, and the note on blocks the workspace owns.
 * The rest reuse the Studio's own editors (tables, automations, data flows, connections, data rules, keys, domain).
 */
import {
	Alert,
	Badge,
	Button,
	Checkbox,
	Code,
	Collapse,
	Group,
	Loader,
	NavLink,
	Paper,
	ScrollArea,
	Select,
	Stack,
	Switch,
	Text,
	Textarea,
} from '@mantine/core';
import type { AppDef, Audience, RecordTypeDef } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { IconBuildingCommunity, IconChevronDown, IconChevronRight, IconCode, IconSparkles } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Floor2IdentityBanner } from '../design/Floor2ConfigShell.tsx';
import { useDefinition } from '../design/useDefinition.ts';
import { ApiKeysView } from './ApiKeysView.tsx';

export { ExternalFrontendEditor } from './ExternalFrontendEditor.tsx';

/** Above the editor of a block the workspace owns: changing it changes it for every app that uses it. */
export function WorkspaceNote({ thing, usedBy }: { thing: string; usedBy?: string[] }) {
	return (
		<Alert color="indigo" variant="light" icon={<IconBuildingCommunity size={16} />} p="xs">
			<Text size="sm">
				This is the workspace's {thing}. Changes apply to every app that uses it
				{usedBy?.length ? `: this one, ${usedBy.join(', ')}.` : ', not only this one.'}
			</Text>
		</Alert>
	);
}

/** Who a surface is for: the app's own audience, or a narrower one of its own. */
const AUDIENCES = [
	{ value: 'app', label: 'The same people as the app' },
	{ value: 'private', label: 'Only me' },
	{ value: 'workspace', label: 'Everyone in the workspace' },
	{ value: 'authenticated', label: 'Signed-in people' },
];

function audienceValue(a: Audience | undefined): string {
	return a && AUDIENCES.some((x) => x.value === a.kind) ? a.kind : 'app';
}

function audienceOf(v: string): Audience | undefined {
	if (v === 'private') return { kind: 'private' };
	if (v === 'workspace') return { kind: 'workspace' };
	if (v === 'authenticated') return { kind: 'authenticated', external: false };
	return undefined;
}

function SurfaceAudience({
	audience,
	onChange,
	description,
}: {
	audience: Audience | undefined;
	onChange: (a: Audience | undefined) => void;
	description: string;
}) {
	const v = audienceValue(audience);
	// An audience this picker doesn't offer (specific people, anyone) shows as it is until another is chosen.
	const other = Boolean(audience) && v === 'app';
	return (
		<Select
			size="xs"
			label="Who can use it"
			description={description}
			allowDeselect={false}
			data={other ? [...AUDIENCES, { value: 'other', label: `As set by the AI (${audience?.kind})` }] : AUDIENCES}
			value={other ? 'other' : v}
			onChange={(x) => x && x !== 'other' && onChange(audienceOf(x))}
		/>
	);
}

/** The app's data API: on or off, who may use it, and its keys. */
export function DataApiEditor({ ws, app }: { ws: string; app: string }) {
	const { def, loading, save } = useDefinition<AppDef>(ws, app, 'app', app);
	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">This app can't be changed here.</Text>;
	const setApi = (patch: Partial<AppDef['api']>) => {
		const next = { ...def.api, ...patch };
		if (!next.audience) delete next.audience;
		save({ api: next });
	};
	return (
		<Stack gap="md">
			<Switch
				label="Programs can use this app's data"
				description="Turned off, the data API answers no one and its keys stop working."
				checked={def.api.enabled}
				onChange={(e) => setApi({ enabled: e.currentTarget.checked })}
			/>
			{def.api.enabled && (
				<SurfaceAudience
					audience={def.api.audience}
					onChange={(audience) => setApi({ audience })}
					description="Programs act as the person whose key or sign-in they use, and only reach what that person can."
				/>
			)}
			<Text size="xs" c="dimmed">
				Changes here take effect when you publish.
			</Text>
			{def.api.enabled && <ApiKeysView ws={ws} app={app} />}
		</Stack>
	);
}

/** The app's AI assistants (the App MCP): on or off, who, what they are told, and which data they may use. */
export function AiAssistantsEditor({ ws, app }: { ws: string; app: string }) {
	const { def, loading, save } = useDefinition<AppDef>(ws, app, 'app', app);
	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">This app can't be changed here.</Text>;
	const setMcp = (patch: Partial<AppDef['mcp']>) => {
		const next = { ...def.mcp, ...patch };
		if (!next.audience) delete next.audience;
		if (!next.instructions) delete next.instructions;
		save({ mcp: next });
	};
	const types = def.assets.filter((a) => a.startsWith('recordType:')).map((a) => a.slice('recordType:'.length));
	return (
		<Stack gap="md">
			<Switch
				label="Claude and other AI assistants can use this app"
				description="People add the app to their assistant; it works as them, with their access."
				checked={def.mcp.enabled}
				onChange={(e) => setMcp({ enabled: e.currentTarget.checked })}
			/>
			{def.mcp.enabled && (
				<>
					<SurfaceAudience
						audience={def.mcp.audience}
						onChange={(audience) => setMcp({ audience })}
						description="Who may add the app to their assistant."
					/>
					<Textarea
						size="xs"
						label="What to tell the assistant"
						description="How the app should be used: its words, what matters, what to check first."
						autosize
						minRows={2}
						defaultValue={def.mcp.instructions ?? ''}
						key={def.mcp.instructions}
						onBlur={(e) => {
							const v = e.currentTarget.value.trim();
							if (v !== (def.mcp.instructions ?? '')) setMcp({ instructions: v || undefined });
						}}
					/>
					<Select
						size="xs"
						label="Tools"
						allowDeselect={false}
						data={[
							{ value: 'generic', label: 'One set of tools for all the data' },
							{ value: 'perRecordType', label: 'Tools for each kind of record' },
						]}
						value={def.mcp.toolStyle}
						onChange={(v) => v && setMcp({ toolStyle: v as AppDef['mcp']['toolStyle'] })}
					/>
					<Stack gap={6}>
						<Text size="sm" fw={500}>
							Data the assistant may use
						</Text>
						{types.length === 0 ? (
							<Text size="sm" c="dimmed">
								This app has no data types yet.
							</Text>
						) : (
							types.map((t) => <ExposeRow key={t} ws={ws} app={app} recordType={t} />)
						)}
					</Stack>
				</>
			)}
			<Text size="xs" c="dimmed">
				Changes here take effect when you publish.
			</Text>
		</Stack>
	);
}

const WRITES = [
	{ key: 'create', label: 'adding' },
	{ key: 'update', label: 'changing' },
	{ key: 'delete', label: 'deleting' },
] as const;

function ExposeRow({ ws, app, recordType }: { ws: string; app: string; recordType: string }) {
	const { def, save } = useDefinition<RecordTypeDef>(ws, app, 'recordType', recordType);
	if (!def) return null;
	const ai = def.ai;
	return (
		<Paper withBorder p="xs">
			<Group justify="space-between" wrap="nowrap">
				<Switch
					size="sm"
					label={def.pluralLabel ?? def.label ?? recordType}
					checked={ai.expose}
					onChange={(e) => save({ ai: { ...ai, expose: e.currentTarget.checked } })}
				/>
				{ai.expose && (
					<Group gap="xs" wrap="nowrap">
						<Text size="xs" c="dimmed">
							Person confirms
						</Text>
						{WRITES.map((w) => (
							<Checkbox
								key={w.key}
								size="xs"
								label={w.label}
								checked={ai.confirmWrites[w.key]}
								onChange={(e) =>
									save({ ai: { ...ai, confirmWrites: { ...ai.confirmWrites, [w.key]: e.currentTarget.checked } } })
								}
							/>
						))}
					</Group>
				)}
			</Group>
		</Paper>
	);
}

/** A custom block: clear Floor 2 identity banner + Ask AI first, with raw code tucked behind progressive disclosure. */
export function ComponentEditor({ ws, app, name, label }: { ws: string; app: string; name: string; label: string }) {
	const pkg = useQuery({
		queryKey: [`draft:${ws}`, 'package', app],
		queryFn: () => api.get<{ files: Record<string, string> }>(`/api/admin/v1/w/${ws}/apps/${app}/package`),
	});
	const kebab = name.replace(/_/g, '-');
	const files = Object.keys(pkg.data?.files ?? {}).filter(
		(f) => f.startsWith('components/') && (f.includes(`/${name}.`) || f.includes(`/${kebab}.`)),
	);
	const [selected, setSelected] = useState<string | undefined>();
	const [codeOpen, setCodeOpen] = useState(false);
	const shown = selected && files.includes(selected) ? selected : files[0];
	return (
		<Stack gap="sm">
			<Floor2IdentityBanner
				archetype="component"
				title={label}
				summary="Built in code for this app. Describe what you want changed and let the AI update it for you."
				actions={<AskAi ws={ws} app={app} prompt={`Change the custom block "${label}" so that `} />}
			/>

			<Paper withBorder radius="md" p="sm">
				<Stack gap="xs">
					<Group justify="space-between" align="center" wrap="wrap" gap="xs">
						<Group gap={6}>
							<IconCode size={15} color="var(--mantine-color-dimmed)" />
							<Text size="xs" fw={600}>
								Source files ({files.length})
							</Text>
						</Group>
						<Button
							size="compact-xs"
							variant="subtle"
							color="gray"
							leftSection={codeOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
							onClick={() => setCodeOpen((o) => !o)}
						>
							{codeOpen ? 'Hide code' : 'Advanced: view source code'}
						</Button>
					</Group>

					<Collapse expanded={codeOpen}>
						{pkg.isPending ? (
							<Loader size="sm" />
						) : !shown ? (
							<Text size="xs" c="dimmed">
								Its code isn't in this app's package.
							</Text>
						) : (
							<Paper withBorder radius="sm" mt={4}>
								{files.length > 1 && (
									<Group gap={0} p={4}>
										{files.map((f) => (
											<NavLink
												key={f}
												label={f}
												active={f === shown}
												onClick={() => setSelected(f)}
												w="auto"
												styles={{ label: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 } }}
											/>
										))}
									</Group>
								)}
								<ScrollArea h={340}>
									<Code block style={{ background: 'transparent' }}>
										{pkg.data?.files[shown] ?? ''}
									</Code>
								</ScrollArea>
							</Paper>
						)}
					</Collapse>
				</Stack>
			</Paper>
		</Stack>
	);
}

/** Sharable storage: nothing to set, so what it does and which of the app's tables it keeps. */
export function StorageInfo({ tables }: { tables: string[] }) {
	return (
		<Stack gap="sm">
			<Text size="sm">
				Sharable keeps these tables itself: every change is kept in each row's history, deleted rows can be restored for
				90 days. There is nothing to set up.
			</Text>
			{tables.length > 0 && (
				<Group gap={6}>
					{tables.map((t) => (
						<Badge key={t} variant="light" color="gray">
							{t}
						</Badge>
					))}
				</Group>
			)}
		</Stack>
	);
}

export function AskAi({
	ws,
	app,
	prompt,
	children,
}: {
	ws: string;
	app: string;
	prompt: string;
	children?: ReactNode;
}) {
	return (
		<Button
			size="xs"
			variant="light"
			leftSection={<IconSparkles size={14} />}
			component={Link}
			to={`/w/${ws}/build?app=${app}&prompt=${encodeURIComponent(prompt)}`}
		>
			{children ?? 'Ask AI to change it'}
		</Button>
	);
}
