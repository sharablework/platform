/**
 * Workspace appearance settings (`/w/:ws/workspace/appearance`): workspace surround colour/backdrop picker.
 * Defaults to 70s Sunset (`sunset-mist`) and saves to workspace settings via `PATCH /api/admin/v1/w/:ws/settings`.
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
import { IconCheck } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import {
	applySurround,
	normalizeSurround,
	SURROUND_GROUPS,
	SURROUND_OPTIONS,
	type WorkspaceSurround,
} from '../brand/surround.ts';
import { type Me, useMe } from '../session.tsx';
import { problemLines } from '../studio/problem.ts';

function updateMeSurround(me: Me | null | undefined, ws: string, surround: WorkspaceSurround): Me | null | undefined {
	if (!me) return me;
	return {
		...me,
		workspaces: me.workspaces.map((w) => (w.slug === ws || w.id === ws ? { ...w, surround } : w)),
	};
}

export function AppearancePage({ ws }: { ws: string }) {
	const me = useMe();
	const qc = useQueryClient();
	const scheme = useComputedColorScheme('light');
	const workspace = me.data?.workspaces.find((w) => w.slug === ws || w.id === ws);
	const isAdmin = workspace?.role === 'owner' || workspace?.role === 'admin';
	const current: WorkspaceSurround = normalizeSurround(workspace?.surround);

	const confirmedRef = useRef<WorkspaceSurround>(current);
	const pendingTargetRef = useRef<WorkspaceSurround | null>(null);
	const inFlightRef = useRef(false);

	useEffect(() => {
		if (!inFlightRef.current && pendingTargetRef.current === null) {
			confirmedRef.current = current;
		}
	}, [current]);

	const flush = async () => {
		inFlightRef.current = true;
		try {
			while (pendingTargetRef.current !== null) {
				const target = pendingTargetRef.current;
				pendingTargetRef.current = null;
				if (target === confirmedRef.current) continue;
				try {
					const r = await api.patch<{ surround: WorkspaceSurround }>(`/api/admin/v1/w/${ws}/settings`, {
						surround: target,
					});
					const saved = normalizeSurround(r.surround);
					confirmedRef.current = saved;
					if (pendingTargetRef.current === null) {
						qc.setQueryData<Me | null>(['me'], (old) => updateMeSurround(old, ws, saved));
						applySurround(saved);
					}
				} catch (e) {
					if (pendingTargetRef.current === null) {
						const rollback = confirmedRef.current;
						qc.setQueryData<Me | null>(['me'], (old) => updateMeSurround(old, ws, rollback));
						applySurround(rollback);
					}
					notifications.show({
						color: 'red',
						title: "Couldn't save appearance",
						message: problemLines(e).join(' '),
					});
				}
			}
		} finally {
			inFlightRef.current = false;
		}
	};

	const selectSurround = (surround: WorkspaceSurround) => {
		if (!isAdmin || surround === current) return;
		void qc.cancelQueries({ queryKey: ['me'] });
		qc.setQueryData<Me | null>(['me'], (old) => updateMeSurround(old, ws, surround));
		applySurround(surround);
		pendingTargetRef.current = surround;
		if (!inFlightRef.current) void flush();
	};

	const cardBg = scheme === 'dark' ? '#160c1a' : '#faf7f5';
	const cardSurface = scheme === 'dark' ? '#211426' : '#ffffff';
	const cardBorder = scheme === 'dark' ? '#392542' : '#e6dce8';
	const cardRail = scheme === 'dark' ? '#1b1020' : '#f7f2f5';

	return (
		<Stack gap="xl" maw={960}>
			<div>
				<Title order={2}>Appearance</Title>
				<Text c="dimmed" size="sm">
					Choose the surround colour around Workspace, Workspace Home, and Build with AI. Changing it helps separate
					Sharable's controls from the apps you're building, and adapts automatically to light and dark mode.
				</Text>
			</div>

			{!isAdmin && <Alert color="gray">Only workspace admins can change workspace appearance settings.</Alert>}

			{SURROUND_GROUPS.map((group) => {
				const options = SURROUND_OPTIONS.filter((o) => o.group === group.id);
				return (
					<Stack key={group.id} gap="xs">
						<div>
							<Text size="sm" fw={600}>
								{group.title}
							</Text>
							<Text size="xs" c="dimmed">
								{group.description}
							</Text>
						</div>
						<SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
							{options.map((opt) => {
								const selected = current === opt.id;
								const swatch = scheme === 'dark' ? opt.darkSwatch : opt.lightSwatch;
								const darkRail = scheme === 'dark' || opt.chrome === 'dark';
								const railDot = darkRail ? 'rgb(255 255 255 / 0.65)' : 'rgb(56 21 64 / 0.32)';
								return (
									<UnstyledButton
										key={opt.id}
										type="button"
										aria-pressed={selected}
										disabled={!isAdmin}
										onClick={() => selectSurround(opt.id)}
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
											{/* Mini surround + rail polarity + app card contrast preview */}
											<div
												aria-hidden
												style={{
													position: 'relative',
													height: 76,
													borderRadius: 10,
													padding: '10px 8px 8px 20px',
													background: swatch,
													border: `1px solid ${cardBorder}`,
													display: 'flex',
													flexDirection: 'column',
													justifyContent: 'flex-end',
												}}
											>
												<div
													style={{
														position: 'absolute',
														left: 6,
														top: 12,
														display: 'flex',
														flexDirection: 'column',
														gap: 4,
													}}
												>
													<span style={{ width: 8, height: 3, borderRadius: 2, background: railDot }} />
													<span style={{ width: 6, height: 3, borderRadius: 2, background: railDot, opacity: 0.75 }} />
													<span style={{ width: 7, height: 3, borderRadius: 2, background: railDot, opacity: 0.6 }} />
												</div>
												<div
													style={{
														height: '100%',
														borderRadius: 8,
														background: cardBg,
														border: `1px solid ${cardBorder}`,
														boxShadow: '0 2px 8px -3px rgb(24 10 28 / 0.22)',
														display: 'flex',
														overflow: 'hidden',
													}}
												>
													<div
														style={{
															width: '30%',
															background: cardRail,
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
													<Text size="sm" fw={600} truncate>
														{opt.label}
													</Text>
													{selected ? (
														<Badge
															size="xs"
															variant="light"
															leftSection={<IconCheck size={11} />}
															style={{ flex: 'none' }}
														>
															Active
														</Badge>
													) : (
														opt.tag && (
															<Badge size="xs" variant="light" color="gray" style={{ flex: 'none' }}>
																{opt.tag}
															</Badge>
														)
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
				);
			})}
		</Stack>
	);
}
