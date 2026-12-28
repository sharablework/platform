/**
 * Workspace Health & Telemetry page (`/w/:ws/workspace/health`, ADR 0002, TELEMETRY.md):
 *
 * Local-first operational visibility for workspace admins — shows save success, build outcomes, friction signals,
 * limit headroom, and platform health directly from the instance database even when outbound telemetry is `off`.
 * Also gives workspace admins direct control over their telemetry preference (`outcomes` vs `operational`) and a
 * live "Inspect last payload" preview of the exact sanitized JSON envelope leaving their workspace.
 */
import {
	Alert,
	Badge,
	Button,
	Card,
	Code,
	Divider,
	Group,
	Loader,
	Progress,
	SegmentedControl,
	SimpleGrid,
	Stack,
	Table,
	Text,
	Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { TelemetryEnvelope, TelemetryMode, WorkspaceTelemetryMode } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { IconActivity, IconEye, IconRefresh, IconShieldCheck } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemLines } from './problem.ts';

type WindowKey = '1h' | '24h' | '7d';

interface TelemetryStatusResponse {
	hostMode: TelemetryMode;
	workspaceMode: WorkspaceTelemetryMode;
	effectiveMode: TelemetryMode;
	lastPayload: TelemetryEnvelope | null;
}

interface WorkspaceHealthResponse {
	window: { start: string; durationSeconds: number };
	outcomes: {
		buildsStarted: number;
		buildsPublished: number;
		ttfpaMedianSec?: number;
		appsPublishedTotal: number;
		appsActiveNonBuilderD7: number;
		appsActiveNonBuilderD30: number;
		mcpProposalsCreated: number;
		mcpProposalsConfirmed: number;
		mcpProposalsDismissed: number;
		mcpProposalsExpired: number;
		connectorConnectsStarted: number;
		connectorConnectsCompleted: number;
	};
	friction: {
		aiToolErrorLoops: number;
		aiPlanRefusals: number;
		rapidRollbacks: number;
		trailPassed: number;
		trailRefused: number;
		trailConflict: number;
		trailError: number;
		saveRetryBursts: number;
		connectorOauthAbandons: number;
		feedbackTags?: Record<string, number>;
	};
	headroom: {
		rateLimitSignedInPeakPct: number;
		rateLimitSignedInHits: number;
		rateLimitAnonPeakPct: number;
		rateLimitAnonHits: number;
		aiMaxRoundsPeak: number;
		aiMaxRoundsHitCount: number;
		aiMaxTokensTruncations: number;
		jobQueueMaxLagSec: number;
		failedJobs: number;
		functionTimeouts: number;
		functionEgressBlocks: number;
		connectorRateLimits: number;
		buildFailures: number;
	};
	health: {
		apiRequestsTotal: number;
		api5xxCount: number;
		apiLatencyP50Ms?: number;
		apiLatencyP95Ms?: number;
		apiLatencyP99Ms?: number;
		trailsDropped: number;
		connectorProbesPassed: number;
		connectorProbesFailed: number;
	};
	summary: {
		saveSuccessPct: number | null;
		proposalAcceptancePct: number | null;
		connectorHealthPct: number | null;
		apiErrorRatePct: number | null;
	};
}

const MODE_LABELS: Record<TelemetryMode, { label: string; color: string }> = {
	off: { label: 'Off (local only)', color: 'teal' },
	operational: { label: 'Operational reliability only', color: 'blue' },
	outcomes: { label: 'Structural outcomes & friction', color: 'violet' },
};

function headroomColor(pct: number): string {
	if (pct >= 90) return 'red';
	if (pct >= 70) return 'orange';
	return 'teal';
}

function formatPct(v: number | null): string {
	return v === null ? '—' : `${v}%`;
}

export function TelemetryHealthPage({ ws }: { ws: string }) {
	const qc = useQueryClient();
	const [windowKey, setWindowKey] = useState<WindowKey>('24h');
	const [showPayload, setShowPayload] = useState(false);

	const status = useQuery({
		queryKey: ['telemetry-status', ws],
		queryFn: () => api.get<TelemetryStatusResponse>(`/api/admin/v1/w/${ws}/telemetry`),
	});

	const health = useQuery({
		queryKey: ['telemetry-health', ws, windowKey],
		queryFn: () => api.get<WorkspaceHealthResponse>(`/api/admin/v1/w/${ws}/telemetry/health?window=${windowKey}`),
	});

	const updateMode = useMutation({
		mutationFn: (mode: WorkspaceTelemetryMode) =>
			api.put<TelemetryStatusResponse>(`/api/admin/v1/w/${ws}/telemetry`, { mode }),
		onSuccess: (next) => {
			qc.setQueryData(['telemetry-status', ws], next);
			notifications.show({
				color: 'teal',
				message:
					next.workspaceMode === 'operational'
						? 'Product outcome telemetry switched off for this workspace.'
						: 'Structural outcome telemetry enabled for this workspace.',
			});
		},
		onError: (e) => notifications.show({ color: 'red', message: problemLines(e).join(' ') }),
	});

	const report = health.data;
	const st = status.data;
	const error = health.error ?? status.error;

	if (error) {
		return <Alert color="red">{problemLines(error).join(' ')}</Alert>;
	}

	if (!report || !st) {
		return (
			<Group justify="center" py="xl">
				<Loader size="sm" />
			</Group>
		);
	}

	const peakRatePct = Math.max(report.headroom.rateLimitSignedInPeakPct, report.headroom.rateLimitAnonPeakPct);
	const aiRoundsPct = Math.min(100, Math.round((report.headroom.aiMaxRoundsPeak / 40) * 100));
	const totalTrails =
		report.friction.trailPassed +
		report.friction.trailRefused +
		report.friction.trailConflict +
		report.friction.trailError;

	return (
		<Stack gap="lg">
			<Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
				<div>
					<Group gap="sm" align="center" wrap="wrap">
						<Title order={2}>Health &amp; telemetry</Title>
						<Badge size="xs" variant="light" color="grape" radius="sm">
							Platform administrators only
						</Badge>
					</Group>
					<Text c="dimmed" size="sm" mt={2}>
						Cross-domain operational checks across API latency, limit headroom, friction signals, and outbound telemetry
						controls.
					</Text>
				</div>
				<Group gap="xs">
					<SegmentedControl
						size="xs"
						value={windowKey}
						onChange={(v) => setWindowKey(v as WindowKey)}
						data={[
							{ label: 'Last hour', value: '1h' },
							{ label: 'Last 24h', value: '24h' },
							{ label: 'Last 7 days', value: '7d' },
						]}
					/>
					<Button
						variant="light"
						size="xs"
						leftSection={<IconRefresh size={14} />}
						onClick={() => {
							void health.refetch();
							void status.refetch();
						}}
						loading={health.isFetching || status.isFetching}
					>
						Refresh
					</Button>
				</Group>
			</Group>

			{/* Top 4 KPI summary cards */}
			<SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
				<Card withBorder radius="md" p="md">
					<Text size="xs" fw={600} c="dimmed" tt="uppercase">
						Save &amp; read success
					</Text>
					<Text size="xl" fw={700} mt={4}>
						{formatPct(report.summary.saveSuccessPct)}
					</Text>
					<Text size="xs" c="dimmed" mt={4}>
						{totalTrails === 0
							? 'No record trails in this window'
							: `${report.friction.trailPassed} passed · ${report.friction.trailRefused} refused · ${report.friction.trailError} errors`}
					</Text>
				</Card>

				<Card withBorder radius="md" p="md">
					<Text size="xs" fw={600} c="dimmed" tt="uppercase">
						App outcomes
					</Text>
					<Text size="xl" fw={700} mt={4}>
						{report.outcomes.appsPublishedTotal}{' '}
						<Text span size="sm" fw={500} c="dimmed">
							live apps
						</Text>
					</Text>
					<Text size="xs" c="dimmed" mt={4}>
						{report.outcomes.buildsPublished} published · {report.outcomes.appsActiveNonBuilderD7} active (7d)
					</Text>
				</Card>

				<Card withBorder radius="md" p="md">
					<Group justify="space-between" align="center">
						<Text size="xs" fw={600} c="dimmed" tt="uppercase">
							Rate-limit headroom
						</Text>
						<Badge size="xs" variant="light" color={headroomColor(peakRatePct)}>
							{peakRatePct}% peak
						</Badge>
					</Group>
					<Progress
						value={Math.min(100, peakRatePct)}
						color={headroomColor(peakRatePct)}
						size="sm"
						radius="xl"
						mt="sm"
					/>
					<Text size="xs" c="dimmed" mt={8}>
						{report.headroom.rateLimitSignedInHits + report.headroom.rateLimitAnonHits} limit hits · AI max{' '}
						{report.headroom.aiMaxRoundsPeak}/40 rounds
					</Text>
				</Card>

				<Card withBorder radius="md" p="md">
					<Text size="xs" fw={600} c="dimmed" tt="uppercase">
						Platform health
					</Text>
					<Text size="xl" fw={700} mt={4}>
						{report.health.apiLatencyP95Ms !== undefined ? `${report.health.apiLatencyP95Ms} ms` : '—'}
						<Text span size="xs" fw={500} c="dimmed" ml={6}>
							P95 API
						</Text>
					</Text>
					<Text size="xs" c="dimmed" mt={4}>
						{report.health.api5xxCount} 5xx ({formatPct(report.summary.apiErrorRatePct)}) · Connectors{' '}
						{formatPct(report.summary.connectorHealthPct)}
					</Text>
				</Card>
			</SimpleGrid>

			{/* Detailed Friction & Headroom breakdown */}
			<SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
				<Card withBorder radius="md" p="md">
					<Group gap="xs" mb="sm">
						<IconActivity size={16} />
						<Text fw={600} size="sm">
							Outcomes &amp; friction signals
						</Text>
					</Group>
					<Table verticalSpacing="xs" horizontalSpacing="xs">
						<Table.Tbody>
							<Table.Tr>
								<Table.Td>Build with AI sessions started</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.outcomes.buildsStarted}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>App versions published</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.outcomes.buildsPublished}
									{report.outcomes.ttfpaMedianSec !== undefined &&
										` · median ${Math.round(report.outcomes.ttfpaMedianSec)}s to 1st publish`}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>MCP proposals confirmed / created</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.outcomes.mcpProposalsConfirmed} / {report.outcomes.mcpProposalsCreated} (
									{formatPct(report.summary.proposalAcceptancePct)})
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>AI tool error loops (&ge;3 consecutive)</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.friction.aiToolErrorLoops}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>Rapid rollbacks (&lt;15m after publish)</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.friction.rapidRollbacks}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>Refused / conflicted record writes</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.friction.trailRefused} / {report.friction.trailConflict}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>Save retry bursts (&ge;3 refusals in 60s)</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.friction.saveRetryBursts}
								</Table.Td>
							</Table.Tr>
						</Table.Tbody>
					</Table>
					{report.friction.feedbackTags && Object.values(report.friction.feedbackTags).some((n) => n > 0) && (
						<Group gap={6} wrap="wrap" mt="sm">
							{Object.entries(report.friction.feedbackTags)
								.filter(([, n]) => n > 0)
								.map(([tag, n]) => (
									<Badge key={tag} size="xs" variant="light" color={tag === 'helpful' ? 'teal' : 'orange'}>
										{tag.replace(/_/g, ' ')}: {n}
									</Badge>
								))}
						</Group>
					)}
				</Card>

				<Card withBorder radius="md" p="md">
					<Group gap="xs" mb="sm">
						<IconShieldCheck size={16} />
						<Text fw={600} size="sm">
							Limit headroom &amp; reliability
						</Text>
					</Group>
					<Table verticalSpacing="xs" horizontalSpacing="xs">
						<Table.Tbody>
							<Table.Tr>
								<Table.Td>Signed-in API rate peak (of 600/min)</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.headroom.rateLimitSignedInPeakPct}% ({report.headroom.rateLimitSignedInHits} hits)
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>Anonymous API rate peak (of 60/min)</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.headroom.rateLimitAnonPeakPct}% ({report.headroom.rateLimitAnonHits} hits)
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>AI turn max rounds peak (of 40)</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.headroom.aiMaxRoundsPeak} ({aiRoundsPct}% · {report.headroom.aiMaxRoundsHitCount} hit cap)
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>AI token-limit truncations</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.headroom.aiMaxTokensTruncations}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>Function timeouts / egress blocks</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.headroom.functionTimeouts} / {report.headroom.functionEgressBlocks}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>Background job lag / failed jobs</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.headroom.jobQueueMaxLagSec}s / {report.headroom.failedJobs}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>Connector probes passed / failed</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.health.connectorProbesPassed} / {report.health.connectorProbesFailed}
								</Table.Td>
							</Table.Tr>
							<Table.Tr>
								<Table.Td>Dropped record trails</Table.Td>
								<Table.Td ta="right" fw={600}>
									{report.health.trailsDropped}
								</Table.Td>
							</Table.Tr>
						</Table.Tbody>
					</Table>
				</Card>
			</SimpleGrid>

			{/* Privacy & Outbound Telemetry Controls */}
			<Card withBorder radius="md" p="lg">
				<Stack gap="md">
					<Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
						<div>
							<Text fw={600}>Outbound platform telemetry &amp; privacy</Text>
							<Text size="sm" c="dimmed">
								Sharable never sends record data, prompts, table or field names, emails, or session replays. Identifiers
								are HMAC-hashed before leaving the instance.
							</Text>
						</div>
						<Badge size="md" variant="light" color={MODE_LABELS[st.effectiveMode].color}>
							Effective: {MODE_LABELS[st.effectiveMode].label}
						</Badge>
					</Group>

					{st.hostMode === 'off' ? (
						<Alert color="teal" variant="light">
							Outbound telemetry is switched <strong>off</strong> on this instance (the default for self-hosted
							installs, or set via <code>SHARABLE_TELEMETRY=off</code> / <code>DO_NOT_TRACK=1</code>). Zero telemetry
							leaves this server; the Health &amp; Headroom view above runs entirely inside your own database.
						</Alert>
					) : st.hostMode === 'operational' ? (
						<Alert color="blue" variant="light">
							This instance runs at the <strong>operational reliability floor</strong>. Only service health and headroom
							counters are emitted; product outcome funnels and friction counters are stripped before leaving.
						</Alert>
					) : (
						<Group justify="space-between" align="center" wrap="wrap" gap="sm">
							<div>
								<Text size="sm" fw={500}>
									Workspace preference
								</Text>
								<Text size="xs" c="dimmed">
									Switch off structural outcome &amp; friction telemetry for this workspace at any time. Changes take
									effect immediately and are recorded in the audit log.
								</Text>
							</div>
							<SegmentedControl
								size="xs"
								value={st.workspaceMode}
								disabled={updateMode.isPending}
								onChange={(v) => updateMode.mutate(v as WorkspaceTelemetryMode)}
								data={[
									{ label: 'Structural outcomes', value: 'outcomes' },
									{ label: 'Operational only (opt out)', value: 'operational' },
								]}
							/>
						</Group>
					)}

					<Divider />

					<Group justify="space-between" align="center">
						<Text size="xs" c="dimmed">
							Schema: <code>sharable.telemetry.v1</code> · Documented in <code>TELEMETRY.md</code>
						</Text>
						<Button
							variant="subtle"
							size="xs"
							leftSection={<IconEye size={14} />}
							onClick={() => setShowPayload((v) => !v)}
						>
							{showPayload ? 'Hide last payload' : 'Inspect last payload'}
						</Button>
					</Group>

					{showPayload &&
						(st.lastPayload ? (
							<Code block>{JSON.stringify(st.lastPayload, null, 2)}</Code>
						) : (
							<Text size="xs" c="dimmed">
								No outbound telemetry envelope has been emitted for this workspace yet
								{st.effectiveMode === 'off' ? ' (outbound telemetry is off).' : '.'}
							</Text>
						))}
				</Stack>
			</Card>
		</Stack>
	);
}
