/**
 * Declarative Templates Editor & Live Previewer (Phase 11c / E5):
 *
 * Lets makers create, edit, delete, preview against real sample records, and test-send governed
 * Email, Slack Block Kit, and Printable Document templates (`AppDef.templates`).
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Box,
	Button,
	Code,
	Divider,
	Group,
	List,
	Loader,
	NavLink,
	Paper,
	ScrollArea,
	SegmentedControl,
	Select,
	Stack,
	Text,
	Textarea,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type {
	AppDef,
	MessageTemplateDef,
	MessageTemplateKind,
	ResolvedField,
	ResolvedRecordType,
} from '@sharablework/metadata';
import { api, previewSource, type RecordRow, useAppRuntime, useRecords } from '@sharablework/renderer';
import { recordTitle } from '@sharablework/runtime';
import {
	IconBrandSlack,
	IconFileText,
	IconMail,
	IconPlus,
	IconPrinter,
	IconRefresh,
	IconSend,
	IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { type Envelope, useRefreshDraft } from '../design/useDefinition.ts';
import { useMe } from '../session.tsx';
import { problemLines } from './problem.ts';

interface RenderedTemplate {
	name: string;
	kind: MessageTemplateKind;
	subject: string;
	text: string;
	html?: string;
	blocks?: SlackBlock[];
}

interface SlackBlock {
	type: string;
	text?: { type?: string; text?: string };
}

const SUPPORTED_FILTERS = [
	'currency',
	'percent',
	'number',
	'date',
	'default',
	'truncate',
	'upcase',
	'downcase',
] as const;

const KIND_META: Record<
	MessageTemplateKind,
	{
		badge: string;
		control: string;
		color: string;
		subjectLabel: string;
		subjectPlaceholder: string;
		bodyPlaceholder: string;
	}
> = {
	email: {
		badge: 'Email',
		control: 'Email',
		color: 'blue',
		subjectLabel: 'Subject',
		subjectPlaceholder: 'e.g. Confirmed: {{ title }}',
		bodyPlaceholder: 'Hi {{ client }},\n\nWrite your email body here. Click any field below to insert it.',
	},
	slack: {
		badge: 'Slack',
		control: 'Slack',
		color: 'grape',
		subjectLabel: 'Headline',
		subjectPlaceholder: 'e.g. New update: {{ title }}',
		bodyPlaceholder: '*{{ title }}* was updated. Supports Slack formatting (*bold*, _italic_, `code`).',
	},
	document: {
		badge: 'Document',
		control: 'Printable document',
		color: 'teal',
		subjectLabel: 'Document title',
		subjectPlaceholder: 'e.g. Receipt — {{ title }}',
		bodyPlaceholder: 'Write the document body here. Separate paragraphs with a blank line.',
	},
};

function toTemplateName(label: string, existing: Set<string>): string {
	const cleaned = label
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
	const base = (/^[a-z]/.test(cleaned) ? cleaned : cleaned ? `t_${cleaned}` : 'template').slice(0, 56);
	if (!existing.has(base)) return base;
	let i = 2;
	while (existing.has(`${base}_${i}`)) i += 1;
	return `${base}_${i}`.slice(0, 63);
}

function fieldSnippet(field: ResolvedField): string {
	if (field.type === 'currency') return `{{ ${field.name} | currency }}`;
	if (field.type === 'percent') return `{{ ${field.name} | percent }}`;
	if (field.type === 'date' || field.type === 'datetime') return `{{ ${field.name} | date: "medium" }}`;
	return `{{ ${field.name} }}`;
}

function sameTemplate(a: MessageTemplateDef, b: MessageTemplateDef): boolean {
	return (
		a.name === b.name &&
		a.label === b.label &&
		a.kind === b.kind &&
		a.recordType === b.recordType &&
		a.subject === b.subject &&
		a.body === b.body &&
		(a.toField ?? '') === (b.toField ?? '')
	);
}

function printHtmlDocument(html: string) {
	const frame = document.createElement('iframe');
	frame.style.position = 'fixed';
	frame.style.right = '0';
	frame.style.bottom = '0';
	frame.style.width = '0';
	frame.style.height = '0';
	frame.style.border = '0';
	// Allow printing without permitting script execution inside the rendered HTML.
	frame.setAttribute('sandbox', 'allow-modals allow-same-origin');
	const cleanup = () => {
		if (frame.parentNode) frame.parentNode.removeChild(frame);
	};
	frame.onload = () => {
		try {
			const win = frame.contentWindow;
			if (!win) throw new Error('Unable to open print frame');
			win.addEventListener('afterprint', cleanup, { once: true });
			win.focus();
			win.print();
			window.setTimeout(cleanup, 60_000);
		} catch {
			cleanup();
			const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
			window.open(url, '_blank', 'noopener,noreferrer');
			window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
		}
	};
	frame.srcdoc = html;
	document.body.appendChild(frame);
}

/** Safely render Slack mrkdwn inline formatting (*bold*, _italic_, `code`, ~strike~) without HTML injection. */
function renderMrkdwnLine(line: string, lineKey: string): ReactNode[] {
	const nodes: ReactNode[] = [];
	const re = /(\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`|~[^~\n]+~)/g;
	let last = 0;
	let idx = 0;
	for (const match of line.matchAll(re)) {
		const start = match.index ?? 0;
		if (start > last) nodes.push(line.slice(last, start));
		const token = match[0];
		const inner = token.slice(1, -1);
		const key = `${lineKey}-${idx++}`;
		if (token.startsWith('*')) {
			nodes.push(<strong key={key}>{inner}</strong>);
		} else if (token.startsWith('_')) {
			nodes.push(<em key={key}>{inner}</em>);
		} else if (token.startsWith('`')) {
			nodes.push(
				<Code key={key} fz="xs">
					{inner}
				</Code>,
			);
		} else if (token.startsWith('~')) {
			nodes.push(<del key={key}>{inner}</del>);
		} else {
			nodes.push(token);
		}
		last = start + token.length;
	}
	if (last < line.length) nodes.push(line.slice(last));
	return nodes;
}

function SlackPreview({ blocks, appName }: { blocks: SlackBlock[]; appName: string }) {
	return (
		<Paper withBorder p="md" radius="md">
			<Group gap="xs" mb="xs">
				<Box
					w={26}
					h={26}
					style={{
						borderRadius: 6,
						background: 'var(--mantine-color-grape-light)',
						color: 'var(--mantine-color-grape-text)',
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
						flexShrink: 0,
					}}
				>
					<IconBrandSlack size={15} />
				</Box>
				<Text size="sm" fw={700}>
					{appName}
				</Text>
				<Badge size="xs" variant="light" color="gray" radius="sm">
					APP
				</Badge>
				<Text size="xs" c="dimmed">
					Just now
				</Text>
			</Group>
			<Box
				pl="sm"
				style={{
					borderLeft: '3px solid var(--mantine-color-grape-5)',
				}}
			>
				<Stack gap="xs">
					{blocks.map((block, i) => {
						const text = block.text?.text ?? '';
						if (block.type === 'header') {
							return (
								<Text key={`b-${i}`} size="md" fw={700}>
									{text}
								</Text>
							);
						}
						if (block.type === 'divider') {
							return <Divider key={`b-${i}`} />;
						}
						const lines = text.split('\n');
						return (
							<Stack key={`b-${i}`} gap={4}>
								{lines.map((line, li) =>
									line.trim() === '' ? (
										<Box key={`l-${li}`} h={6} />
									) : (
										<Text key={`l-${li}`} size="sm" style={{ lineHeight: 1.5, wordBreak: 'break-word' }}>
											{renderMrkdwnLine(line, `b${i}-l${li}`)}
										</Text>
									),
								)}
							</Stack>
						);
					})}
				</Stack>
			</Box>
		</Paper>
	);
}

function KindIcon({ kind, size = 14 }: { kind: MessageTemplateKind; size?: number }) {
	if (kind === 'email') return <IconMail size={size} />;
	if (kind === 'slack') return <IconBrandSlack size={size} />;
	return <IconFileText size={size} />;
}

export function TemplatesEditor({ ws, app }: { ws: string; app: string }) {
	const qc = useQueryClient();
	const refreshDraft = useRefreshDraft(ws, app);
	const me = useMe();

	const appUrl = `/api/admin/v1/w/${ws}/apps/${app}`;
	const appKey = [`draft:${ws}`, 'definition', 'app', app];
	const appQuery = useQuery({
		queryKey: appKey,
		queryFn: () => api.get<Envelope<AppDef>>(appUrl),
	});
	const runtimeQuery = useAppRuntime(ws, app, true);

	const templates = appQuery.data?.definition.templates ?? [];
	const recordTypes = useMemo<ResolvedRecordType[]>(
		() => Object.values(runtimeQuery.data?.recordTypes ?? {}),
		[runtimeQuery.data?.recordTypes],
	);

	const [selectedName, setSelectedName] = useState<string | null>(null);
	const [isCreating, setIsCreating] = useState(false);
	const [draft, setDraft] = useState<MessageTemplateDef | null>(null);
	const [saveErrors, setSaveErrors] = useState<string[]>([]);
	const [sendErrors, setSendErrors] = useState<string[]>([]);
	const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
	const [testEmail, setTestEmail] = useState('');
	const [previewNonce, setPreviewNonce] = useState(0);

	const activeInputRef = useRef<'subject' | 'body'>('body');
	const subjectRef = useRef<HTMLInputElement>(null);
	const bodyRef = useRef<HTMLTextAreaElement>(null);

	// Select the first template automatically once loaded, if nothing is selected or being created.
	useEffect(() => {
		if (isCreating) return;
		if (templates.length === 0) {
			if (selectedName !== null) setSelectedName(null);
			if (draft !== null) setDraft(null);
			return;
		}
		const current = templates.find((t) => t.name === selectedName);
		if (!current) {
			const first = templates[0];
			setSelectedName(first.name);
			setDraft({ ...first });
			setSaveErrors([]);
			setSendErrors([]);
		}
	}, [templates, selectedName, isCreating, draft]);

	const savedTemplate = useMemo(
		() => (isCreating ? null : (templates.find((t) => t.name === selectedName) ?? null)),
		[isCreating, templates, selectedName],
	);

	const activeRt = useMemo(
		() => (draft?.recordType ? runtimeQuery.data?.recordTypes[draft.recordType] : undefined),
		[draft?.recordType, runtimeQuery.data?.recordTypes],
	);

	const previewRt = useMemo(
		() => (savedTemplate?.recordType ? runtimeQuery.data?.recordTypes[savedTemplate.recordType] : undefined),
		[savedTemplate?.recordType, runtimeQuery.data?.recordTypes],
	);

	const emailFields = useMemo(() => (activeRt?.fields ?? []).filter((f) => f.type === 'email'), [activeRt?.fields]);

	const src = useMemo(() => previewSource(ws, app), [ws, app]);
	const recordsQuery = useRecords(
		src,
		savedTemplate?.recordType ?? '',
		{ limit: 25 },
		Boolean(!isCreating && savedTemplate?.recordType),
	);
	const sampleRecords: RecordRow[] = recordsQuery.data?.items ?? [];

	// Keep sample record selection valid as records or template change.
	useEffect(() => {
		if (sampleRecords.length === 0) {
			if (selectedRecordId !== null) setSelectedRecordId(null);
			return;
		}
		if (!selectedRecordId || !sampleRecords.some((r) => r.id === selectedRecordId)) {
			setSelectedRecordId(sampleRecords[0].id);
		}
	}, [sampleRecords, selectedRecordId]);

	const selectedRecord = useMemo(
		() => sampleRecords.find((r) => r.id === selectedRecordId),
		[sampleRecords, selectedRecordId],
	);

	const defaultRecordEmail = useMemo(() => {
		if (!selectedRecord || !savedTemplate?.toField) return '';
		const raw = selectedRecord[savedTemplate.toField];
		return typeof raw === 'string' ? raw.trim() : '';
	}, [selectedRecord, savedTemplate?.toField]);

	// Keep test email recipient initialized with the sample record's toField or the signed-in user's email.
	useEffect(() => {
		setTestEmail(defaultRecordEmail || me.data?.user.email || '');
		setSendErrors([]);
	}, [defaultRecordEmail, me.data?.user.email, selectedName, selectedRecordId]);

	const isDirty = useMemo(() => {
		if (!draft) return false;
		if (isCreating) return true;
		if (!savedTemplate) return false;
		return !sameTemplate(draft, savedTemplate);
	}, [draft, isCreating, savedTemplate]);

	const previewBase = `/api/w/${ws}/apps/${app}/preview/v1/_templates`;

	const renderQuery = useQuery({
		queryKey: [
			'template-preview',
			ws,
			app,
			savedTemplate?.name ?? null,
			selectedRecordId,
			appQuery.data?.revision ?? 0,
			previewNonce,
		],
		queryFn: () =>
			api.post<RenderedTemplate>(`${previewBase}/${savedTemplate!.name}/render`, {
				recordId: selectedRecordId,
			}),
		enabled: Boolean(savedTemplate && selectedRecordId && !isCreating),
		retry: false,
	});

	const saveMutation = useMutation({
		mutationFn: async ({ next, focusName }: { next: MessageTemplateDef[]; focusName: string | null }) => {
			const rev = (qc.getQueryData(appKey) as Envelope<AppDef> | undefined)?.revision;
			const res = await api.put<Envelope<AppDef>>(
				appUrl,
				{ templates: next },
				rev ? { headers: { 'if-match': `"${rev}"` } } : undefined,
			);
			return { res, focusName };
		},
		onSuccess: async ({ res, focusName }) => {
			qc.setQueryData(appKey, { definition: res.definition, revision: res.revision });
			setSaveErrors([]);
			const saved = res.definition.templates ?? [];
			if (focusName) {
				const found = saved.find((t) => t.name === focusName);
				setIsCreating(false);
				setSelectedName(found?.name ?? saved[0]?.name ?? null);
				setDraft(found ? { ...found } : saved[0] ? { ...saved[0] } : null);
			} else {
				setIsCreating(false);
				setSelectedName(saved[0]?.name ?? null);
				setDraft(saved[0] ? { ...saved[0] } : null);
			}
			setPreviewNonce((n) => n + 1);
			await refreshDraft();
			notifications.show({
				color: 'teal',
				message: focusName ? 'Template saved.' : 'Template deleted.',
			});
		},
		onError: async (e) => {
			setSaveErrors(problemLines(e));
			await qc.invalidateQueries({ queryKey: appKey });
		},
	});

	const sendTestMutation = useMutation({
		mutationFn: () =>
			api.post<{ id: string; to: string; subject: string }>(`${previewBase}/${savedTemplate!.name}/send`, {
				recordId: selectedRecordId,
				to: testEmail.trim() || undefined,
			}),
		onSuccess: (r) => {
			setSendErrors([]);
			notifications.show({
				color: 'teal',
				title: 'Test email sent',
				message: `Sent "${r.subject}" to ${r.to}.`,
			});
		},
		onError: (e) => {
			setSendErrors(problemLines(e));
		},
	});

	const startNew = () => {
		const defaultRt = recordTypes[0]?.name ?? '';
		setIsCreating(true);
		setSelectedName(null);
		setSaveErrors([]);
		setSendErrors([]);
		setDraft({
			name: '',
			label: '',
			kind: 'email',
			recordType: defaultRt,
			subject: '',
			body: '',
		});
	};

	const selectExisting = (tmpl: MessageTemplateDef) => {
		setIsCreating(false);
		setSelectedName(tmpl.name);
		setDraft({ ...tmpl });
		setSaveErrors([]);
		setSendErrors([]);
	};

	const updateDraft = (patch: Partial<MessageTemplateDef>) => {
		setSaveErrors([]);
		setDraft((prev) => {
			if (!prev) return prev;
			const next = { ...prev, ...patch };
			if (next.kind !== 'email') {
				delete next.toField;
			}
			if (patch.recordType && patch.recordType !== prev.recordType) {
				const rt = runtimeQuery.data?.recordTypes[patch.recordType];
				const stillValid = rt?.fields.some((f) => f.name === next.toField && f.type === 'email');
				if (!stillValid) delete next.toField;
			}
			return next;
		});
	};

	const insertFieldToken = (field: ResolvedField) => {
		if (!draft) return;
		const snippet = fieldSnippet(field);
		const target = activeInputRef.current;
		const el = target === 'subject' ? subjectRef.current : bodyRef.current;
		const current = target === 'subject' ? draft.subject : draft.body;
		const start = el?.selectionStart ?? current.length;
		const end = el?.selectionEnd ?? current.length;
		const updated = `${current.slice(0, start)}${snippet}${current.slice(end)}`;
		updateDraft(target === 'subject' ? { subject: updated } : { body: updated });
		requestAnimationFrame(() => {
			if (!el) return;
			el.focus();
			const caret = start + snippet.length;
			el.setSelectionRange(caret, caret);
		});
	};

	const handleSave = () => {
		if (!draft) return;
		const existingNames = new Set(templates.map((t) => t.name));
		const name = isCreating ? toTemplateName(draft.label, existingNames) : draft.name;
		const entry: MessageTemplateDef = {
			name,
			label: draft.label.trim(),
			kind: draft.kind,
			recordType: draft.recordType,
			subject: draft.subject,
			body: draft.body,
			...(draft.kind === 'email' && draft.toField ? { toField: draft.toField } : {}),
		};
		const next = isCreating ? [...templates, entry] : templates.map((t) => (t.name === entry.name ? entry : t));
		saveMutation.mutate({ next, focusName: entry.name });
	};

	const handleDelete = (name: string) => {
		if (isCreating && name === '') {
			setIsCreating(false);
			setSaveErrors([]);
			if (templates[0]) {
				setSelectedName(templates[0].name);
				setDraft({ ...templates[0] });
			} else {
				setSelectedName(null);
				setDraft(null);
			}
			return;
		}
		const next = templates.filter((t) => t.name !== name);
		const remainingFocus = selectedName === name ? (next[0]?.name ?? null) : selectedName;
		saveMutation.mutate({ next, focusName: remainingFocus });
	};

	const handleDiscard = () => {
		setSaveErrors([]);
		if (isCreating) {
			setIsCreating(false);
			if (templates[0]) {
				setSelectedName(templates[0].name);
				setDraft({ ...templates[0] });
			} else {
				setSelectedName(null);
				setDraft(null);
			}
		} else if (savedTemplate) {
			setDraft({ ...savedTemplate });
		}
	};

	if (appQuery.isPending || runtimeQuery.isPending) {
		return <Loader size="sm" />;
	}
	if (appQuery.error || !appQuery.data) {
		return (
			<Alert color="red" title="Couldn't load templates">
				{problemLines(appQuery.error ?? new Error('Unable to load app definition.')).join(' ')}
			</Alert>
		);
	}

	const appName = appQuery.data.definition.name;

	if (recordTypes.length === 0) {
		return (
			<Paper withBorder p="lg" radius="md">
				<Stack gap="xs">
					<Title order={5}>Templates need a data type</Title>
					<Text size="sm" c="dimmed">
						Templates fill in fields from your app's records for emails, Slack messages, and printable documents. Add a
						data type to this app first, then come back here to create templates.
					</Text>
				</Stack>
			</Paper>
		);
	}

	if (templates.length === 0 && !isCreating) {
		return (
			<Paper withBorder p="xl" radius="md">
				<Stack gap="sm" align="flex-start">
					<Title order={5}>No templates yet</Title>
					<Text size="sm" c="dimmed" maw={520}>
						Create reusable templates for branded emails, Slack notifications, and printable documents. Every template
						fills in record fields automatically and respects your app's access and masking rules.
					</Text>
					<Button size="sm" leftSection={<IconPlus size={15} />} onClick={startNew}>
						New template
					</Button>
				</Stack>
			</Paper>
		);
	}

	const kindMeta = draft ? KIND_META[draft.kind] : KIND_META.email;

	return (
		<Group align="flex-start" wrap="nowrap" gap="md">
			{/* Left column: template list */}
			<Stack gap="xs" w={220} style={{ flexShrink: 0 }}>
				<Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={startNew} fullWidth>
					New template
				</Button>
				<Paper withBorder p={4} radius="md">
					<ScrollArea.Autosize mah={540}>
						<Stack gap={2}>
							{isCreating && (
								<NavLink
									active
									label={draft?.label.trim() || 'New template'}
									description="Unsaved draft"
									leftSection={<KindIcon kind={draft?.kind ?? 'email'} />}
									rightSection={
										<Badge size="xs" variant="light" color={KIND_META[draft?.kind ?? 'email'].color}>
											{KIND_META[draft?.kind ?? 'email'].badge}
										</Badge>
									}
								/>
							)}
							{templates.map((t) => {
								const meta = KIND_META[t.kind];
								const rtLabel = runtimeQuery.data?.recordTypes[t.recordType]?.label ?? t.recordType;
								const active = !isCreating && selectedName === t.name;
								return (
									<NavLink
										key={t.name}
										active={active}
										onClick={() => selectExisting(t)}
										label={
											<Text size="sm" fw={active ? 600 : 500} truncate>
												{t.label}
											</Text>
										}
										description={
											<Group gap={6} mt={2} wrap="nowrap">
												<Badge size="xs" variant="light" color={meta.color}>
													{meta.badge}
												</Badge>
												<Text size="xs" c="dimmed" truncate>
													{rtLabel}
												</Text>
											</Group>
										}
										rightSection={
											<Tooltip label="Delete template" openDelay={300}>
												<ActionIcon
													size="xs"
													variant="subtle"
													color="gray"
													aria-label={`Delete ${t.label}`}
													disabled={saveMutation.isPending}
													onClick={(e) => {
														e.stopPropagation();
														handleDelete(t.name);
													}}
												>
													<IconTrash size={13} />
												</ActionIcon>
											</Tooltip>
										}
									/>
								);
							})}
						</Stack>
					</ScrollArea.Autosize>
				</Paper>
			</Stack>

			{/* Right column: form + live preview */}
			{draft && (
				<Stack gap="lg" style={{ flex: 1, minWidth: 0 }}>
					{/* Form */}
					<Stack gap="sm">
						<Group justify="space-between" align="center">
							<Group gap="xs">
								<Title order={5}>{isCreating ? 'New template' : draft.label || 'Edit template'}</Title>
								<Badge
									size="sm"
									variant="light"
									color={kindMeta.color}
									leftSection={<KindIcon kind={draft.kind} size={12} />}
								>
									{kindMeta.badge}
								</Badge>
							</Group>
							{!isCreating && (
								<Button
									size="xs"
									variant="subtle"
									color="red"
									leftSection={<IconTrash size={14} />}
									loading={saveMutation.isPending}
									onClick={() => handleDelete(draft.name)}
								>
									Delete
								</Button>
							)}
						</Group>

						<TextInput
							label="Label"
							placeholder="e.g. Booking confirmation email"
							required
							value={draft.label}
							onChange={(e) => updateDraft({ label: e.currentTarget.value })}
						/>

						<Stack gap={4}>
							<Text size="sm" fw={500}>
								Kind
							</Text>
							<SegmentedControl
								fullWidth
								size="xs"
								value={draft.kind}
								onChange={(v) => updateDraft({ kind: v as MessageTemplateKind })}
								data={[
									{ value: 'email', label: KIND_META.email.control },
									{ value: 'slack', label: KIND_META.slack.control },
									{ value: 'document', label: KIND_META.document.control },
								]}
							/>
						</Stack>

						<Group grow align="flex-start">
							<Select
								label="Data type"
								required
								allowDeselect={false}
								value={draft.recordType}
								onChange={(v) => v && updateDraft({ recordType: v })}
								data={recordTypes.map((rt) => ({ value: rt.name, label: rt.label }))}
							/>
							{draft.kind === 'email' && (
								<Select
									label="Recipient email field"
									placeholder={emailFields.length ? 'Optional default recipient' : 'No email fields on this data type'}
									clearable
									disabled={emailFields.length === 0}
									value={draft.toField ?? null}
									onChange={(v) => updateDraft({ toField: v ?? undefined })}
									data={emailFields.map((f) => ({ value: f.name, label: f.label }))}
								/>
							)}
						</Group>

						<TextInput
							ref={subjectRef}
							label={kindMeta.subjectLabel}
							placeholder={kindMeta.subjectPlaceholder}
							required
							value={draft.subject}
							onFocus={() => {
								activeInputRef.current = 'subject';
							}}
							onChange={(e) => updateDraft({ subject: e.currentTarget.value })}
						/>

						<Stack gap={6}>
							<Textarea
								ref={bodyRef}
								label="Body"
								placeholder={kindMeta.bodyPlaceholder}
								required
								autosize
								minRows={5}
								maxRows={14}
								value={draft.body}
								onFocus={() => {
									activeInputRef.current = 'body';
								}}
								onChange={(e) => updateDraft({ body: e.currentTarget.value })}
								styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 13 } }}
							/>

							{activeRt && activeRt.fields.length > 0 && (
								<Stack gap={4}>
									<Text size="xs" c="dimmed" fw={500}>
										Insert field
									</Text>
									<Group gap={6} wrap="wrap">
										{activeRt.fields.map((field) => {
											const snippet = fieldSnippet(field);
											return (
												<Tooltip key={field.name} label={snippet} openDelay={250}>
													<Button
														size="compact-xs"
														variant="light"
														color="gray"
														onMouseDown={(e) => e.preventDefault()}
														onClick={() => insertFieldToken(field)}
													>
														{field.label}
													</Button>
												</Tooltip>
											);
										})}
									</Group>
								</Stack>
							)}

							<Text size="xs" c="dimmed">
								Supported filters:{' '}
								{SUPPORTED_FILTERS.map((f, i) => (
									<span key={f}>
										{i > 0 ? ', ' : ''}
										<Code fz={11}>{f}</Code>
									</span>
								))}
								.
							</Text>
						</Stack>

						{saveErrors.length > 0 && (
							<Alert color="red" title="Please fix these issues">
								<List size="sm">
									{saveErrors.map((err) => (
										<List.Item key={err}>{err}</List.Item>
									))}
								</List>
							</Alert>
						)}

						<Group justify="flex-end" gap="xs">
							{isDirty && (
								<Button size="xs" variant="default" disabled={saveMutation.isPending} onClick={handleDiscard}>
									{isCreating ? 'Cancel' : 'Discard changes'}
								</Button>
							)}
							<Button size="xs" disabled={!isDirty} loading={saveMutation.isPending} onClick={handleSave}>
								{isCreating ? 'Create template' : 'Save template'}
							</Button>
						</Group>
					</Stack>

					<Divider />

					{/* Live Preview */}
					<Stack gap="sm">
						<Group justify="space-between" align="flex-end" wrap="wrap">
							<Title order={5}>Live preview</Title>
							{!isCreating && sampleRecords.length > 0 && (
								<Group gap="xs" align="flex-end">
									<Select
										size="xs"
										w={240}
										label="Sample record"
										allowDeselect={false}
										value={selectedRecordId}
										onChange={setSelectedRecordId}
										data={sampleRecords.map((row) => ({
											value: row.id,
											label: previewRt ? recordTitle(previewRt, row) || row.id : row.id,
										}))}
									/>
									<Tooltip label="Refresh preview">
										<ActionIcon
											size="md"
											variant="default"
											aria-label="Refresh preview"
											loading={renderQuery.isFetching}
											onClick={() => setPreviewNonce((n) => n + 1)}
										>
											<IconRefresh size={15} />
										</ActionIcon>
									</Tooltip>
								</Group>
							)}
						</Group>

						{isCreating ? (
							<Paper withBorder p="md" radius="md">
								<Text size="sm" c="dimmed">
									Create this template to preview it against a real {activeRt?.label.toLowerCase() ?? 'record'}.
								</Text>
							</Paper>
						) : (
							<>
								{isDirty && (
									<Alert color="blue" variant="light" py="xs">
										<Group justify="space-between" wrap="nowrap">
											<Text size="xs">You have unsaved edits. Preview shows the last saved version.</Text>
											<Button size="compact-xs" variant="light" loading={saveMutation.isPending} onClick={handleSave}>
												Save &amp; preview
											</Button>
										</Group>
									</Alert>
								)}

								{recordsQuery.isPending ? (
									<Loader size="sm" />
								) : sampleRecords.length === 0 ? (
									<Paper withBorder p="md" radius="md">
										<Text size="sm" c="dimmed">
											No {previewRt?.pluralLabel.toLowerCase() ?? 'records'} yet. Add a sample record in your app
											preview to test this template.
										</Text>
									</Paper>
								) : renderQuery.isPending ? (
									<Group gap="xs" py="md">
										<Loader size="xs" />
										<Text size="sm" c="dimmed">
											Rendering preview…
										</Text>
									</Group>
								) : renderQuery.error ? (
									<Alert color="red" title="Couldn't render preview">
										{problemLines(renderQuery.error).join(' ')}
									</Alert>
								) : renderQuery.data ? (
									<Stack gap="sm">
										{renderQuery.data.kind === 'email' && (
											<>
												<Paper withBorder p="xs" radius="md">
													<Text size="xs" c="dimmed">
														Subject
													</Text>
													<Text size="sm" fw={600}>
														{renderQuery.data.subject}
													</Text>
												</Paper>
												<iframe
													title={`Email preview: ${savedTemplate?.label ?? draft.name}`}
													srcDoc={renderQuery.data.html ?? ''}
													sandbox=""
													style={{
														width: '100%',
														height: 340,
														border: '1px solid var(--mantine-color-default-border)',
														borderRadius: 8,
														background: '#f4f4f5',
													}}
												/>
												<Group align="flex-end" gap="xs">
													<TextInput
														size="xs"
														style={{ flex: 1 }}
														label="Send test email to"
														placeholder="you@example.com"
														value={testEmail}
														onChange={(e) => {
															setTestEmail(e.currentTarget.value);
															setSendErrors([]);
														}}
													/>
													<Button
														size="xs"
														variant="light"
														leftSection={<IconSend size={14} />}
														disabled={!selectedRecordId}
														loading={sendTestMutation.isPending}
														onClick={() => sendTestMutation.mutate()}
													>
														Send test email
													</Button>
												</Group>
												{sendErrors.length > 0 && (
													<Alert color="red" title="Couldn't send test email">
														{sendErrors.join(' ')}
													</Alert>
												)}
											</>
										)}

										{renderQuery.data.kind === 'document' && (
											<>
												<Group justify="flex-end">
													<Button
														size="xs"
														variant="default"
														leftSection={<IconPrinter size={14} />}
														disabled={!renderQuery.data.html}
														onClick={() => renderQuery.data.html && printHtmlDocument(renderQuery.data.html)}
													>
														Print / Save PDF
													</Button>
												</Group>
												<iframe
													title={`Document preview: ${savedTemplate?.label ?? draft.name}`}
													srcDoc={renderQuery.data.html ?? ''}
													sandbox=""
													style={{
														width: '100%',
														height: 400,
														border: '1px solid var(--mantine-color-default-border)',
														borderRadius: 8,
														background: '#ffffff',
													}}
												/>
											</>
										)}

										{renderQuery.data.kind === 'slack' && (
											<SlackPreview blocks={renderQuery.data.blocks ?? []} appName={appName} />
										)}
									</Stack>
								) : null}
							</>
						)}
					</Stack>
				</Stack>
			)}
		</Group>
	);
}
