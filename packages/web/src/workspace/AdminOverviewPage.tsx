/**
 * Admin overview home page (`/w/:ws/workspace`): orients workspace admins with a flat, interactive architectural
 * diagram showing how external connections, tables, reusable library assets (including shared data flows),
 * team/sign-in settings, and security & governance fit together. Every block navigates directly to its Admin section.
 */
import { Box, Group, Paper, SimpleGrid, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import { api } from '@sharablework/renderer';
import {
	IconActivity,
	IconArrowsShuffle,
	IconBooks,
	IconCreditCard,
	IconKey,
	IconLock,
	IconMail,
	IconMap2,
	IconPalette,
	IconPlugConnected,
	IconShieldLock,
	IconTable,
	IconTableShare,
	IconUserShield,
	IconUsers,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import type { ComponentType } from 'react';
import { Link, useNavigate } from 'react-router';

interface SectionSummary {
	slug: string;
	label: string;
	description: string;
	icon: ComponentType<{ size?: number; stroke?: number; style?: React.CSSProperties }>;
}

const SECTION_GROUPS: { title: string; items: SectionSummary[] }[] = [
	{
		title: 'Data & building blocks',
		items: [
			{
				slug: 'tables',
				label: 'Tables',
				description: 'Native, live-connected, and synced tables across your apps.',
				icon: IconTable,
			},
			{
				slug: 'data-flows',
				label: 'Data flows',
				description: 'Derived tables built from other tables, app-owned or shared in the Library.',
				icon: IconArrowsShuffle,
			},
			{
				slug: 'communications',
				label: 'Communications',
				description: 'Email (Gmail) and meeting transcription (Google Meet) ingestion flows.',
				icon: IconMail,
			},
			{
				slug: 'connections',
				label: 'Connections',
				description: 'External systems like Salesforce, Sheets, Airtable, and SQL.',
				icon: IconPlugConnected,
			},
			{
				slug: 'library',
				label: 'Library',
				description: 'Reusable tables, data types, and data flows shared across multiple apps.',
				icon: IconBooks,
			},
			{
				slug: 'shared-tables',
				label: 'Shared tables',
				description: 'Tables shared between this workspace and others.',
				icon: IconTableShare,
			},
		],
	},
	{
		title: 'Workspace & team',
		items: [
			{
				slug: 'appearance',
				label: 'Appearance',
				description: 'Workspace canvas, surround, and visual defaults.',
				icon: IconPalette,
			},
			{
				slug: 'members',
				label: 'Members',
				description: 'Invite people and manage workspace roles.',
				icon: IconUsers,
			},
			{
				slug: 'sign-in',
				label: 'Sign-in',
				description: 'Single sign-on (SSO) and directory provisioning.',
				icon: IconKey,
			},
			{
				slug: 'billing',
				label: 'Billing',
				description: 'Plan tier, 14-day trial, usage limits, invoices, and add-ons.',
				icon: IconCreditCard,
			},
		],
	},
	{
		title: 'Security & governance',
		items: [
			{
				slug: 'secrets',
				label: 'Secrets',
				description: 'Encrypted credentials and API keys for functions and connectors.',
				icon: IconLock,
			},
			{
				slug: 'data-rules',
				label: 'Data rules',
				description: 'Sensitivity classification, masking, and sharing guardrails.',
				icon: IconShieldLock,
			},
			{
				slug: 'data-map',
				label: 'Data map',
				description: 'Where sensitive fields live and how they flow.',
				icon: IconMap2,
			},
			{
				slug: 'privacy',
				label: 'Privacy requests',
				description: 'Data export and erasure requests for individuals.',
				icon: IconUserShield,
			},
			{
				slug: 'health',
				label: 'Health & telemetry',
				description: 'App outcomes, friction, limit headroom, and telemetry privacy controls.',
				icon: IconActivity,
			},
		],
	},
];

function plural(n: number, one: string, many = `${one}s`): string {
	return `${n} ${n === 1 ? one : many}`;
}

export function AdminOverviewPage({
	ws,
	workspaceName,
	tableCount,
}: {
	ws: string;
	workspaceName: string;
	tableCount: number;
}) {
	const navigate = useNavigate();
	const root = `/w/${ws}/workspace`;

	const apps = useQuery({
		queryKey: ['apps', ws],
		queryFn: () => api.get<{ items: { id: string }[] }>(`/api/w/${ws}/apps`),
	});
	const connections = useQuery({
		queryKey: ['connections', ws, 'production'],
		queryFn: () => api.get<{ items: { id: string; status: string }[] }>(`/api/admin/v1/w/${ws}/connections`),
	});

	const appCount = apps.data?.items.length;
	const connectionCount = connections.data?.items.filter((c) => c.status === 'active').length;

	const go = (to: string) => (e: React.MouseEvent) => {
		e.preventDefault();
		navigate(to);
	};

	return (
		<Stack gap="xl">
			<div>
				<Title order={2}>Admin</Title>
				<Text c="dimmed" size="sm" mt={2}>
					How {workspaceName}&apos;s connections, data plane, team access, and governance fit together. Select any block
					to open it.
				</Text>
			</div>

			{/* Flat architectural map of the workspace */}
			<Paper withBorder radius="lg" p={{ base: 'sm', sm: 'md' }} className="sharable-arch-shell">
				<svg
					viewBox="0 0 960 476"
					width="100%"
					role="img"
					aria-label="Sharable workspace architecture diagram"
					className="sharable-arch-svg"
				>
					<defs>
						<pattern id="arch-dots" width="20" height="20" patternUnits="userSpaceOnUse">
							<circle cx="1" cy="1" r="0.9" className="sharable-arch-grid-dot" />
						</pattern>
						<marker
							id="arch-arrow"
							viewBox="0 0 8 8"
							refX="6.5"
							refY="4"
							markerWidth="6"
							markerHeight="6"
							orient="auto-start-reverse"
						>
							<path d="M1 1.2L6.8 4L1 6.8Z" className="sharable-arch-arrowhead" />
						</marker>
					</defs>

					{/* Subtle flat architectural blueprint dot field */}
					<rect x="0" y="0" width="960" height="476" rx="12" fill="url(#arch-dots)" />

					{/* ─── TOP BAND: WORKSPACE APPS + WORKSPACE & TEAM ─── */}
					<g>
						<rect
							x="16"
							y="16"
							width="520"
							height="92"
							rx="10"
							className="sharable-arch-zone sharable-arch-zone-plum"
						/>
						<text x="30" y="34" className="sharable-arch-zone-label">
							WORKSPACE
						</text>
						<a href={`/w/${ws}`} onClick={go(`/w/${ws}`)} className="sharable-arch-node">
							<rect
								x="28"
								y="44"
								width="496"
								height="52"
								rx="8"
								className="sharable-arch-card sharable-arch-card-plum"
							/>
							<text x="44" y="66" className="sharable-arch-title">
								Apps &amp; Build with AI
							</text>
							<text x="44" y="83" className="sharable-arch-sub">
								Live apps, dashboards, and forms built on your workspace data
							</text>
							{appCount !== undefined && (
								<g>
									<rect
										x="438"
										y="58"
										width="72"
										height="22"
										rx="11"
										className="sharable-arch-pill sharable-arch-pill-plum"
									/>
									<text x="474" y="73" textAnchor="middle" className="sharable-arch-pill-text">
										{plural(appCount, 'app')}
									</text>
								</g>
							)}
						</a>
					</g>

					<g>
						<rect
							x="564"
							y="16"
							width="380"
							height="92"
							rx="10"
							className="sharable-arch-zone sharable-arch-zone-sky"
						/>
						<text x="578" y="34" className="sharable-arch-zone-label">
							WORKSPACE &amp; TEAM
						</text>
						<a href={`${root}/members`} onClick={go(`${root}/members`)} className="sharable-arch-node">
							<rect x="576" y="44" width="83" height="52" rx="8" className="sharable-arch-card" />
							<text x="586" y="66" className="sharable-arch-title-sm">
								Members
							</text>
							<text x="586" y="82" className="sharable-arch-sub-sm">
								Roles
							</text>
						</a>
						<a href={`${root}/sign-in`} onClick={go(`${root}/sign-in`)} className="sharable-arch-node">
							<rect x="667" y="44" width="83" height="52" rx="8" className="sharable-arch-card" />
							<text x="677" y="66" className="sharable-arch-title-sm">
								Sign-in
							</text>
							<text x="677" y="82" className="sharable-arch-sub-sm">
								SSO &amp; SCIM
							</text>
						</a>
						<a href={`${root}/appearance`} onClick={go(`${root}/appearance`)} className="sharable-arch-node">
							<rect x="758" y="44" width="83" height="52" rx="8" className="sharable-arch-card" />
							<text x="768" y="66" className="sharable-arch-title-sm">
								Appearance
							</text>
							<text x="768" y="82" className="sharable-arch-sub-sm">
								Theme
							</text>
						</a>
						<a href={`${root}/billing`} onClick={go(`${root}/billing`)} className="sharable-arch-node">
							<rect x="849" y="44" width="83" height="52" rx="8" className="sharable-arch-card" />
							<text x="859" y="66" className="sharable-arch-title-sm">
								Billing
							</text>
							<text x="859" y="82" className="sharable-arch-sub-sm">
								Plan &amp; trial
							</text>
						</a>
					</g>

					{/* Connector: Workspace & Team → Workspace */}
					<line x1="564" y1="62" x2="539" y2="62" className="sharable-arch-wire" markerEnd="url(#arch-arrow)" />

					{/* ─── MIDDLE BAND: DATA & BUILDING BLOCKS (ONE DATA PLANE) ─── */}
					<g>
						<rect
							x="16"
							y="142"
							width="928"
							height="184"
							rx="10"
							className="sharable-arch-zone sharable-arch-zone-mint"
						/>
						<text x="30" y="160" className="sharable-arch-zone-label">
							DATA &amp; BUILDING BLOCKS
						</text>

						{/* Column 1: External Sources */}
						<a href={`${root}/connections`} onClick={go(`${root}/connections`)} className="sharable-arch-node">
							<rect x="30" y="174" width="206" height="62" rx="8" className="sharable-arch-card" />
							<text x="44" y="197" className="sharable-arch-title">
								Connections
							</text>
							<text x="44" y="214" className="sharable-arch-sub">
								Salesforce, Sheets, SQL &amp; more
							</text>
							{connectionCount !== undefined && (
								<g>
									<rect
										x="164"
										y="182"
										width="62"
										height="20"
										rx="10"
										className="sharable-arch-pill sharable-arch-pill-mint"
									/>
									<text x="195" y="195.5" textAnchor="middle" className="sharable-arch-pill-text">
										{connectionCount} active
									</text>
								</g>
							)}
						</a>

						<a href={`${root}/shared-tables`} onClick={go(`${root}/shared-tables`)} className="sharable-arch-node">
							<rect x="30" y="250" width="206" height="60" rx="8" className="sharable-arch-card" />
							<text x="44" y="273" className="sharable-arch-title">
								Shared tables
							</text>
							<text x="44" y="290" className="sharable-arch-sub">
								Cross-workspace table shares
							</text>
						</a>

						{/* Column 2: Core Tables + Data flows & Communications (One Data Plane hub) */}
						<a href={`${root}/tables`} onClick={go(`${root}/tables`)} className="sharable-arch-node">
							<rect
								x="318"
								y="174"
								width="290"
								height="74"
								rx="8"
								className="sharable-arch-card sharable-arch-card-primary"
							/>
							<text x="334" y="198" className="sharable-arch-title">
								Tables
							</text>
							<text x="334" y="215" className="sharable-arch-sub">
								One data plane for every app
							</text>
							<rect
								x="512"
								y="184"
								width="82"
								height="22"
								rx="11"
								className="sharable-arch-pill sharable-arch-pill-mint"
							/>
							<text x="553" y="199" textAnchor="middle" className="sharable-arch-pill-text">
								{plural(tableCount, 'table')}
							</text>
							<g>
								<rect x="334" y="224" width="52" height="18" rx="4" className="sharable-arch-tag" />
								<text x="360" y="236" textAnchor="middle" className="sharable-arch-tag-text">
									Native
								</text>
								<rect x="392" y="224" width="44" height="18" rx="4" className="sharable-arch-tag" />
								<text x="414" y="236" textAnchor="middle" className="sharable-arch-tag-text">
									Live
								</text>
								<rect x="442" y="224" width="56" height="18" rx="4" className="sharable-arch-tag" />
								<text x="470" y="236" textAnchor="middle" className="sharable-arch-tag-text">
									Synced
								</text>
							</g>
						</a>

						<a href={`${root}/data-flows`} onClick={go(`${root}/data-flows`)} className="sharable-arch-node">
							<rect x="318" y="256" width="140" height="54" rx="8" className="sharable-arch-card" />
							<text x="332" y="278" className="sharable-arch-title-sm">
								Data flows
							</text>
							<text x="332" y="295" className="sharable-arch-sub-sm">
								Derived tables
							</text>
						</a>

						<a href={`${root}/communications`} onClick={go(`${root}/communications`)} className="sharable-arch-node">
							<rect x="468" y="256" width="140" height="54" rx="8" className="sharable-arch-card" />
							<text x="482" y="278" className="sharable-arch-title-sm">
								Communications
							</text>
							<text x="482" y="295" className="sharable-arch-sub-sm">
								Emails &amp; transcripts
							</text>
						</a>

						{/* Column 3: Library (reusable tables, data types & shared data flows) */}
						<a href={`${root}/library`} onClick={go(`${root}/library`)} className="sharable-arch-node">
							<rect x="684" y="174" width="246" height="136" rx="8" className="sharable-arch-card" />
							<text x="700" y="200" className="sharable-arch-title">
								Library
							</text>
							<text x="700" y="218" className="sharable-arch-sub">
								Reusable tables, data types
							</text>
							<text x="700" y="234" className="sharable-arch-sub">
								&amp; shared data flows
							</text>
							<rect x="700" y="256" width="124" height="22" rx="5" className="sharable-arch-tag" />
							<text x="762" y="270.5" textAnchor="middle" className="sharable-arch-tag-text">
								Shared across apps
							</text>
						</a>

						{/* Orthogonal flow wires inside Data Plane */}
						{/* Connections → Tables (live or synced via streams) */}
						<line x1="236" y1="205" x2="314" y2="205" className="sharable-arch-wire" markerEnd="url(#arch-arrow)" />
						<text x="275" y="197" textAnchor="middle" className="sharable-arch-wire-label">
							live or synced
						</text>
						{/* Shared tables → Tables */}
						<line
							x1="236"
							y1="280"
							x2="314"
							y2="280"
							className="sharable-arch-wire sharable-arch-wire-dashed"
							markerEnd="url(#arch-arrow)"
						/>
						<text x="275" y="272" textAnchor="middle" className="sharable-arch-wire-label">
							live read
						</text>
						{/* Tables → Library (share to Library) */}
						<line
							x1="608"
							y1="242"
							x2="680"
							y2="242"
							className="sharable-arch-wire sharable-arch-wire-dashed"
							markerEnd="url(#arch-arrow)"
						/>
						<text x="644" y="234" textAnchor="middle" className="sharable-arch-wire-label">
							share
						</text>
					</g>

					{/* Upward connectors: Tables & Library → Workspace Apps */}
					<path d="M 426 174 L 426 112" fill="none" className="sharable-arch-wire" markerEnd="url(#arch-arrow)" />
					<text x="416" y="131" textAnchor="end" className="sharable-arch-wire-label">
						powers apps
					</text>
					<path
						d="M 807 174 L 807 126 L 496 126 L 496 112"
						fill="none"
						className="sharable-arch-wire sharable-arch-wire-dashed"
						markerEnd="url(#arch-arrow)"
					/>

					{/* ─── BOTTOM BAND: SECURITY & GOVERNANCE FOUNDATION ─── */}
					<g>
						<rect
							x="16"
							y="362"
							width="928"
							height="98"
							rx="10"
							className="sharable-arch-zone sharable-arch-zone-amber"
						/>
						<text x="30" y="380" className="sharable-arch-zone-label">
							SECURITY &amp; GOVERNANCE — PROTECTS EVERY LAYER
						</text>

						<a href={`${root}/secrets`} onClick={go(`${root}/secrets`)} className="sharable-arch-node">
							<rect x="30" y="392" width="214" height="54" rx="8" className="sharable-arch-card" />
							<text x="44" y="414" className="sharable-arch-title-sm">
								Secrets
							</text>
							<text x="44" y="431" className="sharable-arch-sub-sm">
								Encrypted keys &amp; tokens
							</text>
						</a>

						<a href={`${root}/data-rules`} onClick={go(`${root}/data-rules`)} className="sharable-arch-node">
							<rect x="258" y="392" width="214" height="54" rx="8" className="sharable-arch-card" />
							<text x="272" y="414" className="sharable-arch-title-sm">
								Data rules
							</text>
							<text x="272" y="431" className="sharable-arch-sub-sm">
								Classification &amp; guardrails
							</text>
						</a>

						<a href={`${root}/data-map`} onClick={go(`${root}/data-map`)} className="sharable-arch-node">
							<rect x="486" y="392" width="214" height="54" rx="8" className="sharable-arch-card" />
							<text x="500" y="414" className="sharable-arch-title-sm">
								Data map
							</text>
							<text x="500" y="431" className="sharable-arch-sub-sm">
								Where sensitive data lives
							</text>
						</a>

						<a href={`${root}/privacy`} onClick={go(`${root}/privacy`)} className="sharable-arch-node">
							<rect x="714" y="392" width="216" height="54" rx="8" className="sharable-arch-card" />
							<text x="728" y="414" className="sharable-arch-title-sm">
								Privacy requests
							</text>
							<text x="728" y="431" className="sharable-arch-sub-sm">
								Export &amp; erasure
							</text>
						</a>
					</g>

					{/* Governance foundation stems up to Data Plane */}
					<line
						x1="133"
						y1="362"
						x2="133"
						y2="330"
						className="sharable-arch-wire sharable-arch-wire-dashed"
						markerEnd="url(#arch-arrow)"
					/>
					<line
						x1="426"
						y1="362"
						x2="426"
						y2="330"
						className="sharable-arch-wire sharable-arch-wire-dashed"
						markerEnd="url(#arch-arrow)"
					/>
					<line
						x1="681"
						y1="362"
						x2="681"
						y2="330"
						className="sharable-arch-wire sharable-arch-wire-dashed"
						markerEnd="url(#arch-arrow)"
					/>
					<line
						x1="856"
						y1="362"
						x2="856"
						y2="330"
						className="sharable-arch-wire sharable-arch-wire-dashed"
						markerEnd="url(#arch-arrow)"
					/>
				</svg>
			</Paper>

			{/* Concise directory mirroring the sidebar groups */}
			<SimpleGrid cols={{ base: 1, md: 3 }} spacing="lg">
				{SECTION_GROUPS.map((group) => (
					<Stack key={group.title} gap="xs">
						<Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.04em' }}>
							{group.title}
						</Text>
						<Stack gap={6}>
							{group.items.map((item) => {
								const Icon = item.icon;
								return (
									<UnstyledButton
										key={item.slug}
										component={Link}
										to={`${root}/${item.slug}`}
										className="sharable-arch-link-card"
									>
										<Group gap="sm" wrap="nowrap" align="flex-start">
											<Box mt={2} style={{ color: 'var(--mantine-color-dimmed)', flex: 'none' }}>
												<Icon size={16} stroke={1.75} />
											</Box>
											<Stack gap={2} style={{ minWidth: 0 }}>
												<Text size="sm" fw={600} lh={1.3}>
													{item.label}
												</Text>
												<Text size="xs" c="dimmed" lh={1.4}>
													{item.description}
												</Text>
											</Stack>
										</Group>
									</UnstyledButton>
								);
							})}
						</Stack>
					</Stack>
				))}
			</SimpleGrid>
		</Stack>
	);
}
