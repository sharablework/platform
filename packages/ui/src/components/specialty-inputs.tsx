/** Specialty form controls: free-form TagInput and HTML5 canvas SignaturePad (waivers, inspections, approvals). */
import { IconEraser, IconX } from '@tabler/icons-react';
import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';
import { cn } from '../cn.ts';
import { Button } from './button.tsx';
import { Chip } from './display.tsx';
import { inputClass } from './inputs.tsx';

/** Free-form tag/chip input: press Enter or comma to add, Backspace to remove the last tag. */
export function TagInput({
	value,
	onChange,
	placeholder = 'Add tag…',
	maxTags,
	disabled,
	invalid,
	id,
	className,
}: {
	value: string[];
	onChange: (tags: string[]) => void;
	placeholder?: string;
	maxTags?: number;
	disabled?: boolean;
	invalid?: boolean;
	id?: string;
	className?: string;
}) {
	const [draft, setDraft] = useState('');
	const addTag = (raw: string) => {
		const clean = raw.trim();
		if (!clean) return;
		if (value.some((t) => t.toLowerCase() === clean.toLowerCase())) {
			setDraft('');
			return;
		}
		if (maxTags !== undefined && value.length >= maxTags) return;
		onChange([...value, clean]);
		setDraft('');
	};

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === 'Enter' || e.key === ',') {
			e.preventDefault();
			addTag(draft);
		} else if (e.key === 'Backspace' && !draft && value.length > 0) {
			onChange(value.slice(0, -1));
		}
	};

	return (
		<div
			className={cn(
				inputClass,
				'flex min-h-control flex-wrap items-center gap-1.5 py-1.5',
				invalid && 'border-danger',
				disabled && 'opacity-60',
				className,
			)}
		>
			{value.map((tag) => (
				<Chip key={tag} className="pr-1">
					<span>{tag}</span>
					{!disabled && (
						<button
							type="button"
							aria-label={`Remove ${tag}`}
							onClick={() => onChange(value.filter((t) => t !== tag))}
							className="ml-0.5 rounded p-0.5 text-muted hover:text-fg"
						>
							<IconX className="size-3" />
						</button>
					)}
				</Chip>
			))}
			<input
				id={id}
				type="text"
				disabled={disabled || (maxTags !== undefined && value.length >= maxTags)}
				value={draft}
				placeholder={value.length === 0 ? placeholder : ''}
				onChange={(e) => setDraft(e.target.value)}
				onKeyDown={onKeyDown}
				onBlur={() => draft.trim() && addTag(draft)}
				className="min-w-20 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-faint"
			/>
		</div>
	);
}

/** Pointer & touch signature capture pad; emits a PNG data URL (or null when cleared). */
export function SignaturePad({
	onChange,
	height = 140,
	disabled,
	label = 'Signature',
	className,
}: {
	onChange: (pngDataUrl: string | null) => void;
	height?: number;
	disabled?: boolean;
	label?: string;
	className?: string;
}) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const drawing = useRef(false);
	const [hasInk, setHasInk] = useState(false);

	const pointOf = (e: PointerEvent<HTMLCanvasElement>) => {
		const canvas = canvasRef.current;
		if (!canvas) return { x: 0, y: 0 };
		const rect = canvas.getBoundingClientRect();
		const scaleX = canvas.width / Math.max(1, rect.width);
		const scaleY = canvas.height / Math.max(1, rect.height);
		return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
	};

	const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
		if (disabled) return;
		const canvas = canvasRef.current;
		const ctx = canvas?.getContext('2d');
		if (!canvas || !ctx) return;
		canvas.setPointerCapture(e.pointerId);
		drawing.current = true;
		const { x, y } = pointOf(e);
		ctx.strokeStyle = getComputedStyle(canvas).color || 'currentColor';
		ctx.lineWidth = 2.25;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		ctx.beginPath();
		ctx.moveTo(x, y);
		setHasInk(true);
	};

	const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
		if (!drawing.current || disabled) return;
		const ctx = canvasRef.current?.getContext('2d');
		if (!ctx) return;
		const { x, y } = pointOf(e);
		ctx.lineTo(x, y);
		ctx.stroke();
	};

	const finishStroke = () => {
		if (!drawing.current) return;
		drawing.current = false;
		const canvas = canvasRef.current;
		if (canvas) onChange(canvas.toDataURL('image/png'));
	};

	const clear = () => {
		const canvas = canvasRef.current;
		const ctx = canvas?.getContext('2d');
		if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
		setHasInk(false);
		onChange(null);
	};

	return (
		<div className={cn('flex flex-col gap-1.5', className)}>
			<div className="relative overflow-hidden rounded-control border border-input bg-surface">
				<canvas
					ref={canvasRef}
					width={600}
					height={height * 2}
					aria-label={label}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={finishStroke}
					onPointerCancel={finishStroke}
					className={cn(
						'block w-full touch-none text-fg',
						disabled ? 'cursor-not-allowed opacity-60' : 'cursor-crosshair',
					)}
					style={{ height }}
				/>
				{!hasInk && (
					<span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-faint">
						Sign here
					</span>
				)}
				{hasInk && !disabled && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={clear}
						className="absolute top-1.5 right-1.5 h-7 px-2 text-xs"
					>
						<IconEraser className="size-3.5" />
						Clear
					</Button>
				)}
			</div>
		</div>
	);
}
