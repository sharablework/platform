/**
 * Structured JSON editor and collapsible key-value tree viewer (`json` fields, webhook/config payloads).
 */
import { IconBraces, IconCheck, IconChevronRight, IconCopy, IconWand } from '@tabler/icons-react';
import { type KeyboardEvent, useEffect, useState } from 'react';
import { cn } from '../cn.ts';
import { Tooltip } from './overlay.tsx';

function stringifyPretty(v: unknown): string {
	if (v === null || v === undefined) return '';
	if (typeof v === 'string') return v;
	try {
		return JSON.stringify(v, null, 2);
	} catch {
		return String(v);
	}
}

/** Short one-line summary for compact table/card cells: `{3 keys}`, `[4 items]`, or scalar preview. */
export function jsonSummary(value: unknown): string {
	if (value === null || value === undefined) return '';
	if (Array.isArray(value)) return `[${value.length} ${value.length === 1 ? 'item' : 'items'}]`;
	if (typeof value === 'object') {
		const n = Object.keys(value as Record<string, unknown>).length;
		return `{${n} ${n === 1 ? 'key' : 'keys'}}`;
	}
	return String(value);
}

export function JsonViewer({ value, className }: { value: unknown; className?: string }) {
	const [copied, setCopied] = useState(false);
	const copy = () => {
		void navigator.clipboard?.writeText(stringifyPretty(value)).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		});
	};
	return (
		<div className={cn('relative rounded-control border border-line bg-subtle/40 p-2.5 font-mono text-xs', className)}>
			<Tooltip label={copied ? 'Copied' : 'Copy JSON'}>
				<button
					type="button"
					onClick={(e) => {
						e.stopPropagation();
						copy();
					}}
					aria-label="Copy JSON"
					className="absolute top-2 right-2 inline-flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
				>
					{copied ? <IconCheck className="size-3.5 text-success" /> : <IconCopy className="size-3.5" />}
				</button>
			</Tooltip>
			<div className="pr-7">
				<JsonNode value={value} depth={0} />
			</div>
		</div>
	);
}

function JsonNode({ name, value, depth }: { name?: string; value: unknown; depth: number }) {
	const isArr = Array.isArray(value);
	const isObj = value !== null && typeof value === 'object' && !isArr;
	const [open, setOpen] = useState(depth < 2);

	if (isArr || isObj) {
		const entries = isArr
			? (value as unknown[]).map((v, i) => [String(i), v] as const)
			: Object.entries(value as Record<string, unknown>);
		const empty = entries.length === 0;
		const badge = isArr ? `[${entries.length}]` : `{${entries.length}}`;
		return (
			<div className="leading-5">
				<button
					type="button"
					disabled={empty}
					onClick={(e) => {
						e.stopPropagation();
						setOpen((o) => !o);
					}}
					className="inline-flex items-center gap-1 rounded px-0.5 text-left hover:bg-hover disabled:cursor-default disabled:hover:bg-transparent"
				>
					{!empty && (
						<IconChevronRight className={cn('size-3 shrink-0 text-muted transition-transform', open && 'rotate-90')} />
					)}
					{name !== undefined && <span className="font-medium text-fg">{name}:</span>}
					<span className="text-muted">{empty ? (isArr ? '[]' : '{}') : badge}</span>
				</button>
				{open && !empty && (
					<div className="ml-3.5 border-l border-line pl-2.5">
						{entries.map(([k, v]) => (
							<JsonNode key={k} name={k} value={v} depth={depth + 1} />
						))}
					</div>
				)}
			</div>
		);
	}

	const rendered =
		value === null ? (
			<span className="text-muted italic">null</span>
		) : typeof value === 'boolean' ? (
			<span className="font-medium text-accent">{String(value)}</span>
		) : typeof value === 'number' ? (
			<span className="tabular text-fg">{value}</span>
		) : (
			<span className="break-all text-fg">"{String(value)}"</span>
		);

	return (
		<div className="flex items-baseline gap-1.5 leading-5">
			{name !== undefined && <span className="shrink-0 font-medium text-muted">{name}:</span>}
			{rendered}
		</div>
	);
}

export interface JsonEditorProps {
	value: unknown;
	onChange: (next: unknown) => void;
	id?: string;
	describedBy?: string;
	invalid?: boolean;
	disabled?: boolean;
	autoFocus?: boolean;
	onBlur?: () => void;
	onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
	className?: string;
}

export function JsonEditor({
	value,
	onChange,
	id,
	describedBy,
	invalid,
	disabled,
	autoFocus,
	onBlur,
	onKeyDown,
	className,
}: JsonEditorProps) {
	const [text, setText] = useState(() => stringifyPretty(value));
	const [parseError, setParseError] = useState<string>();
	const [tab, setTab] = useState<'raw' | 'tree'>('raw');
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		// Keep text synced if parent value changes externally while text currently parses cleanly to something else.
		try {
			const current = text.trim() ? JSON.parse(text) : null;
			if (JSON.stringify(current) !== JSON.stringify(value ?? null)) {
				setText(stringifyPretty(value));
				setParseError(undefined);
			}
		} catch {
			// User is mid-edit with invalid syntax; do not clobber their typing.
		}
	}, [value]);

	const updateText = (raw: string) => {
		setText(raw);
		const trimmed = raw.trim();
		if (!trimmed) {
			setParseError(undefined);
			onChange(null);
			return;
		}
		try {
			const parsed = JSON.parse(trimmed);
			setParseError(undefined);
			onChange(parsed);
		} catch (e) {
			setParseError(e instanceof Error ? e.message : 'Invalid JSON');
		}
	};

	const formatJson = () => {
		const trimmed = text.trim();
		if (!trimmed) return;
		try {
			const parsed = JSON.parse(trimmed);
			setText(JSON.stringify(parsed, null, 2));
			setParseError(undefined);
			onChange(parsed);
		} catch (e) {
			setParseError(e instanceof Error ? e.message : 'Invalid JSON');
		}
	};

	const copy = () => {
		void navigator.clipboard?.writeText(text).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		});
	};

	const hasError = Boolean(invalid || parseError);

	return (
		<div className={cn('flex flex-col gap-1', className)}>
			<div
				className={cn(
					'overflow-hidden rounded-control border border-input bg-surface transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20',
					hasError && 'border-danger focus-within:border-danger focus-within:ring-danger/20',
					disabled && 'opacity-60',
				)}
			>
				<div className="flex items-center justify-between gap-2 border-b border-line bg-subtle/70 px-2 py-1">
					<span className="inline-flex items-center gap-1 text-xs font-medium text-muted">
						<IconBraces className="size-3.5" />
						JSON
					</span>
					<div className="flex items-center gap-1">
						<Tooltip label="Format JSON">
							<button
								type="button"
								disabled={disabled || !text.trim()}
								onClick={formatJson}
								className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-xs text-muted hover:bg-hover hover:text-fg disabled:opacity-40"
							>
								<IconWand className="size-3.5" />
								Format
							</button>
						</Tooltip>
						<Tooltip label={copied ? 'Copied' : 'Copy'}>
							<button
								type="button"
								disabled={!text.trim()}
								onClick={copy}
								aria-label="Copy JSON"
								className="inline-flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg disabled:opacity-40"
							>
								{copied ? <IconCheck className="size-3.5 text-success" /> : <IconCopy className="size-3.5" />}
							</button>
						</Tooltip>
						<div className="inline-flex rounded-control border border-line bg-surface p-0.5 text-xs">
							<button
								type="button"
								onClick={() => setTab('raw')}
								aria-pressed={tab === 'raw'}
								className={cn(
									'rounded-[calc(var(--ui-radius-control)-3px)] px-2 py-0.5 font-medium',
									tab === 'raw' ? 'bg-subtle text-fg' : 'text-muted hover:text-fg',
								)}
							>
								Raw
							</button>
							<button
								type="button"
								disabled={Boolean(parseError)}
								onClick={() => setTab('tree')}
								aria-pressed={tab === 'tree'}
								className={cn(
									'rounded-[calc(var(--ui-radius-control)-3px)] px-2 py-0.5 font-medium disabled:opacity-40',
									tab === 'tree' ? 'bg-subtle text-fg' : 'text-muted hover:text-fg',
								)}
							>
								Tree
							</button>
						</div>
					</div>
				</div>
				{tab === 'raw' ? (
					<textarea
						id={id}
						rows={5}
						// biome-ignore lint/a11y/noAutofocus: requested by inline editor
						autoFocus={autoFocus}
						disabled={disabled}
						spellCheck={false}
						aria-invalid={hasError || undefined}
						aria-describedby={describedBy}
						placeholder={'{\n  "key": "value"\n}'}
						value={text}
						onChange={(e) => updateText(e.target.value)}
						onKeyDown={onKeyDown}
						onBlur={onBlur}
						className="block max-h-80 min-h-24 w-full resize-y bg-transparent px-3 py-2 font-mono text-xs leading-relaxed text-fg outline-none placeholder:text-faint"
					/>
				) : (
					<div className="max-h-80 overflow-y-auto p-2.5 font-mono text-xs">
						{value !== null && value !== undefined ? (
							<JsonNode value={value} depth={0} />
						) : (
							<span className="text-faint">Empty</span>
						)}
					</div>
				)}
			</div>
			{parseError && <p className="text-xs font-medium text-danger-text">{parseError}</p>}
		</div>
	);
}
