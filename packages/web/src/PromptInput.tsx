/**
 * The prompt box (§10.9), the same wherever a person talks to Sharable: the landing page, the workspace home and the
 * build page. A borderless text area in a rounded card, with whatever sits at its bottom left (a paperclip, a hint)
 * and the round up arrow at its bottom right. Enter sends; Shift+Enter starts a new line.
 *
 * A `suggestion` is the answer the assistant expects: it shows faintly in the empty box and Tab takes it. `tabFill` is
 * what Tab puts in an empty box when the faint text is something else (the landing page's typed-out ideas).
 */
import { ActionIcon, Group, Loader, Text, Textarea, Tooltip } from '@mantine/core';
import { IconArrowUp } from '@tabler/icons-react';
import type { ReactNode, Ref } from 'react';

export function PromptInput({
	value,
	onChange,
	onSubmit,
	label,
	placeholder,
	suggestion,
	tabFill,
	fontSize,
	hint,
	left,
	size = 'md',
	minRows = 2,
	autoFocus,
	disabled,
	canSubmit = Boolean(value.trim()),
	submitLabel = 'Send',
	busy,
	onStop,
	textareaRef,
	maw,
}: {
	value: string;
	onChange: (value: string) => void;
	onSubmit: () => void;
	/** What the box is for, for screen readers. */
	label: string;
	placeholder: string;
	suggestion?: string;
	tabFill?: string;
	/** The text's size in px, when neither `md` nor `lg` is right. */
	fontSize?: number;
	hint?: ReactNode;
	/** At the bottom left, before the hint: e.g. the paperclip. */
	left?: ReactNode;
	size?: 'md' | 'lg';
	minRows?: number;
	autoFocus?: boolean;
	disabled?: boolean;
	canSubmit?: boolean;
	submitLabel?: string;
	busy?: boolean;
	onStop?: () => void;
	textareaRef?: Ref<HTMLTextAreaElement>;
	maw?: number;
}) {
	const offer = suggestion && !value ? suggestion : undefined;
	const fill = !value ? (offer ?? tabFill) : undefined;
	return (
		<form
			className="sharable-prompt"
			style={{ width: '100%', maxWidth: maw, padding: size === 'lg' ? '14px 14px 12px 20px' : '10px 10px 10px 16px' }}
			onSubmit={(e) => {
				e.preventDefault();
				if (canSubmit && !busy) onSubmit();
			}}
		>
			<Textarea
				ref={textareaRef}
				aria-label={label}
				aria-description={offer ? `Suggested reply: ${offer}. Press Tab to use it.` : undefined}
				placeholder={offer ?? placeholder}
				variant="unstyled"
				size={size}
				styles={fontSize ? { input: { fontSize } } : undefined}
				autosize
				minRows={minRows}
				maxRows={8}
				autoFocus={autoFocus}
				disabled={disabled}
				value={value}
				onChange={(e) => onChange(e.currentTarget.value)}
				onKeyDown={(e) => {
					if (e.key === 'Tab' && !e.shiftKey && fill) {
						e.preventDefault();
						onChange(fill);
					} else if (e.key === 'Enter' && !e.shiftKey) {
						e.preventDefault();
						if (canSubmit && !busy) onSubmit();
					}
				}}
			/>
			<Group justify="space-between" wrap="nowrap" gap="xs">
				<Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
					{left}
					{offer ? (
						<Text size="xs" c="dimmed" truncate>
							Press <kbd className="sharable-kbd">Tab</kbd> to use this reply, or type your own.
						</Text>
					) : (
						hint && (
							<Text size="xs" c="dimmed" truncate>
								{hint}
							</Text>
						)
					)}
				</Group>
				{busy ? (
					<Tooltip label="Stop">
						<ActionIcon size={size === 'lg' ? 40 : 34} radius="xl" variant="default" onClick={onStop} aria-label="Stop">
							<Loader size={14} />
						</ActionIcon>
					</Tooltip>
				) : (
					<ActionIcon
						type="submit"
						size={size === 'lg' ? 40 : 34}
						radius="xl"
						disabled={!canSubmit || disabled}
						aria-label={submitLabel}
					>
						<IconArrowUp size={size === 'lg' ? 20 : 18} />
					</ActionIcon>
				)}
			</Group>
		</form>
	);
}
