/**
 * The workspace home (§10.9): matches the Build with AI screen's split-pane canvas and rounded main card.
 *
 * Builders see all of their previous build chats in the left pane (opening any chat drops into Build with AI),
 * the prompt box centered in the sunset hero inside the main card, and their previous projects revealed when
 * scrolling down — clicking a project opens Build with AI for it.
 *
 * Non-builder members see the same light canvas and rounded card without the builder chat pane or prompt box,
 * opening apps directly as published apps.
 */
import {
	ActionIcon,
	Box,
	Button,
	Card,
	Center,
	Group,
	Loader,
	Menu,
	Paper,
	ScrollArea,
	SimpleGrid,
	Stack,
	Text,
	Title,
	UnstyledButton,
} from '@mantine/core';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import {
	IconApps,
	IconArrowUpRight,
	IconChevronDown,
	IconDots,
	IconFileText,
	IconMessageCircle,
	IconTrash,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { Conversation } from './build-layout.tsx';
import { DeleteAppModal } from './design/DeleteAppModal.tsx';
import { clearAdminAppOrigin } from './nav-trail.ts';
import { PromptInput } from './PromptInput.tsx';
import { ProjectEmblem } from './project-icon.tsx';
import { canBuild, useMe } from './session.tsx';
import {
	EditableWorkspaceName,
	TopBreadcrumb,
	WORKSPACE_SIDEBAR_WIDTH,
	WorkspaceLogoLink,
	WorkspaceNav,
} from './WorkspaceChrome.tsx';

interface AppSummary {
	id: string;
	slug: string;
	name: string;
	description?: string;
	icon?: string;
	logo?: string;
	accent?: string;
	canBuild: boolean;
	canDelete?: boolean;
}

interface SharedItem {
	kind: 'app' | 'record';
	app: { slug: string; name: string };
	path: string;
	title?: string;
	note?: string;
	from?: string;
	at: string;
}

export function WorkspaceHome() {
	const { ws = '' } = useParams();
	const me = useMe();
	const workspace = me.data?.workspaces.find((w) => w.slug === ws || w.id === ws);
	const builder = canBuild(workspace?.role);
	const canRename = workspace?.role === 'owner' || workspace?.role === 'admin';
	const workspaceName = workspace?.name ?? ws;
	const navigate = useNavigate();
	const [idea, setIdea] = useState('');
	const [deletingApp, setDeletingApp] = useState<{ slug: string; name: string } | null>(null);
	const projectsRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		clearAdminAppOrigin(ws);
	}, [ws]);

	const apps = useQuery({
		queryKey: ['apps', ws],
		queryFn: () => api.get<{ items: AppSummary[] }>(`/api/w/${ws}/apps`),
	});
	const shared = useQuery({
		queryKey: ['shared-with-me', ws],
		queryFn: () => api.get<{ items: SharedItem[] }>(`/api/w/${ws}/shared-with-me`),
	});
	const chats = useQuery({
		queryKey: ['assistant-conversations', ws],
		enabled: builder,
		queryFn: () => api.get<{ items: Conversation[] }>(`/api/admin/v1/w/${ws}/assistant/conversations`),
	});

	const appItems = apps.data?.items ?? [];
	const sharedItems = shared.data?.items.slice(0, 6) ?? [];
	const appNameBySlug = useMemo(() => new Map(appItems.map((a) => [a.slug, a.name])), [appItems]);

	const projectHref = (slug: string) =>
		builder ? `/w/${ws}/build?app=${encodeURIComponent(slug)}` : `/w/${ws}/a/${slug}`;

	const projectsGrid = (
		<SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="md">
			{appItems.map((a) => (
				<Box key={a.id} className="sharable-project-card-wrap">
					<Link to={projectHref(a.slug)} data-project-app={a.slug} className="sharable-project-card">
						<Group justify="space-between" align="flex-start" wrap="nowrap">
							<ProjectEmblem
								slug={a.slug}
								name={a.name}
								description={a.description}
								icon={a.icon}
								logo={a.logo}
								accent={a.accent}
								size={44}
							/>
							{!(a.canDelete ?? a.canBuild) && (
								<IconArrowUpRight size={16} stroke={1.8} className="sharable-project-card-arrow" />
							)}
						</Group>
						<Stack gap={4} style={{ minWidth: 0 }}>
							<Text fw={600} size="md" lh={1.3} lineClamp={1}>
								{a.name}
							</Text>
							<Text size="xs" c="dimmed" lh={1.45} lineClamp={2}>
								{a.description || (builder ? 'Continue in Build with AI' : 'Open app')}
							</Text>
						</Stack>
					</Link>
					{(a.canDelete ?? a.canBuild) && (
						<Box className="sharable-project-card-menu">
							<Menu position="bottom-end" withinPortal shadow="md">
								<Menu.Target>
									<ActionIcon
										variant="subtle"
										color="gray"
										size="sm"
										aria-label={`More actions for ${a.name}`}
										onClick={(e) => {
											e.preventDefault();
											e.stopPropagation();
										}}
									>
										<IconDots size={16} />
									</ActionIcon>
								</Menu.Target>
								<Menu.Dropdown>
									<Menu.Item
										color="red"
										leftSection={<IconTrash size={14} />}
										onClick={() => setDeletingApp({ slug: a.slug, name: a.name })}
									>
										Delete app…
									</Menu.Item>
								</Menu.Dropdown>
							</Menu>
						</Box>
					)}
				</Box>
			))}
			{apps.data && appItems.length === 0 && !builder && (
				<Card withBorder padding="lg" radius="md">
					<Stack align="flex-start" gap="xs">
						<Text fw={600}>No apps yet</Text>
						<Text size="sm" c="dimmed">
							Apps shared with you will show up here.
						</Text>
					</Stack>
				</Card>
			)}
		</SimpleGrid>
	);

	const accountBarRight = <WorkspaceNav ws={ws} builder={builder} />;
	const workspaceBreadcrumb = (
		<TopBreadcrumb
			items={[{ key: 'workspace', node: <EditableWorkspaceName ws={ws} name={workspaceName} canEdit={canRename} /> }]}
		/>
	);

	// Non-builder members don't have AI build chats or the builder prompt: keep the same light canvas and rounded card.
	if (!builder) {
		return (
			<Stack h="100vh" gap={0} className="sharable-surround" px={12} pb={12}>
				<Group h={60} px="xs" justify="space-between" wrap="nowrap">
					<Group gap="md" wrap="nowrap" style={{ minWidth: 0 }}>
						<WorkspaceLogoLink ws={ws} />
						{workspaceBreadcrumb}
					</Group>
					{accountBarRight}
				</Group>
				<Paper
					withBorder
					radius={20}
					className="sharable-preview-card"
					style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
				>
					<Box maw={1080} mx="auto" px={{ base: 'md', sm: 'xl' }} py="xl">
						<Stack gap="xl">
							<SharedWithYou items={sharedItems} />
							<Stack gap="sm">
								<Title order={4}>Your apps</Title>
								{projectsGrid}
							</Stack>
						</Stack>
					</Box>
				</Paper>
			</Stack>
		);
	}

	const chatItems = chats.data?.items ?? [];
	const hasBelowFold = appItems.length > 0 || sharedItems.length > 0;
	const startBuild = () => {
		const trimmed = idea.trim();
		if (!trimmed) return;
		navigate(`/w/${ws}/build?prompt=${encodeURIComponent(trimmed)}`);
	};

	return (
		<Group h="100vh" gap={0} wrap="nowrap" align="stretch" className="sharable-surround" style={{ overflow: 'hidden' }}>
			{/* Left pane: matches Admin's sidebar width and 60px header, listing all previous build chats across the workspace. */}
			<Stack w={WORKSPACE_SIDEBAR_WIDTH} gap={0} style={{ flex: 'none', minHeight: 0 }}>
				<Group px="md" h={60} justify="space-between" wrap="nowrap">
					<WorkspaceLogoLink ws={ws} />
				</Group>
				<Box px="md" pb="xs">
					<Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.04em' }}>
						Previous chats
					</Text>
				</Box>
				<ScrollArea style={{ flex: 1, minHeight: 0 }} px="xs" pb="md">
					{chats.isPending ? (
						<Center py="xl">
							<Loader size="xs" />
						</Center>
					) : chatItems.length === 0 ? (
						<Box px="xs" py="sm">
							<Text size="sm" c="dimmed">
								Your previous build chats will show up here. Describe an app on the right to start one.
							</Text>
						</Box>
					) : (
						<Stack gap={2}>
							{chatItems.map((c) => {
								const projectLabel = c.app_slug ? (appNameBySlug.get(c.app_slug) ?? c.app_slug) : null;
								const to = c.app_slug
									? `/w/${ws}/build/${c.id}?app=${encodeURIComponent(c.app_slug)}`
									: `/w/${ws}/build/${c.id}`;
								return (
									<UnstyledButton key={c.id} component={Link} to={to} className="sharable-chat-item">
										<Group gap="xs" wrap="nowrap" align="flex-start">
											<IconMessageCircle
												size={16}
												stroke={1.6}
												style={{ flex: 'none', marginTop: 3, color: 'var(--mantine-color-dimmed)' }}
											/>
											<Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
												<Text size="sm" fw={500} lineClamp={2} lh={1.35}>
													{c.title}
												</Text>
												<Group gap={6} wrap="nowrap">
													<Text size="xs" c="dimmed" truncate>
														{projectLabel ?? 'Not built yet'} · {relativeTime(c.updated_at)}
													</Text>
												</Group>
											</Stack>
										</Group>
									</UnstyledButton>
								);
							})}
						</Stack>
					)}
				</ScrollArea>
			</Stack>

			{/* Main pane: top bar aligned with the left header, then the rounded card with hero prompt and projects below. */}
			<Stack style={{ flex: 1, minWidth: 0, minHeight: 0 }} gap={0} pr={12} pb={12}>
				<Group h={60} justify="space-between" wrap="nowrap" px={4}>
					{workspaceBreadcrumb}
					{accountBarRight}
				</Group>
				<Paper
					withBorder
					radius={20}
					className="sharable-preview-card"
					style={{ flex: 1, minHeight: 0, overflowY: 'auto', scrollBehavior: 'smooth' }}
				>
					<Center
						className="sharable-hero sharable-hero-panel sharable-hero-alive sharable-home-hero"
						px={{ base: 'md', sm: 'xl' }}
						py="xl"
						style={{ minHeight: hasBelowFold ? 'calc(100% - 54px)' : '100%' }}
					>
						<Stack align="center" gap="lg" w="100%" maw={640}>
							<Title
								order={1}
								ta="center"
								fz={{ base: 26, sm: 34 }}
								fw={700}
								lh={1.15}
								style={{ letterSpacing: '-0.025em' }}
							>
								What do you want to build?
							</Title>
							<PromptInput
								size="lg"
								maw={640}
								label="What do you want to build?"
								placeholder="Ask Sharable to build an app that…"
								value={idea}
								onChange={setIdea}
								onSubmit={startBuild}
								submitLabel="Start building"
								autoFocus
							/>
							<Group gap="xs" justify="center">
								<Button component={Link} to={`/w/${ws}/migrate`} variant="subtle" size="sm" radius="xl">
									Port from Lovable / Supabase
								</Button>
							</Group>
						</Stack>
					</Center>

					{hasBelowFold && (
						<Box ref={projectsRef} bg="var(--mantine-color-body)">
							<UnstyledButton
								type="button"
								className="sharable-scroll-cue"
								onClick={() => projectsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
							>
								<Text size="sm" fw={600}>
									{appItems.length > 0 ? 'Your projects' : 'Shared with you'}
								</Text>
								<Group gap={6} wrap="nowrap" c="dimmed">
									<Text size="xs">Scroll to browse</Text>
									<IconChevronDown size={15} />
								</Group>
							</UnstyledButton>

							<Box maw={1040} mx="auto" px={{ base: 'md', sm: 'xl' }} pt="lg" pb="xl">
								<Stack gap="xl">
									{appItems.length > 0 && projectsGrid}
									<SharedWithYou items={sharedItems} />
								</Stack>
							</Box>
						</Box>
					)}
				</Paper>
			</Stack>
			<DeleteAppModal ws={ws} app={deletingApp} onClose={() => setDeletingApp(null)} />
		</Group>
	);
}

/** Shared with you (§11.6.3): apps and records people sent, newest first, with who sent them and their note. */
function SharedWithYou({ items }: { items: SharedItem[] }) {
	if (items.length === 0) return null;
	return (
		<Stack gap="xs">
			<Text fw={600}>Shared with you</Text>
			<Paper withBorder radius="md">
				{items.map((i, n) => (
					<UnstyledButton
						key={`${i.path}:${i.at}`}
						component={Link}
						to={i.path}
						p="sm"
						display="block"
						style={n > 0 ? { borderTop: '1px solid var(--mantine-color-default-border)' } : undefined}
					>
						<Group gap="sm" wrap="nowrap" align="flex-start">
							{i.kind === 'record' ? <IconFileText size={20} stroke={1.5} /> : <IconApps size={20} stroke={1.5} />}
							<Stack gap={0} style={{ minWidth: 0 }}>
								<Text size="sm" fw={500} truncate>
									{i.title ? `${i.app.name} › ${i.title}` : i.app.name}
								</Text>
								<Text size="xs" c="dimmed" truncate>
									{[i.from && `From ${i.from}`, new Date(i.at).toLocaleDateString()].filter(Boolean).join(' · ')}
									{i.note ? ` · “${i.note}”` : ''}
								</Text>
							</Stack>
						</Group>
					</UnstyledButton>
				))}
			</Paper>
		</Stack>
	);
}
