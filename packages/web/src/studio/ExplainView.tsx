/**
 * "How this app works" (§12.8, Explain): the transparency report of the live version, or of the unpublished
 * changes. What data it uses and how sensitive it is, who can open it and why, who can do what, the data rules,
 * what Claude sees, code and other services. Plain words only.
 */
import { Alert, Badge, Group, List, Loader, Paper, SegmentedControl, Stack, Table, Text, Title } from '@mantine/core';
import { api } from '@sharablework/renderer';
import { IconAlertTriangle, IconShieldLock } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

interface Report {
	app: { slug: string; name: string };
	version?: { number: number; publishedAt: string; publishedBy?: string; note?: string };
	data: {
		recordType: string;
		label: string;
		source: string;
		can: string[];
		fields: { name: string; label: string; sensitive?: string; suggested?: boolean; formula?: boolean }[];
	}[];
	audiences: {
		surface: string;
		words: string;
		enabled: boolean;
		requested: string;
		effective: string;
		reasons: string[];
		suggestions: string[];
	}[];
	access: {
		roles: {
			label: string;
			everyone: boolean;
			can: { recordType: string; can: string[]; rows: string; hidden: string[] }[];
		}[];
		rules: { field: string; recordType: string; effect: string }[];
	};
	ai: { mcp: boolean; recordTypes: { label: string; confirmWrites: string[] }[]; summaries: string[] };
	code: string[];
	thirdParties: string[];
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function ExplainView({ ws, app, hasLive }: { ws: string; app: string; hasLive: boolean }) {
	const [which, setWhich] = useState<'live' | 'draft'>(hasLive ? 'live' : 'draft');
	const report = useQuery({
		queryKey: [`draft:${ws}`, 'explain', app, which],
		queryFn: () =>
			api.get<Report>(`/api/admin/v1/w/${ws}/apps/${app}/explain${which === 'draft' ? '?version=draft' : ''}`),
	});
	const r = report.data;
	return (
		<Stack>
			<Group justify="space-between">
				<Text size="sm" c="dimmed">
					{r?.version
						? `Version ${r.version.number}, published ${new Date(r.version.publishedAt).toLocaleDateString()}${r.version.publishedBy ? ` by ${r.version.publishedBy}` : ''}.`
						: 'Your unpublished changes.'}
				</Text>
				{hasLive && (
					<SegmentedControl
						size="xs"
						value={which}
						onChange={(v) => setWhich(v as 'live' | 'draft')}
						data={[
							{ value: 'live', label: 'Live version' },
							{ value: 'draft', label: 'Unpublished changes' },
						]}
					/>
				)}
			</Group>
			{report.isPending ? (
				<Loader />
			) : !r ? (
				<Alert color="red">{report.error?.message}</Alert>
			) : (
				<>
					<Section title="Who can open it">
						<Stack gap="xs">
							{r.audiences.map((a) => (
								<div key={a.surface}>
									<Group gap={6}>
										<Text size="sm" fw={500}>
											{capital(a.words)}:
										</Text>
										<Text size="sm">{a.enabled ? capital(a.effective) : 'Off'}</Text>
										{a.enabled && a.effective !== a.requested && (
											<Badge size="sm" color="orange" variant="light" leftSection={<IconAlertTriangle size={11} />}>
												Narrowed from {a.requested}
											</Badge>
										)}
									</Group>
									{a.enabled && a.reasons.length > 0 && (
										<Alert color="orange" variant="light" mt={4} p="xs">
											<Stack gap={4}>
												{a.reasons.map((x) => (
													<Text key={x} size="sm">
														{x}
													</Text>
												))}
												{a.suggestions.length > 0 && (
													<List size="sm">
														{a.suggestions.map((x) => (
															<List.Item key={x}>{x}</List.Item>
														))}
													</List>
												)}
											</Stack>
										</Alert>
									)}
								</div>
							))}
						</Stack>
					</Section>
					<Section title="Data">
						<Stack gap="sm">
							{r.data.map((d) => (
								<div key={d.recordType}>
									<Text size="sm" fw={600}>
										{d.label}
									</Text>
									<Text size="xs" c="dimmed">
										{d.source}. People can {d.can.join(', ') || 'only see'} {d.label.toLowerCase()}.
									</Text>
									<Group gap={4} mt={4}>
										{d.fields.map((f) => (
											<Badge
												key={f.name}
												size="sm"
												variant={f.sensitive ? 'light' : 'outline'}
												color={f.sensitive ? (f.sensitive.includes('Restricted') ? 'red' : 'orange') : 'gray'}
												title={f.suggested ? 'Suggested by Sharable' : undefined}
											>
												{f.label}
												{f.sensitive ? ` · ${f.sensitive}${f.suggested ? '?' : ''}` : ''}
											</Badge>
										))}
									</Group>
								</div>
							))}
						</Stack>
					</Section>
					<Section title="Who can do what">
						{r.access.roles.length === 0 ? (
							<Text size="sm">Everyone who can open the app can do everything the data allows.</Text>
						) : (
							<Table>
								<Table.Tbody>
									{r.access.roles.map((role) => (
										<Table.Tr key={role.label}>
											<Table.Td w={160}>
												<Text size="sm" fw={500}>
													{role.label}
												</Text>
												{role.everyone && (
													<Text size="xs" c="dimmed">
														Everyone
													</Text>
												)}
											</Table.Td>
											<Table.Td>
												{role.can.map((c) => (
													<Text key={c.recordType} size="sm">
														{c.recordType}: {c.can.join(', ') || 'nothing'}, {c.rows}
														{c.hidden.length ? `; can't see ${c.hidden.join(', ')}` : ''}
													</Text>
												))}
											</Table.Td>
										</Table.Tr>
									))}
								</Table.Tbody>
							</Table>
						)}
						{r.access.rules.length > 0 && (
							<Stack gap={4} mt="sm">
								<Group gap={6}>
									<IconShieldLock size={14} />
									<Text size="sm" fw={500}>
										Data rules
									</Text>
								</Group>
								<List size="sm">
									{r.access.rules.map((x) => (
										<List.Item key={`${x.recordType}.${x.field}.${x.effect}`}>
											{x.field} on {x.recordType}: {x.effect}
										</List.Item>
									))}
								</List>
							</Stack>
						)}
					</Section>
					<Section title="AI">
						<Text size="sm">{r.ai.mcp ? 'The app can be used from Claude.' : 'The app is not offered to Claude.'}</Text>
						{r.ai.mcp && r.ai.recordTypes.length > 0 && (
							<List size="sm" mt={4}>
								{r.ai.recordTypes.map((x) => (
									<List.Item key={x.label}>
										{x.label}
										{x.confirmWrites.length ? `: people confirm before AI can ${x.confirmWrites.join(', ')}` : ''}
									</List.Item>
								))}
							</List>
						)}
						{r.ai.summaries.length > 0 && (
							<Text size="sm" mt={4}>
								Summaries: {r.ai.summaries.join(', ')}.
							</Text>
						)}
					</Section>
					<Section title="Code and other services">
						<Text size="sm">{r.code.length ? r.code.join('; ') : 'No custom code.'}</Text>
						{r.thirdParties.map((t) => (
							<Text key={t} size="sm">
								{t}
							</Text>
						))}
					</Section>
				</>
			)}
		</Stack>
	);
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<Paper withBorder p="md">
			<Title order={5} mb="xs">
				{title}
			</Title>
			{children}
		</Paper>
	);
}
