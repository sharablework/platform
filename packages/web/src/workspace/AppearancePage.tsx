/**
 * Workspace appearance settings (`/w/:ws/workspace/appearance`): workspace surround colour/backdrop picker.
 * Defaults to Sunset Mist and saves to workspace settings via `PATCH /api/admin/v1/w/:ws/settings`.
 */
import {
	Alert,
	Badge,
	Group,
	Paper,
	SimpleGrid,
	Stack,
	Text,
	Title,
	UnstyledButton,
	useComputedColorScheme,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { BRAND } from '@sharablework/ui/theme';
import { IconCheck } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { applySurround, DEFAULT_SURROUND, SURROUND_OPTIONS, type WorkspaceSurround } from '../brand/surround.ts';
import { type Me, useMe } from '../session.tsx';
import { problemLines } from '../studio/problem.ts';

/** Update the matching workspace's surround inside the cached `/api/me` payload. */
export function withWorkspaceSurround(
	me: Me | null | undefined,
	ws: string,
	surround: WorkspaceSurround,
): Me | null | undefined {
	if (!me) return me;
	let changed = false;
	const workspaces = me.workspaces.map((w) => {
		if (w.slug === ws || w.id === ws) {
			if (w.surround === surround) return w;
			changed = true;
			return { ...w, surround };
		}
		return w;
	});
	return changed ? { ...me, workspaces } : me;
}

export function AppearancePage({ ws }: { ws: string }) {
	const me = useMe();
	const qc = useQueryClient();
	const scheme = useComputedColorScheme('light');
	const workspace = me.data?.workspaces.find((w) => w.slug === ws || w.id === ws);
	const isAdmin = workspace?.role === 'owner' || workspace?.role === 'admin';
	const current: WorkspaceSurround = workspace?.surround ?? DEFAULT_SURROUND;

	const save = useMutation({
		mutationFn: (surround: WorkspaceSurround) =>
			api.patch<{ surround: WorkspaceSurround }>(`/api/admin/v1/w/${ws}/settings`, { surround }),
		onMutate: async (surround) => {
			applySurround(surround);
			await qc.cancelQueries({ queryKey: ['me'] });
			const previous = qc.getQueryData<Me | null>(['me']);
			qc.setQueryData<Me | null>(['me'], (old) => withWorkspaceSurround(old, ws, surround));
			return { previous };
		},
		onSuccess: (r) => {
			applySurround(r.surround);
			qc.setQueryData<Me | null>(['me'], (old) => withWorkspaceSurround(old, ws, r.surround));
		},
		onError: (e, _surround, ctx) => {
			if (ctx?.previous !== undefined) {
				qc.setQueryData<Me | null>(['me'], ctx.previous);
				const reverted =
					ctx.previous?.workspaces.find((w) => w.slug === ws || w.id === ws)?.surround ?? DEFAULT_SURROUND;
				applySurround(reverted);
			}
			notifications.show({
				color: 'red',
				title: "Couldn't save appearance",
				message: problemLines(e).join(' '),
			});
		},
	});

	return (
		<Stack gap="lg" maw={840}>
			<div>
				<Title order={2}>Appearance</Title>
				<Text c="dimmed" size="sm">
					Choose the surround colour around Workspace, Workspace Home, and Build with AI. Changing it helps separate
					Sharable's controls from the apps you're building.
				</Text>
			</div>

			{!isAdmin && <Alert color="gray">Only workspace admins can change workspace appearance settings.</Alert>}

			<Stack gap="xs">
				<Text size="sm" fw={600}>
					Workspace surround
				</Text>
				<SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="md">
					{SURROUND_OPTIONS.map((opt) => {
						const selected = current === opt.id;
						const swatch = scheme === 'dark' ? opt.darkSwatch : opt.lightSwatch;
						const surfaces = BRAND.surfaces[scheme];
						const cardBg = surfaces.bg;
						const cardSurface = surfaces.surface;
						const cardSubtle = surfaces.subtle;
						const cardBorder = surfaces.border;
						return (
							<UnstyledButton
								key={opt.id}
								type="button"
								aria-pressed={selected}
								disabled={!isAdmin || save.isPending}
								onClick={() => {
									if (isAdmin && opt.id !== current) save.mutate(opt.id);
								}}
								style={{ display: 'block', height: '100%', opacity: !isAdmin && !selected ? 0.7 : 1 }}
							>
								<Paper
									withBorder
									radius="md"
									p="sm"
									h="100%"
									style={{
										display: 'flex',
										flexDirection: 'column',
										gap: 10,
										borderColor: selected ? 'var(--mantine-primary-color-filled)' : undefined,
										boxShadow: selected ? '0 0 0 1px var(--mantine-primary-color-filled)' : undefined,
										transition: 'border-color 120ms ease, box-shadow 120ms ease',
									}}
								>
									{/* Mini surround + app card contrast preview */}
									<div
										aria-hidden
										style={{
											height: 76,
											borderRadius: 10,
											padding: '10px 8px 8px 18px',
											background: swatch,
											border: `1px solid ${cardBorder}`,
											display: 'flex',
											flexDirection: 'column',
											justifyContent: 'flex-end',
										}}
									>
										<div
											style={{
												height: '100%',
												borderRadius: 8,
												background: cardBg,
												border: `1px solid ${cardBorder}`,
												boxShadow: '0 2px 8px -4px rgb(38 16 41 / 0.16)',
												display: 'flex',
												overflow: 'hidden',
											}}
										>
											<div
												style={{
													width: '30%',
													background: cardSubtle,
													borderRight: `1px solid ${cardBorder}`,
													padding: 6,
													display: 'flex',
													flexDirection: 'column',
													gap: 4,
												}}
											>
												<span style={{ height: 4, width: '75%', borderRadius: 2, background: cardBorder }} />
												<span style={{ height: 4, width: '55%', borderRadius: 2, background: cardBorder }} />
											</div>
											<div style={{ flex: 1, padding: 6 }}>
												<div
													style={{
														height: '100%',
														borderRadius: 4,
														background: cardSurface,
														border: `1px solid ${cardBorder}`,
													}}
												/>
											</div>
										</div>
									</div>

									<Stack gap={4} style={{ flex: 1 }}>
										<Group justify="space-between" wrap="nowrap" gap="xs">
											<Text size="sm" fw={600}>
												{opt.label}
											</Text>
											{selected && (
												<Badge size="xs" variant="light" leftSection={<IconCheck size={11} />}>
													Active
												</Badge>
											)}
										</Group>
										<Text size="xs" c="dimmed" lh={1.4}>
											{opt.description}
										</Text>
									</Stack>
								</Paper>
							</UnstyledButton>
						);
					})}
				</SimpleGrid>
			</Stack>
		</Stack>
	);
}
