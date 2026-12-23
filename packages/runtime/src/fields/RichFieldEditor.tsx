/**
 * Full-featured field editor for Detail pages, Forms, and Screen Flows (all already lazy-loaded): adds rich
 * `file`, `richText`, and `json` editors on top of `FieldEditor` while keeping `Grid`'s synchronous `FieldEditor`
 * chunk free of rich-editor dynamic import maps (§7.9.8).
 */
import { Field, Skeleton } from '@sharablework/ui';
import { lazy, Suspense } from 'react';
import { FieldEditor, type FieldEditorProps } from './FieldEditor.tsx';

const FileFieldEditor = lazy(() => import('./RichFields.tsx').then((m) => ({ default: m.FileFieldEditor })));
const RichTextFieldEditor = lazy(() => import('./RichFields.tsx').then((m) => ({ default: m.RichTextFieldEditor })));
const JsonFieldEditor = lazy(() => import('./RichFields.tsx').then((m) => ({ default: m.JsonFieldEditor })));

export function RichFieldEditor(props: FieldEditorProps) {
	const f = props.field;
	const isRich =
		!f.editor && !f.unavailable && (f.type === 'file' || f.type === 'json' || (!props.bare && f.type === 'richText'));
	if (!isRich) return <FieldEditor {...props} />;

	const renderInner = (ids: { id?: string; describedBy?: string; invalid: boolean }) => {
		if (f.type === 'file') {
			return (
				<Suspense fallback={<Skeleton className="h-20 w-full" />}>
					<FileFieldEditor
						field={f}
						value={props.value}
						onChange={props.onChange}
						onDone={(how) => props.onDone?.(how)}
						disabled={props.disabled}
						invalid={ids.invalid}
						id={ids.id}
						describedBy={ids.describedBy}
					/>
				</Suspense>
			);
		}
		if (f.type === 'json') {
			return (
				<Suspense fallback={<Skeleton className="h-28 w-full" />}>
					<JsonFieldEditor
						id={ids.id}
						describedBy={ids.describedBy}
						invalid={ids.invalid}
						disabled={props.disabled}
						autoFocus={props.autoFocus ?? props.inline}
						inline={props.inline}
						value={props.value}
						onChange={(v) => props.onChange(v)}
						onDone={(how) => props.onDone?.(how)}
					/>
				</Suspense>
			);
		}
		const text =
			props.value && typeof props.value === 'object'
				? (props.value as { value: string }).value
				: props.value === null || props.value === undefined
					? ''
					: String(props.value);
		return (
			<Suspense fallback={<Skeleton className="h-32 w-full" />}>
				<RichTextFieldEditor
					id={ids.id}
					describedBy={ids.describedBy}
					invalid={ids.invalid}
					disabled={props.disabled}
					autoFocus={props.autoFocus ?? props.inline}
					inline={props.inline}
					value={props.initialText ?? text}
					onChange={(v) => props.onChange(v)}
					onDone={(how) => props.onDone?.(how)}
				/>
			</Suspense>
		);
	};

	if (props.bare || props.inline) {
		return renderInner({ id: undefined, invalid: Boolean(props.error) });
	}
	return (
		<Field
			label={f.label}
			description={f.helpText}
			error={props.error}
			required={props.required}
			className={props.className}
		>
			{(ids) => renderInner(ids)}
		</Field>
	);
}
