/** Design mode: the app's menu, its name and description, and its look and feel (§7.10). */
import {
	ActionIcon,
	Button,
	ColorInput,
	ColorSwatch,
	FileButton,
	Group,
	Loader,
	Paper,
	SegmentedControl,
	Select,
	SimpleGrid,
	Stack,
	Text,
	Textarea,
	TextInput,
	Title,
	Tooltip,
	UnstyledButton,
	useComputedColorScheme,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
	ACCENT_NAMES,
	type AppDef,
	type AppTheme,
	accentOf,
	type NavItem,
	PERSONALITIES,
	PERSONALITY_WORDS,
	type Personality,
	resolveTheme,
	THEME_FONTS,
	type ThemeFont,
} from '@sharablework/metadata';
import { loadFont } from '@sharablework/ui/fonts';
import { FONT_STACKS, paletteOf, themeVars } from '@sharablework/ui/theme';
import { IconArrowDown, IconArrowUp, IconCheck, IconFolderPlus, IconLink, IconPlus, IconX } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { move } from './ListPanel.tsx';
import { useDefinition } from './useDefinition.ts';

/** The colours choices, colour rules and accents use: the UI kit's palettes (§7.10), readable in light and dark. */
export const APP_COLORS: string[] = [...ACCENT_NAMES];

/** A palette's colour for a swatch; older colour names (grape, yellow, gray) map onto the kit's. */
export function swatch(name: string | undefined): string {
	return paletteOf(accentOf(name) ?? 'slate')[500];
}

export function MenuPanel({ ws, app }: { ws: string; app: string }) {
	const env = useRuntimeEnv();
	const { def, loading, save } = useDefinition<AppDef>(ws, app, 'app', app);
	const [linkLabel, setLinkLabel] = useState('');
	const [linkUrl, setLinkUrl] = useState('');
	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">The menu can't be edited here.</Text>;
	const nav = def.navigation;
	const setNav = (navigation: NavItem[]) => save({ navigation });
	const lists = Object.entries(env.runtime.views).filter(([, v]) => v.view.kind === 'list');
	const listLabel = (name: string) => env.runtime.views[name]?.view.label ?? name;
	const inMenu = new Set<string>();
	const walk = (items: NavItem[]) => {
		for (const i of items) {
			if (i.kind === 'view') inMenu.add(i.view);
			if (i.kind === 'group') walk(i.items);
		}
	};
	walk(nav);

	const itemLabel = (i: NavItem) =>
		i.kind === 'view' ? (i.label ?? listLabel(i.view)) : i.kind === 'page' ? (i.label ?? i.page) : i.label;

	const ItemRows = ({
		items,
		onChange,
		depth,
	}: {
		items: NavItem[];
		onChange: (x: NavItem[]) => void;
		depth: number;
	}) => (
		<Stack gap={4}>
			{items.map((item, i) => (
				<Paper key={`${item.kind}-${i}`} withBorder p={6} ml={depth * 16}>
					<Group gap={4} wrap="nowrap">
						<TextInput
							size="xs"
							variant="unstyled"
							style={{ flex: 1 }}
							defaultValue={itemLabel(item)}
							key={itemLabel(item)}
							onBlur={(e) => {
								const v = e.currentTarget.value.trim();
								if (v && v !== itemLabel(item))
									onChange(items.map((x, j) => (j === i ? ({ ...x, label: v } as NavItem) : x)));
							}}
						/>
						{item.kind === 'link' && <IconLink size={12} />}
						<ActionIcon
							variant="subtle"
							size="sm"
							disabled={i === 0}
							onClick={() => onChange(move(items, i, -1))}
							aria-label="Move up"
						>
							<IconArrowUp size={14} />
						</ActionIcon>
						<ActionIcon
							variant="subtle"
							size="sm"
							disabled={i === items.length - 1}
							onClick={() => onChange(move(items, i, 1))}
							aria-label="Move down"
						>
							<IconArrowDown size={14} />
						</ActionIcon>
						<ActionIcon
							variant="subtle"
							color="gray"
							size="sm"
							onClick={() => onChange(items.filter((_, j) => j !== i))}
							aria-label="Remove from menu"
						>
							<IconX size={14} />
						</ActionIcon>
					</Group>
					{item.kind === 'group' && (
						<Stack gap={4} mt={4}>
							<ItemRows
								items={item.items}
								depth={depth + 1}
								onChange={(sub) => onChange(items.map((x, j) => (j === i ? { ...item, items: sub } : x)))}
							/>
							<Select
								size="xs"
								ml={16}
								placeholder="Add a list to this group"
								value={null}
								data={lists.filter(([n]) => !inMenu.has(n)).map(([n, v]) => ({ value: n, label: v.view.label }))}
								onChange={(v) =>
									v &&
									onChange(
										items.map((x, j) => (j === i ? { ...item, items: [...item.items, { kind: 'view', view: v }] } : x)),
									)
								}
							/>
						</Stack>
					)}
				</Paper>
			))}
		</Stack>
	);

	return (
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					Menu
				</Text>
				<Title order={4}>{def.name}</Title>
				<Text size="xs" c="dimmed">
					The app opens on the first list in the menu.
				</Text>
			</div>
			<ItemRows items={nav} onChange={setNav} depth={0} />
			<Select
				size="xs"
				placeholder="Add a list"
				leftSection={<IconPlus size={14} />}
				value={null}
				data={lists.filter(([n]) => !inMenu.has(n)).map(([n, v]) => ({ value: n, label: v.view.label }))}
				onChange={(v) => v && setNav([...nav, { kind: 'view', view: v }])}
			/>
			<Button
				size="xs"
				variant="subtle"
				leftSection={<IconFolderPlus size={14} />}
				onClick={() => setNav([...nav, { kind: 'group', label: 'New group', items: [] }])}
			>
				Add a group
			</Button>
			<Paper withBorder p="xs">
				<Stack gap={4}>
					<Text size="sm" fw={500}>
						Add a link to a website
					</Text>
					<TextInput
						size="xs"
						placeholder="Label"
						value={linkLabel}
						onChange={(e) => setLinkLabel(e.currentTarget.value)}
					/>
					<TextInput
						size="xs"
						placeholder="https://…"
						value={linkUrl}
						onChange={(e) => setLinkUrl(e.currentTarget.value)}
					/>
					<Group justify="flex-end">
						<Button
							size="xs"
							variant="light"
							disabled={!linkLabel.trim() || !/^https?:\/\/\S+\.\S+/.test(linkUrl.trim())}
							onClick={() => {
								setNav([...nav, { kind: 'link', label: linkLabel.trim(), url: linkUrl.trim() }]);
								setLinkLabel('');
								setLinkUrl('');
							}}
						>
							Add link
						</Button>
					</Group>
				</Stack>
			</Paper>
		</Stack>
	);
}

export function AppLookPanel({ ws, app }: { ws: string; app: string }) {
	const { def, loading, save } = useDefinition<AppDef>(ws, app, 'app', app);
	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">This app can't be edited here.</Text>;
	return (
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					App
				</Text>
				<Title order={4}>{def.name}</Title>
			</div>
			<TextInput
				label="Name"
				defaultValue={def.name}
				key={def.name}
				onBlur={(e) => {
					const v = e.currentTarget.value.trim();
					if (v && v !== def.name) save({ name: v });
				}}
			/>
			<Textarea
				label="What it's for"
				description="Shown in the app list, and to AI assistants that use the app."
				autosize
				minRows={2}
				defaultValue={def.description ?? ''}
				key={def.description}
				onBlur={(e) => {
					const v = e.currentTarget.value.trim();
					if (v !== (def.description ?? '')) save({ description: v || null } as unknown as Partial<AppDef>);
				}}
			/>
		</Stack>
	);
}

const SEGMENTS = {
	radius: [
		{ value: 'none', label: 'Square' },
		{ value: 'small', label: 'Small' },
		{ value: 'medium', label: 'Medium' },
		{ value: 'large', label: 'Large' },
		{ value: 'full', label: 'Round' },
	],
	density: [
		{ value: 'compact', label: 'Compact' },
		{ value: 'comfortable', label: 'Comfortable' },
		{ value: 'spacious', label: 'Spacious' },
	],
	colorScheme: [
		{ value: 'auto', label: 'Automatic' },
		{ value: 'light', label: 'Light' },
		{ value: 'dark', label: 'Dark' },
	],
	motion: [
		{ value: 'subtle', label: 'Subtle' },
		{ value: 'standard', label: 'Standard' },
		{ value: 'lively', label: 'Lively' },
	],
} as const;

const FONT_LABELS: Record<ThemeFont, string> = {
	inter: 'Inter: clear and neutral',
	geist: 'Geist: modern and crisp',
	rounded: 'Nunito: rounded and friendly',
	serif: 'Source Serif: classic',
	mono: 'JetBrains Mono: technical',
};

/**
 * Look and feel (§7.8, §7.10): start from a personality, then change the accent, corners, density, font, light or
 * dark, motion and logo. Each change shows on the app beside the panel at once.
 */
export function LookPanel({ ws, app }: { ws: string; app: string }) {
	const { def, loading, save } = useDefinition<AppDef>(ws, app, 'app', app);
	const env = useRuntimeEnv();
	const [uploading, setUploading] = useState(false);
	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">This app can't be edited here.</Text>;
	const theme: AppTheme = def.theme ?? {};
	const resolved = resolveTheme(theme, env.runtime.brand);
	const set = (patch: Partial<AppTheme>) => {
		const { primaryColor: _, ...rest } = theme;
		save({ theme: { ...rest, personality: resolved.personality, ...patch } });
	};
	const brand = resolved.accent.startsWith('#') ? resolved.accent : undefined;
	const uploadLogo = async (file: File | null) => {
		if (!file) return;
		setUploading(true);
		try {
			const res = await fetch(`/api/admin/v1/w/${ws}/page-files?name=${encodeURIComponent(file.name)}`, {
				method: 'POST',
				credentials: 'include',
				headers: { 'content-type': file.type || 'application/octet-stream' },
				body: file,
			});
			const body = (await res.json()) as { file?: string; detail?: string };
			if (!res.ok || !body.file) throw new Error(body.detail ?? "The logo couldn't be added.");
			set({ logo: `/api/w/${ws}/page-files/${body.file}` });
		} catch (e) {
			notifications.show({ color: 'red', message: e instanceof Error ? e.message : String(e) });
		} finally {
			setUploading(false);
		}
	};
	return (
		<Stack gap="lg">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					Look and feel
				</Text>
				<Text size="sm" c="dimmed">
					Changes show on the app straight away. Ask the assistant too: "make it feel more playful" or "use our brand
					colours from acme.com".
				</Text>
			</div>
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Personality
				</Text>
				<SimpleGrid cols={2} spacing={8}>
					{PERSONALITIES.map((p) => (
						<PersonalityCard
							key={p}
							personality={p}
							theme={theme}
							selected={resolved.personality === p}
							// A personality sets corners, spacing, font and motion; the colour, light or dark and the logo stay.
							onPick={() =>
								save({
									theme: {
										personality: p,
										...(theme.accent ? { accent: theme.accent } : {}),
										...(theme.neutral ? { neutral: theme.neutral } : {}),
										...(theme.colorScheme ? { colorScheme: theme.colorScheme } : {}),
										...(theme.logo ? { logo: theme.logo } : {}),
									},
								})
							}
						/>
					))}
				</SimpleGrid>
			</Stack>
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Colour
				</Text>
				<SimpleGrid cols={7} spacing={6}>
					{ACCENT_NAMES.map((c) => (
						<Tooltip key={c} label={c.charAt(0).toUpperCase() + c.slice(1)}>
							<UnstyledButton onClick={() => set({ accent: c })} aria-label={`Colour ${c}`}>
								<ColorSwatch color={swatch(c)} size={28}>
									{c === resolved.accent && <IconCheck size={14} color="white" />}
								</ColorSwatch>
							</UnstyledButton>
						</Tooltip>
					))}
				</SimpleGrid>
				<ColorInput
					label="Or your brand colour"
					description="If it's hard to read on buttons, it's adjusted just enough."
					placeholder="#4F46E5"
					format="hex"
					value={brand ?? ''}
					onChangeEnd={(v) => /^#[0-9a-fA-F]{6}$/.test(v) && set({ accent: v.toLowerCase() })}
				/>
			</Stack>
			{(['radius', 'density', 'colorScheme', 'motion'] as const).map((k) => (
				<Stack gap={6} key={k}>
					<Text size="sm" fw={500}>
						{{ radius: 'Corners', density: 'Spacing', colorScheme: 'Light or dark', motion: 'Motion' }[k]}
					</Text>
					<SegmentedControl
						size="xs"
						fullWidth
						value={resolved[k]}
						onChange={(v) => set({ [k]: v } as Partial<AppTheme>)}
						data={SEGMENTS[k] as unknown as { value: string; label: string }[]}
					/>
				</Stack>
			))}
			<Select
				label="Font"
				value={resolved.font}
				onChange={(v) => v && set({ font: v as ThemeFont })}
				data={THEME_FONTS.map((f) => ({ value: f, label: FONT_LABELS[f] }))}
				allowDeselect={false}
			/>
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Logo
				</Text>
				<Group gap="xs">
					{resolved.logo && (
						<img src={resolved.logo} alt="" style={{ height: 32, width: 32, objectFit: 'contain', borderRadius: 6 }} />
					)}
					<FileButton
						onChange={(f) => void uploadLogo(f)}
						accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
					>
						{(props) => (
							<Button {...props} size="xs" variant="default" loading={uploading}>
								{resolved.logo ? 'Change logo' : 'Add a logo'}
							</Button>
						)}
					</FileButton>
					{theme.logo && (
						<Button size="xs" variant="subtle" color="gray" onClick={() => set({ logo: undefined })}>
							Remove
						</Button>
					)}
				</Group>
			</Stack>
		</Stack>
	);
}

/**
 * A personality to pick, with a small picture of it drawn from the kit's own values for it (the menu, a title, a
 * button and its corners), in this app's colour. The cards in a row are the same height.
 */
function PersonalityCard({
	personality,
	theme,
	selected,
	onPick,
}: {
	personality: Personality;
	theme: AppTheme;
	selected: boolean;
	onPick: () => void;
}) {
	const studioScheme = useComputedColorScheme('light');
	const own = resolveTheme({ ...theme, personality, radius: undefined, density: undefined, font: undefined });
	const scheme = own.colorScheme === 'auto' ? studioScheme : own.colorScheme;
	const v = themeVars(own, scheme);
	const words = PERSONALITY_WORDS[personality];
	useEffect(() => loadFont(own.font), [own.font]);
	return (
		<UnstyledButton onClick={onPick} aria-pressed={selected} h="100%" display="block">
			<Paper
				withBorder
				p={6}
				radius="md"
				h="100%"
				style={{
					borderColor: selected ? 'var(--mantine-primary-color-filled)' : undefined,
					boxShadow: selected ? '0 0 0 1px var(--mantine-primary-color-filled)' : undefined,
					display: 'flex',
					flexDirection: 'column',
					gap: 6,
				}}
			>
				<div
					aria-hidden
					style={{
						display: 'flex',
						height: 54,
						borderRadius: 6,
						overflow: 'hidden',
						background: v['--ui-bg'],
						border: `1px solid ${v['--ui-border']}`,
					}}
				>
					<div
						style={{
							width: '30%',
							background: v['--ui-nav-bg'],
							borderRight: `1px solid ${v['--ui-nav-edge']}`,
							padding: 5,
							display: 'flex',
							flexDirection: 'column',
							gap: 4,
						}}
					>
						<span style={{ height: 8, borderRadius: v['--ui-radius-control'], background: v['--ui-nav-active'] }} />
						<span style={{ height: 3, width: '70%', borderRadius: 2, background: v['--ui-nav-muted'], opacity: 0.6 }} />
						<span style={{ height: 3, width: '55%', borderRadius: 2, background: v['--ui-nav-muted'], opacity: 0.6 }} />
					</div>
					<div style={{ flex: 1, padding: '5px 7px', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
						<span
							style={{
								fontFamily: FONT_STACKS[own.font],
								fontWeight: Number(v['--ui-title-weight']),
								letterSpacing: v['--ui-title-tracking'],
								fontSize: 13 * Number(v['--ui-title-scale']),
								lineHeight: 1,
								color: v['--ui-fg'],
								whiteSpace: 'nowrap',
							}}
						>
							Aa
						</span>
						<span
							style={{
								alignSelf: 'flex-start',
								height: 12,
								width: 34,
								borderRadius: v['--ui-radius-control'] === '999px' ? 999 : v['--ui-radius-control'],
								background: v['--ui-primary'],
							}}
						/>
					</div>
				</div>
				<Text size="sm" fw={600} lh={1.2}>
					{words.label}
				</Text>
				<Text size="xs" c="dimmed" lh={1.3}>
					{words.description}
				</Text>
			</Paper>
		</UnstyledButton>
	);
}
