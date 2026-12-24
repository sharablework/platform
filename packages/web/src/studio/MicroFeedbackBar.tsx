/**
 * Optional, zero-PII 1-click micro-feedback control for Build with AI turns (ADR 0002, TELEMETRY.md).
 *
 * Sends ONLY a strict `TelemetryFeedbackTag` enum (`helpful`, `too_slow`, `wrong_layout`, `ai_missed_intent`,
 * `data_connection_failed`, `hit_limit`) to `POST /api/admin/v1/w/:ws/telemetry/feedback` — zero free text,
 * zero prompt/transcript context, zero PII.
 */
import { ActionIcon, Button, Group, Text, Tooltip } from '@mantine/core';
import type { TelemetryFeedbackTag } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { IconThumbDown, IconThumbUp } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

const ISSUE_TAGS: { tag: TelemetryFeedbackTag; label: string }[] = [
	{ tag: 'ai_missed_intent', label: 'Missed what I asked' },
	{ tag: 'wrong_layout', label: 'Wrong layout' },
	{ tag: 'too_slow', label: 'Too slow' },
	{ tag: 'data_connection_failed', label: 'Connection issue' },
	{ tag: 'hit_limit', label: 'Hit a limit' },
];

export function MicroFeedbackBar({
	ws,
	turnKey,
	onShareSession,
}: {
	ws: string;
	turnKey: string;
	onShareSession?: (initialTag?: TelemetryFeedbackTag) => void;
}) {
	const [state, setState] = useState<'idle' | 'picking' | 'sent'>('idle');
	const [lastTag, setLastTag] = useState<TelemetryFeedbackTag | undefined>(undefined);
	const [submitting, setSubmitting] = useState(false);

	useEffect(() => {
		setState('idle');
		setLastTag(undefined);
		setSubmitting(false);
	}, [turnKey]);

	async function sendTag(tag: TelemetryFeedbackTag) {
		if (submitting) return;
		setSubmitting(true);
		try {
			await api.post(`/api/admin/v1/w/${ws}/telemetry/feedback`, { tag });
			setLastTag(tag);
			setState('sent');
		} catch {
			// Feedback is best-effort and must never interrupt the maker.
			setState('idle');
		} finally {
			setSubmitting(false);
		}
	}

	if (state === 'sent') {
		return (
			<Group gap={8} mt={2} align="center">
				<Text size="xs" c="dimmed">
					Thanks — recorded as an anonymous signal.
				</Text>
				{onShareSession && lastTag && lastTag !== 'helpful' && (
					<Button size="compact-xs" variant="subtle" px={4} onClick={() => onShareSession(lastTag)}>
						Share session details…
					</Button>
				)}
			</Group>
		);
	}

	if (state === 'picking') {
		return (
			<Group gap={6} wrap="wrap" mt={4}>
				<Text size="xs" c="dimmed">
					What got in the way?
				</Text>
				{ISSUE_TAGS.map((item) => (
					<Button
						key={item.tag}
						size="compact-xs"
						variant="default"
						disabled={submitting}
						onClick={() => void sendTag(item.tag)}
					>
						{item.label}
					</Button>
				))}
				{onShareSession && (
					<Button size="compact-xs" variant="subtle" onClick={() => onShareSession()}>
						Share session…
					</Button>
				)}
				<Button size="compact-xs" variant="subtle" color="gray" onClick={() => setState('idle')}>
					Cancel
				</Button>
			</Group>
		);
	}

	return (
		<Group gap={4} mt={2}>
			<Tooltip label="Helpful (anonymous signal)" withArrow>
				<ActionIcon
					size="xs"
					variant="subtle"
					color="gray"
					aria-label="Mark helpful"
					disabled={submitting}
					onClick={() => void sendTag('helpful')}
				>
					<IconThumbUp size={13} />
				</ActionIcon>
			</Tooltip>
			<Tooltip label="Something got in the way (anonymous tag)" withArrow>
				<ActionIcon
					size="xs"
					variant="subtle"
					color="gray"
					aria-label="Report friction"
					disabled={submitting}
					onClick={() => setState('picking')}
				>
					<IconThumbDown size={13} />
				</ActionIcon>
			</Tooltip>
		</Group>
	);
}
