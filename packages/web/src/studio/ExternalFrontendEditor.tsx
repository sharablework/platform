/**
 * "Connect External Frontend" panel in Studio (`Connect & API` drawer tab):
 * Manage CORS `allowedOrigins`, provision/sync a public OAuth 2.1 PKCE client for Lovable / v0 / Bolt / Cursor / Claude Code,
 * copy Data API / OpenAPI / App MCP URLs, and copy ready-to-paste prompts.
 */
import {
	Alert,
	Badge,
	Button,
	Code,
	CopyButton,
	Group,
	Loader,
	Paper,
	SegmentedControl,
	Stack,
	TagsInput,
	Text,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { AppDef } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { IconCheck, IconCopy, IconKey, IconPlugConnected } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useDefinition } from '../design/useDefinition.ts';
import {
	buildFrontendToolPrompt,
	externalFrontendUrls,
	type FrontendBuilderTool,
} from './external-frontend-prompts.ts';
import { problemLines } from './problem.ts';

function CopyField({ label, value }: { label: string; value: string }) {
	return (
		<Paper withBorder p="xs" radius="sm">
			<Group justify="space-between" gap="xs" wrap="nowrap">
				<div style={{ minWidth: 0, flex: 1 }}>
					<Text size="xs" c="dimmed">
						{label}
					</Text>
					<Text size="xs" ff="monospace" truncate>
						{value}
					</Text>
				</div>
				<CopyButton value={value}>
					{({ copied, copy }) => (
						<Button
							size="compact-xs"
							variant="subtle"
							leftSection={copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
							onClick={copy}
						>
							{copied ? 'Copied' : 'Copy'}
						</Button>
					)}
				</CopyButton>
			</Group>
		</Paper>
	);
}

export function ExternalFrontendEditor({ ws, app }: { ws: string; app: string }) {
	const qc = useQueryClient();
	const { def, loading } = useDefinition<AppDef>(ws, app, 'app', app);
	const [origins, setOrigins] = useState<string[]>([]);
	const [redirects, setRedirects] = useState<string[]>([]);
	const [tool, setTool] = useState<FrontendBuilderTool>('lovable');

	useEffect(() => {
		if (!def) return;
		setOrigins(def.api.allowedOrigins ?? []);
		setRedirects(def.api.redirectUris ?? []);
	}, [def?.api.allowedOrigins, def?.api.redirectUris, def]);

	const syncOAuth = useMutation({
		mutationFn: () =>
			api.post<{
				clientId: string;
				resource: string;
				redirectUris: string[];
				allowedOrigins: string[];
			}>(`/api/admin/v1/w/${ws}/apps/${app}/oauth-client`, {
				allowedOrigins: origins,
				...(redirects.length ? { redirectUris: redirects } : {}),
			}),
		onSuccess: (res) => {
			setOrigins(res.allowedOrigins);
			setRedirects(res.redirectUris);
			void qc.invalidateQueries({ queryKey: [`draft:${ws}`, 'app', app] });
			notifications.show({
				color: 'teal',
				title: 'External frontend configured',
				message: `OAuth 2.1 PKCE client ${res.clientId} is ready. Publish to apply CORS changes live.`,
			});
		},
		onError: (e) =>
			notifications.show({
				color: 'red',
				title: 'Could not save external frontend settings',
				message: problemLines(e).join(' '),
			}),
	});

	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">This app can&apos;t be changed here.</Text>;

	const originBase = window.location.origin;
	const urls = externalFrontendUrls({
		apiOrigin: originBase,
		webOrigin: originBase,
		workspace: ws,
		app: def.slug,
	});
	const recordTypes = def.assets
		.filter((a) => a.startsWith('recordType:') || !a.includes(':'))
		.map((a) => (a.startsWith('recordType:') ? a.slice('recordType:'.length) : a));
	const prompt = buildFrontendToolPrompt(tool, {
		apiOrigin: originBase,
		webOrigin: originBase,
		workspace: ws,
		app: def.slug,
		appName: def.name,
		oauthClientId: def.api.oauthClientId,
		tables: recordTypes,
	});

	return (
		<Stack gap="md">
			<Group justify="space-between" align="center" wrap="wrap" gap="xs">
				<Text size="sm" c="dimmed">
					Power any Lovable, v0, Bolt, Cursor, or Claude Code frontend on this app&apos;s governed Data Plane with OAuth
					2.1 PKCE — zero API keys in the browser.
				</Text>
				{def.api.oauthClientId && (
					<Badge color="teal" variant="light" leftSection={<IconPlugConnected size={12} />}>
						PKCE ready
					</Badge>
				)}
			</Group>

			<TagsInput
				size="xs"
				label="Allowed browser origins (CORS)"
				description="Exact https:// origins, http://localhost:<port>, or safe HTTPS wildcards like https://*.lovable.app or https://*.vercel.app."
				placeholder="https://my-app.lovable.app, http://localhost:5173"
				value={origins}
				onChange={setOrigins}
				splitChars={[',', ' ', ';']}
				acceptValueOnBlur
			/>

			<TagsInput
				size="xs"
				label="OAuth 2.1 redirect URIs (optional)"
				description="Leave empty to auto-derive /auth/callback and root callbacks from your exact allowed origins."
				placeholder="https://my-app.lovable.app/auth/callback"
				value={redirects}
				onChange={setRedirects}
				splitChars={[',', ' ', ';']}
				acceptValueOnBlur
			/>

			<Group justify="space-between" align="center">
				<Text size="xs" c="dimmed">
					Publish the app after updating origins so live Data API CORS picks them up.
				</Text>
				<Button
					size="xs"
					leftSection={<IconKey size={14} />}
					loading={syncOAuth.isPending}
					disabled={origins.length === 0 && redirects.length === 0}
					onClick={() => syncOAuth.mutate()}
				>
					{def.api.oauthClientId ? 'Save origins & sync PKCE client' : 'Save & generate OAuth PKCE client'}
				</Button>
			</Group>

			{!def.api.oauthClientId && (
				<Alert color="blue" variant="light" p="xs">
					<Text size="xs">
						Add at least one allowed origin (for example <Code>https://my-app.lovable.app</Code> or{' '}
						<Code>http://localhost:5173</Code>) and click <strong>Save &amp; generate OAuth PKCE client</strong> to
						issue a public client ID bound strictly to this app.
					</Text>
				</Alert>
			)}

			<Stack gap="xs">
				{def.api.oauthClientId && <CopyField label="OAuth 2.1 PKCE Client ID" value={def.api.oauthClientId} />}
				<CopyField label="Data API Base URL" value={urls.dataApiBase} />
				<CopyField label="OpenAPI 3.1 Spec" value={urls.openApiUrl} />
				<CopyField label="App MCP Server URL" value={urls.appMcpUrl} />
			</Stack>

			<Stack gap="xs">
				<Group justify="space-between" align="center" wrap="wrap" gap="xs">
					<Text size="sm" fw={600}>
						Ready-to-paste prompt
					</Text>
					<CopyButton value={prompt}>
						{({ copied, copy }) => (
							<Button
								size="compact-xs"
								variant="light"
								leftSection={copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
								onClick={copy}
							>
								{copied ? 'Copied prompt' : 'Copy prompt'}
							</Button>
						)}
					</CopyButton>
				</Group>
				<SegmentedControl
					size="xs"
					value={tool}
					onChange={(v) => setTool(v as FrontendBuilderTool)}
					data={[
						{ label: 'Lovable', value: 'lovable' },
						{ label: 'v0', value: 'v0' },
						{ label: 'Bolt', value: 'bolt' },
						{ label: 'Cursor', value: 'cursor' },
						{ label: 'Claude Code', value: 'claude-code' },
					]}
				/>
				<Code block style={{ maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
					{prompt}
				</Code>
			</Stack>
		</Stack>
	);
}
