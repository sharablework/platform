/**
 * Simple mode (§7.8, §10.9): the Studio assistant beside a live preview. The person says what they want; the
 * assistant builds with the Builder tools and the preview follows. Reached from the home page's prompt box, from
 * Studio's "Ask AI", and from "Fix with AI".
 *
 * The chat sits on the page's canvas under the same light bar as the landing page; the preview is a rounded card
 * beside it, and the handle between them sets the chat's width (kept in this browser). The card is the app; everything
 * around it is Sharable's: the builder's bar sits on the canvas above the card, in line with the chat's header, and
 * drives the preview in its frame (Preview as, App settings, Edit, the Studio, Publish). The chat is saved as it goes,
 * so leaving it loses nothing: one that hasn't made an app yet waits on the workspace home, under "Not built yet".
 */
import {
	ActionIcon,
	Alert,
	Box,
	Button,
	Center,
	Collapse,
	FileButton,
	Group,
	List,
	Loader,
	Paper,
	PasswordInput,
	Pill,
	ScrollArea,
	Stack,
	Tabs,
	Text,
	TextInput,
	ThemeIcon,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import type { ActiveScreenInfo, InspectJumpRequest, LiveTrailPulse } from '@sharablework/machine';
import { ApiError, type AssistantEvent, api, type ConnectPrompt, streamTurn } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import {
	IconAlertTriangle,
	IconArrowBackUp,
	IconCheck,
	IconChevronDown,
	IconChevronRight,
	IconHistory,
	IconLayoutSidebarLeftCollapse,
	IconLayoutSidebarLeftExpand,
	IconMessageCircle,
	IconMessageReport,
	IconPalette,
	IconPaperclip,
	IconPlugConnected,
	IconPlus,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { resolveAssistantStatus, shouldRetryAssistantStatus } from './assistant-status.ts';
import { type Conversation, ResizeHandle, useBuildPaneWidth } from './build-layout.tsx';
import { ConnectOptionsFieldList, OAuthConnectControls } from './ConnectorConnectControls.tsx';
import {
	areRequiredOptionsFilled,
	type ConnectOptionField,
	type ConnectOptionValues,
	type ConnectorBrand,
	defaultConnectOptions,
} from './connect-options.ts';
import {
	BuilderBar,
	PREVIEW_COMMAND,
	PREVIEW_INSPECT,
	PREVIEW_SCREEN,
	PREVIEW_STATE,
	PREVIEW_TRAIL,
	type PreviewState,
} from './design/BuilderBar.tsx';
import { BuildInspectHost } from './design/BuildInspectHost.tsx';
import { clearAdminAppOrigin, saveAdminAppOrigin } from './nav-trail.ts';
import { openOAuthPopup, popupReturnTo, waitForOAuthPopup } from './oauth-popup.ts';
import { PromptInput } from './PromptInput.tsx';
import { clearPendingPrompt } from './pending-prompt.ts';
import { canBuild, useMe } from './session.tsx';
import { Markdown } from './studio/Markdown.tsx';
import { MicroFeedbackBar } from './studio/MicroFeedbackBar.tsx';
import { SessionFeedbackModal } from './studio/SessionFeedbackModal.tsx';
import { TopBreadcrumb, WorkspaceLogoLink, WorkspaceNav } from './WorkspaceChrome.tsx';

interface Step {
	id: string;
	title: string;
	detail?: string;
	status: 'running' | 'done' | 'error';
	message?: string;
}

type Item =
	| { role: 'user'; text: string }
	| {
			role: 'assistant';
			text: string;
			steps: Step[];
			error?: string;
			plan?: string[];
			connects?: ConnectPrompt[];
	  };

interface Transcript {
	id: string;
	title: string;
	app: string | null;
	items: (
		| { role: 'user'; text: string }
		| {
				role: 'assistant';
				text: string;
				tools: { title: string; detail?: string }[];
				plan?: string[];
				connects?: ConnectPrompt[];
				suggestion?: string;
		  }
	)[];
}

/** A file to send with the next message: a spreadsheet goes through the import (§13.2), a text file as it is. */
interface Attachment {
	id: string;
	filename: string;
	spreadsheet: boolean;
	note: string;
}

const SPREADSHEET = /\.(csv|tsv|xlsx)$/i;
const TEXT_FILE = /\.(txt|md|json)$/i;
/** Text files go into the message itself, so they stay small. */
const TEXT_LIMIT = 100_000;

export function BuildPage() {
	const { ws = '', conversation: routeConversation } = useParams();
	const location = useLocation();
	const [search, setSearch] = useSearchParams();
	const routeApp = search.get('app') ?? undefined;
	const navigate = useNavigate();
	const qc = useQueryClient();
	const me = useMe();
	const workspace = me.data?.workspaces.find((w) => w.slug === ws || w.id === ws);
	const builder = canBuild(workspace?.role);
	const workspaceName = workspace?.name ?? ws;
	const appsList = useQuery({
		queryKey: ['apps', ws],
		queryFn: () => api.get<{ items: { slug: string; name: string }[] }>(`/api/w/${ws}/apps`),
	});
	const appNameBySlug = useMemo(
		() => new Map((appsList.data?.items ?? []).map((a) => [a.slug, a.name])),
		[appsList.data],
	);
	const status = useQuery({
		queryKey: ['assistant', ws],
		queryFn: () => api.get<{ available: boolean }>(`/api/admin/v1/w/${ws}/assistant`),
		retry: shouldRetryAssistantStatus,
	});
	const [conversation, setConversation] = useState<string | undefined>(routeConversation);
	const conversationRef = useRef<string | undefined>(undefined);
	const [items, setItems] = useState<Item[]>([]);
	const [loadingTranscript, setLoadingTranscript] = useState(false);
	const [app, setApp] = useState<string | undefined>(routeApp);
	const [draft, setDraft] = useState('');
	const [suggestion, setSuggestion] = useState<string>();
	const [attachments, setAttachments] = useState<Attachment[]>([]);
	const [uploading, setUploading] = useState(false);
	const [uploadError, setUploadError] = useState<string>();
	const [connectError, setConnectError] = useState<string>();
	const [adminNeeded, setAdminNeeded] = useState<string>();
	const [width, setWidth] = useBuildPaneWidth();
	const [dragging, setDragging] = useState(false);
	const [leftTab, setLeftTab] = useState<'active' | 'previous'>('active');
	const [chatCollapsed, setChatCollapsed] = useState(false);

	const projectChats = useQuery({
		queryKey: ['assistant-conversations', ws, app],
		enabled: Boolean(app),
		queryFn: () =>
			api.get<{ items: Conversation[] }>(
				`/api/admin/v1/w/${ws}/assistant/conversations?app=${encodeURIComponent(app ?? '')}`,
			),
	});
	const previousChats = projectChats.data?.items ?? [];

	useEffect(() => {
		if (routeApp) setApp(routeApp);
	}, [routeApp]);

	/** Attach files for context: spreadsheets are imported (the assistant gets the import id), text files go as text. */
	const attach = async (files: File[]) => {
		if (!files.length) return;
		setUploading(true);
		setUploadError(undefined);
		try {
			for (const file of files) {
				if (SPREADSHEET.test(file.name)) {
					const form = new FormData();
					form.append('file', file);
					const res = await fetch(`/api/admin/v1/w/${ws}/imports`, {
						method: 'POST',
						credentials: 'include',
						body: form,
					});
					const body = await res.json();
					if (!res.ok) throw new Error(body.detail ?? body.title ?? 'Upload failed');
					const sheets = (body.sheets as { name: string; rows: number; columns: { header: string }[] }[])
						.map((sh) => `${sh.name}: ${sh.rows} rows; columns ${sh.columns.map((c) => c.header).join(', ')}`)
						.join(' | ');
					const note = `[Attached spreadsheet "${file.name}", import id ${body.id}. ${sheets}]`;
					setAttachments((xs) => [...xs, { id: body.id, filename: file.name, spreadsheet: true, note }]);
				} else if (TEXT_FILE.test(file.name)) {
					const text = await file.text();
					if (text.length > TEXT_LIMIT)
						throw new Error(
							`"${file.name}" is too long to attach. Try a shorter file, or paste the part that matters.`,
						);
					const note = `[Attached file "${file.name}":]\n\`\`\`\n${text}\n\`\`\``;
					setAttachments((xs) => [...xs, { id: crypto.randomUUID(), filename: file.name, spreadsheet: false, note }]);
				} else {
					throw new Error(`"${file.name}" can't be attached. Attach a spreadsheet (CSV, TSV, Excel) or a text file.`);
				}
			}
		} catch (e) {
			setUploadError(e instanceof Error ? e.message : String(e));
		} finally {
			setUploading(false);
		}
	};
	const [busy, setBusy] = useState(false);
	// The preview in its frame says what the builder's bar shows; the bar sends back what the builder chose.
	const frame = useRef<HTMLIFrameElement>(null);
	const previewReadyRef = useRef(false);
	const pendingRefreshRef = useRef(false);
	const [preview, setPreview] = useState<PreviewState | null>(null);
	const [activeScreen, setActiveScreen] = useState<ActiveScreenInfo | undefined>();
	const [feedbackModal, setFeedbackModal] = useState<{ open: boolean; initialTag?: string }>({ open: false });
	const [latestTrail, setLatestTrail] = useState<LiveTrailPulse | undefined>();
	const [jumpRequest, setJumpRequest] = useState<InspectJumpRequest | undefined>();

	useEffect(() => {
		previewReadyRef.current = false;
		pendingRefreshRef.current = false;
		setPreview(null);
	}, [ws, app]);

	// Refresh only the preview app's data/runtime inside its existing frame (no iframe reload), so open tools like
	// Theme and the user's current route, filters, peek panel and scroll position stay intact while the app updates.
	const refreshPreview = useCallback(() => {
		const target = frame.current?.contentWindow;
		if (!target || !previewReadyRef.current) {
			pendingRefreshRef.current = true;
			return;
		}
		target.postMessage({ type: PREVIEW_COMMAND, command: { kind: 'refresh' } }, window.location.origin);
	}, []);

	useEffect(() => {
		const on = (e: MessageEvent) => {
			if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow) return;
			if (e.data?.type === PREVIEW_STATE) {
				setPreview(e.data.state as PreviewState);
				previewReadyRef.current = true;
				if (pendingRefreshRef.current) {
					pendingRefreshRef.current = false;
					frame.current?.contentWindow?.postMessage(
						{ type: PREVIEW_COMMAND, command: { kind: 'refresh' } },
						window.location.origin,
					);
				}
			} else if (e.data?.type === PREVIEW_SCREEN) setActiveScreen(e.data.screen as ActiveScreenInfo);
			else if (e.data?.type === PREVIEW_TRAIL) setLatestTrail(e.data.trail as LiveTrailPulse);
			else if (e.data?.type === PREVIEW_INSPECT) {
				// Clicking "Inspect" or "See why" inside the preview ensures Inspect mode is on and flies to that block.
				frame.current?.contentWindow?.postMessage(
					{ type: PREVIEW_COMMAND, command: { kind: 'inspecting', on: true } },
					window.location.origin,
				);
				setPreview((p) => (p ? { ...p, inspecting: true, designing: false } : p));
				setJumpRequest((prev) => ({
					ref: e.data.ref as string | undefined,
					label: e.data.label as string | undefined,
					trailId: e.data.trailId as string | undefined,
					seq: (prev?.seq ?? 0) + 1,
				}));
			}
		};
		window.addEventListener('message', on);
		return () => window.removeEventListener('message', on);
	}, []);
	const viewport = useRef<HTMLDivElement>(null);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const started = useRef(false);
	const resumedConnection = useRef<string | undefined>(undefined);
	const abort = useRef<AbortController | null>(null);

	// Synchronize when navigating between conversations or starting a new chat (ignoring the one this page just started).
	useEffect(() => {
		if (routeConversation === conversationRef.current) return;
		conversationRef.current = routeConversation;
		setConversation(routeConversation);
		setAttachments([]);
		setUploadError(undefined);
		setSuggestion(undefined);
		if (!routeConversation) {
			setItems([]);
			setLoadingTranscript(false);
			return;
		}
		let cancelled = false;
		setLoadingTranscript(true);
		api
			.get<Transcript>(`/api/admin/v1/w/${ws}/assistant/conversations/${routeConversation}`)
			.then((t) => {
				if (cancelled) return;
				setApp((a) => t.app ?? a ?? undefined);
				const last = t.items.at(-1);
				setSuggestion(last?.role === 'assistant' ? last.suggestion : undefined);
				setItems(
					t.items.map((i) =>
						i.role === 'user'
							? i
							: {
									role: 'assistant',
									text: i.text,
									...(i.plan ? { plan: i.plan } : {}),
									...(i.connects?.length ? { connects: i.connects } : {}),
									steps: i.tools.map((x, n) => ({
										id: `${n}`,
										title: x.title,
										detail: x.detail,
										status: 'done' as const,
									})),
								},
					),
				);
			})
			.finally(() => {
				if (!cancelled) setLoadingTranscript(false);
			});
		return () => {
			cancelled = true;
		};
	}, [ws, routeConversation]);

	useEffect(() => {
		if (leftTab === 'active') {
			viewport.current?.scrollTo({ top: viewport.current.scrollHeight, behavior: 'smooth' });
		}
	}, [items, leftTab]);

	const send = useCallback(
		async (typed: string) => {
			if ((!typed.trim() && !attachments.length) || busy) return;
			const said =
				typed.trim() ||
				(attachments.some((a) => a.spreadsheet) && !app
					? 'Build an app from this spreadsheet.'
					: 'Use the attached file.');
			const shown = attachments.length ? `${said}\n${attachments.map((a) => `📎 ${a.filename}`).join('\n')}` : said;
			const text = attachments.length ? `${said}\n\n${attachments.map((a) => a.note).join('\n\n')}` : said;
			setAttachments([]);
			setSuggestion(undefined);
			setBusy(true);
			setDraft('');
			setItems((xs) => [...xs, { role: 'user', text: shown }, { role: 'assistant', text: '', steps: [] }]);
			const update = (fn: (a: Extract<Item, { role: 'assistant' }>) => void) =>
				setItems((xs) => {
					const next = [...xs];
					const last = { ...(next.at(-1) as Extract<Item, { role: 'assistant' }>) };
					last.steps = [...last.steps];
					fn(last);
					next[next.length - 1] = last;
					return next;
				});
			let breakBeforeText = false;
			let mutated = false;
			const onEvent = (e: AssistantEvent) => {
				if (e.type === 'conversation') {
					conversationRef.current = e.id;
					setConversation(e.id);
					navigate(`/w/${ws}/build/${e.id}${app ? `?app=${app}` : ''}`, { replace: true });
				} else if (e.type === 'text')
					update((a) => {
						if (breakBeforeText && a.text.trim()) {
							const trimmed = e.delta.replace(/^\s+/, '');
							if (!trimmed) return;
							a.text = `${a.text.trimEnd()}\n\n${trimmed}`;
							breakBeforeText = false;
						} else {
							a.text += e.delta;
							if (e.delta.trim()) breakBeforeText = false;
						}
					});
				else if (e.type === 'tool') {
					breakBeforeText = true;
					update((a) => {
						const i = a.steps.findIndex((s) => s.id === e.id);
						const step = { id: e.id, title: e.title, detail: e.detail, status: e.status, message: e.message };
						if (i >= 0) a.steps[i] = step;
						else a.steps.push(step);
					});
					if (e.status === 'done' && !e.readOnly) {
						mutated = true;
						refreshPreview();
						void qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
					}
				} else if (e.type === 'app') setApp(e.app);
				else if (e.type === 'plan')
					update((a) => {
						a.plan = e.steps;
					});
				else if (e.type === 'connect')
					update((a) => {
						const next = [...(a.connects ?? [])];
						const idx = next.findIndex(
							(c) => c.connectorName === e.connect.connectorName && c.environment === e.connect.environment,
						);
						if (idx >= 0) next[idx] = e.connect;
						else next.push(e.connect);
						a.connects = next;
					});
				else if (e.type === 'suggestion') setSuggestion(e.text);
				else if (e.type === 'error')
					update((a) => {
						a.error = e.message;
					});
			};
			abort.current = new AbortController();
			try {
				await streamTurn(ws, { text, conversation, app }, onEvent, abort.current.signal);
			} catch (e) {
				if (!abort.current.signal.aborted)
					update((a) => {
						a.error = e instanceof ApiError ? e.message : 'The connection dropped. Try again.';
					});
			} finally {
				setBusy(false);
				if (mutated) refreshPreview();
				qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
				qc.invalidateQueries({ queryKey: ['apps', ws] });
				qc.invalidateQueries({ queryKey: ['assistant-changes', ws] });
				qc.invalidateQueries({ queryKey: ['assistant-conversations', ws] });
			}
		},
		[busy, ws, conversation, app, navigate, qc, attachments, refreshPreview],
	);

	// Deep-link support: `?inspect=1` and/or `?trail=<id>` turns on 3D Inspect once the preview frame is ready.
	const inspectParam = search.get('inspect') === '1';
	const trailParam = search.get('trail') ?? undefined;
	const previewReady = Boolean(preview);
	const handledDeepLinkRef = useRef<string | undefined>(undefined);
	useEffect(() => {
		const key = inspectParam || trailParam ? `${inspectParam}:${trailParam ?? ''}` : undefined;
		if (!key) {
			handledDeepLinkRef.current = undefined;
			return;
		}
		if (!previewReady || handledDeepLinkRef.current === key) return;
		handledDeepLinkRef.current = key;
		frame.current?.contentWindow?.postMessage(
			{ type: PREVIEW_COMMAND, command: { kind: 'inspecting', on: true } },
			window.location.origin,
		);
		setPreview((p) => (p ? { ...p, inspecting: true, designing: false } : p));
		if (trailParam) {
			setJumpRequest((prev) => ({ trailId: trailParam, seq: (prev?.seq ?? 0) + 1 }));
		}
		setSearch(
			(s) => {
				const next = new URLSearchParams(s);
				next.delete('inspect');
				next.delete('trail');
				return next;
			},
			{ replace: true },
		);
	}, [previewReady, inspectParam, trailParam, setSearch]);

	// Returning from a system sign-in (OAuth callback): show any error/admin notice, or resume the chat once connected.
	const connectErrorParam = search.get('connectError');
	const adminNeededParam = search.get('adminNeeded');
	useEffect(() => {
		if (!connectErrorParam && !adminNeededParam) return;
		if (connectErrorParam) setConnectError(connectErrorParam);
		if (adminNeededParam) setAdminNeeded(adminNeededParam);
		setSearch(
			(s) => {
				const next = new URLSearchParams(s);
				next.delete('connectError');
				next.delete('adminNeeded');
				return next;
			},
			{ replace: true },
		);
	}, [connectErrorParam, adminNeededParam, setSearch]);

	const connectedParam = search.get('connected');
	useEffect(() => {
		if (
			!connectedParam ||
			resumedConnection.current === connectedParam ||
			loadingTranscript ||
			busy ||
			!status.data?.available ||
			!conversation ||
			conversation !== routeConversation ||
			items.length === 0
		)
			return;
		resumedConnection.current = connectedParam;
		setConnectError(undefined);
		setAdminNeeded(undefined);
		void qc.invalidateQueries({ queryKey: ['connections', ws] });
		setSearch(
			(s) => {
				const next = new URLSearchParams(s);
				next.delete('connected');
				return next;
			},
			{ replace: true },
		);
		const last = items.at(-1);
		const label = last?.role === 'assistant' ? last.connects?.at(-1)?.connector : undefined;
		void send(label ? `I've connected ${label}. Please continue.` : "I've connected it. Please continue.");
	}, [
		connectedParam,
		loadingTranscript,
		busy,
		status.data,
		conversation,
		routeConversation,
		items,
		qc,
		ws,
		setSearch,
		send,
	]);

	// Arriving with a prompt (home page, Fix with AI): start straight away, once.
	useEffect(() => {
		const prompt = search.get('prompt');
		// The prompt is in the address now: the kept copy has done its job, even if the assistant isn't connected.
		if (prompt) clearPendingPrompt();
		if (!prompt || started.current || !status.data?.available) return;
		started.current = true;
		const next = new URLSearchParams(search);
		next.delete('prompt');
		setSearch(next, { replace: true });
		void send(prompt);
	}, [search, setSearch, send, status.data]);

	if (status.isPending)
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);

	const assistantStatus = resolveAssistantStatus(status);
	const available = assistantStatus.kind === 'available';
	const startNewChat = () => {
		if (!app) return;
		conversationRef.current = undefined;
		setConversation(undefined);
		setItems([]);
		setSuggestion(undefined);
		setDraft('');
		setAttachments([]);
		setUploadError(undefined);
		setLoadingTranscript(false);
		setChatCollapsed(false);
		setLeftTab('active');
		navigate(`/w/${ws}/build?app=${encodeURIComponent(app)}`);
		requestAnimationFrame(() => textarea.current?.focus());
	};
	const selectPreviousChat = (id: string) => {
		if (!app) return;
		setChatCollapsed(false);
		setLeftTab('active');
		if (id !== conversation) {
			setDraft('');
			navigate(`/w/${ws}/build/${id}?app=${encodeURIComponent(app)}`);
		}
	};

	const newChatTooltip =
		'Start a new chat for this project — opens a fresh conversation while keeping your current app';

	return (
		<Group h="100vh" gap={0} wrap="nowrap" align="stretch" className="sharable-surround">
			<div
				className="sharable-chat-pane"
				data-collapsed={chatCollapsed || undefined}
				data-dragging={dragging || undefined}
				style={{ width: chatCollapsed ? 52 : width }}
			>
				{chatCollapsed ? (
					<Stack
						key="rail"
						w={52}
						gap={6}
						align="center"
						pb="sm"
						className="sharable-chat-pane-body"
						aria-label="Chat navigation"
					>
						<Center h={60} w="100%">
							<WorkspaceLogoLink ws={ws} markOnly />
						</Center>
						<Tooltip label="Expand chat panel" position="right" openDelay={250}>
							<ActionIcon
								variant="subtle"
								color="gray"
								size="lg"
								aria-label="Expand chat"
								onClick={() => setChatCollapsed(false)}
							>
								<IconLayoutSidebarLeftExpand size={18} />
							</ActionIcon>
						</Tooltip>
						{app && (
							<Tooltip label={newChatTooltip} multiline maw={240} position="right" openDelay={250}>
								<ActionIcon
									variant="subtle"
									color="gray"
									size="lg"
									aria-label="New chat"
									disabled={busy}
									onClick={startNewChat}
								>
									<IconPlus size={18} />
								</ActionIcon>
							</Tooltip>
						)}
						<Tooltip label="Active chat" position="right" openDelay={250}>
							<ActionIcon
								variant={leftTab === 'active' ? 'light' : 'subtle'}
								color={leftTab === 'active' ? undefined : 'gray'}
								size="lg"
								aria-label="Active"
								onClick={() => {
									setLeftTab('active');
									setChatCollapsed(false);
								}}
							>
								<IconMessageCircle size={18} />
							</ActionIcon>
						</Tooltip>
						{app && (
							<Tooltip label="Previous chats" position="right" openDelay={250}>
								<ActionIcon
									variant={leftTab === 'previous' ? 'light' : 'subtle'}
									color={leftTab === 'previous' ? undefined : 'gray'}
									size="lg"
									aria-label="Previous"
									onClick={() => {
										setLeftTab('previous');
										setChatCollapsed(false);
									}}
								>
									<IconHistory size={18} />
								</ActionIcon>
							</Tooltip>
						)}
					</Stack>
				) : (
					<Stack
						key="expanded"
						w={width}
						gap={0}
						className="sharable-chat-pane-body"
						style={{ minWidth: width, minHeight: 0 }}
					>
						<Group px="md" h={60} justify="space-between" wrap="nowrap">
							<WorkspaceLogoLink ws={ws} />
						</Group>
						<Tabs
							value={leftTab}
							onChange={(v) => v && setLeftTab(v as 'active' | 'previous')}
							keepMounted={false}
							style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
						>
							<Tabs.List px="md" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
								<Tabs.Tab value="active" px="xs" py={8} leftSection={<IconMessageCircle size={15} />}>
									Active
								</Tabs.Tab>
								{app && (
									<Tabs.Tab value="previous" px="xs" py={8} leftSection={<IconHistory size={15} />}>
										Previous
									</Tabs.Tab>
								)}
								<Group gap={2} wrap="nowrap" ml="auto" mb={2}>
									{app && (
										<Tooltip label={newChatTooltip} multiline maw={240} openDelay={250}>
											<ActionIcon
												variant="subtle"
												color="gray"
												size="sm"
												aria-label="New chat"
												disabled={busy || (!conversation && leftTab === 'active')}
												onClick={startNewChat}
											>
												<IconPlus size={16} />
											</ActionIcon>
										</Tooltip>
									)}
									<Tooltip label="Share session feedback" openDelay={300}>
										<ActionIcon
											variant="subtle"
											color="gray"
											size="sm"
											aria-label="Share session feedback"
											onClick={() => setFeedbackModal({ open: true })}
										>
											<IconMessageReport size={16} />
										</ActionIcon>
									</Tooltip>
									<Tooltip label="Collapse chat panel" openDelay={300}>
										<ActionIcon
											variant="subtle"
											color="gray"
											size="sm"
											aria-label="Collapse chat"
											onClick={() => setChatCollapsed(true)}
										>
											<IconLayoutSidebarLeftCollapse size={16} />
										</ActionIcon>
									</Tooltip>
								</Group>
							</Tabs.List>
							<Tabs.Panel value="active" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
								<ScrollArea style={{ flex: 1, minHeight: 0 }} viewportRef={viewport} px="md" pb="md">
									<Stack gap="md" pt="xs">
										{assistantStatus.kind === 'error' && (
											<Alert color="red" title="Couldn't reach the assistant">
												<Stack gap="xs">
													<Text size="sm">{assistantStatus.message}</Text>
													<Group>
														<Button
															size="xs"
															variant="light"
															color="red"
															loading={status.isFetching}
															onClick={() => void status.refetch()}
														>
															Try again
														</Button>
													</Group>
												</Stack>
											</Alert>
										)}
										{assistantStatus.kind === 'unavailable' && (
											<Alert color="yellow" title="The assistant isn't connected yet">
												This Sharable server has no AI model connected. Ask whoever runs it to connect one, or build
												with Claude through the Sharable plugin.
											</Alert>
										)}
										{loadingTranscript && (
											<Center py="lg">
												<Loader size="xs" />
											</Center>
										)}
										{!loadingTranscript && items.length === 0 && available && (
											<Text c="dimmed" size="sm">
												{app
													? 'Ask for a change to this project, or reopen one from Previous.'
													: 'Say what you want to build, or what to change. For example: “A booking page for my yoga studio with classes, teachers and bookings.”'}
											</Text>
										)}
										{items.map((item, i) =>
											item.role === 'user' ? (
												<Paper
													key={`u-${i}`}
													px="md"
													py="sm"
													radius="lg"
													withBorder
													ml="xl"
													style={{ alignSelf: 'flex-end', maxWidth: '85%' }}
												>
													<Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
														{item.text}
													</Text>
												</Paper>
											) : (
												<Stack key={`a-${i}`} gap={8}>
													{item.steps.length > 0 && (
														<Stack gap={4}>
															{item.steps.map((s) => (
																<Group key={s.id} gap={8} wrap="nowrap">
																	{s.status === 'running' ? (
																		<Loader size={14} />
																	) : s.status === 'done' ? (
																		<ThemeIcon size={16} radius="xl" color="teal" variant="light">
																			<IconCheck size={11} />
																		</ThemeIcon>
																	) : (
																		<ThemeIcon size={16} radius="xl" color="orange" variant="light">
																			<IconAlertTriangle size={11} />
																		</ThemeIcon>
																	)}
																	<Text size="xs" c="dimmed" truncate>
																		{s.title}
																		{s.detail ? ` · ${s.detail}` : ''}
																		{s.status === 'error' && s.message ? ` · ${s.message}` : ''}
																	</Text>
																</Group>
															))}
														</Stack>
													)}
													{item.text && <Markdown text={item.text} />}
													{item.plan && (
														<PlanCard
															steps={item.plan}
															waiting={!busy && i === items.length - 1}
															onBuild={() => void send('Yes, build it.')}
															onChange={() => textarea.current?.focus()}
														/>
													)}
													{item.connects?.map((c) => (
														<ConnectCard
															key={`${c.connectorName}:${c.environment ?? 'production'}`}
															ws={ws}
															conversation={conversation}
															app={app}
															prompt={c}
															waiting={!busy && i === items.length - 1}
															onContinue={(label) => {
																setConnectError(undefined);
																setAdminNeeded(undefined);
																void send(`I've connected ${label}. Please continue.`);
															}}
															onConnectError={(message) => setConnectError(message)}
															onAdminNeeded={(connector) => setAdminNeeded(connector)}
														/>
													))}
													{item.error && (
														<Alert color="red" variant="light" p="xs">
															{item.error}
														</Alert>
													)}
													{busy && i === items.length - 1 && !item.text && item.steps.length === 0 && (
														<Loader size="xs" type="dots" />
													)}
													{!busy && i === items.length - 1 && (item.text || item.steps.length > 0) && (
														<MicroFeedbackBar
															ws={ws}
															turnKey={`${conversation ?? 'draft'}:${i}`}
															onShareSession={(tag) => setFeedbackModal({ open: true, initialTag: tag })}
														/>
													)}
												</Stack>
											),
										)}
										{connectError && (
											<Alert
												color="red"
												variant="light"
												title="Connecting didn't work"
												withCloseButton
												onClose={() => setConnectError(undefined)}
											>
												<Stack gap="xs">
													<Text size="sm">{connectError}</Text>
													<Group gap="xs">
														<Button
															size="xs"
															variant="default"
															disabled={busy}
															onClick={() => {
																const err = connectError;
																setConnectError(undefined);
																void send(
																	`Connecting didn't work: ${err}. Can you help fix this or suggest another way?`,
																);
															}}
														>
															Ask assistant to help
														</Button>
													</Group>
												</Stack>
											</Alert>
										)}
										{adminNeeded && (
											<Alert
												color="orange"
												variant="light"
												title="Admin approval needed"
												withCloseButton
												onClose={() => setAdminNeeded(undefined)}
											>
												<Stack gap="xs">
													<Text size="sm">
														Your organization only lets apps an admin has approved connect. Ask your admin to approve
														Sharable, or carry on with sample data meanwhile.
													</Text>
													<Group gap="xs">
														<Button
															size="xs"
															component={Link}
															to={`/w/${ws}/workspace/connections?adminNeeded=${encodeURIComponent(adminNeeded)}`}
															onClick={() => {
																if (app) {
																	saveAdminAppOrigin(ws, {
																		slug: app,
																		name: preview?.appLabel ?? appNameBySlug.get(app) ?? app,
																		href: `${location.pathname}${location.search}`,
																	});
																} else {
																	clearAdminAppOrigin(ws);
																}
															}}
														>
															Ask my admin
														</Button>
														<Button
															size="xs"
															variant="default"
															disabled={busy}
															onClick={() => {
																const system = adminNeeded;
																setAdminNeeded(undefined);
																void send(
																	`Connecting ${system} requires admin approval. Can we ask my admin or use sample data?`,
																);
															}}
														>
															Continue with assistant
														</Button>
													</Group>
												</Stack>
											</Alert>
										)}
									</Stack>
								</ScrollArea>
								{conversation && (
									<ChangesPanel
										ws={ws}
										conversation={conversation}
										busy={busy}
										onUndone={() => {
											refreshPreview();
											qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
										}}
									/>
								)}
								<Box px="md" pb="md" pt="xs">
									{(attachments.length > 0 || uploading || uploadError) && (
										<Group gap="xs" mb="xs">
											{attachments.map((a) => (
												<Pill
													key={a.id}
													withRemoveButton
													onRemove={() => setAttachments((xs) => xs.filter((x) => x.id !== a.id))}
												>
													📎 {a.filename}
												</Pill>
											))}
											{uploading && <Loader size="xs" />}
											{uploadError && (
												<Text size="xs" c="red">
													{uploadError}
												</Text>
											)}
										</Group>
									)}
									<PromptInput
										textareaRef={textarea}
										label="Message to Sharable"
										placeholder={
											app
												? 'Ask for a change…'
												: items.length
													? 'Reply, or add more detail…'
													: 'Describe the app you want to build…'
										}
										suggestion={busy ? undefined : suggestion}
										value={draft}
										onChange={setDraft}
										onSubmit={() => void send(draft)}
										canSubmit={available && Boolean(draft.trim() || attachments.length)}
										disabled={!available}
										busy={busy}
										onStop={() => abort.current?.abort()}
										left={
											<>
												<FileButton
													onChange={(files) => void attach(files)}
													accept=".csv,.tsv,.xlsx,.txt,.md,.json"
													multiple
												>
													{(props) => (
														<Tooltip label="Attach a spreadsheet or a text file">
															<ActionIcon
																{...props}
																size={34}
																radius="xl"
																variant="subtle"
																color="gray"
																disabled={!available || busy || uploading}
																aria-label="Attach files"
																style={{ flex: 'none' }}
															>
																<IconPaperclip size={18} />
															</ActionIcon>
														</Tooltip>
													)}
												</FileButton>
												{app && preview?.canDesign && (
													<Tooltip label="Customize app theme">
														<Button
															type="button"
															size="xs"
															radius="xl"
															variant={preview.themeOpen ? 'light' : 'subtle'}
															color={preview.themeOpen ? undefined : 'gray'}
															leftSection={<IconPalette size={15} />}
															aria-pressed={Boolean(preview.themeOpen)}
															onClick={() =>
																frame.current?.contentWindow?.postMessage(
																	{ type: PREVIEW_COMMAND, command: { kind: 'panel', open: !preview.themeOpen } },
																	window.location.origin,
																)
															}
															styles={{ root: { flex: 'none', height: 34, paddingInline: 10 } }}
														>
															Theme
														</Button>
													</Tooltip>
												)}
											</>
										}
									/>
								</Box>
							</Tabs.Panel>
							{app && (
								<Tabs.Panel
									value="previous"
									style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
								>
									<PreviousChatsList
										items={previousChats}
										loading={projectChats.isPending}
										activeConversation={conversation}
										busy={busy}
										onSelect={selectPreviousChat}
									/>
								</Tabs.Panel>
							)}
						</Tabs>
					</Stack>
				)}
			</div>
			<ResizeHandle width={width} onWidth={setWidth} onDragging={setDragging} collapsed={chatCollapsed} />
			<Stack style={{ flex: 1, minWidth: 0 }} gap={0} pr={12} pb={12}>
				{/* The builder's bar: Sharable's, on the canvas in line with the chat's header, above the app's card. */}
				{app && preview ? (
					<Group h={60} wrap="nowrap">
						<BuilderBar
							ws={ws}
							app={app}
							state={preview}
							onCommand={(command) =>
								frame.current?.contentWindow?.postMessage({ type: PREVIEW_COMMAND, command }, window.location.origin)
							}
							onAskAi={(prompt) => {
								setChatCollapsed(false);
								setLeftTab('active');
								void send(prompt);
							}}
						/>
					</Group>
				) : (
					<Group h={60} justify="space-between" wrap="nowrap" px={4}>
						<TopBreadcrumb
							items={[
								{ label: workspaceName, to: `/w/${ws}` },
								{ label: app ? (appNameBySlug.get(app) ?? app) : 'New app' },
							]}
						/>
						<WorkspaceNav
							ws={ws}
							builder={builder}
							appOrigin={
								app
									? {
											slug: app,
											name: appNameBySlug.get(app) ?? app,
											href: `${location.pathname}${location.search}`,
										}
									: undefined
							}
						/>
					</Group>
				)}
				<Paper
					withBorder
					radius={20}
					className="sharable-preview-card"
					style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
				>
					{app ? (
						<BuildInspectHost
							ws={ws}
							app={app}
							inspecting={Boolean(preview?.inspecting)}
							activeScreen={activeScreen}
							latestTrail={latestTrail}
							jumpRequest={jumpRequest}
							onNavigateScreen={(ref) =>
								frame.current?.contentWindow?.postMessage(
									{ type: PREVIEW_COMMAND, command: { kind: 'navigate', ref } },
									window.location.origin,
								)
							}
							onScrollScreen={(dx, dy) =>
								frame.current?.contentWindow?.postMessage(
									{ type: PREVIEW_COMMAND, command: { kind: 'scroll', dx, dy } },
									window.location.origin,
								)
							}
						>
							<iframe
								ref={frame}
								key={`${ws}:${app}`}
								title="Preview"
								src={`/w/${ws}/p/${app}?frame=build`}
								// While the handle is dragged, the pointer must not vanish into the preview.
								style={{
									width: '100%',
									height: '100%',
									display: 'block',
									border: 0,
									background: 'var(--mantine-color-body)',
									pointerEvents: dragging ? 'none' : undefined,
								}}
							/>
						</BuildInspectHost>
					) : (
						// Consistent calm pulse with the workspace home; `data-thinking` marks active builds.
						<Center
							h="100%"
							className="sharable-hero sharable-hero-panel sharable-hero-alive sharable-home-hero"
							p="xl"
							data-thinking={busy || undefined}
						>
							<Paper className="sharable-prompt" px="lg" py="md" maw={380}>
								{busy ? (
									<Group gap="sm" wrap="nowrap" justify="center">
										<Loader size="xs" type="dots" />
										<Text c="dimmed">Sharable is working on your app…</Text>
									</Group>
								) : (
									<Text ta="center" c="dimmed">
										The preview appears here as soon as there's an app.
									</Text>
								)}
							</Paper>
						</Center>
					)}
				</Paper>
			</Stack>
			<SessionFeedbackModal
				opened={feedbackModal.open}
				onClose={() => setFeedbackModal({ open: false })}
				ws={ws}
				appSlug={app}
				conversationId={conversation}
				activeScreen={activeScreen as unknown as Record<string, unknown> | undefined}
				previewEl={frame.current}
				initialTag={feedbackModal.initialTag}
			/>
		</Group>
	);
}

/** Previous build chats scoped to the current project, rendered inside the Previous chats tab of the left nav. */
function PreviousChatsList({
	items,
	loading,
	activeConversation,
	busy,
	onSelect,
}: {
	items: Conversation[];
	loading: boolean;
	activeConversation?: string;
	busy: boolean;
	onSelect: (id: string) => void;
}) {
	if (loading) {
		return (
			<Center py="xl">
				<Loader size="xs" />
			</Center>
		);
	}
	if (items.length === 0) {
		return (
			<Text size="sm" c="dimmed" px="md" py="md">
				No previous chats for this project yet.
			</Text>
		);
	}
	return (
		<ScrollArea style={{ flex: 1, minHeight: 0 }} px="xs" py="xs">
			<Stack gap={2}>
				{items.map((c) => {
					const isCurrent = c.id === activeConversation;
					return (
						<UnstyledButton
							key={c.id}
							className="sharable-chat-item"
							data-active={isCurrent || undefined}
							disabled={busy && !isCurrent}
							onClick={() => onSelect(c.id)}
						>
							<Group gap="xs" wrap="nowrap" align="flex-start">
								<IconMessageCircle
									size={15}
									stroke={1.6}
									style={{
										flex: 'none',
										marginTop: 3,
										color: isCurrent ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-dimmed)',
									}}
								/>
								<Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
									<Text size="sm" fw={isCurrent ? 600 : 500} lineClamp={2} lh={1.35}>
										{c.title}
									</Text>
									<Text size="xs" c="dimmed">
										{isCurrent ? 'Current · ' : ''}
										{relativeTime(c.updated_at)}
									</Text>
								</Stack>
							</Group>
						</UnstyledButton>
					);
				})}
			</Stack>
		</ScrollArea>
	);
}

/** The assistant's plan, waiting for the person to agree or say what to change. */
function PlanCard({
	steps,
	waiting,
	onBuild,
	onChange,
}: {
	steps: string[];
	waiting: boolean;
	onBuild: () => void;
	onChange: () => void;
}) {
	return (
		<Paper withBorder p="sm" radius="md">
			<Text size="xs" fw={700} c="dimmed" tt="uppercase" mb={6}>
				The plan
			</Text>
			<List type="ordered" size="sm" spacing={4}>
				{steps.map((s, i) => (
					<List.Item key={`${i}-${s}`}>{s}</List.Item>
				))}
			</List>
			{waiting && (
				<Group gap="xs" mt="sm">
					<Button size="xs" onClick={onBuild}>
						Build it
					</Button>
					<Button size="xs" variant="default" onClick={onChange}>
						Change something
					</Button>
				</Group>
			)}
		</Paper>
	);
}

interface AvailableConnector {
	name: string;
	label: string;
	auth?: string;
	help?: string;
	site?: { label: string; placeholder: string; help: string };
	connectOptions?: ConnectOptionField[];
	brand?: ConnectorBrand;
}

interface ExistingConnection {
	id: string;
	name: string;
	connector: string;
	connectorLabel: string;
	account: string | null;
	status: 'active' | 'needs_reconnect' | 'retired';
	mine: boolean;
}

/**
 * Interactive card rendered in the build chat whenever the assistant calls `connect`: opens an OAuth sign-in
 * popup (keeping this build chat right where it is) or accepts an API key directly without putting it in the chat.
 */
function ConnectCard({
	ws,
	conversation,
	app,
	prompt,
	waiting,
	onContinue,
	onConnectError,
	onAdminNeeded,
}: {
	ws: string;
	conversation?: string;
	app?: string;
	prompt: ConnectPrompt;
	waiting: boolean;
	onContinue: (label: string) => void;
	onConnectError: (message: string) => void;
	onAdminNeeded: (connector: string) => void;
}) {
	const qc = useQueryClient();
	const env = prompt.environment ?? 'production';
	const envQuery = env !== 'production' ? `?env=${encodeURIComponent(env)}` : '';
	const q = useQuery({
		queryKey: ['connections', ws, env],
		queryFn: () =>
			api.get<{ available: AvailableConnector[]; items: ExistingConnection[] }>(
				`/api/admin/v1/w/${ws}/connections${envQuery}`,
			),
	});
	const avail = q.data?.available.find(
		(a) => a.name === prompt.connectorName || a.label.toLowerCase() === prompt.connector.toLowerCase(),
	);
	const matches = (q.data?.items ?? []).filter(
		(c) =>
			c.status === 'active' &&
			(c.connector === prompt.connectorName ||
				c.connector === avail?.name ||
				c.connectorLabel.toLowerCase() === prompt.connector.toLowerCase()),
	);
	const existing = matches.find((c) => c.mine) ?? matches[0];
	const connectorSlug = avail?.name ?? prompt.connectorName;
	const isApiKey = prompt.auth === 'apiKey' || avail?.auth === 'apiKey';
	const keyOptionsFields = avail?.connectOptions ?? [];
	const [site, setSite] = useState(
		() => prompt.site ?? localStorage.getItem(`sharable:site:${prompt.connectorName}`) ?? '',
	);
	const [keyOptions, setKeyOptions] = useState<ConnectOptionValues>(() => defaultConnectOptions(keyOptionsFields));
	const keyFieldsSig = keyOptionsFields.map((f) => f.name).join(',');
	useEffect(() => {
		if (keyOptionsFields.length > 0) setKeyOptions((prev) => defaultConnectOptions(keyOptionsFields, prev));
	}, [keyFieldsSig, keyOptionsFields]);
	const [apiKey, setApiKey] = useState('');
	const [waitingForPopup, setWaitingForPopup] = useState(false);
	const cancelWaitRef = useRef<(() => void) | null>(null);
	const returnTo = conversation
		? `/w/${ws}/build/${encodeURIComponent(conversation)}${app ? `?app=${encodeURIComponent(app)}` : ''}`
		: `/w/${ws}/build`;

	useEffect(() => {
		return () => {
			cancelWaitRef.current?.();
		};
	}, []);

	const startOAuth = useMutation({
		mutationFn: async ({
			options: chosenOptions,
			site: chosenSite,
			popup,
			attempt,
		}: {
			options?: ConnectOptionValues;
			site?: string;
			popup: Window | null;
			attempt: string;
		}) => {
			const trimmed = chosenSite?.trim() ?? '';
			const r = await api.post<{ url: string }>(`/api/admin/v1/w/${ws}/connections/start${envQuery}`, {
				connector: connectorSlug,
				returnTo: popup ? popupReturnTo(attempt) : returnTo,
				...(chosenOptions ? { options: chosenOptions } : trimmed ? { site: trimmed } : {}),
			});
			return { url: r.url, popup, attempt };
		},
		onSuccess: ({ url, popup, attempt }) => {
			if (!popup || popup.closed) {
				window.location.href = url;
				return;
			}
			popup.location.href = url;
			popup.focus();
			cancelWaitRef.current?.();
			setWaitingForPopup(true);
			const handle = waitForOAuthPopup(popup, attempt);
			cancelWaitRef.current = handle.cancel;
			void handle.promise.then((outcome) => {
				if (cancelWaitRef.current === handle.cancel) cancelWaitRef.current = null;
				setWaitingForPopup(false);
				void qc.invalidateQueries({ queryKey: ['connections', ws] });
				if ('cancelled' in outcome) return;
				if (outcome.adminNeeded) onAdminNeeded(outcome.adminNeeded);
				else if (outcome.connectError) onConnectError(outcome.connectError);
				else if (outcome.connected) onContinue(prompt.connector);
			});
		},
		onError: (_err, vars) => {
			try {
				vars.popup?.close();
			} catch {
				// Ignore popup close errors.
			}
		},
	});

	const saveKey = useMutation({
		mutationFn: () =>
			api.post(`/api/admin/v1/w/${ws}/connections/start${envQuery}`, {
				connector: connectorSlug,
				apiKey,
				...(keyOptionsFields.length > 0 ? { options: keyOptions } : avail?.site ? { site: site.trim() } : {}),
			}),
		onSuccess: () => {
			setApiKey('');
			void qc.invalidateQueries({ queryKey: ['connections', ws] });
			onContinue(prompt.connector);
		},
	});

	if (existing) {
		return (
			<Paper withBorder p="sm" radius="md">
				<Group justify="space-between" gap="xs" wrap="nowrap">
					<Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
						<ThemeIcon size={20} radius="xl" color="teal" variant="light" style={{ flex: 'none' }}>
							<IconCheck size={13} />
						</ThemeIcon>
						<div style={{ minWidth: 0 }}>
							<Text size="sm" fw={500} truncate>
								{prompt.connector} connected
							</Text>
							{existing.account && (
								<Text size="xs" c="dimmed" truncate>
									As {existing.account}
								</Text>
							)}
						</div>
					</Group>
					{waiting && (
						<Button size="xs" onClick={() => onContinue(prompt.connector)}>
							Continue
						</Button>
					)}
				</Group>
			</Paper>
		);
	}

	if (isApiKey) {
		return (
			<Paper withBorder p="sm" radius="md">
				<Text size="xs" fw={700} c="dimmed" tt="uppercase" mb={6}>
					Connect {prompt.connector}
				</Text>
				<form
					onSubmit={(e) => {
						e.preventDefault();
						saveKey.mutate();
					}}
				>
					<Stack gap="xs">
						{keyOptionsFields.length > 0 ? (
							<ConnectOptionsFieldList fields={keyOptionsFields} values={keyOptions} onChange={setKeyOptions} />
						) : (
							avail?.site && (
								<TextInput
									size="xs"
									label={avail.site.label}
									placeholder={avail.site.placeholder}
									description={avail.site.help}
									value={site}
									onChange={(e) => setSite(e.currentTarget.value)}
								/>
							)
						)}
						<PasswordInput
							size="xs"
							label={connectorSlug === 'snowflake' ? 'Access token' : 'API key'}
							description={avail?.help ?? `Stored encrypted in Sharable — never sent in the chat.`}
							value={apiKey}
							onChange={(e) => setApiKey(e.currentTarget.value)}
							error={saveKey.error instanceof Error ? saveKey.error.message : undefined}
							autoComplete="off"
						/>
						<Group gap="xs">
							<Button
								type="submit"
								size="xs"
								leftSection={<IconPlugConnected size={14} />}
								loading={saveKey.isPending}
								disabled={
									!apiKey.trim() ||
									(keyOptionsFields.length > 0
										? !areRequiredOptionsFilled(keyOptionsFields, keyOptions)
										: Boolean(avail?.site) && !site.trim())
								}
							>
								Connect {prompt.connector}
							</Button>
						</Group>
					</Stack>
				</form>
			</Paper>
		);
	}

	return (
		<Paper withBorder p="sm" radius="md">
			<Text size="xs" fw={700} c="dimmed" tt="uppercase" mb={6}>
				Connect {prompt.connector}
			</Text>
			<Stack gap="xs">
				<Text size="sm">
					Sign in to {prompt.connector} in a popup window to connect your account. This page will stay right where it
					is.
				</Text>
				{startOAuth.error instanceof Error && (
					<Text size="xs" c="red">
						{startOAuth.error.message}
					</Text>
				)}
				<OAuthConnectControls
					connectorSlug={connectorSlug}
					connectorLabel={prompt.connector}
					connectOptions={avail?.connectOptions}
					brand={avail?.brand}
					siteMeta={avail?.site}
					initialSite={prompt.site}
					defaultValues={env !== 'production' ? { sandbox: true } : undefined}
					loading={startOAuth.isPending}
					waiting={waitingForPopup}
					size="xs"
					onConnect={({ options, site: chosenSite }) => {
						// Open the popup synchronously inside the click handler so browsers never block it.
						const popup = openOAuthPopup(prompt.connector);
						const attempt = crypto.randomUUID();
						startOAuth.mutate({ options, site: chosenSite, popup, attempt });
					}}
				/>
			</Stack>
		</Paper>
	);
}

interface ChangeItem {
	id: string;
	summary: string;
	undone: boolean;
	blocked?: string;
}

/** What this conversation changed, newest first: undo one at a time, or everything. */
function ChangesPanel({
	ws,
	conversation,
	busy,
	onUndone,
}: {
	ws: string;
	conversation: string;
	busy: boolean;
	onUndone: () => void;
}) {
	const qc = useQueryClient();
	const [open, setOpen] = useState(false);
	const [working, setWorking] = useState(false);
	const [problem, setProblem] = useState<string>();
	const key = ['assistant-changes', ws, conversation];
	const q = useQuery({
		queryKey: key,
		queryFn: () =>
			api.get<{ items: ChangeItem[] }>(`/api/admin/v1/w/${ws}/assistant/conversations/${conversation}/changes`),
	});
	const items = q.data?.items ?? [];
	const live = items.filter((c) => !c.undone);
	if (!items.length) return null;
	const undo = async (ids: string[]) => {
		setWorking(true);
		setProblem(undefined);
		try {
			for (const id of ids) await api.post(`/api/admin/v1/w/${ws}/changes/${id}/undo`);
		} catch (e) {
			setProblem(e instanceof ApiError ? e.message : String(e));
		} finally {
			setWorking(false);
			await qc.invalidateQueries({ queryKey: key });
			onUndone();
		}
	};
	return (
		<Box px="md" py={6} style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
			<Group justify="space-between">
				<UnstyledButton onClick={() => setOpen((o) => !o)}>
					<Group gap={4}>
						{open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
						<Text size="xs" fw={600}>
							{live.length ? `${live.length} change${live.length === 1 ? '' : 's'} in this chat` : 'All changes undone'}
						</Text>
					</Group>
				</UnstyledButton>
				{live.length > 0 && (
					<Button
						size="compact-xs"
						variant="subtle"
						color="red"
						leftSection={<IconArrowBackUp size={12} />}
						loading={working}
						disabled={busy}
						onClick={() => void undo(live.map((c) => c.id))}
					>
						Undo all
					</Button>
				)}
			</Group>
			{problem && (
				<Text size="xs" c="red" mt={4}>
					{problem}
				</Text>
			)}
			<Collapse expanded={open}>
				<ScrollArea.Autosize mah={220} mt={6}>
					<Stack gap={4}>
						{items.map((c) => (
							<Group key={c.id} gap="xs" wrap="nowrap" justify="space-between">
								<Text size="xs" c={c.undone ? 'dimmed' : undefined} td={c.undone ? 'line-through' : undefined} truncate>
									{c.summary}
								</Text>
								{!c.undone && (
									<Tooltip label={c.blocked ?? 'Put this back as it was'} multiline w={220}>
										<span>
											<Button
												size="compact-xs"
												variant="default"
												disabled={Boolean(c.blocked) || busy || working}
												onClick={() => void undo([c.id])}
											>
												Undo
											</Button>
										</span>
									</Tooltip>
								)}
							</Group>
						))}
					</Stack>
				</ScrollArea.Autosize>
			</Collapse>
		</Box>
	);
}
