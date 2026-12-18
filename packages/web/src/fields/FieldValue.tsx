/** Render a value through the display intermediate form (§7.4): metadata decides, this only draws. */
import { Anchor, Avatar, Badge, Group, Progress, Text, Tooltip, useComputedColorScheme } from '@mantine/core';
import { type DisplaySegment, formatValue, type ResolvedField } from '@sharablework/metadata';
import { recordTypeForTable } from '@sharablework/renderer';
import { segmentColor, useRendered } from '@sharablework/runtime';
import { chipColors } from '@sharablework/ui/theme';
import { IconLock } from '@tabler/icons-react';
import { Link } from 'react-router';
import { useRuntimeEnv } from './RuntimeContext.tsx';

/** A badge in the same colours as the app's chips (the brand's status colours), in the Studio's light or dark. */
function BrandBadge({ field, seg, outline }: { field: ResolvedField; seg: DisplaySegment; outline?: boolean }) {
	const c = chipColors(segmentColor(field, seg), useComputedColorScheme('light'));
	return (
		<Badge
			variant={outline ? 'outline' : 'light'}
			size="sm"
			radius={outline ? 'sm' : undefined}
			style={outline ? { borderColor: c.border, color: c.fg } : { background: c.bg, color: c.fg }}
		>
			{seg.text}
		</Badge>
	);
}

export function FieldValue({
	field,
	value,
	compact,
	record,
}: {
	field: ResolvedField;
	value: unknown;
	compact?: boolean;
	/** The whole record, for a render function (§9.4). */
	record?: Record<string, unknown>;
}) {
	const env = useRuntimeEnv();
	// A render function draws it when the field has one; the usual display shows until it answers.
	const script = field.renderer ? env.runtime.renderers?.[field.renderer] : undefined;
	const custom = useRendered(script, {
		value,
		record,
		field: { name: field.name, label: field.label, type: field.type },
		timeZone: env.runtime.timeZone,
	});
	const d =
		custom && !field.mask
			? custom
			: formatValue(field, value, {
					timeZone: env.runtime.timeZone,
					memberName: (id) => env.runtime.members.find((m) => m.id === id)?.displayName,
					referenceHref: (target, id) => {
						const rt = recordTypeForTable(env.runtime, target);
						return rt ? env.recordPath(rt.name, id) : undefined;
					},
				});
	if (d.isEmpty)
		return (
			<Text span c="dimmed" size="sm">
				—
			</Text>
		);
	return (
		<Group gap={4} wrap={compact ? 'nowrap' : 'wrap'} style={{ minWidth: 0 }}>
			{d.segments.map((s, i) => (
				<Segment key={`${s.text}-${i}`} field={field} seg={s} />
			))}
		</Group>
	);
}

function Segment({ field, seg }: { field: ResolvedField; seg: DisplaySegment }) {
	switch (seg.presentation) {
		case 'badge':
			return <BrandBadge field={field} seg={seg} />;
		case 'chip':
			return <BrandBadge field={field} seg={seg} outline />;
		case 'avatar':
			return (
				<Group gap={6} wrap="nowrap">
					<Avatar size={20} name={seg.text} color="initials" />
					<Text size="sm" truncate>
						{seg.text}
					</Text>
				</Group>
			);
		case 'link':
			if (seg.href?.startsWith('/') && !seg.href.startsWith('//'))
				return (
					<Anchor component={Link} to={seg.href} size="sm" onClick={(e) => e.stopPropagation()}>
						{seg.text}
					</Anchor>
				);
			if (!seg.href || !/^(https?:|mailto:|tel:)/i.test(seg.href)) return <Text size="sm">{seg.text}</Text>;
			return (
				<Anchor href={seg.href} size="sm" target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
					{seg.text}
				</Anchor>
			);
		case 'masked':
			return (
				<Tooltip label="Hidden by your organisation's data rules">
					<Group gap={4}>
						<IconLock size={12} />
						<Text size="sm" c="dimmed">
							{seg.text}
						</Text>
					</Group>
				</Tooltip>
			);
		default:
			if (field.type === 'percent' && seg.value !== undefined)
				return (
					<Group gap={6} wrap="nowrap" w="100%">
						<Progress value={seg.value} w={60} size="sm" />
						<Text size="sm">{seg.text}</Text>
					</Group>
				);
			return (
				<Text size="sm" truncate style={{ whiteSpace: field.type === 'longText' ? 'pre-wrap' : undefined }}>
					{seg.text}
				</Text>
			);
	}
}
