/**
 * Markdown-backed rich text editor: formatting toolbar (heading, bold, italic, code, bullet/numbered list, quote,
 * link), keyboard shortcuts (⌘B, ⌘I, ⌘K), and live Write / Preview switch rendered through `MarkdownContent`.
 */
import {
	IconBlockquote,
	IconBold,
	IconCode,
	IconH2,
	IconItalic,
	IconLink,
	IconList,
	IconListNumbers,
} from '@tabler/icons-react';
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react';
import { cn } from '../cn.ts';
import { MarkdownContent } from './markdown.tsx';
import { Tooltip } from './overlay.tsx';

export interface RichTextEditorProps {
	value: string;
	onChange: (next: string) => void;
	id?: string;
	describedBy?: string;
	invalid?: boolean;
	disabled?: boolean;
	placeholder?: string;
	autoFocus?: boolean;
	rows?: number;
	onBlur?: () => void;
	onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
	className?: string;
}

export function RichTextEditor({
	value,
	onChange,
	id,
	describedBy,
	invalid,
	disabled,
	placeholder = 'Write formatted text…',
	autoFocus,
	rows = 5,
	onBlur,
	onKeyDown,
	className,
}: RichTextEditorProps) {
	const [mode, setMode] = useState<'write' | 'preview'>('write');
	const areaRef = useRef<HTMLTextAreaElement>(null);

	const applyWrap = (before: string, after = before, fallback = 'text') => {
		const el = areaRef.current;
		if (!el || disabled) return;
		const start = el.selectionStart ?? value.length;
		const end = el.selectionEnd ?? value.length;
		const sel = value.slice(start, end) || fallback;
		const next = `${value.slice(0, start)}${before}${sel}${after}${value.slice(end)}`;
		onChange(next);
		requestAnimationFrame(() => {
			el.focus();
			el.setSelectionRange(start + before.length, start + before.length + sel.length);
		});
	};

	const applyLinePrefix = (prefix: string) => {
		const el = areaRef.current;
		if (!el || disabled) return;
		const start = el.selectionStart ?? value.length;
		const end = el.selectionEnd ?? value.length;
		const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
		const block = value.slice(lineStart, end);
		const updated = block
			.split('\n')
			.map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : `${prefix}${l}`))
			.join('\n');
		const next = `${value.slice(0, lineStart)}${updated}${value.slice(end)}`;
		onChange(next);
		requestAnimationFrame(() => {
			el.focus();
			el.setSelectionRange(lineStart, lineStart + updated.length);
		});
	};

	const handleKeys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if ((e.metaKey || e.ctrlKey) && !e.shiftKey) {
			if (e.key.toLowerCase() === 'b') {
				e.preventDefault();
				applyWrap('**', '**', 'bold');
				return;
			}
			if (e.key.toLowerCase() === 'i') {
				e.preventDefault();
				applyWrap('*', '*', 'italic');
				return;
			}
			if (e.key.toLowerCase() === 'k') {
				e.preventDefault();
				applyWrap('[', '](https://)', 'link text');
				return;
			}
		}
		onKeyDown?.(e);
	};

	return (
		<div
			className={cn(
				'overflow-hidden rounded-control border border-input bg-surface transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20',
				invalid && 'border-danger focus-within:border-danger focus-within:ring-danger/20',
				disabled && 'opacity-60',
				className,
			)}
		>
			<div className="flex flex-wrap items-center justify-between gap-1 border-b border-line bg-subtle/70 px-2 py-1">
				<div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="Formatting">
					<ToolBtn label="Heading" disabled={disabled || mode !== 'write'} onClick={() => applyLinePrefix('## ')}>
						<IconH2 className="size-3.5" />
					</ToolBtn>
					<ToolBtn
						label="Bold (⌘B)"
						disabled={disabled || mode !== 'write'}
						onClick={() => applyWrap('**', '**', 'bold')}
					>
						<IconBold className="size-3.5" />
					</ToolBtn>
					<ToolBtn
						label="Italic (⌘I)"
						disabled={disabled || mode !== 'write'}
						onClick={() => applyWrap('*', '*', 'italic')}
					>
						<IconItalic className="size-3.5" />
					</ToolBtn>
					<ToolBtn label="Code" disabled={disabled || mode !== 'write'} onClick={() => applyWrap('`', '`', 'code')}>
						<IconCode className="size-3.5" />
					</ToolBtn>
					<span className="mx-1 h-4 w-px bg-line" aria-hidden />
					<ToolBtn label="Bullet list" disabled={disabled || mode !== 'write'} onClick={() => applyLinePrefix('- ')}>
						<IconList className="size-3.5" />
					</ToolBtn>
					<ToolBtn label="Numbered list" disabled={disabled || mode !== 'write'} onClick={() => applyLinePrefix('1. ')}>
						<IconListNumbers className="size-3.5" />
					</ToolBtn>
					<ToolBtn label="Quote" disabled={disabled || mode !== 'write'} onClick={() => applyLinePrefix('> ')}>
						<IconBlockquote className="size-3.5" />
					</ToolBtn>
					<ToolBtn
						label="Link (⌘K)"
						disabled={disabled || mode !== 'write'}
						onClick={() => applyWrap('[', '](https://)', 'link text')}
					>
						<IconLink className="size-3.5" />
					</ToolBtn>
				</div>
				<div className="inline-flex rounded-control border border-line bg-surface p-0.5 text-xs">
					<button
						type="button"
						onClick={() => setMode('write')}
						aria-pressed={mode === 'write'}
						className={cn(
							'rounded-[calc(var(--ui-radius-control)-3px)] px-2 py-0.5 font-medium transition-colors',
							mode === 'write' ? 'bg-subtle text-fg' : 'text-muted hover:text-fg',
						)}
					>
						Write
					</button>
					<button
						type="button"
						onClick={() => setMode('preview')}
						aria-pressed={mode === 'preview'}
						className={cn(
							'rounded-[calc(var(--ui-radius-control)-3px)] px-2 py-0.5 font-medium transition-colors',
							mode === 'preview' ? 'bg-subtle text-fg' : 'text-muted hover:text-fg',
						)}
					>
						Preview
					</button>
				</div>
			</div>
			{mode === 'write' ? (
				<textarea
					ref={areaRef}
					id={id}
					rows={rows}
					// biome-ignore lint/a11y/noAutofocus: requested by inline/cell editor
					autoFocus={autoFocus}
					disabled={disabled}
					aria-invalid={invalid || undefined}
					aria-describedby={describedBy}
					placeholder={placeholder}
					value={value}
					onChange={(e) => onChange(e.target.value)}
					onKeyDown={handleKeys}
					onBlur={onBlur}
					className="block max-h-96 min-h-24 w-full resize-y bg-transparent px-3 py-2 text-sm leading-relaxed text-fg outline-none placeholder:text-faint [field-sizing:content]"
				/>
			) : (
				<div className="min-h-24 px-3 py-2.5">
					{value.trim() ? (
						<MarkdownContent text={value} size="sm" />
					) : (
						<p className="text-sm text-faint">Nothing to preview yet.</p>
					)}
				</div>
			)}
		</div>
	);
}

function ToolBtn({
	label,
	disabled,
	onClick,
	children,
}: {
	label: string;
	disabled?: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<Tooltip label={label}>
			<button
				type="button"
				disabled={disabled}
				aria-label={label}
				onMouseDown={(e) => e.preventDefault()}
				onClick={onClick}
				className="inline-flex size-6 items-center justify-center rounded-[calc(var(--ui-radius-control)-2px)] text-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-40"
			>
				{children}
			</button>
		</Tooltip>
	);
}
