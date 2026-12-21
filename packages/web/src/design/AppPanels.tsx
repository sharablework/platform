/** Design mode: the app's menu, its name and description, and its look and feel (§7.10). */
import {
	ActionIcon,
	Button,
	Collapse,
	ColorInput,
	ColorSwatch,
	Divider,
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
	type Neutral,
	PERSONALITIES,
	PERSONALITY_WORDS,
	type Personality,
	resolveTheme,
	THEME_FONTS,
	type ThemeFont,
} from '@sharablework/metadata';
import { loadAllPreviewFonts, loadFont } from '@sharablework/ui/fonts';
import { BRAND, FONT_STACKS, paletteOf, themeVars } from '@sharablework/ui/theme';
import {
	IconArrowDown,
	IconArrowUp,
	IconCheck,
	IconChevronDown,
	IconChevronRight,
	IconFolderPlus,
	IconLink,
	IconPlus,
	IconX,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { move } from './ListPanel.tsx';
import { useDefinition } from './useDefinition.ts';

/** The colours choices, colour rules and accents use: the UI kit's palettes (§7.10), readable in light and dark. */
export const APP_COLORS: string[] = [...ACCENT_NAMES];

/** A palette's colour for a swatch; older colour names (grape, yellow, gray) map onto the kit's. */
export function swatch(name: string | undefined): string {
	const resolved = accentOf(name) ?? 'slate';
	if (resolved === 'sharable') return BRAND.action.light.fill;
	return paletteOf(resolved)[500];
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
	navStyle: [
		{ value: 'blended', label: 'Blended' },
		{ value: 'subtle', label: 'Subtle' },
		{ value: 'tinted', label: 'Tinted' },
		{ value: 'dark', label: 'Dark' },
		{ value: 'accent', label: 'Accent' },
	],
	neutral: [
		{ value: 'plum', label: 'Plum' },
		{ value: 'slate', label: 'Slate' },
		{ value: 'stone', label: 'Stone' },
		{ value: 'zinc', label: 'Zinc' },
	],
	surface: [
		{ value: 'flat', label: 'Flat' },
		{ value: 'bordered', label: 'Bordered' },
		{ value: 'elevated', label: 'Elevated' },
	],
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

const NEUTRAL_SWATCH: Record<Neutral, string> = {
	plum: '#f5ebf7',
	slate: '#e2e8f0',
	stone: '#e7e2d8',
	zinc: '#e4e4e7',
};

const FONT_META: Record<
	ThemeFont,
	{ name: string; tag: string; group: 'Sans-serif' | 'Rounded' | 'Serif' | 'Monospace' }
> = {
	inter: { name: 'Inter', tag: 'Clear & neutral', group: 'Sans-serif' },
	geist: { name: 'Geist', tag: 'Modern & crisp', group: 'Sans-serif' },
	'plus-jakarta': { name: 'Plus Jakarta Sans', tag: 'Geometric & polished', group: 'Sans-serif' },
	'dm-sans': { name: 'DM Sans', tag: 'Clean & friendly', group: 'Sans-serif' },
	manrope: { name: 'Manrope', tag: 'Modern & balanced', group: 'Sans-serif' },
	'work-sans': { name: 'Work Sans', tag: 'Editorial sans', group: 'Sans-serif' },
	'ibm-plex-sans': { name: 'IBM Plex Sans', tag: 'Crisp & technical', group: 'Sans-serif' },
	'open-sans': { name: 'Open Sans', tag: 'Warm & legible', group: 'Sans-serif' },
	roboto: { name: 'Roboto', tag: 'Classic UI', group: 'Sans-serif' },
	lato: { name: 'Lato', tag: 'Approachable', group: 'Sans-serif' },
	montserrat: { name: 'Montserrat', tag: 'Bold geometric', group: 'Sans-serif' },
	poppins: { name: 'Poppins', tag: 'Friendly geometric', group: 'Sans-serif' },
	outfit: { name: 'Outfit', tag: 'Sleek modern', group: 'Sans-serif' },
	'space-grotesk': { name: 'Space Grotesk', tag: 'Expressive tech', group: 'Sans-serif' },
	rounded: { name: 'Nunito', tag: 'Rounded & friendly', group: 'Rounded' },
	serif: { name: 'Source Serif 4', tag: 'Classic editorial', group: 'Serif' },
	playfair: { name: 'Playfair Display', tag: 'High-contrast serif', group: 'Serif' },
	lora: { name: 'Lora', tag: 'Contemporary serif', group: 'Serif' },
	merriweather: { name: 'Merriweather', tag: 'Readable book serif', group: 'Serif' },
	mono: { name: 'JetBrains Mono', tag: 'Technical code', group: 'Monospace' },
};

const FONT_GROUPS = (['Sans-serif', 'Rounded', 'Serif', 'Monospace'] as const).map((group) => ({
	group,
	items: THEME_FONTS.filter((f) => FONT_META[f].group === group).map((f) => ({
		value: f,
		label: FONT_META[f].name,
	})),
}));

/**
 * Look and feel (§7.8, §7.10): pick a high-contrast preset, accent colour, appearance, sidebar style and font right up
 * front, then open Fine-tune for neutral tone, card depth, corners, spacing, motion and logo. Every change shows live.
 */
export function LookPanel({ ws, app }: { ws: string; app: string }) {
	const { def, loading, save } = useDefinition<AppDef>(ws, app, 'app', app);
	const env = useRuntimeEnv();
	const [uploading, setUploading] = useState(false);
	const [fineTuneOpen, setFineTuneOpen] = useState(false);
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
					Changes show on the app straight away. Ask the assistant too: "dark sidebar with warm stone cards" or "use our
					brand colours from acme.com".
				</Text>
			</div>
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Preset
				</Text>
				<SimpleGrid cols={2} spacing={8}>
					{PERSONALITIES.map((p) => (
						<PersonalityCard
							key={p}
							personality={p}
							theme={theme}
							selected={resolved.personality === p}
							// Picking a preset resets layout/surface/nav/neutral defaults; your accent, appearance and logo stay.
							onPick={() =>
								save({
									theme: {
										personality: p,
										...(theme.accent ? { accent: theme.accent } : {}),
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
				<SimpleGrid cols={8} spacing={6}>
					{ACCENT_NAMES.map((c) => (
						<Tooltip key={c} label={c.charAt(0).toUpperCase() + c.slice(1)}>
							<UnstyledButton onClick={() => set({ accent: c })} aria-label={`Colour ${c}`}>
								<ColorSwatch color={swatch(c)} size={26}>
									{c === resolved.accent && <IconCheck size={14} color="white" />}
								</ColorSwatch>
							</UnstyledButton>
						</Tooltip>
					))}
				</SimpleGrid>
				<ColorInput
					label="Or your brand colour"
					description="Drives buttons, links, charts, and accented sidebars."
					placeholder="#4F46E5"
					format="hex"
					value={brand ?? ''}
					onChangeEnd={(v) => /^#[0-9a-fA-F]{6}$/.test(v) && set({ accent: v.toLowerCase() })}
				/>
			</Stack>
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Appearance
				</Text>
				<SegmentedControl
					size="xs"
					fullWidth
					aria-label="Appearance"
					value={resolved.colorScheme}
					onChange={(v) => set({ colorScheme: v as AppTheme['colorScheme'] })}
					data={SEGMENTS.colorScheme as unknown as { value: string; label: string }[]}
				/>
			</Stack>
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					Sidebar
				</Text>
				<SegmentedControl
					size="xs"
					fullWidth
					aria-label="Sidebar"
					value={resolved.navStyle}
					onChange={(v) => set({ navStyle: v as AppTheme['navStyle'] })}
					data={SEGMENTS.navStyle as unknown as { value: string; label: string }[]}
				/>
			</Stack>
			<Select
				label="Font"
				searchable
				maxDropdownHeight={320}
				value={resolved.font}
				onDropdownOpen={() => loadAllPreviewFonts()}
				onChange={(v) => {
					if (!v) return;
					const next = v as ThemeFont;
					loadFont(next);
					set({ font: next });
				}}
				data={FONT_GROUPS}
				allowDeselect={false}
				styles={{ input: { fontFamily: FONT_STACKS[resolved.font] } }}
				renderOption={({ option, checked }) => {
					const f = option.value as ThemeFont;
					const meta = FONT_META[f];
					return (
						<Group justify="space-between" wrap="nowrap" gap="xs" w="100%">
							<Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
								{checked && <IconCheck size={14} style={{ flex: 'none' }} />}
								<Text size="sm" truncate style={{ fontFamily: FONT_STACKS[f] }}>
									{meta.name}
								</Text>
							</Group>
							<Text size="xs" c="dimmed" style={{ fontFamily: FONT_STACKS[f], flex: 'none' }}>
								{meta.tag}
							</Text>
						</Group>
					);
				}}
			/>
			<Divider />
			<Stack gap="md">
				<UnstyledButton
					type="button"
					onClick={() => setFineTuneOpen((o) => !o)}
					aria-expanded={fineTuneOpen}
					style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}
				>
					<Text size="sm" fw={600}>
						Fine-tune
					</Text>
					{fineTuneOpen ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
				</UnstyledButton>
				<Collapse expanded={fineTuneOpen}>
					<Stack gap="md">
						<Stack gap={6}>
							<Text size="sm" fw={500}>
								Neutral tone
							</Text>
							<SimpleGrid cols={4} spacing={6}>
								{SEGMENTS.neutral.map((item) => {
									const active = resolved.neutral === item.value;
									return (
										<Button
											key={item.value}
											size="xs"
											variant={active ? 'light' : 'default'}
											leftSection={
												<ColorSwatch
													color={NEUTRAL_SWATCH[item.value]}
													size={12}
													withShadow={false}
													style={{ border: '1px solid var(--mantine-color-default-border)' }}
												/>
											}
											onClick={() => set({ neutral: item.value })}
											px={6}
										>
											{item.label}
										</Button>
									);
								})}
							</SimpleGrid>
						</Stack>
						{(['surface', 'radius', 'density', 'motion'] as const).map((k) => {
							const label = { surface: 'Cards', radius: 'Corners', density: 'Spacing', motion: 'Motion' }[k];
							return (
								<Stack gap={6} key={k}>
									<Text size="sm" fw={500}>
										{label}
									</Text>
									<SegmentedControl
										size="xs"
										fullWidth
										aria-label={label}
										value={resolved[k]}
										onChange={(v) => set({ [k]: v } as Partial<AppTheme>)}
										data={SEGMENTS[k] as unknown as { value: string; label: string }[]}
									/>
								</Stack>
							);
						})}
						<Stack gap={6}>
							<Text size="sm" fw={500}>
								Logo
							</Text>
							<Group gap="xs">
								{resolved.logo && (
									<img
										src={resolved.logo}
										alt=""
										style={{ height: 32, width: 32, objectFit: 'contain', borderRadius: 6 }}
									/>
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
				</Collapse>
			</Stack>
		</Stack>
	);
}

/**
 * A personality preset card with a live mini-preview of its sidebar, canvas, cards, title and button in this app's
 * current accent colour and light/dark mode. Cards in a row share the same height.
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
	const own = resolveTheme({
		personality,
		...(theme.accent ? { accent: theme.accent } : {}),
		...(theme.colorScheme ? { colorScheme: theme.colorScheme } : {}),
	});
	const scheme = own.colorScheme === 'auto' ? studioScheme : own.colorScheme;
	const v = themeVars(own, scheme);
	const words = PERSONALITY_WORDS[personality];
	useEffect(() => loadFont(own.font), [own.font]);
	const miniCardRadius = own.radius === 'none' ? 0 : Math.min(Number.parseInt(v['--ui-radius'], 10) || 6, 7);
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
						height: 58,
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
						<span style={{ height: 7, borderRadius: v['--ui-radius-control'], background: v['--ui-nav-active'] }} />
						<span
							style={{ height: 3, width: '72%', borderRadius: 2, background: v['--ui-nav-muted'], opacity: 0.65 }}
						/>
						<span
							style={{ height: 3, width: '54%', borderRadius: 2, background: v['--ui-nav-muted'], opacity: 0.65 }}
						/>
					</div>
					<div style={{ flex: 1, padding: '5px 6px', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
						<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
							<span
								style={{
									fontFamily: FONT_STACKS[own.font],
									fontWeight: Number(v['--ui-title-weight']),
									letterSpacing: v['--ui-title-tracking'],
									fontSize: 12 * Number(v['--ui-title-scale']),
									lineHeight: 1,
									color: v['--ui-fg'],
									whiteSpace: 'nowrap',
								}}
							>
								Aa
							</span>
							<span
								style={{
									height: 9,
									width: 24,
									borderRadius: v['--ui-radius-control'] === '999px' ? 999 : Math.min(miniCardRadius, 5),
									background: v['--ui-primary'],
								}}
							/>
						</div>
						<div style={{ display: 'flex', gap: 4, flex: 1 }}>
							<span
								style={{
									flex: 1,
									background: v['--ui-surface'],
									border: `1px solid ${v['--ui-border']}`,
									borderRadius: miniCardRadius,
									boxShadow: v['--ui-shadow'],
								}}
							/>
							<span
								style={{
									flex: 1,
									background: v['--ui-surface'],
									border: `1px solid ${v['--ui-border']}`,
									borderRadius: miniCardRadius,
									boxShadow: v['--ui-shadow'],
								}}
							/>
						</div>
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
