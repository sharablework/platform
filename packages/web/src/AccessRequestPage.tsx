/**
 * A request for access, opened from the owner's email (§11.6.6): who asks, for which screen, their note, and
 * Approve or Decline. The person answering is signed in and builds the app; the link alone decides nothing.
 */
import { Alert, Anchor, Button, Center, Group, Loader, Paper, Select, Stack, Text, Title } from '@mantine/core';
import { ApiError, api } from '@sharablework/renderer';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';

interface RequestDetail {
	id: string;
	app: { slug: string; name: string };
	email: string;
	name: string;
	path: string;
	note?: string;
	requestedLevel?: string;
	requestedLevelLabel?: string;
	status: 'open' | 'approved' | 'declined';
	decidedBy?: string;
	levels: { value: string; label: string; guests: boolean }[];
}

export function AccessRequestPage() {
	const { ws = '', id = '' } = useParams();
	const admin = `/api/admin/v1/w/${encodeURIComponent(ws)}`;
	const req = useQuery({
		queryKey: ['access-request', ws, id],
		queryFn: () => api.get<RequestDetail>(`${admin}/access-requests/${encodeURIComponent(id)}`),
		retry: false,
	});
	const [level, setLevel] = useState<string | null>(null);
	const effectiveLevel = level ?? req.data?.requestedLevel ?? null;
	const decide = useMutation({
		mutationFn: (approve: boolean) =>
			api.post(
				`${admin}/apps/${encodeURIComponent(req.data?.app.slug ?? '')}/access-requests/${encodeURIComponent(id)}`,
				{ approve, ...(approve && effectiveLevel ? { level: effectiveLevel } : {}) },
			),
	});
	if (req.isPending)
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);
	const r = req.data;
	const answered = decide.isSuccess ? (decide.variables ? 'approved' : 'declined') : r?.status;
	return (
		<Center h="100vh" bg="var(--mantine-color-body)">
			<Paper withBorder shadow="sm" p="xl" w={460}>
				{!r ? (
					<Stack>
						<Title order={3}>You can't answer this request</Title>
						<Text size="sm">
							{req.error instanceof ApiError && req.error.status === 403
								? 'Only the people who build the app can let someone in.'
								: 'It may have been for another workspace, or removed.'}
						</Text>
						<Anchor component={Link} to={`/w/${ws}`} size="sm">
							Go to your apps
						</Anchor>
					</Stack>
				) : answered && answered !== 'open' ? (
					<Stack>
						<Title order={3}>
							{answered === 'approved' ? `${r.name} can open ${r.app.name} now` : `You declined ${r.name}'s request`}
						</Title>
						<Text size="sm">
							{answered === 'approved'
								? `They have an email with a link to what they asked for.`
								: `They aren't told. They can ask again later.`}
							{!decide.isSuccess && r.decidedBy ? ` ${r.decidedBy} answered it.` : ''}
						</Text>
						<Anchor component={Link} to={`/w/${ws}/build?app=${r.app.slug}&share=1`} size="sm">
							See who has access
						</Anchor>
					</Stack>
				) : (
					<Stack>
						<div>
							<Text size="sm" c="dimmed">
								{r.requestedLevelLabel ? 'Request for higher access' : 'Request for access'}
							</Text>
							<Title order={3}>
								{r.requestedLevelLabel
									? `${r.name} asks for ${r.requestedLevelLabel} access to ${r.app.name}`
									: `${r.name} asks to open ${r.app.name}`}
							</Title>
						</div>
						<Text size="sm">
							{r.requestedLevelLabel ? (
								<>
									{r.email} requested <strong>{r.requestedLevelLabel}</strong> access from{' '}
									<Anchor href={r.path} target="_blank" size="sm">
										{r.path.replace(/^\/w\/[^/]+\/a\//, '')}
									</Anchor>
									.
								</>
							) : (
								<>
									{r.email} followed a link to{' '}
									<Anchor href={r.path} target="_blank" size="sm">
										{r.path.replace(/^\/w\/[^/]+\/a\//, '')}
									</Anchor>{' '}
									and can't open it yet.
								</>
							)}
						</Text>
						{r.note && (
							<Text size="sm" fs="italic" style={{ whiteSpace: 'pre-wrap' }}>
								“{r.note}”
							</Text>
						)}
						{r.levels.length > 1 && (
							<Select
								label="They can"
								placeholder="The app's default"
								data={r.levels.map((l) => ({ value: l.value, label: l.label }))}
								value={effectiveLevel}
								onChange={setLevel}
								clearable
							/>
						)}
						{decide.isError && (
							<Alert color="red">
								{decide.error instanceof Error ? decide.error.message : "Couldn't save your answer."}
							</Alert>
						)}
						<Group justify="flex-end">
							<Button
								variant="default"
								loading={decide.isPending && !decide.variables}
								onClick={() => decide.mutate(false)}
							>
								Decline
							</Button>
							<Button loading={decide.isPending && decide.variables} onClick={() => decide.mutate(true)}>
								Approve
							</Button>
						</Group>
					</Stack>
				)}
			</Paper>
		</Center>
	);
}
