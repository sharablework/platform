/**
 * Explicit opt-in session feedback modal for Sharable Studio.
 * Captures user note, category tags, optional screenshot (paste or upload), and opt-in snapshots
 * of the Build conversation, app structure (no record rows), and recent browser errors.
 */
import {
	Alert,
	Badge,
	Button,
	Checkbox,
	Chip,
	CopyButton,
	FileButton,
	Group,
	Image,
	Modal,
	Paper,
	Stack,
	Text,
	Textarea,
} from '@mantine/core';
import { api } from '@sharablework/renderer';
import { IconCheck, IconCopy, IconPhoto, IconSend, IconX } from '@tabler/icons-react';
import { type ClipboardEvent, useEffect, useState } from 'react';
import { collectDiagnostics, recentConsoleErrors } from './diagnostics.ts';

const TAG_OPTIONS = [
	{ value: 'wrong_layout', label: 'Wrong layout / UI' },
	{ value: 'ai_missed_intent', label: 'AI missed intent' },
	{ value: 'bug_or_crash', label: 'Bug / crash' },
	{ value: 'too_slow', label: 'Too slow' },
	{ value: 'suggestion', label: 'Suggestion' },
] as const;

const MICRO_TO_SESSION_TAG: Record<string, string> = {
	wrong_layout: 'wrong_layout',
	ai_missed_intent: 'ai_missed_intent',
	too_slow: 'too_slow',
	data_connection_failed: 'bug_or_crash',
	hit_limit: 'bug_or_crash',
};

const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

function readFileAsDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? ''));
		reader.onerror = () => reject(new Error('Could not read the image file.'));
		reader.readAsDataURL(file);
	});
}

export function SessionFeedbackModal({
	opened,
	onClose,
	ws,
	appSlug,
	conversationId,
	activeScreen,
	previewEl,
	initialTag,
}: {
	opened: boolean;
	onClose: () => void;
	ws: string;
	appSlug?: string;
	conversationId?: string;
	activeScreen?: Record<string, unknown>;
	previewEl?: HTMLElement | null;
	initialTag?: string;
}) {
	const [tags, setTags] = useState<string[]>([]);
	const [note, setNote] = useState('');
	const [includeTranscript, setIncludeTranscript] = useState(true);
	const [includeAppSnapshot, setIncludeAppSnapshot] = useState(true);
	const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
	const [screenshot, setScreenshot] = useState<{ dataUrl: string; name: string } | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [submittedId, setSubmittedId] = useState<string | null>(null);

	const errorCount = opened ? recentConsoleErrors().length : 0;

	useEffect(() => {
		if (!opened) return;
		const mapped = initialTag ? MICRO_TO_SESSION_TAG[initialTag] : undefined;
		setTags(mapped ? [mapped] : []);
		setNote('');
		setIncludeTranscript(Boolean(conversationId));
		setIncludeAppSnapshot(Boolean(appSlug));
		setIncludeDiagnostics(true);
		setScreenshot(null);
		setError(null);
		setSubmittedId(null);
	}, [opened, initialTag, conversationId, appSlug]);

	async function attachImage(file: File | null) {
		if (!file) return;
		if (!file.type.startsWith('image/')) {
			setError('Please attach a PNG, JPEG, GIF or WebP image.');
			return;
		}
		if (file.size > MAX_SCREENSHOT_BYTES) {
			setError('Screenshots can be up to 5 MB.');
			return;
		}
		try {
			const dataUrl = await readFileAsDataUrl(file);
			setScreenshot({ dataUrl, name: file.name || 'screenshot.png' });
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Could not attach image.');
		}
	}

	function handlePaste(event: ClipboardEvent) {
		const items = event.clipboardData?.items;
		if (!items) return;
		for (const item of items) {
			if (item.type.startsWith('image/')) {
				const file = item.getAsFile();
				if (file) {
					event.preventDefault();
					void attachImage(file);
					return;
				}
			}
		}
	}

	async function submit() {
		if (submitting) return;
		if (!note.trim() && tags.length === 0) {
			setError('Add a short note or pick at least one category.');
			return;
		}
		setSubmitting(true);
		setError(null);
		try {
			const diagnostics = includeDiagnostics ? collectDiagnostics({ activeScreen, previewEl }) : undefined;
			const created = await api.post<{ id: string }>(`/api/admin/v1/w/${ws}/feedback`, {
				appSlug,
				conversationId,
				tags,
				note: note.trim(),
				includeTranscript: Boolean(conversationId) && includeTranscript,
				includeAppSnapshot: Boolean(appSlug) && includeAppSnapshot,
				diagnostics,
				...(screenshot ? { screenshotBase64: screenshot.dataUrl, screenshotName: screenshot.name } : {}),
			});
			setSubmittedId(created.id);
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Could not send feedback. Please try again.');
		} finally {
			setSubmitting(false);
		}
	}

	return (
		<Modal opened={opened} onClose={onClose} title="Share session feedback" size="md" centered>
			{submittedId ? (
				<Stack gap="md">
					<Alert color="teal" variant="light" title="Feedback submitted">
						<Text size="sm">Your session snapshot was saved for review. Reference ID:</Text>
					</Alert>
					<Paper withBorder p="sm" radius="md">
						<Group justify="space-between" align="center">
							<Text ff="monospace" fw={600} size="sm">
								{submittedId}
							</Text>
							<CopyButton value={submittedId}>
								{({ copied, copy }) => (
									<Button
										size="xs"
										variant={copied ? 'light' : 'default'}
										color={copied ? 'teal' : 'gray'}
										leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
										onClick={copy}
									>
										{copied ? 'Copied' : 'Copy ID'}
									</Button>
								)}
							</CopyButton>
						</Group>
					</Paper>
					<Group justify="flex-end">
						<Button size="sm" onClick={onClose}>
							Done
						</Button>
					</Group>
				</Stack>
			) : (
				<Stack gap="md" onPaste={handlePaste}>
					<Text size="xs" c="dimmed">
						Send this session to the Sharable team to help diagnose bugs, layout issues, or AI mistakes. Live record
						rows are never included.
					</Text>

					<Stack gap={6}>
						<Text size="xs" fw={600}>
							Category
						</Text>
						<Chip.Group multiple value={tags} onChange={setTags}>
							<Group gap={6} wrap="wrap">
								{TAG_OPTIONS.map((t) => (
									<Chip key={t.value} value={t.value} size="xs" variant="light">
										{t.label}
									</Chip>
								))}
							</Group>
						</Chip.Group>
					</Stack>

					<Textarea
						label="What happened?"
						description="Tip: you can paste a screenshot (⌘V) directly into this dialog."
						placeholder="What went wrong, or what did you expect to see?"
						minRows={3}
						autosize
						maxRows={7}
						value={note}
						onChange={(e) => setNote(e.currentTarget.value)}
					/>

					<Stack gap={6}>
						<Group justify="space-between" align="center">
							<Text size="xs" fw={600}>
								Screenshot (optional)
							</Text>
							<FileButton onChange={(f) => void attachImage(f)} accept="image/png,image/jpeg,image/webp,image/gif">
								{(props) => (
									<Button {...props} size="compact-xs" variant="default" leftSection={<IconPhoto size={13} />}>
										{screenshot ? 'Replace image' : 'Attach image'}
									</Button>
								)}
							</FileButton>
						</Group>
						{screenshot && (
							<Paper withBorder p="xs" radius="sm">
								<Group justify="space-between" align="center" mb={6}>
									<Text size="xs" c="dimmed" truncate>
										{screenshot.name}
									</Text>
									<Button
										size="compact-xs"
										variant="subtle"
										color="gray"
										leftSection={<IconX size={12} />}
										onClick={() => setScreenshot(null)}
									>
										Remove
									</Button>
								</Group>
								<Image src={screenshot.dataUrl} alt="Attached screenshot" mah={160} fit="contain" radius="xs" />
							</Paper>
						)}
					</Stack>

					<Stack gap={8}>
						<Text size="xs" fw={600}>
							Include with this report
						</Text>
						<Checkbox
							size="xs"
							label="Build conversation & tool calls"
							disabled={!conversationId}
							checked={Boolean(conversationId) && includeTranscript}
							onChange={(e) => setIncludeTranscript(e.currentTarget.checked)}
						/>
						<Checkbox
							size="xs"
							label="App structure (tables, views, pages, theme — no record rows)"
							disabled={!appSlug}
							checked={Boolean(appSlug) && includeAppSnapshot}
							onChange={(e) => setIncludeAppSnapshot(e.currentTarget.checked)}
						/>
						<Checkbox
							size="xs"
							label={
								<Group gap={6} display="inline-flex">
									<span>Browser URL, viewport & recent errors</span>
									{errorCount > 0 && (
										<Badge size="xs" color="red" variant="light">
											{errorCount} {errorCount === 1 ? 'error' : 'errors'}
										</Badge>
									)}
								</Group>
							}
							checked={includeDiagnostics}
							onChange={(e) => setIncludeDiagnostics(e.currentTarget.checked)}
						/>
					</Stack>

					{error && (
						<Alert color="red" variant="light" p="xs">
							<Text size="xs">{error}</Text>
						</Alert>
					)}

					<Group justify="flex-end" gap="xs">
						<Button size="sm" variant="subtle" color="gray" onClick={onClose} disabled={submitting}>
							Cancel
						</Button>
						<Button size="sm" leftSection={<IconSend size={14} />} loading={submitting} onClick={() => void submit()}>
							Send feedback
						</Button>
					</Group>
				</Stack>
			)}
		</Modal>
	);
}
